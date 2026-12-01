import "dotenv/config";

import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { Client } from "pg";
import { createHash } from "node:crypto";

import type { Migration } from "../../src/db/migrations/types.js";

import { runMigrations } from "../../src/db/migrations/migrationRunner.js";

import {
  getAppliedMigrations,
  initializeMigrationHistory,
} from "../../src/db/migrations/migrationRepository.js";

import {
  acquireMigrationLock,
  MIGRATION_LOCK_KEY,
} from "../../src/db/migrations/migrationLock.js";

function createMigration(version: number, sql: string): Migration {
  return {
    version,
    filename: `${String(version).padStart(3, "0")}_test.sql`,
    sql,
    checksum: createHash("sha256").update(sql).digest("hex"),
  };
}

async function resetTestDatabase(client: Client): Promise<void> {
  await client.query(`DROP TABLE IF EXISTS public.migration_test_items`);
  await client.query(`DROP TABLE IF EXISTS public.schema_migrations;`);
}

async function tableExists(
  client: Client,
  tableName: string,
): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS exists`,
    [tableName],
  );

  return result.rows[0]?.exists === true;
}

function getMigrationTestDatabaseUrl(): string {
  const url = process.env.MIGRATION_TEST_DATABASE_URL;

  if (!url) {
    throw new Error("MIGRATION_TEST_DATABASE_URL is required");
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid MIGRATION_TEST_DATABASE_URL");
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("Invalid PostgreSQL protocol");
  }

  if (parsed.pathname !== "/workflow_migrations_test") {
    throw new Error("Integration tests must use workflow_migrations_test");
  }

  return url;
}

function createTestMigrations(): [Migration, Migration] {
  return [
    createMigration(
      1,
      `CREATE TABLE public.migration_test_items (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL
      );`,
    ),
    createMigration(
      2,
      `INSERT INTO public.migration_test_items (id, name)
       VALUES (1, 'Test item');`,
    ),
  ];
}

async function withTestSession<T>(
  operation: (session: Client) => Promise<T>,
): Promise<T> {
  const session = new Client({
    connectionString: getMigrationTestDatabaseUrl(),
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    lock_timeout: 2000,
  });

  try {
    await session.connect();

    const result = await session.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    if (result.rows[0]?.database_name !== "workflow_migrations_test") {
      throw new Error("Observer connected to an unexpected database");
    }

    return await operation(session);
  } finally {
    await session.end();
  }
}

describe("Migration Runner Integration", () => {
  let client: Client | undefined;
  let canResetDatabase = false;

  function getTestClient(): Client {
    if (!client || !canResetDatabase) {
      throw new Error("Test database client is not ready");
    }

    return client;
  }

  async function connectLockedTestClient(): Promise<void> {
    client = undefined;
    canResetDatabase = false;

    const testMigrationDatabaseUrl = getMigrationTestDatabaseUrl();

    client = new Client({
      connectionString: testMigrationDatabaseUrl,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      lock_timeout: 2000,
    });

    await client.connect();

    const result = await client.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    if (result.rows[0]?.database_name !== "workflow_migrations_test") {
      throw new Error("Connected to an unexpected database");
    }

    await acquireMigrationLock(client);

    canResetDatabase = true;
  }

  async function reconnectTestClient(): Promise<Client> {
    await closeTestClient();

    await connectLockedTestClient();

    return getTestClient();
  }
  async function closeTestClient(): Promise<void> {
    const previousClient = client;

    canResetDatabase = false;

    if (!previousClient) {
      return;
    }

    await previousClient.end();

    client = undefined;
  }

  beforeEach(async () => {
    await connectLockedTestClient();
    await resetTestDatabase(getTestClient());
  }, 15_000);

  afterEach(async () => {
    if (!client) {
      return;
    }

    try {
      if (canResetDatabase) {
        await resetTestDatabase(client);
      }
    } finally {
      await closeTestClient();
    }
  }, 15_000);

  it("should apply migrations and persist migration history", async () => {
    const client = getTestClient();

    const [first, second] = createTestMigrations();

    await runMigrations(client, [first, second]);

    expect(await tableExists(client, "public.migration_test_items")).toBe(true);

    const items = await client.query<{
      id: number;
      name: string;
    }>(
      `SELECT id, name
     FROM public.migration_test_items
     ORDER BY id`,
    );

    expect(items.rows).toEqual([
      {
        id: 1,
        name: "Test item",
      },
    ]);

    const applied = await getAppliedMigrations(client);

    expect(applied).toHaveLength(2);

    expect(applied.map((migration) => migration.version)).toEqual([1, 2]);

    expect(applied[0]?.filename).toBe(first.filename);
    expect(applied[0]?.checksum).toBe(first.checksum);

    expect(applied[1]?.filename).toBe(second.filename);
    expect(applied[1]?.checksum).toBe(second.checksum);

    expect(applied[0]?.appliedAt).toBeInstanceOf(Date);
    expect(applied[1]?.appliedAt).toBeInstanceOf(Date);
  }, 15_000);

  it("should skip already applied migrations on repeated execution", async () => {
    const client = getTestClient();
    const migrations = createTestMigrations();

    // First execution
    await runMigrations(client, migrations);

    const initialHistory = await getAppliedMigrations(client);

    expect(initialHistory).toHaveLength(2);

    // Second execution
    await runMigrations(client, migrations);

    const finalHistory = await getAppliedMigrations(client);

    expect(finalHistory).toHaveLength(2);
    expect(finalHistory).toEqual(initialHistory);

    const items = await client.query<{
      id: number;
      name: string;
    }>(
      `SELECT id, name
     FROM public.migration_test_items
     ORDER BY id`,
    );

    expect(items.rows).toEqual([
      {
        id: 1,
        name: "Test item",
      },
    ]);
  }, 15_000);

  it("should apply newly introduced migrations without reapplying old ones", async () => {
    const client = getTestClient();
    const [first, second] = createTestMigrations();

    // First deployment
    await runMigrations(client, [first]);

    expect(await tableExists(client, "public.migration_test_items")).toBe(true);

    const initialItems = await client.query(
      `SELECT id, name
     FROM public.migration_test_items`,
    );

    expect(initialItems.rows).toEqual([]);

    const initialHistory = await getAppliedMigrations(client);

    expect(initialHistory).toHaveLength(1);

    expect(initialHistory.map((migration) => migration.version)).toEqual([1]);

    // Second deployment
    await runMigrations(client, [first, second]);

    const finalHistory = await getAppliedMigrations(client);

    expect(finalHistory).toHaveLength(2);

    expect(finalHistory.map((migration) => migration.version)).toEqual([1, 2]);

    // Verify that migration 001's history is unchanged.
    expect(finalHistory[0]).toEqual(initialHistory[0]);

    // Verify that migration 002 was recorded correctly.
    expect(finalHistory[1]?.filename).toBe(second.filename);
    expect(finalHistory[1]?.checksum).toBe(second.checksum);

    const finalItems = await client.query<{
      id: number;
      name: string;
    }>(
      `SELECT id, name
     FROM public.migration_test_items
     ORDER BY id`,
    );

    expect(finalItems.rows).toEqual([
      {
        id: 1,
        name: "Test item",
      },
    ]);
  }, 15_000);

  it("should reject modified applied migrations before executing pending migrations", async () => {
    const client = getTestClient();
    const [first, second] = createTestMigrations();

    // Apply the original migration.
    await runMigrations(client, [first]);

    const initialHistory = await getAppliedMigrations(client);

    expect(initialHistory).toHaveLength(1);

    // Simulate someone modifying an already applied migration.
    const modifiedFirst = createMigration(
      1,
      `CREATE TABLE public.migration_test_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT
    );`,
    );

    expect(modifiedFirst.filename).toBe(first.filename);
    expect(modifiedFirst.version).toBe(first.version);
    expect(modifiedFirst.checksum).not.toBe(first.checksum);

    // Attempt to run the modified migration and a pending one.
    await expect(
      runMigrations(client, [modifiedFirst, second]),
    ).rejects.toThrow("Migration checksum mismatch: 1");

    // Verify that the original table still exists.
    expect(await tableExists(client, "public.migration_test_items")).toBe(true);

    // Verify that migration 002 was never executed.
    const items = await client.query(
      `SELECT id, name
     FROM public.migration_test_items`,
    );

    expect(items.rows).toEqual([]);

    // Verify that migration history remains unchanged.
    const finalHistory = await getAppliedMigrations(client);

    expect(finalHistory).toHaveLength(1);
    expect(finalHistory).toEqual(initialHistory);
    expect(finalHistory[0]?.checksum).toBe(first.checksum);
  }, 15_000);

  it("should roll back schema changes when migration SQL fails", async () => {
    const client = getTestClient();

    const migration = createMigration(
      1,
      `CREATE TABLE public.migration_test_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    INSERT INTO public.migration_test_items (id, name)
    VALUES (1, NULL);`,
    );

    await expect(runMigrations(client, [migration])).rejects.toMatchObject({
      code: "23502",
    });

    await withTestSession(async (observer) => {
      expect(await tableExists(observer, "public.migration_test_items")).toBe(
        false,
      );

      const applied = await getAppliedMigrations(observer);

      expect(applied).toEqual([]);
    });

    // Verify that the runner connection is no longer
    // in an aborted transaction.
    await expect(client.query("SELECT 1")).resolves.toBeDefined();
  }, 15_000);

  it("should roll back schema changes when history insertion fails", async () => {
    const client = getTestClient();
    const [first] = createTestMigrations();

    await initializeMigrationHistory(client);

    await client.query(`
      ALTER TABLE public.schema_migrations
      ADD CONSTRAINT chk_test_reject_version
      CHECK (version <> 1)
    `);

    await expect(runMigrations(client, [first])).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_test_reject_version",
    });

    await withTestSession(async (observer) => {
      expect(await tableExists(observer, "public.migration_test_items")).toBe(
        false,
      );

      const applied = await getAppliedMigrations(observer);

      expect(applied).toEqual([]);
    });
  }, 15_000);

  it("should preserve committed migrations and stop after a failed migration", async () => {
    const client = getTestClient();

    const [first] = createTestMigrations();

    const second = createMigration(
      2,
      `INSERT INTO public.migration_test_items (id, name)
        VALUES (1, 'Valid item');

      INSERT INTO public.migration_test_items (id, name)
      VALUES (2, NULL);`,
    );

    const third = createMigration(
      3,
      `INSERT INTO public.migration_test_items (id, name)
        VALUES (3, 'Another item');`,
    );

    await expect(
      runMigrations(client, [first, second, third]),
    ).rejects.toMatchObject({
      code: "23502",
    });

    await withTestSession(async (observer) => {
      expect(await tableExists(observer, "public.migration_test_items")).toBe(
        true,
      );

      const items = await observer.query(
        `SELECT id, name
          FROM public.migration_test_items
          ORDER BY id`,
      );

      expect(items.rows).toEqual([]);

      const applied = await getAppliedMigrations(observer);

      expect(applied).toHaveLength(1);

      expect(applied.map((migration) => migration.version)).toEqual([1]);

      expect(applied[0]?.filename).toBe(first.filename);
      expect(applied[0]?.checksum).toBe(first.checksum);
    });
  }, 15_000);

  it("should resume from the last committed migration after failure", async () => {
    const client = getTestClient();

    const [first] = createTestMigrations();

    const failedSecond = createMigration(
      2,
      `INSERT INTO public.migration_test_items (id, name)
      VALUES (1, 'Valid item');

      INSERT INTO public.migration_test_items (id, name)
      VALUES (2, NULL);`,
    );

    const third = createMigration(
      3,
      `INSERT INTO public.migration_test_items (id, name)
        VALUES (3, 'Another item');`,
    );

    await expect(
      runMigrations(client, [first, failedSecond, third]),
    ).rejects.toMatchObject({
      code: "23502",
    });

    const initialHistory = await withTestSession(async (observer) => {
      return getAppliedMigrations(observer);
    });

    expect(initialHistory).toHaveLength(1);

    expect(initialHistory.map((migration) => migration.version)).toEqual([1]);

    const correctedSecond = createMigration(
      2,
      `INSERT INTO public.migration_test_items (id, name)
        VALUES (1, 'Valid item');`,
    );

    expect(correctedSecond.checksum).not.toBe(failedSecond.checksum);

    const recoveredClient = await reconnectTestClient();

    await runMigrations(recoveredClient, [first, correctedSecond, third]);

    await withTestSession(async (observer) => {
      const finalHistory = await getAppliedMigrations(observer);

      expect(finalHistory).toHaveLength(3);

      expect(finalHistory.map((migration) => migration.version)).toEqual([
        1, 2, 3,
      ]);

      expect(finalHistory[0]).toEqual(initialHistory[0]);

      expect(finalHistory[1]?.checksum).toBe(correctedSecond.checksum);

      expect(finalHistory[2]?.checksum).toBe(third.checksum);

      expect(finalHistory[0]?.filename).toBe(first.filename);
      expect(finalHistory[1]?.filename).toBe(correctedSecond.filename);
      expect(finalHistory[2]?.filename).toBe(third.filename);

      const result = await observer.query(
        `SELECT id, name
        FROM public.migration_test_items
        ORDER BY id ASC`,
      );

      expect(result.rows).toEqual([
        { id: 1, name: "Valid item" },
        { id: 3, name: "Another item" },
      ]);
    });
  }, 15_000);

  it("should prevent another session from acquiring the migration lock", async () => {
    const owner = getTestClient();

    await withTestSession(async (competitor) => {
      const ownerResult = await owner.query<{
        pid: number;
      }>("SELECT pg_backend_pid() AS pid");

      const competitorResult = await competitor.query<{
        pid: number;
      }>("SELECT pg_backend_pid() AS pid");

      const ownerPid = ownerResult.rows[0]?.pid;
      const competitorPid = competitorResult.rows[0]?.pid;

      expect(ownerPid).toBeDefined();
      expect(competitorPid).toBeDefined();
      expect(ownerPid).not.toBe(competitorPid);

      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );
    });
  }, 15_000);

  it("should retain the migration lock across commits and rollbacks", async () => {
    const owner = getTestClient();

    await withTestSession(async (competitor) => {
      // Checkpoint 1: Before any transaction.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );

      await owner.query("BEGIN");
      await owner.query("COMMIT");

      // Checkpoint 2: After COMMIT.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );

      await owner.query("BEGIN");
      await owner.query("ROLLBACK");

      // Checkpoint 3: After ROLLBACK.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );
    });
  }, 15_000);

  it("should release the migration lock when the owning session closes", async () => {
    await withTestSession(async (competitor) => {
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );

      await closeTestClient();

      await competitor.query("SELECT pg_advisory_lock($1::bigint)", [
        MIGRATION_LOCK_KEY,
      ]);

      // Reaching this point means acquisition succeeded.
    });
  }, 15_000);

  it("should require matching releases for repeated advisory lock acquisitions", async () => {
    const owner = getTestClient();

    //Acquire the same lock two more times.
    await acquireMigrationLock(owner);
    await acquireMigrationLock(owner);

    await withTestSession(async (competitor) => {
      // Verify competitor cannot acquire the lock.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );

      // Explicitly unlock once using owner.
      const result = await owner.query<{
        released: boolean;
      }>("SELECT pg_advisory_unlock($1::bigint) AS released", [
        MIGRATION_LOCK_KEY,
      ]);

      expect(result.rows[0]?.released).toBe(true);

      // Verify competitor still cannot acquire the lock.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );

      // Explicitly unlock once using owner.
      const result2 = await owner.query<{
        released: boolean;
      }>("SELECT pg_advisory_unlock($1::bigint) AS released", [
        MIGRATION_LOCK_KEY,
      ]);

      expect(result2.rows[0]?.released).toBe(true);

      // Verify competitor still cannot acquire the lock.
      await expect(acquireMigrationLock(competitor)).rejects.toThrow(
        "Another migration runner is already active",
      );
    });
  }, 15_000);
});
