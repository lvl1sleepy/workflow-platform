import "dotenv/config";

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "vitest";

import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { insertWorkflow } from "../../src/repositories/workflowRepository.js";

import {
  tryInsertWorkflowRun,
  findWorkflowRunByIdempotencyKey,
} from "../../src/repositories/workflowRunRepository.js";

import type {
  NewWorkflowRun,
  WorkflowRunRecord,
} from "../../src/repositories/types.js";

function createRunInput(
  workflowId: string,
  idempotencyKey: string,
): NewWorkflowRun {
  return {
    workflowId,
    idempotencyKey,
    input: {
      customerId: "123",
      amount: 5000,
    },
    requestFingerprint: "a".repeat(64),
  };
}

async function getBackendPid(client: PoolClient): Promise<number> {
  const result = await client.query<{
    pid: number;
  }>("SELECT pg_backend_pid() AS pid");

  const pid = result.rows[0]?.pid;

  if (pid === undefined) {
    throw new Error("Failed to retrieve PostgreSQL backend PID");
  }

  return pid;
}

async function waitUntilBlocked(
  observer: PoolClient,
  blockedPid: number,
  blockingPid: number,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    const result = await observer.query<{
      blocked: boolean;
    }>(
      `
        SELECT $2::int = ANY(
          pg_blocking_pids($1::int)
        ) AS blocked
      `,
      [blockedPid, blockingPid],
    );

    if (result.rows[0]?.blocked === true) {
      return;
    }

    await delay(25);
  }

  throw new Error(
    `Session ${blockedPid} was not observed waiting for session ${blockingPid}`,
  );
}

function getTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required");

  const parsed = new URL(url);
  if (
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    parsed.pathname !== "/workflow_test"
  ) {
    throw new Error("Workflow run repository tests require workflow_test");
  }

  return url;
}

async function getPersistedRuns(observer: PoolClient, workflowId: string) {
  const result = await observer.query<{
    id: string;
    workflowId: string;
    idempotencyKey: string | null;
    requestFingerprint: string;
    input: NewWorkflowRun["input"];
    status: string;
  }>(
    `
      SELECT
        id,
        workflow_id AS "workflowId",
        idempotency_key AS "idempotencyKey",
        request_fingerprint AS "requestFingerprint",
        input,
        status
      FROM public.workflow_runs
      WHERE workflow_id = $1
      ORDER BY id
    `,
    [workflowId],
  );

  return result.rows;
}

describe("Workflow run concurrency", () => {
  let pool: Pool | undefined;

  let clientA: PoolClient | undefined;
  let clientB: PoolClient | undefined;
  let observer: PoolClient | undefined;

  let databaseVerified = false;

  let workflowId: string | undefined;
  let idempotencyKey: string;

  let clientAPid: number;
  let clientBPid: number;

  let transactionAOpen = false;
  let transactionBOpen = false;

  let pendingInsertB:
    | Promise<PromiseSettledResult<WorkflowRunRecord | null>>
    | undefined;

  function getTestResources() {
    if (!clientA || !clientB || !observer || !workflowId || !databaseVerified) {
      throw new Error("Concurrency test resources are not ready");
    }

    return {
      clientA,
      clientB,
      observer,
      workflowId,
      idempotencyKey,
      clientAPid,
      clientBPid,
    };
  }

  function startCompetingInsert(input: NewWorkflowRun): void {
    const { clientB } = getTestResources();

    if (pendingInsertB) {
      throw new Error("A competing insertion is already pending");
    }

    const insertion = tryInsertWorkflowRun(clientB, input);

    pendingInsertB = insertion.then(
      (value) => ({
        status: "fulfilled" as const,
        value,
      }),
      (reason: unknown) => ({
        status: "rejected" as const,
        reason,
      }),
    );
  }

  async function getCompetingInsertResult(): Promise<WorkflowRunRecord | null> {
    if (!pendingInsertB) {
      throw new Error("No competing insertion was started");
    }

    const result = await pendingInsertB;

    pendingInsertB = undefined;

    if (result.status === "rejected") {
      throw result.reason;
    }

    return result.value;
  }

  async function finishTransactionA(
    command: "COMMIT" | "ROLLBACK",
  ): Promise<void> {
    if (!clientA || !transactionAOpen) {
      throw new Error("Transaction A is not open");
    }

    const result = await clientA.query(command);

    if (result.command !== command) {
      throw new Error(
        `Transaction A expected ${command}, received ${result.command}`,
      );
    }

    transactionAOpen = false;
  }

  async function finishTransactionB(
    command: "COMMIT" | "ROLLBACK",
  ): Promise<void> {
    if (!clientB || !transactionBOpen) {
      throw new Error("Transaction B is not open");
    }

    const result = await clientB.query(command);

    if (result.command !== command) {
      throw new Error(
        `Transaction B expected ${command}, received ${result.command}`,
      );
    }

    transactionBOpen = false;
  }

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();

    pool = new Pool({
      connectionString: databaseUrl,
      max: 3,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      lock_timeout: 8000,
    });

    const result = await pool.query<{
      db: string;
    }>("SELECT current_database() AS db");

    if (result.rows[0]?.db !== "workflow_test") {
      throw new Error("Connected to an unexpected test database");
    }

    databaseVerified = true;
  }, 15000);

  beforeEach(async () => {
    clientA = undefined;
    clientB = undefined;
    observer = undefined;

    workflowId = undefined;

    transactionAOpen = false;
    transactionBOpen = false;

    pendingInsertB = undefined;

    if (!pool || !databaseVerified) {
      throw new Error("Test database pool is not ready");
    }

    clientA = await pool.connect();
    clientB = await pool.connect();
    observer = await pool.connect();

    const sessions = [clientA, clientB, observer];

    for (const session of sessions) {
      const result = await session.query<{
        db: string;
      }>("SELECT current_database() AS db");

      if (result.rows[0]?.db !== "workflow_test") {
        throw new Error("Connected to an unexpected test database");
      }
    }

    clientAPid = await getBackendPid(clientA);

    clientBPid = await getBackendPid(clientB);

    const observerPid = await getBackendPid(observer);

    expect(new Set([clientAPid, clientBPid, observerPid]).size).toBe(3);

    const workflow = await insertWorkflow(observer, {
      name: `concurrency-test-${randomUUID()}`,
      description: "Workflow run concurrency integration test",
    });

    workflowId = workflow.id;

    idempotencyKey = `test-key-${randomUUID()}`;

    try {
      await clientA.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionAOpen = true;
    } catch (error) {
      clientA.release(true);
      clientA = undefined;
      throw error;
    }

    try {
      await clientB.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      transactionBOpen = true;
    } catch (error) {
      clientB.release(true);
      clientB = undefined;
      throw error;
    }
  }, 25000);

  afterEach(async () => {
    const cleanupErrors: unknown[] = [];

    let discardA = false;
    let discardB = false;
    let discardObserver = false;

    if (clientA && transactionAOpen) {
      try {
        await finishTransactionA("ROLLBACK");
      } catch (error) {
        cleanupErrors.push(error);
        discardA = true;
      }
    }

    if (clientA && discardA) {
      clientA.release(true);
      clientA = undefined;
    }

    if (pendingInsertB) {
      const result = await pendingInsertB;

      pendingInsertB = undefined;

      if (result.status === "rejected") {
        cleanupErrors.push(result.reason);
      } else {
        cleanupErrors.push(
          new Error("Competing insertion result was never consumed"),
        );
      }
    }

    if (clientB && transactionBOpen) {
      try {
        await finishTransactionB("ROLLBACK");
      } catch (error) {
        cleanupErrors.push(error);
        discardB = true;
      }
    }

    if (clientB && discardB) {
      clientB.release(true);
      clientB = undefined;
    }

    if (databaseVerified && observer && workflowId) {
      try {
        await observer.query(
          `
          DELETE FROM public.workflow_runs
          WHERE workflow_id = $1
        `,
          [workflowId],
        );

        await observer.query(
          `
          DELETE FROM public.workflows
          WHERE id = $1
        `,
          [workflowId],
        );
      } catch (error) {
        cleanupErrors.push(error);
        discardObserver = true;
      }
    }

    const incompleteSetup = !workflowId;

    clientA?.release(incompleteSetup);

    clientB?.release(incompleteSetup);

    observer?.release(discardObserver || incompleteSetup);

    clientA = undefined;
    clientB = undefined;
    observer = undefined;

    workflowId = undefined;

    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        cleanupErrors,
        "Concurrency test cleanup failed",
      );
    }
  }, 30000);

  afterAll(async () => {
    await pool?.end();
  }, 15000);

  it("should provide independent sessions with a visible parent workflow", async () => {
    const { clientA, clientB, observer, workflowId } = getTestResources();

    for (const client of [clientA, clientB, observer]) {
      const result = await client.query<{
        id: string;
      }>(
        `
        SELECT id
        FROM public.workflows
        WHERE id = $1
      `,
        [workflowId],
      );

      expect(result.rows).toEqual([
        {
          id: workflowId,
        },
      ]);
    }
  }, 20000);

  it("should prevent duplicate insertion after another session commits", async () => {
    const { clientA, clientB, observer, workflowId, idempotencyKey } =
      getTestResources();

    const input = createRunInput(workflowId, idempotencyKey);

    const firstRun = await tryInsertWorkflowRun(clientA, input);

    if (!firstRun) {
      throw new Error("Expected session A to create an execution");
    }

    await finishTransactionA("COMMIT");

    const initialRuns = await getPersistedRuns(observer, workflowId);

    expect(initialRuns).toHaveLength(1);

    expect(initialRuns[0]?.id).toBe(firstRun.id);

    const duplicate = await tryInsertWorkflowRun(clientB, input);

    expect(duplicate).toBeNull();

    const existingRun = await findWorkflowRunByIdempotencyKey(
      clientB,
      workflowId,
      idempotencyKey,
    );

    expect(existingRun).toStrictEqual(firstRun);

    await finishTransactionB("COMMIT");

    const finalRuns = await getPersistedRuns(observer, workflowId);

    expect(finalRuns).toStrictEqual(initialRuns);
  }, 20000);

  it("should block a concurrent duplicate until the original transaction commits", async () => {
    const {
      clientA,
      clientB,
      observer,
      workflowId,
      idempotencyKey,
      clientAPid,
      clientBPid,
    } = getTestResources();

    const input = createRunInput(workflowId, idempotencyKey);

    const firstRun = await tryInsertWorkflowRun(clientA, input);

    if (!firstRun) {
      throw new Error("Expected session A to create an execution");
    }

    expect(await getPersistedRuns(observer, workflowId)).toHaveLength(0);

    startCompetingInsert(input);

    await waitUntilBlocked(observer, clientBPid, clientAPid);

    expect(await getPersistedRuns(observer, workflowId)).toHaveLength(0);

    await finishTransactionA("COMMIT");

    const duplicate = await getCompetingInsertResult();

    expect(duplicate).toBeNull();

    const existingRun = await findWorkflowRunByIdempotencyKey(
      clientB,
      workflowId,
      idempotencyKey,
    );

    expect(existingRun).toStrictEqual(firstRun);

    await finishTransactionB("COMMIT");

    const persistedRuns = await getPersistedRuns(observer, workflowId);

    expect(persistedRuns).toStrictEqual([
      {
        id: firstRun.id,
        workflowId,
        idempotencyKey,
        requestFingerprint: input.requestFingerprint,
        input: input.input,
        status: "PENDING",
      },
    ]);
  }, 20000);

  it("should allow the competing insertion when the original transaction rolls back", async () => {
    const {
      clientA,
      clientB,
      observer,
      workflowId,
      idempotencyKey,
      clientAPid,
      clientBPid,
    } = getTestResources();

    const input = createRunInput(workflowId, idempotencyKey);

    const firstRun = await tryInsertWorkflowRun(clientA, input);

    if (!firstRun) {
      throw new Error("Expected session A to create an execution");
    }

    expect(await getPersistedRuns(observer, workflowId)).toHaveLength(0);

    startCompetingInsert(input);

    await waitUntilBlocked(observer, clientBPid, clientAPid);

    await finishTransactionA("ROLLBACK");

    const secondRun = await getCompetingInsertResult();

    if (!secondRun) {
      throw new Error("Expected session B to create an execution");
    }

    expect(secondRun.id).not.toBe(firstRun.id);

    expect(secondRun).toMatchObject({
      workflowId,
      idempotencyKey,
      requestFingerprint: input.requestFingerprint,
      input: input.input,
      status: "PENDING",
      claimVersion: "0",
    });

    const existingRun = await findWorkflowRunByIdempotencyKey(
      clientB,
      workflowId,
      idempotencyKey,
    );

    expect(existingRun).toStrictEqual(secondRun);

    expect(await getPersistedRuns(observer, workflowId)).toHaveLength(0);

    await finishTransactionB("COMMIT");

    const persistedRuns = await getPersistedRuns(observer, workflowId);

    expect(persistedRuns).toStrictEqual([
      {
        id: secondRun.id,
        workflowId,
        idempotencyKey,
        requestFingerprint: input.requestFingerprint,
        input: input.input,
        status: "PENDING",
      },
    ]);
  }, 20000);

  it("should preserve the original execution when a competing request has different input", async () => {
    const {
      clientA,
      clientB,
      observer,
      workflowId,
      idempotencyKey,
      clientAPid,
      clientBPid,
    } = getTestResources();

    const originalInput = createRunInput(workflowId, idempotencyKey);

    const conflictingInput: NewWorkflowRun = {
      ...originalInput,
      input: {
        customerId: "456",
        amount: 9000,
      },
      requestFingerprint: "b".repeat(64),
    };

    expect(conflictingInput.idempotencyKey).toBe(originalInput.idempotencyKey);

    expect(conflictingInput.input).not.toEqual(originalInput.input);

    expect(conflictingInput.requestFingerprint).not.toBe(
      originalInput.requestFingerprint,
    );

    const firstRun = await tryInsertWorkflowRun(clientA, originalInput);

    if (!firstRun) {
      throw new Error("Expected session A to create an execution");
    }

    startCompetingInsert(conflictingInput);

    await waitUntilBlocked(observer, clientBPid, clientAPid);

    await finishTransactionA("COMMIT");

    const conflictingRun = await getCompetingInsertResult();

    expect(conflictingRun).toBeNull();

    const existingRun = await findWorkflowRunByIdempotencyKey(
      clientB,
      workflowId,
      idempotencyKey,
    );

    if (!existingRun) {
      throw new Error("Expected the original execution to exist");
    }

    expect(existingRun).toStrictEqual(firstRun);

    expect(existingRun.requestFingerprint).toBe(
      originalInput.requestFingerprint,
    );

    expect(existingRun.requestFingerprint).not.toBe(
      conflictingInput.requestFingerprint,
    );

    expect(existingRun.input).toStrictEqual(originalInput.input);

    expect(existingRun.input).not.toEqual(conflictingInput.input);

    await finishTransactionB("COMMIT");

    const persistedRuns = await getPersistedRuns(observer, workflowId);

    expect(persistedRuns).toStrictEqual([
      {
        id: firstRun.id,
        workflowId,
        idempotencyKey,
        requestFingerprint: originalInput.requestFingerprint,
        input: originalInput.input,
        status: "PENDING",
      },
    ]);
  }, 20000);
});
