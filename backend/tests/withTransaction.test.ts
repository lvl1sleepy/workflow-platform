import { describe, it, expect, vi } from "vitest";

import type { Pool, PoolClient } from "pg";

import { withTransaction } from "../src/db/withTransaction.js";

function createMockPool() {
  const query = vi.fn();
  const release = vi.fn();

  const client = {
    query,
    release,
  } as unknown as PoolClient;

  const connect = vi.fn().mockResolvedValue(client);

  const pool = {
    connect,
  } as unknown as Pool;

  return {
    pool,
    client,
    connect,
    query,
    release,
  };
}

describe("withTransaction", () => {
  it("commits the transaction and returns the operation result", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    query
      .mockResolvedValueOnce({
        command: "BEGIN",
      })
      .mockResolvedValueOnce({
        command: "COMMIT",
      });

    const expectedResult = {
      id: "101",
      name: "Order Processing",
    };

    const operation = vi.fn().mockResolvedValue(expectedResult);

    const result = await withTransaction(pool, operation);

    expect(result).toBe(expectedResult);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["COMMIT"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });

  it("propagates connection acquisition failure", async () => {
    const { pool, connect, query, release } = createMockPool();

    const acquisitionError = new Error("Connection acquisition failed");

    connect.mockRejectedValueOnce(acquisitionError);

    const operation = vi.fn();

    await expect(withTransaction(pool, operation)).rejects.toBe(
      acquisitionError,
    );

    expect(connect).toHaveBeenCalledTimes(1);

    expect(query).not.toHaveBeenCalled();
    expect(operation).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("discards the client when BEGIN fails", async () => {
    const { pool, connect, query, release } = createMockPool();

    const beginError = new Error("BEGIN failed");

    query.mockRejectedValueOnce(beginError);

    const operation = vi.fn();

    await expect(withTransaction(pool, operation)).rejects.toBe(beginError);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).not.toHaveBeenCalled();

    expect(query.mock.calls).toEqual([["BEGIN"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("rolls back and propagates the original operation error", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    query
      .mockResolvedValueOnce({
        command: "BEGIN",
      })
      .mockResolvedValueOnce({
        command: "ROLLBACK",
      });

    const operationError = new Error("Workflow creation failed");

    const operation = vi.fn().mockRejectedValue(operationError);

    await expect(withTransaction(pool, operation)).rejects.toBe(operationError);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["ROLLBACK"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });

  it("preserves both errors and discards the client when rollback fails", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    const operationError = new Error("Unique constraint violation");

    const rollbackError = new Error("Connection lost during rollback");

    query
      .mockResolvedValueOnce({
        command: "BEGIN",
      })
      .mockRejectedValueOnce(rollbackError);

    const operation = vi.fn().mockRejectedValue(operationError);

    const transaction = withTransaction(pool, operation);

    await expect(transaction).rejects.toBeInstanceOf(AggregateError);

    await expect(transaction).rejects.toMatchObject({
      message: "Transaction operation and rollback failed",
    });

    const error: unknown = await transaction.catch((error: unknown) => error);

    if (!(error instanceof AggregateError)) {
      throw new Error("Expected an AggregateError");
    }

    expect(error.errors).toHaveLength(2);
    expect(error.errors[0]).toBe(operationError);
    expect(error.errors[1]).toBe(rollbackError);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["ROLLBACK"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("discards the client when COMMIT fails without retrying", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    const commitError = new Error("Connection lost during COMMIT");

    query
      .mockResolvedValueOnce({
        command: "BEGIN",
      })
      .mockRejectedValueOnce(commitError);

    const operation = vi.fn().mockResolvedValue({
      id: "101",
    });

    await expect(withTransaction(pool, operation)).rejects.toBe(commitError);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["COMMIT"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("rejects when COMMIT returns a ROLLBACK command tag", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    query
      .mockResolvedValueOnce({
        command: "BEGIN",
      })
      .mockResolvedValueOnce({
        command: "ROLLBACK",
      });

    const operation = vi.fn().mockResolvedValue("success");

    await expect(withTransaction(pool, operation)).rejects.toThrow(
      "Transaction was not successfully committed",
    );

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["COMMIT"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("executes the transaction lifecycle in the correct order", async () => {
    const { pool, client, connect, query, release } = createMockPool();

    const trace: string[] = [];

    connect.mockImplementation(async () => {
      trace.push("ACQUIRE");

      return client;
    });

    query.mockImplementation(async (sql: string) => {
      trace.push(sql);

      return {
        command: sql,
      };
    });

    release.mockImplementation(() => {
      trace.push("RELEASE");
    });

    const operation = vi.fn(async (transactionClient: PoolClient) => {
      trace.push("OPERATION");

      await transactionClient.query("SELECT 1");

      return "completed";
    });

    const result = await withTransaction(pool, operation);

    expect(result).toBe("completed");

    expect(trace).toEqual([
      "ACQUIRE",
      "BEGIN",
      "OPERATION",
      "SELECT 1",
      "COMMIT",
      "RELEASE",
    ]);

    expect(connect).toHaveBeenCalledTimes(1);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation).toHaveBeenCalledWith(client);

    expect(query.mock.calls).toEqual([["BEGIN"], ["SELECT 1"], ["COMMIT"]]);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });
});
