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

import type { Queryable } from "../../src/db/queryable.js";

import { insertWorkflow } from "../../src/repositories/workflowRepository.js";

import { tryInsertWorkflowRun } from "../../src/repositories/workflowRunRepository.js";

import { insertExecutionEvent } from "../../src/repositories/executionEventRepository.js";

import type {
  NewWorkflowRun,
  WorkflowRunRecord,
  NewExecutionEvent,
} from "../../src/repositories/types.js";
import { initializeStepRuns } from "../../src/repositories/stepRunRepository.js";
import { insertWorkflowSteps } from "../../src/repositories/workflowStepRepository.js";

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
    throw new Error("Execution event repository tests require workflow_test");
  }

  return url;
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

function createEvent(workflowRunId: string): NewExecutionEvent {
  return {
    workflowRunId,
    stepRunId: null,
    eventType: "WORKFLOW_RUN_CREATED",
    metadata: {
      stepCount: 3,
    },
  };
}

async function getPersistedEvents(db: Queryable, workflowRunId: string) {
  const result = await db.query<{
    eventId: string;
    workflowRunId: string;
    stepRunId: string | null;
    eventType: string;
    metadata: unknown;
    eventTime: Date;
  }>(
    `
      SELECT
        event_id AS "eventId",
        workflow_run_id AS "workflowRunId",
        step_run_id AS "stepRunId",
        event_type AS "eventType",
        metadata,
        event_time AS "eventTime"
      FROM public.execution_events
      WHERE workflow_run_id = $1
      ORDER BY event_time ASC, event_id ASC
    `,
    [workflowRunId],
  );

  return result.rows;
}

async function createTestStepRun(
  client: PoolClient,
  workflowId: string,
  workflowRunId: string,
): Promise<string> {
  await insertWorkflowSteps(client, workflowId, [
    {
      position: 1,
      name: "Fetch customer",
      stepType: "HTTP",
      config: {
        method: "GET",
        url: "https://example.com/customers/1",
      },
      maxAttempts: 3,
    },
  ]);

  const count = await initializeStepRuns(client, workflowId, workflowRunId);

  if (count !== 1) {
    throw new Error("Expected exactly one step run");
  }

  const result = await client.query<{
    stepRunId: string;
  }>(
    `
      SELECT
        step_run_id AS "stepRunId"
      FROM public.step_runs
      WHERE workflow_run_id = $1
    `,
    [workflowRunId],
  );

  const stepRun = result.rows[0];

  if (!stepRun || result.rows.length !== 1) {
    throw new Error("Failed to retrieve step run fixture");
  }

  return stepRun.stepRunId;
}

function createStepStartedEvent(
  workflowRunId: string,
  stepRunId: string,
  attempt: number,
): NewExecutionEvent {
  return {
    workflowRunId,
    stepRunId,
    eventType: "STEP_RUN_STARTED",
    metadata: {
      attempt,
    },
  };
}

describe("Execution event repository", () => {
  let pool: Pool;
  let client: PoolClient;

  let workflowId: string;
  let workflowRunId: string;

  let transactionStarted = false;

  async function rollbackAndRelease(): Promise<void> {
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
  }

  beforeAll(() => {
    const databaseUrl = getTestDatabaseUrl();

    pool = createDatabasePool(databaseUrl, 2);
  });

  beforeEach(async () => {
    transactionStarted = false;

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
      name: `execution-event-test-${randomUUID()}`,
      description: "Execution event repository integration test",
    });

    workflowId = workflow.id;

    const run = await insertNewRun(client, submission(workflowId));

    workflowRunId = run.id;
  }, 15000);

  afterEach(async () => {
    await rollbackAndRelease();
  }, 15000);

  afterAll(async () => {
    await pool?.end();
  }, 15000);

  it("should insert and return a workflow creation event", async () => {
    const event = createEvent(workflowRunId);

    const inserted = await insertExecutionEvent(client, event);

    expect(inserted).toStrictEqual({
      eventId: expect.stringMatching(/^[1-9]\d*$/),
      workflowRunId,
      stepRunId: null,
      eventType: "WORKFLOW_RUN_CREATED",
      metadata: {
        stepCount: 3,
      },
      eventTime: expect.any(Date),
    });

    const persisted = await getPersistedEvents(client, workflowRunId);

    expect(persisted).toHaveLength(1);
    expect(persisted).toStrictEqual([inserted]);
  });

  it("should preserve nested JSON metadata", async () => {
    const event: NewExecutionEvent = {
      ...createEvent(workflowRunId),
      metadata: {
        stepCount: 3,
        source: "API",
        configuration: {
          priority: "HIGH",
          retryEnabled: true,
          tags: ["customer", "notification"],
          optionalValue: null,
        },
      },
    };

    const inserted = await insertExecutionEvent(client, event);

    expect(inserted.metadata).toStrictEqual(event.metadata);

    const persisted = await getPersistedEvents(client, workflowRunId);

    expect(persisted).toHaveLength(1);

    expect(persisted[0]?.metadata).toStrictEqual(event.metadata);
  });

  it("should allow an empty metadata object", async () => {
    const event: NewExecutionEvent = {
      ...createEvent(workflowRunId),
      metadata: {},
    };

    const inserted = await insertExecutionEvent(client, event);

    expect(inserted.metadata).toStrictEqual({});

    const persisted = await getPersistedEvents(client, workflowRunId);

    expect(persisted).toHaveLength(1);

    expect(persisted[0]?.metadata).toStrictEqual({});
  });

  it("should reject an event referencing a nonexistent workflow run", async () => {
    const event = createEvent("-1");

    await expect(insertExecutionEvent(client, event)).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_workflow_runs",
    });
  });

  it("should permit repeated step started events for the same step run", async () => {
    const stepRunId = await createTestStepRun(
      client,
      workflowId,
      workflowRunId,
    );

    const first = await insertExecutionEvent(
      client,
      createStepStartedEvent(workflowRunId, stepRunId, 1),
    );

    const second = await insertExecutionEvent(
      client,
      createStepStartedEvent(workflowRunId, stepRunId, 2),
    );

    expect(first.eventId).not.toBe(second.eventId);

    expect(first.eventType).toBe("STEP_RUN_STARTED");
    expect(second.eventType).toBe("STEP_RUN_STARTED");

    expect(first.workflowRunId).toBe(workflowRunId);
    expect(second.workflowRunId).toBe(workflowRunId);

    expect(first.stepRunId).toBe(stepRunId);
    expect(second.stepRunId).toBe(stepRunId);

    expect(first.metadata).toStrictEqual({
      attempt: 1,
    });

    expect(second.metadata).toStrictEqual({
      attempt: 2,
    });

    const persisted = await getPersistedEvents(client, workflowRunId);

    expect(persisted).toHaveLength(2);

    expect(persisted).toEqual(expect.arrayContaining([first, second]));
  });

  it("should retrieve events deterministically when timestamps are identical", async () => {
    const stepRunId = await createTestStepRun(
      client,
      workflowId,
      workflowRunId,
    );

    const first = await insertExecutionEvent(
      client,
      createStepStartedEvent(workflowRunId, stepRunId, 1),
    );

    const second = await insertExecutionEvent(
      client,
      createStepStartedEvent(workflowRunId, stepRunId, 2),
    );

    const third = await insertExecutionEvent(
      client,
      createStepStartedEvent(workflowRunId, stepRunId, 3),
    );

    expect(first.eventTime.getTime()).toBe(second.eventTime.getTime());

    expect(second.eventTime.getTime()).toBe(third.eventTime.getTime());

    const persisted = await getPersistedEvents(client, workflowRunId);

    expect(persisted).toHaveLength(3);

    expect(persisted.map((event) => event.eventId)).toEqual([
      first.eventId,
      second.eventId,
      third.eventId,
    ]);

    expect(persisted.map((event) => event.metadata)).toStrictEqual([
      { attempt: 1 },
      { attempt: 2 },
      { attempt: 3 },
    ]);
  });

  it("should not persist an execution event after rollback", async () => {
    const event = createEvent(workflowRunId);

    const inserted = await insertExecutionEvent(client, event);

    const insideTransaction = await getPersistedEvents(client, workflowRunId);

    expect(insideTransaction).toStrictEqual([inserted]);

    const beforeRollback = await getPersistedEvents(pool, workflowRunId);

    expect(beforeRollback).toEqual([]);

    await rollbackAndRelease();

    const afterRollback = await getPersistedEvents(pool, workflowRunId);

    expect(afterRollback).toEqual([]);
  });

  it("should reject duplicate creation events for the same workflow run", async () => {
    const originalEvent = createEvent(workflowRunId);

    const first = await insertExecutionEvent(client, originalEvent);

    expect(first.eventType).toBe("WORKFLOW_RUN_CREATED");

    expect(first.workflowRunId).toBe(workflowRunId);

    const conflictingEvent: NewExecutionEvent = {
      workflowRunId,
      stepRunId: null,
      eventType: "WORKFLOW_RUN_CREATED",
      metadata: {
        stepCount: 10,
      },
    };

    expect(conflictingEvent.metadata).not.toEqual(originalEvent.metadata);

    await expect(
      insertExecutionEvent(client, conflictingEvent),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_execution_events_workflow_created",
    });
  });

  it("should allow creation events for different workflow runs", async () => {
    const secondRun = await insertNewRun(client, submission(workflowId));

    expect(secondRun.id).not.toBe(workflowRunId);

    const firstEvent = await insertExecutionEvent(
      client,
      createEvent(workflowRunId),
    );

    const secondEvent = await insertExecutionEvent(
      client,
      createEvent(secondRun.id),
    );

    expect(firstEvent.eventId).not.toBe(secondEvent.eventId);

    expect(firstEvent.workflowRunId).toBe(workflowRunId);

    expect(secondEvent.workflowRunId).toBe(secondRun.id);

    const firstRunEvents = await getPersistedEvents(client, workflowRunId);

    const secondRunEvents = await getPersistedEvents(client, secondRun.id);

    expect(firstRunEvents).toStrictEqual([firstEvent]);

    expect(secondRunEvents).toStrictEqual([secondEvent]);
  });
});
