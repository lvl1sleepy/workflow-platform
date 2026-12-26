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

import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";

import { createDatabasePool } from "../../src/db/createPool.js";

import { insertWorkflow } from "../../src/repositories/workflowRepository.js";

import { insertWorkflowSteps } from "../../src/repositories/workflowStepRepository.js";

import { tryInsertWorkflowRun } from "../../src/repositories/workflowRunRepository.js";

import { initializeStepRuns } from "../../src/repositories/stepRunRepository.js";

import type {
  NewWorkflowRun,
  NewWorkflowStep,
  WorkflowRunRecord,
} from "../../src/repositories/types.js";

function getTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;

  if (!url) {
    throw new Error("TEST_DATABASE_URL is required");
  }

  const parsed = new URL(url);

  if (
    !["postgresql:", "postgres:"].includes(parsed.protocol) ||
    parsed.pathname !== "/workflow_test"
  ) {
    throw new Error("Step run repository tests require workflow_test");
  }

  return url;
}

function createStepDefinitions(): NewWorkflowStep[] {
  return [3, 1, 2].map((position) => ({
    position,
    name: `Step ${position}`,
    stepType: "HTTP",
    config: {
      method: "POST",
      url: `https://example.com/steps/${position}`,
    },
    maxAttempts: 3,
  }));
}

function submission(workflowId: string): NewWorkflowRun {
  return {
    workflowId,
    idempotencyKey: `test-${randomUUID()}`,
    input: {
      customerId: "123",
      amount: 5000,
    },
    requestFingerprint: "a".repeat(64),
  };
}

async function insertNewRun(
  client: PoolClient,
  input: NewWorkflowRun,
): Promise<WorkflowRunRecord> {
  const run = await tryInsertWorkflowRun(client, input);

  if (!run) {
    throw new Error("Expected a new workflow run");
  }

  return run;
}

async function getPersistedStepRuns(client: PoolClient, workflowRunId: string) {
  const result = await client.query<{
    stepRunId: string;
    workflowId: string;
    workflowRunId: string;
    stepDefinitionId: string;
    position: number;
    status: string;
    attempts: number;
    output: unknown;
    lastError: unknown;
    claimVersion: string;
    claimedBy: string | null;
    leaseExpiresAt: Date | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    nextRetryAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }>(
    `
      SELECT
        sr.step_run_id AS "stepRunId",
        sr.workflow_id AS "workflowId",
        sr.workflow_run_id AS "workflowRunId",
        sr.step_definition_id AS "stepDefinitionId",
        ws.position,
        sr.status,
        sr.attempts,
        sr.output,
        sr.last_error AS "lastError",
        sr.claim_version AS "claimVersion",
        sr.claimed_by AS "claimedBy",
        sr.lease_expires_at AS "leaseExpiresAt",
        sr.started_at AS "startedAt",
        sr.finished_at AS "finishedAt",
        sr.next_retry_at AS "nextRetryAt",
        sr.created_at AS "createdAt",
        sr.updated_at AS "updatedAt"
      FROM public.step_runs AS sr
      JOIN public.workflow_steps AS ws
        ON ws.workflow_id = sr.workflow_id
        AND ws.id = sr.step_definition_id
      WHERE sr.workflow_run_id = $1
      ORDER BY ws.position ASC
    `,
    [workflowRunId],
  );

  return result.rows;
}

describe("Step run repository", () => {
  let pool: Pool | undefined;

  let client: PoolClient;

  let workflowId: string;

  let transactionStarted = false;

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();

    pool = createDatabasePool(databaseUrl, 1);
  });

  beforeEach(async () => {
    transactionStarted = false;

    if (!pool) {
      throw new Error("Test database pool is not initialized");
    }

    client = await pool.connect();

    try {
      const result = await client.query<{
        db: string;
      }>("SELECT current_database() AS db");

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
      name: `step-run-test-${randomUUID()}`,
      description: "Step run repository integration test",
    });

    workflowId = workflow.id;
  }, 15000);

  afterEach(async () => {
    if (!transactionStarted) {
      return;
    }

    transactionStarted = false;

    let discardClient = true;

    try {
      await client.query("ROLLBACK");

      discardClient = false;
    } finally {
      client.release(discardClient);
    }
  }, 15000);

  afterAll(async () => {
    await pool?.end();
  }, 15000);

  it("should initialize one step run per workflow step", async () => {
    const definitions = await insertWorkflowSteps(
      client,
      workflowId,
      createStepDefinitions(),
    );

    const run = await insertNewRun(client, submission(workflowId));

    const count = await initializeStepRuns(client, workflowId, run.id);

    expect(count).toBe(3);

    const stepRuns = await getPersistedStepRuns(client, run.id);

    expect(stepRuns).toHaveLength(3);

    expect(stepRuns).toStrictEqual(
      definitions.map((definition) => ({
        stepRunId: expect.stringMatching(/^[1-9]\d*$/),
        workflowId,
        workflowRunId: run.id,
        stepDefinitionId: definition.id,
        position: definition.position,
        status: "PENDING",
        attempts: 0,
        output: null,
        lastError: null,
        claimVersion: "0",
        claimedBy: null,
        leaseExpiresAt: null,
        startedAt: null,
        finishedAt: null,
        nextRetryAt: null,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      })),
    );

    const stepRunIds = stepRuns.map((step) => step.stepRunId);

    expect(new Set(stepRunIds).size).toBe(3);

    expect(stepRuns.map((step) => step.position)).toEqual([1, 2, 3]);
  });

  it("should return zero when the workflow contains no steps", async () => {
    const run = await insertNewRun(client, submission(workflowId));

    const count = await initializeStepRuns(client, workflowId, run.id);

    expect(count).toBe(0);

    const stepRuns = await getPersistedStepRuns(client, run.id);

    expect(stepRuns).toEqual([]);

    const result = await client.query<{
      id: string;
    }>(
      `
        SELECT id
        FROM public.workflow_runs
        WHERE id = $1
      `,
      [run.id],
    );

    expect(result.rows).toEqual([{ id: run.id }]);
  });

  it("should reject duplicate step initialization", async () => {
    await insertWorkflowSteps(client, workflowId, createStepDefinitions());

    const run = await insertNewRun(client, submission(workflowId));

    const count = await initializeStepRuns(client, workflowId, run.id);

    expect(count).toBe(3);

    await expect(
      initializeStepRuns(client, workflowId, run.id),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_step_runs_workflow_run_id_step_definition_id",
    });
  });

  it("should reject initialization using a different workflow's run", async () => {
    const workflowAId = workflowId;

    const workflowB = await insertWorkflow(client, {
      name: "Workflow B",
      description: null,
    });

    await insertWorkflowSteps(client, workflowB.id, createStepDefinitions());

    const runA = await insertNewRun(client, submission(workflowAId));

    expect(runA.workflowId).toBe(workflowAId);

    expect(workflowB.id).not.toBe(workflowAId);

    await expect(
      initializeStepRuns(client, workflowB.id, runA.id),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_step_runs_workflow_run",
    });
  });

  it("should initialize independent step runs for different executions", async () => {
    const definitions = await insertWorkflowSteps(
      client,
      workflowId,
      createStepDefinitions(),
    );

    const runA = await insertNewRun(client, submission(workflowId));

    const runB = await insertNewRun(client, submission(workflowId));

    expect(runA.id).not.toBe(runB.id);

    expect(runA.idempotencyKey).not.toBe(runB.idempotencyKey);

    const countA = await initializeStepRuns(client, workflowId, runA.id);

    const countB = await initializeStepRuns(client, workflowId, runB.id);

    expect(countA).toBe(3);
    expect(countB).toBe(3);

    const stepRunsA = await getPersistedStepRuns(client, runA.id);

    const stepRunsB = await getPersistedStepRuns(client, runB.id);

    expect(stepRunsA).toHaveLength(3);
    expect(stepRunsB).toHaveLength(3);

    const expectedDefinitionIds = definitions.map(
      (definition) => definition.id,
    );

    expect(stepRunsA.map((step) => step.stepDefinitionId)).toEqual(
      expectedDefinitionIds,
    );

    expect(stepRunsB.map((step) => step.stepDefinitionId)).toEqual(
      expectedDefinitionIds,
    );

    for (const step of stepRunsA) {
      expect(step.workflowId).toBe(workflowId);
      expect(step.workflowRunId).toBe(runA.id);
    }

    for (const step of stepRunsB) {
      expect(step.workflowId).toBe(workflowId);
      expect(step.workflowRunId).toBe(runB.id);
    }

    const allStepRunIds = [
      ...stepRunsA.map((step) => step.stepRunId),
      ...stepRunsB.map((step) => step.stepRunId),
    ];

    expect(new Set(allStepRunIds).size).toBe(6);
  });

  it("should return zero when the source workflow does not exist", async () => {
    await insertWorkflowSteps(client, workflowId, createStepDefinitions());

    const run = await insertNewRun(client, submission(workflowId));

    const nonexistentWorkflowId = "-1";

    const count = await initializeStepRuns(
      client,
      nonexistentWorkflowId,
      run.id,
    );

    expect(count).toBe(0);

    const stepRuns = await getPersistedStepRuns(client, run.id);

    expect(stepRuns).toEqual([]);

    const result = await client.query<{
      id: string;
    }>(
      `
        SELECT id
        FROM public.workflow_runs
        WHERE id = $1
      `,
      [run.id],
    );

    expect(result.rows).toEqual([{ id: run.id }]);
  });

  it("should preserve existing step runs after failed initialization and savepoint recovery", async () => {
    const definitions = await insertWorkflowSteps(
      client,
      workflowId,
      createStepDefinitions(),
    );

    const run = await insertNewRun(client, submission(workflowId));

    const secondDefinition = definitions.find(
      (definition) => definition.position === 2,
    );

    if (!secondDefinition) {
      throw new Error("Expected a step definition at position 2");
    }

    await client.query(
      `
        INSERT INTO public.step_runs (
          workflow_id,
          workflow_run_id,
          step_definition_id
        )
        VALUES ($1, $2, $3)
      `,
      [workflowId, run.id, secondDefinition.id],
    );

    const initialStepRuns = await getPersistedStepRuns(client, run.id);

    expect(initialStepRuns).toHaveLength(1);

    expect(initialStepRuns[0]).toMatchObject({
      workflowId,
      workflowRunId: run.id,
      stepDefinitionId: secondDefinition.id,
      position: 2,
      status: "PENDING",
      attempts: 0,
    });

    await client.query("SAVEPOINT before_initialization");

    await expect(
      initializeStepRuns(client, workflowId, run.id),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_step_runs_workflow_run_id_step_definition_id",
    });

    await client.query("ROLLBACK TO SAVEPOINT before_initialization");

    const finalStepRuns = await getPersistedStepRuns(client, run.id);

    expect(finalStepRuns).toHaveLength(1);

    expect(finalStepRuns).toStrictEqual(initialStepRuns);

    await client.query("RELEASE SAVEPOINT before_initialization");
  });
});
