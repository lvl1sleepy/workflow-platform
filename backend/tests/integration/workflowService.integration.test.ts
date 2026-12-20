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

import { Client, type Pool } from "pg";
import { randomUUID } from "node:crypto";

import { createDatabasePool } from "../../src/db/createPool.js";

import type { CreateWorkflowInput } from "../../src/domain/workflow.js";

import type {
  WorkflowRecord,
  WorkflowStepRecord,
} from "../../src/repositories/types.js";

import request from "supertest";

import { createApp } from "../../src/app.js";

import {
  createWorkflow,
  getWorkflowById,
} from "../../src/services/workflowService.js";

function getTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;

  if (!url) {
    throw new Error("TEST_DATABASE_URL is required");
  }

  const parsed = new URL(url);

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("Invalid PostgreSQL protocol");
  }

  if (parsed.pathname !== "/workflow_test") {
    throw new Error("Service integration tests must use workflow_test");
  }

  return url;
}

function createInput(name: string): CreateWorkflowInput {
  return {
    name,
    description: "Workflow service integration test",
    steps: [
      {
        name: "Fetch customer",
        stepType: "HTTP",
        config: {
          method: "GET",
          url: "https://example.com/customers/1",
        },
        maxAttempts: 3,
      },
      {
        name: "Update customer",
        stepType: "HTTP",
        config: {
          method: "PATCH",
          url: "https://example.com/customers/1",
        },
        maxAttempts: 5,
      },
      {
        name: "Send notification",
        stepType: "HTTP",
        config: {
          method: "POST",
          url: "https://example.com/notifications",
        },
        maxAttempts: 2,
      },
    ],
  };
}

describe("Workflow service integration", () => {
  let testPool: Pool | undefined;
  let observer: Client | undefined;

  let databaseVerified = false;
  let workflowName = "";

  function getTestResources() {
    if (!testPool || !observer || !databaseVerified) {
      throw new Error("Test database resources are not ready");
    }

    return {
      pool: testPool,
      observer,
    };
  }

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();

    testPool = createDatabasePool(databaseUrl, 2);

    observer = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      lock_timeout: 2000,
    });

    await observer.connect();

    const poolResult = await testPool.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    const observerResult = await observer.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    if (
      poolResult.rows[0]?.database_name !== "workflow_test" ||
      observerResult.rows[0]?.database_name !== "workflow_test"
    ) {
      throw new Error("Connected to an unexpected database");
    }

    databaseVerified = true;
  }, 15_000);

  beforeEach(() => {
    workflowName = `service-test-${randomUUID()}`;
  });

  afterEach(async () => {
    if (!databaseVerified || !observer || !workflowName) {
      return;
    }

    await observer.query(
      `
      DELETE FROM public.workflow_steps
      WHERE workflow_id IN (
        SELECT id
        FROM public.workflows
        WHERE name = $1
      )
      `,
      [workflowName],
    );

    await observer.query(
      `
      DELETE FROM public.workflows
      WHERE name = $1
      `,
      [workflowName],
    );
  }, 15_000);

  afterAll(async () => {
    await Promise.all([testPool?.end(), observer?.end()]);
  }, 15_000);

  it("should persist a workflow and all its steps atomically", async () => {
    const { pool, observer } = getTestResources();

    const input = createInput(workflowName);

    const created = await createWorkflow(pool, input);

    expect(created.id).toMatch(/^[1-9]\d*$/);

    expect(created).toMatchObject({
      name: input.name,
      description: input.description,
    });

    expect(created.createdAt).toBeInstanceOf(Date);

    expect(created.steps).toHaveLength(3);

    expect(created.steps).toMatchObject(
      input.steps.map((step, index) => ({
        ...step,
        workflowId: created.id,
        position: index + 1,
      })),
    );

    const persistedWorkflow = await observer.query<WorkflowRecord>(
      `
    SELECT
      id,
      name,
      description,
      created_at AS "createdAt"
    FROM public.workflows
    WHERE name = $1
    `,
      [workflowName],
    );

    expect(persistedWorkflow.rows).toEqual([
      {
        id: created.id,
        name: created.name,
        description: created.description,
        createdAt: created.createdAt,
      },
    ]);

    const persistedSteps = await observer.query<WorkflowStepRecord>(
      `
    SELECT
      id,
      workflow_id AS "workflowId",
      position,
      name,
      step_type AS "stepType",
      config,
      max_attempts AS "maxAttempts",
      created_at AS "createdAt"
    FROM public.workflow_steps
    WHERE workflow_id = $1
    ORDER BY position ASC
    `,
      [created.id],
    );

    expect(persistedSteps.rows).toHaveLength(3);

    expect(persistedSteps.rows).toEqual(created.steps);

    for (const step of persistedSteps.rows) {
      expect(step.id).toMatch(/^[1-9]\d*$/);
      expect(step.createdAt).toBeInstanceOf(Date);
    }
  }, 15_000);

  it("should roll back workflow creation when step insertion fails", async () => {
    const { pool, observer } = getTestResources();

    const validInput = createInput(workflowName);

    const invalidInput: CreateWorkflowInput = {
      ...validInput,
      steps: validInput.steps.map((step, index) =>
        index === 1
          ? {
              ...step,
              maxAttempts: 0,
            }
          : step,
      ),
    };

    await expect(createWorkflow(pool, invalidInput)).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_max_attempts",
    });

    const persistedWorkflow = await observer.query<{
      id: string;
    }>(
      `
    SELECT id
    FROM public.workflows
    WHERE name = $1
    `,
      [workflowName],
    );

    expect(persistedWorkflow.rows).toHaveLength(0);
  }, 15_000);

  it("should create a workflow and retrieve it through its Location header", async () => {
    const { pool } = getTestResources();

    const app = createApp({
      checkDatabase: async () => {
        await pool.query("SELECT 1");
      },
      createWorkflow: (input) => createWorkflow(pool, input),
      getWorkflowById: (workflowId) => getWorkflowById(pool, workflowId),
    });

    const input = createInput(workflowName);

    // 1. Create the workflow through HTTP.
    const createResponse = await request(app).post("/workflows").send(input);

    expect(createResponse.status).toBe(201);

    expect(createResponse.body.id).toMatch(/^[1-9]\d*$/);

    expect(createResponse.body).toMatchObject({
      name: input.name,
      description: input.description,
    });

    expect(createResponse.body.steps).toHaveLength(input.steps.length);

    // 2. Obtain the advertised resource location.
    const location: unknown = createResponse.headers.location;

    expect(location).toBe(`/workflows/${createResponse.body.id}`);

    if (typeof location !== "string") {
      throw new Error("Missing or invalid Location header");
    }

    // 3. Retrieve the resource through the advertised URL.
    const retrieveResponse = await request(app).get(location);

    expect(retrieveResponse.status).toBe(200);

    // 4. Verify the retrieved definition.
    expect(retrieveResponse.body).toEqual(createResponse.body);

    // 5. Verify execution order.
    expect(
      retrieveResponse.body.steps.map(
        (step: { position: number }) => step.position,
      ),
    ).toEqual([1, 2, 3]);
  }, 15_000);
});
