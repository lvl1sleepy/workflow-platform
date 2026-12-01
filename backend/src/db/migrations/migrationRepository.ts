import type { Client } from "pg";
import type { AppliedMigration, Migration } from "./types.js";

export async function initializeMigrationHistory(
  client: Client,
): Promise<void> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version INTEGER PRIMARY KEY,
    filename TEXT NOT NULL UNIQUE,
    checksum VARCHAR(64) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_schema_migrations_version CHECK (version > 0),
    CONSTRAINT chk_schema_migrations_checksum CHECK (checksum ~ '^[0-9a-f]{64}$')
    )`,
  );
}

export async function getAppliedMigrations(
  client: Client,
): Promise<AppliedMigration[]> {
  const result = await client.query<AppliedMigration>(
    `SELECT version, filename, checksum, applied_at AS "appliedAt"
    FROM public.schema_migrations
    ORDER BY version ASC`,
  );

  return result.rows;
}

export async function recordAppliedMigration(
  client: Client,
  migration: Migration,
): Promise<void> {
  await client.query(
    `INSERT INTO public.schema_migrations 
    (version, filename, checksum)
    VALUES ($1, $2, $3)
    `,
    [migration.version, migration.filename, migration.checksum],
  );
}
