import type { Pool, PoolClient } from "pg";

export async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();

  let discardClient = true;

  try {
    await client.query("BEGIN");

    let result: T;

    try {
      result = await operation(client);
    } catch (operationError) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [operationError, rollbackError],
          "Transaction operation and rollback failed",
        );
      }

      discardClient = false;
      throw operationError;
    }

    const commitResult = await client.query("COMMIT");
    if (commitResult.command !== "COMMIT") {
      throw new Error("Transaction was not successfully committed");
    }

    discardClient = false;
    return result;
  } finally {
    if (discardClient) {
      client.release(true);
    } else {
      client.release();
    }
  }
}
