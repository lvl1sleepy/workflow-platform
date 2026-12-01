import { Client } from "pg";
import { fileURLToPath } from "node:url";

import { loadMigrations } from "./loadMigrations.js";
import { acquireMigrationLock } from "./migrationLock.js";
import { runMigrations } from "./migrationRunner.js";

async function main(): Promise<void> {
  const { DATABASE_URL } = await import("../../config/env.js");

  const migrationDirectory = fileURLToPath(
    new URL("../../../migrations/", import.meta.url),
  );

  const migrations = await loadMigrations(migrationDirectory);

  const client = new Client({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60000,
    lock_timeout: 5000,
  });

  client.on("error", (error) => {
    console.error("Migration database connection error:", error);
    process.exitCode = 1;
  });

  try {
    await client.connect();

    await acquireMigrationLock(client);

    await runMigrations(client, migrations);
  } catch (error) {
    try {
      await client.end();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Migration execution and connection cleanup failed",
      );
    }

    throw error;
  }

  await client.end();

  if (process.exitCode !== 1) {
    console.log("Database migrations completed successfully");
  }
}

main().catch((error: unknown) => {
  console.error("Migration command failed:", error);
  process.exitCode = 1;
});
