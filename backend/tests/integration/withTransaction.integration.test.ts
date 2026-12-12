import "dotenv/config";

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";

import { Client } from "pg";
import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";

import { createDatabasePool } from "../../src/db/createPool.js";

import { withTransaction } from "../../src/db/withTransaction.js";

interface TestItem {
  id: number;
  name: string;
}

function getTestDatabaseUrl(): string {
  const databaseUrl = process.env.TEST_DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required");
  }

  const parsed = new URL(databaseUrl);

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("Invalid PostgreSQL protocol");
  }

  if (parsed.pathname !== "/workflow_test") {
    throw new Error("Transaction integration tests must use workflow_test");
  }

  return databaseUrl;
}

describe("withTransaction integration", () => {
  let pool: Pool;
  let observer: Client;

  let tableCreated = false;

  const tableName = "tx_test_" + randomUUID().replace(/-/g, "");

  const table = `public.${tableName}`;

  const deferredConstraint = `${tableName}_name_key`;

  async function readItems(): Promise<TestItem[]> {
    const result = await observer.query<TestItem>(
      `
        SELECT id, name
        FROM ${table}
        ORDER BY id ASC
      `,
    );

    return result.rows;
  }

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();

    pool = createDatabasePool(databaseUrl, 1);

    observer = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      lock_timeout: 2000,
    });

    await observer.connect();

    const observerDatabase = await observer.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    const poolDatabase = await pool.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    if (
      observerDatabase.rows[0]?.database_name !== "workflow_test" ||
      poolDatabase.rows[0]?.database_name !== "workflow_test"
    ) {
      throw new Error("Connected to an unexpected database");
    }

    await observer.query(`
      CREATE TABLE ${table} (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,

        CONSTRAINT ${deferredConstraint}
          UNIQUE (name)
          DEFERRABLE INITIALLY DEFERRED
      )
    `);

    tableCreated = true;
  }, 15_000);

  beforeEach(async () => {
    await observer.query(`TRUNCATE TABLE ${table}`);
  });

  afterAll(async () => {
    try {
      await pool?.end();
    } finally {
      try {
        if (tableCreated) {
          await observer.query(`DROP TABLE ${table}`);
        }
      } finally {
        await observer?.end();
      }
    }
  }, 15_000);

  it("commits records and makes them visible to another session", async () => {
    const expectedItems = [
      { id: 1, name: "First item" },
      { id: 2, name: "Second item" },
    ];

    const result = await withTransaction(pool, async (client) => {
      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2), ($3, $4)
        `,
        [1, "First item", 2, "Second item"],
      );

      const inserted = await client.query<TestItem>(
        `
          SELECT id, name
          FROM ${table}
          ORDER BY id ASC
        `,
      );

      // A transaction can see its own changes.
      expect(inserted.rows).toEqual(expectedItems);

      // Another session cannot see uncommitted changes.
      expect(await readItems()).toEqual([]);

      return inserted.rows;
    });

    expect(result).toEqual(expectedItems);

    // After COMMIT, another session can see the records.
    expect(await readItems()).toEqual(expectedItems);
  });

  it("rolls back inserted records when the operation throws", async () => {
    const operationError = new Error("Business invariant violated");

    const transaction = withTransaction(pool, async (client) => {
      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [1, "First item"],
      );

      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [2, "Second item"],
      );

      const inserted = await client.query<TestItem>(
        `
          SELECT id, name
          FROM ${table}
          ORDER BY id ASC
        `,
      );

      expect(inserted.rows).toEqual([
        { id: 1, name: "First item" },
        { id: 2, name: "Second item" },
      ]);

      throw operationError;
    });

    await expect(transaction).rejects.toBe(operationError);

    expect(await readItems()).toEqual([]);

    const result = await pool.query("SELECT 1 AS value");

    expect(result.rows[0]?.value).toBe(1);
  });

  it("rolls back after a SQL error and reuses the client", async () => {
    let originalClient: PoolClient | undefined;

    const transaction = withTransaction(pool, async (client) => {
      originalClient = client;

      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [1, "First item"],
      );

      // Duplicate primary key.
      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [1, "Another item"],
      );
    });

    await expect(transaction).rejects.toMatchObject({
      code: "23505",
    });

    expect(originalClient).toBeDefined();

    // The first successful INSERT must also be rolled back.
    expect(await readItems()).toEqual([]);

    const reusedClient = await pool.connect();

    try {
      // Verify that the actual client was reused.
      expect(reusedClient).toBe(originalClient);

      const result = await reusedClient.query("SELECT 1 AS value");

      expect(result.rows[0]?.value).toBe(1);
    } finally {
      reusedClient.release();
    }
  });

  it("rejects an aborted transaction when the callback suppresses a SQL error", async () => {
    let originalClient: PoolClient | undefined;

    let operationCompleted = false;

    const transaction = withTransaction(pool, async (client) => {
      originalClient = client;

      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [1, "First item"],
      );

      // Deliberately cause a primary key violation
      // and consume the expected rejection.
      await expect(
        client.query(
          `
            INSERT INTO ${table} (id, name)
            VALUES ($1, $2)
          `,
          [1, "Duplicate item"],
        ),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: `${tableName}_pkey`,
      });

      operationCompleted = true;

      // Deliberately return success despite
      // the transaction being aborted.
      return "success";
    });

    await expect(transaction).rejects.toThrow(
      "Transaction was not successfully committed",
    );

    expect(operationCompleted).toBe(true);

    expect(originalClient).toBeDefined();

    expect(await readItems()).toEqual([]);

    const newClient = await pool.connect();

    try {
      expect(newClient).not.toBe(originalClient);

      const result = await newClient.query("SELECT 1 AS value");

      expect(result.rows[0]?.value).toBe(1);
    } finally {
      newClient.release();
    }
  });

  it("discards the client when a deferred constraint causes COMMIT to fail", async () => {
    let originalClient: PoolClient | undefined;

    let operationCompleted = false;

    const transaction = withTransaction(pool, async (client) => {
      originalClient = client;

      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [1, "Same name"],
      );

      await client.query(
        `
          INSERT INTO ${table} (id, name)
          VALUES ($1, $2)
        `,
        [2, "Same name"],
      );

      const inserted = await client.query<TestItem>(
        `
          SELECT id, name
          FROM ${table}
          ORDER BY id ASC
        `,
      );

      // Both records temporarily exist inside
      // the transaction.
      expect(inserted.rows).toEqual([
        { id: 1, name: "Same name" },
        { id: 2, name: "Same name" },
      ]);

      operationCompleted = true;

      return "success";
    });

    await expect(transaction).rejects.toMatchObject({
      code: "23505",
      constraint: deferredConstraint,
    });

    expect(operationCompleted).toBe(true);

    expect(originalClient).toBeDefined();

    // The failed COMMIT must not persist either record.
    expect(await readItems()).toEqual([]);

    const newClient = await pool.connect();

    try {
      expect(newClient).not.toBe(originalClient);

      const result = await newClient.query("SELECT 1 AS value");

      expect(result.rows[0]?.value).toBe(1);
    } finally {
      newClient.release();
    }
  });
});
