import type { Client } from "pg";

export const MIGRATION_LOCK_KEY = 742001;

export async function acquireMigrationLock(client: Client): Promise<void> {
  const result = await client.query<{ acquired: boolean }>(
    `SELECT pg_try_advisory_lock($1::bigint) AS acquired`,
    [MIGRATION_LOCK_KEY],
  );

  const acquired = result.rows[0]?.acquired;

  if (acquired === false) {
    throw new Error("Another migration runner is already active");
  }

  if (acquired !== true) {
    throw new Error("Unexpected migration lock query result");
  }
}
