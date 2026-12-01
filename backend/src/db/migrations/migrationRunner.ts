import type { Client } from "pg";
import type { Migration } from "./types.js";

import {
  initializeMigrationHistory,
  getAppliedMigrations,
  recordAppliedMigration,
} from "./migrationRepository.js";

import { validateMigrationHistory } from "./validateMigrationHistory.js";

/**
 * Executes a migration and records its history atomically.
 *
 * Preconditions:
 * - The client is connected and exclusively used by the caller.
 * - No transaction is currently active on the client.
 * - Migration SQL contains only transaction-compatible statements
 *   and does not manage its own transaction boundaries.
 *
 * The caller owns the client lifecycle and must stop execution
 * and close the session if migration execution fails.
 */
export async function applyMigration(
  client: Client,
  migration: Migration,
): Promise<void> {
  await client.query("BEGIN");

  try {
    await client.query(migration.sql);

    await recordAppliedMigration(client, migration);

    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        `Migration execution and rollback failed: ${migration.filename}`,
      );
    }

    throw error;
  }
}

/**
 * Validates migration history and executes pending migrations
 * sequentially, using one transaction per migration.
 *
 * Migrations must be sorted by version and contain unique versions.
 *
 * The caller owns the database connection and is responsible
 * for preventing concurrent migration runners.
 */
export async function runMigrations(
  client: Client,
  migrations: readonly Migration[],
): Promise<void> {
  await initializeMigrationHistory(client);

  const appliedMigrations = await getAppliedMigrations(client);
  const migrationsToApply = validateMigrationHistory(
    migrations,
    appliedMigrations,
  );

  for (const migration of migrationsToApply) {
    await applyMigration(client, migration);
  }
}
