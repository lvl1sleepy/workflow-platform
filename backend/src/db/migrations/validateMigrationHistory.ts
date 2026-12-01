import type { Migration, AppliedMigration } from "./types.js";

/**
 * Validates applied migration history and returns pending migrations.
 *
 * Preconditions:
 * - Both input arrays are sorted by version in ascending order.
 * - Migration versions are unique within each array.
 *
 * Throws if the applied migration history is inconsistent
 * with the discovered migration files.
 */
export function validateMigrationHistory(
  migrations: readonly Migration[],
  appliedMigrations: readonly AppliedMigration[],
): Migration[] {
  const migrationsByVersion = new Map<number, Migration>();

  for (const migration of migrations) {
    migrationsByVersion.set(migration.version, migration);
  }

  for (const applied of appliedMigrations) {
    const migration = migrationsByVersion.get(applied.version);

    if (!migration) {
      throw new Error(
        `Previously applied migration is missing: ${applied.version}`,
      );
    }

    if (migration.filename !== applied.filename) {
      throw new Error(`Migration filename mismatch: ${applied.version}`);
    }

    if (migration.checksum !== applied.checksum) {
      throw new Error(`Migration checksum mismatch: ${applied.version}`);
    }
  }

  for (const [index, applied] of appliedMigrations.entries()) {
    const migration = migrations[index];

    if (!migration || migration.version !== applied.version) {
      throw new Error(
        `Out-of-order migration: ${migration?.version ?? applied.version}`,
      );
    }
  }

  return migrations.slice(appliedMigrations.length);
}
