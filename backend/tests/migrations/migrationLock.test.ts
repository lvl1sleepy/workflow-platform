import { describe, it, expect, vi } from "vitest";
import type { Client } from "pg";

import {
  acquireMigrationLock,
  MIGRATION_LOCK_KEY,
} from "../../src/db/migrations/migrationLock.js";

function createMockClient() {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({
    rows: [{ acquired: true }],
  }));

  const client = { query } as unknown as Client;

  return { client, query };
}

describe("acquireMigrationLock", () => {
  it("should acquire the migration lock", async () => {
    const { client, query } = createMockClient();

    await expect(acquireMigrationLock(client)).resolves.toBeUndefined();

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining("pg_try_advisory_lock($1::bigint)"),
        [MIGRATION_LOCK_KEY],
      ],
    ]);
  });

  it("should reject when another runner holds the migration lock", async () => {
    const { client, query } = createMockClient();

    query.mockResolvedValueOnce({
      rows: [{ acquired: false }],
    });

    await expect(acquireMigrationLock(client)).rejects.toThrow(
      "Another migration runner is already active",
    );

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining("pg_try_advisory_lock($1::bigint)"),
        [MIGRATION_LOCK_KEY],
      ],
    ]);
  });

  it("should propagate database query errors", async () => {
    const { client, query } = createMockClient();

    const error = new Error("Database connection lost");

    query.mockRejectedValueOnce(error);

    await expect(acquireMigrationLock(client)).rejects.toBe(error);

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining("pg_try_advisory_lock($1::bigint)"),
        [MIGRATION_LOCK_KEY],
      ],
    ]);
  });

  it("should reject when the lock query returns no rows", async () => {
    const { client, query } = createMockClient();

    query.mockResolvedValueOnce({
      rows: [],
    });

    await expect(acquireMigrationLock(client)).rejects.toThrow(
      "Unexpected migration lock query result",
    );

    expect(query.mock.calls).toEqual([
      [
        expect.stringContaining("pg_try_advisory_lock($1::bigint)"),
        [MIGRATION_LOCK_KEY],
      ],
    ]);
  });
});
