import "dotenv/config";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { Pool, PoolClient } from "pg";

import { createDatabasePool } from "../../src/db/createPool.js";
import type { NewWorkflowRun } from "../../src/repositories/types.js";
import { insertWorkflow } from "../../src/repositories/workflowRepository.js";
import {
  findWorkflowRunByIdempotencyKey,
  tryInsertWorkflowRun,
} from "../../src/repositories/workflowRunRepository.js";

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

const key = "customer-import-1";

function submission(workflowId: string): NewWorkflowRun {
  return {
    workflowId,
    input: { customerId: "123", tags: ["new", "priority"] },
    idempotencyKey: key,

    requestFingerprint: "a".repeat(64),
  };
}

async function insertNewRun(client: PoolClient, input: NewWorkflowRun) {
  const run = await tryInsertWorkflowRun(client, input);
  if (run === null) throw new Error("Expected a new workflow run");
  return run;
}

async function countRuns(client: PoolClient, workflowId: string) {
  const result = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM public.workflow_runs
     WHERE workflow_id = $1`,
    [workflowId],
  );
  return result.rows[0]?.count;
}

describe("Workflow run repository", () => {
  let pool: Pool;
  let client: PoolClient;
  let workflowId: string;
  let transactionStarted = false;

  beforeAll(() => {
    pool = createDatabasePool(getTestDatabaseUrl(), 1);
  });

  beforeEach(async () => {
    client = await pool.connect();

    try {
      const result = await client.query<{ db: string }>(
        "SELECT current_database() AS db",
      );
      if (result.rows[0]?.db !== "workflow_test") {
        throw new Error("Connected to an unexpected test database");
      }

      await client.query("BEGIN");
      transactionStarted = true;
    } catch (error) {
      client.release(true);
      throw error;
    }

    const workflow = await insertWorkflow(client, {
      name: "Run repository test",
      description: null,
    });
    workflowId = workflow.id;
  }, 15_000);

  afterEach(async () => {
    if (!transactionStarted) return;
    transactionStarted = false;

    let discard = true;
    try {
      await client.query("ROLLBACK");
      discard = false;
    } finally {
      client.release(discard);
    }
  }, 15_000);

  afterAll(async () => {
    await pool?.end();
  }, 15_000);

  it("returns the inserted run with its database defaults and field aliases", async () => {
    const input = submission(workflowId);
    const run = await insertNewRun(client, input);

    expect(run).toStrictEqual({
      ...input,
      id: expect.stringMatching(/^[1-9]\d*$/),
      status: "PENDING",
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
      startedAt: null,
      finishedAt: null,
      claimedBy: null,
      leaseExpiresAt: null,
      claimVersion: "0",
    });
  });

  it("retrieves the full run by workflow ID and idempotency key", async () => {
    const original = await insertNewRun(client, submission(workflowId));

    const found = await findWorkflowRunByIdempotencyKey(
      client,
      workflowId,
      key,
    );

    expect(found).toStrictEqual(original);
  });

  it("returns null for a missing key even when this workflow has a run", async () => {
    await insertNewRun(client, submission(workflowId));

    const found = await findWorkflowRunByIdempotencyKey(
      client,
      workflowId,
      "another-key",
    );

    expect(found).toBeNull();
  });

  it("skips an identical retry and leaves the same transaction usable", async () => {
    const input = submission(workflowId);
    const original = await insertNewRun(client, input);

    const duplicate = await tryInsertWorkflowRun(client, input);
    expect(duplicate).toBeNull();

    const found = await findWorkflowRunByIdempotencyKey(
      client,
      workflowId,
      key,
    );
    expect(found).toStrictEqual(original);
    expect(await countRuns(client, workflowId)).toBe(1);
  });

  it("preserves the original input and fingerprint when the key is reused", async () => {
    const first = submission(workflowId);
    const original = await insertNewRun(client, first);
    const changed: NewWorkflowRun = {
      ...first,
      input: { customerId: "456" },
      requestFingerprint: "b".repeat(64),
    };

    expect(await tryInsertWorkflowRun(client, changed)).toBeNull();

    const found = await findWorkflowRunByIdempotencyKey(
      client,
      workflowId,
      key,
    );
    expect(found).toStrictEqual(original);
    expect(found?.input).toStrictEqual(first.input);
    expect(found?.requestFingerprint).toBe(first.requestFingerprint);
    expect(found?.requestFingerprint).not.toBe(changed.requestFingerprint);
    expect(await countRuns(client, workflowId)).toBe(1);
  });

  it("scopes the same key independently to each workflow", async () => {
    const other = await insertWorkflow(client, {
      name: "Another workflow",
      description: null,
    });
    const first = await insertNewRun(client, submission(workflowId));

    expect(
      await findWorkflowRunByIdempotencyKey(client, other.id, key),
    ).toBeNull();

    const second = await insertNewRun(client, submission(other.id));
    expect(second.id).not.toBe(first.id);
    expect(second.workflowId).toBe(other.id);
    expect(
      await findWorkflowRunByIdempotencyKey(client, workflowId, key),
    ).toStrictEqual(first);
    expect(
      await findWorkflowRunByIdempotencyKey(client, other.id, key),
    ).toStrictEqual(second);
  });

  it("creates independent runs for identical input with a null key", async () => {
    const input = { ...submission(workflowId), idempotencyKey: null };

    const first = await insertNewRun(client, input);
    const second = await insertNewRun(client, input);

    expect(first.idempotencyKey).toBeNull();
    expect(second.idempotencyKey).toBeNull();
    expect(second.id).not.toBe(first.id);
    expect(await countRuns(client, workflowId)).toBe(2);
  });

  it("propagates the fingerprint check violation instead of returning null", async () => {
    await expect(
      tryInsertWorkflowRun(client, {
        ...submission(workflowId),
        requestFingerprint: "invalid",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_request_fingerprint",
    });
  });
});
