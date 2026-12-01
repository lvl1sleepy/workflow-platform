import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";

import type { Client } from "pg";

import type {
  Migration,
  AppliedMigration,
} from "../../src/db/migrations/types.js";

import {
  applyMigration,
  runMigrations,
} from "../../src/db/migrations/migrationRunner.js";

function createMigration(version: number): Migration {
  const sql = `SELECT ${version};`;

  return {
    version,
    filename: `${String(version).padStart(3, "0")}_test.sql`,
    sql,
    checksum: createHash("sha256").update(sql).digest("hex"),
  };
}

function createAppliedMigration(migration: Migration): AppliedMigration {
  return {
    version: migration.version,
    filename: migration.filename,
    checksum: migration.checksum,
    appliedAt: new Date("2026-01-01T00:00:00Z"),
  };
}

function createMockClient() {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({
    rows: [] as AppliedMigration[],
  }));

  const client = { query } as unknown as Client;

  return { client, query };
}

describe("applyMigration", () => {
  it("should execute and record a migration in a transaction", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    await applyMigration(client, migration);

    expect(query.mock.calls).toEqual([
      ["BEGIN"],

      [migration.sql],

      [
        expect.stringContaining("INSERT INTO public.schema_migrations"),
        [migration.version, migration.filename, migration.checksum],
      ],

      ["COMMIT"],
    ]);
  });

  it("should roll back when migration SQL fails", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    const error = new Error("Invalid migration SQL");

    query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(error);

    await expect(applyMigration(client, migration)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      [migration.sql],
      ["ROLLBACK"],
    ]);
  });

  it("should roll back when recording migration history fails", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    const error = new Error("Duplicate migration version");

    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(error);

    await expect(applyMigration(client, migration)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      [migration.sql],
      [
        expect.stringContaining("INSERT INTO public.schema_migrations"),
        [migration.version, migration.filename, migration.checksum],
      ],
      ["ROLLBACK"],
    ]);
  });

  it("should not attempt rollback when BEGIN fails", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    const error = new Error("Database connection unavailable");

    query.mockRejectedValueOnce(error);

    await expect(applyMigration(client, migration)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([["BEGIN"]]);
  });

  it("should preserve both errors when rollback fails", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    const migrationError = new Error("Migration SQL failed");

    const rollbackError = new Error("Database connection terminated");

    query
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(migrationError)
      .mockRejectedValueOnce(rollbackError);

    await expect(applyMigration(client, migration)).rejects.toMatchObject({
      name: "AggregateError",
      message: `Migration execution and rollback failed: ${migration.filename}`,
      errors: [migrationError, rollbackError],
    });

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      [migration.sql],
      ["ROLLBACK"],
    ]);
  });

  it("should attempt rollback when COMMIT fails", async () => {
    const { client, query } = createMockClient();
    const migration = createMigration(1);

    const commitError = new Error("Commit failed");

    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(commitError);

    await expect(applyMigration(client, migration)).rejects.toBe(commitError);

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      [migration.sql],
      [
        expect.stringContaining("INSERT INTO public.schema_migrations"),
        [migration.version, migration.filename, migration.checksum],
      ],
      ["COMMIT"],
      ["ROLLBACK"],
    ]);
  });
});

describe("runMigrations", () => {
  it("should initialize history and apply pending migrations in order", async () => {
    const { client, query } = createMockClient();

    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const migrations = [first, second, third];

    query
      .mockResolvedValueOnce({
        rows: [],
      })
      .mockResolvedValueOnce({
        rows: [createAppliedMigration(first)],
      });

    await runMigrations(client, migrations);

    const executedQueries = query.mock.calls.map(([sql]) => sql);

    expect(executedQueries).toEqual([
      expect.stringContaining(
        "CREATE TABLE IF NOT EXISTS public.schema_migrations",
      ),

      expect.stringContaining("FROM public.schema_migrations"),

      "BEGIN",
      second.sql,
      expect.stringContaining("INSERT INTO public.schema_migrations"),
      "COMMIT",

      "BEGIN",
      third.sql,
      expect.stringContaining("INSERT INTO public.schema_migrations"),
      "COMMIT",
    ]);
  });

  it("should not execute migrations when all are already applied", async () => {
    const { client, query } = createMockClient();

    const migrations = [createMigration(1), createMigration(2)];

    query
      .mockResolvedValueOnce({
        rows: [],
      })
      .mockResolvedValueOnce({
        rows: migrations.map(createAppliedMigration),
      });

    await runMigrations(client, migrations);

    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      expect.stringContaining(
        "CREATE TABLE IF NOT EXISTS public.schema_migrations",
      ),
      expect.stringContaining("FROM public.schema_migrations"),
    ]);
  });

  it("should not execute migrations when history validation fails", async () => {
    const { client, query } = createMockClient();

    const first = createMigration(1);
    const second = createMigration(2);

    const invalidApplied: AppliedMigration = {
      ...createAppliedMigration(first),
      checksum: createHash("sha256").update("Modified SQL").digest("hex"),
    };

    query
      .mockResolvedValueOnce({
        rows: [],
      })
      .mockResolvedValueOnce({
        rows: [invalidApplied],
      });

    await expect(runMigrations(client, [first, second])).rejects.toThrow(
      "Migration checksum mismatch: 1",
    );

    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      expect.stringContaining(
        "CREATE TABLE IF NOT EXISTS public.schema_migrations",
      ),
      expect.stringContaining("FROM public.schema_migrations"),
    ]);
  });

  it("should stop executing migrations after the first failure", async () => {
    const { client, query } = createMockClient();

    const first = createMigration(1);
    const second = createMigration(2);
    const third = createMigration(3);

    const error = new Error("Migration 002 failed");

    query.mockImplementation(async (sql) => {
      if (sql === second.sql) {
        throw error;
      }

      return { rows: [] };
    });

    await expect(runMigrations(client, [first, second, third])).rejects.toBe(
      error,
    );

    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      expect.stringContaining(
        "CREATE TABLE IF NOT EXISTS public.schema_migrations",
      ),
      expect.stringContaining("FROM public.schema_migrations"),

      "BEGIN",
      first.sql,
      expect.stringContaining("INSERT INTO public.schema_migrations"),
      "COMMIT",

      "BEGIN",
      second.sql,
      "ROLLBACK",
    ]);
  });

  it("should stop when migration history initialization fails", async () => {
    const { client, query } = createMockClient();

    const migrations = [createMigration(1), createMigration(2)];

    const error = new Error("Failed to initialize migration history");

    query.mockRejectedValueOnce(error);

    await expect(runMigrations(client, migrations)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining(
          "CREATE TABLE IF NOT EXISTS public.schema_migrations",
        ),
      ],
    ]);
  });

  it("should stop when migration history retrieval fails", async () => {
    const { client, query } = createMockClient();

    const migrations = [createMigration(1), createMigration(2)];

    const error = new Error("Failed to retrieve migration history");

    query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(error);

    await expect(runMigrations(client, migrations)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining(
          "CREATE TABLE IF NOT EXISTS public.schema_migrations",
        ),
      ],
      [expect.stringContaining("FROM public.schema_migrations")],
    ]);
  });
});
