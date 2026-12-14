import "dotenv/config";

import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
} from "vitest";

import type { Pool, PoolClient } from "pg";

import { createDatabasePool } from "../../src/db/createPool.js";

import {
  insertWorkflow,
  findWorkflowById,
} from "../../src/repositories/workflowRepository.js";

import {
  insertWorkflowSteps,
  listWorkflowSteps,
} from "../../src/repositories/workflowStepRepository.js";

import type { NewWorkflowStep } from "../../src/repositories/types.js";

function getTestDatabaseUrl(): string {
  const databaseUrl = process.env.TEST_DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required");
  }

  const parsed = new URL(databaseUrl);

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("Invalid PostgreSQL protocol");
  }

  if (parsed.pathname !== "/workflow_test") {
    throw new Error("Repository integration tests must use workflow_test");
  }

  return databaseUrl;
}

function createNewStep(
  position: number,
  overrides: Partial<NewWorkflowStep> = {},
): NewWorkflowStep {
  return {
    position,
    name: `Step ${position}`,
    stepType: "HTTP",
    config: {
      method: "GET",
      url: `https://example.com/steps/${position}`,
    },
    maxAttempts: 3,
    ...overrides,
  };
}

describe("Workflow repositories integration", () => {
  let pool: Pool;
  let client: PoolClient;

  let transactionOpen = false;

  beforeAll(async () => {
    const databaseUrl = getTestDatabaseUrl();

    pool = createDatabasePool(databaseUrl, 1);

    const result = await pool.query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    if (result.rows[0]?.database_name !== "workflow_test") {
      throw new Error("Connected to an unexpected database");
    }

    // Verify that the required tables exist.
    await pool.query("SELECT id FROM public.workflows LIMIT 0");

    await pool.query("SELECT id FROM public.workflow_steps LIMIT 0");
  }, 15_000);

  beforeEach(async () => {
    client = await pool.connect();

    try {
      await client.query("BEGIN");

      transactionOpen = true;
    } catch (error) {
      client.release(true);

      throw error;
    }
  });

  afterEach(async () => {
    if (!transactionOpen) {
      return;
    }

    transactionOpen = false;

    let discardClient = true;

    try {
      await client.query("ROLLBACK");

      discardClient = false;
    } finally {
      if (discardClient) {
        client.release(true);
      } else {
        client.release();
      }
    }
  });

  afterAll(async () => {
    await pool?.end();
  }, 15_000);

  it("inserts and retrieves a workflow", async () => {
    const input = {
      name: "Customer's Order Processing",
      description: "Processes customer orders",
    };

    const workflow = await insertWorkflow(client, input);

    expect(typeof workflow.id).toBe("string");
    expect(workflow.id).toMatch(/^[1-9]\d*$/);

    expect(workflow.name).toBe(input.name);

    expect(workflow.description).toBe(input.description);

    expect(workflow.createdAt).toBeInstanceOf(Date);

    const retrieved = await findWorkflowById(client, workflow.id);

    expect(retrieved).toEqual(workflow);

    // Independently inspect the stored database record.
    const stored = await client.query(
      `
      SELECT name, description, created_at
      FROM public.workflows
      WHERE id = $1
    `,
      [workflow.id],
    );

    expect(stored.rows).toHaveLength(1);

    expect(stored.rows[0]).toEqual({
      name: input.name,
      description: input.description,
      created_at: workflow.createdAt,
    });
  });

  it("supports a null workflow description", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Workflow without description",
      description: null,
    });

    expect(workflow.description).toBeNull();

    const retrieved = await findWorkflowById(client, workflow.id);

    expect(retrieved).not.toBeNull();

    expect(retrieved?.description).toBeNull();

    expect(retrieved).toEqual(workflow);
  });

  it("returns null when the workflow does not exist", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Workflow to be deleted",
      description: null,
    });

    const deleted = await client.query(
      `
      DELETE FROM public.workflows
      WHERE id = $1
    `,
      [workflow.id],
    );

    expect(deleted.rowCount).toBe(1);

    const retrieved = await findWorkflowById(client, workflow.id);

    expect(retrieved).toBeNull();
  });

  it("batch inserts steps and returns them in position order", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Batch insertion workflow",
      description: null,
    });

    const steps = [
      createNewStep(3, {
        name: "Send confirmation",
      }),

      createNewStep(1, {
        name: "Validate order",
      }),

      createNewStep(2, {
        name: "Process payment",
        config: {
          method: "POST",
          url: "https://example.com/payments",
        },
        maxAttempts: 5,
      }),
    ];

    const original = structuredClone(steps);

    const inserted = await insertWorkflowSteps(client, workflow.id, steps);

    expect(inserted).toHaveLength(3);

    expect(inserted.map((step) => step.position)).toEqual([1, 2, 3]);

    const expectedSteps = [...steps].sort((a, b) => a.position - b.position);

    expect(
      inserted.map((step) => ({
        position: step.position,
        name: step.name,
        stepType: step.stepType,
        config: step.config,
        maxAttempts: step.maxAttempts,
      })),
    ).toEqual(expectedSteps);

    for (const step of inserted) {
      expect(typeof step.id).toBe("string");

      expect(step.id).toMatch(/^[1-9]\d*$/);

      expect(step.workflowId).toBe(workflow.id);

      expect(step.createdAt).toBeInstanceOf(Date);
    }

    expect(new Set(inserted.map((step) => step.id)).size).toBe(3);

    const retrieved = await listWorkflowSteps(client, workflow.id);

    expect(retrieved).toEqual(inserted);

    // The repository must not mutate its input.
    expect(steps).toEqual(original);
  });

  it("returns only steps belonging to the requested workflow", async () => {
    const workflowA = await insertWorkflow(client, {
      name: "Workflow A",
      description: null,
    });

    const workflowB = await insertWorkflow(client, {
      name: "Workflow B",
      description: null,
    });

    const stepsA = await insertWorkflowSteps(client, workflowA.id, [
      createNewStep(1, {
        name: "A Step 1",
      }),
      createNewStep(2, {
        name: "A Step 2",
      }),
    ]);

    const stepsB = await insertWorkflowSteps(client, workflowB.id, [
      createNewStep(1, {
        name: "B Step 1",
      }),
      createNewStep(2, {
        name: "B Step 2",
      }),
    ]);

    const retrievedA = await listWorkflowSteps(client, workflowA.id);

    expect(retrievedA).toHaveLength(2);

    expect(retrievedA.map((step) => step.position)).toEqual([1, 2]);

    expect(retrievedA.map((step) => step.name)).toEqual([
      "A Step 1",
      "A Step 2",
    ]);

    expect(retrievedA.every((step) => step.workflowId === workflowA.id)).toBe(
      true,
    );

    expect(retrievedA).toEqual(stepsA);

    const retrievedB = await listWorkflowSteps(client, workflowB.id);

    expect(retrievedB).toEqual(stepsB);
  });

  it("returns an empty array for a workflow without steps", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Workflow without steps",
      description: null,
    });

    const steps = await listWorkflowSteps(client, workflow.id);

    expect(steps).toEqual([]);
  });

  it("returns an empty array when inserting an empty batch", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Empty batch workflow",
      description: null,
    });

    const inserted = await insertWorkflowSteps(client, workflow.id, []);

    expect(inserted).toEqual([]);

    const retrieved = await listWorkflowSteps(client, workflow.id);

    expect(retrieved).toEqual([]);

    expect(await findWorkflowById(client, workflow.id)).toEqual(workflow);
  });

  it("rejects duplicate positions and recovers using a savepoint", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Duplicate positions workflow",
      description: null,
    });

    const steps = [
      createNewStep(1, {
        name: "First step",
      }),

      createNewStep(2, {
        name: "Second step",
      }),

      createNewStep(2, {
        name: "Duplicate position",
      }),
    ];

    await client.query("SAVEPOINT before_batch_insert");

    await expect(
      insertWorkflowSteps(client, workflow.id, steps),
    ).rejects.toMatchObject({
      code: "23505",
    });

    await client.query("ROLLBACK TO SAVEPOINT before_batch_insert");

    await client.query("RELEASE SAVEPOINT before_batch_insert");

    expect(await findWorkflowById(client, workflow.id)).toEqual(workflow);

    expect(await listWorkflowSteps(client, workflow.id)).toEqual([]);
  });

  it("rejects steps referencing a nonexistent workflow", async () => {
    const workflow = await insertWorkflow(client, {
      name: "Nonexistent parent workflow",
      description: null,
    });

    const deleted = await client.query(
      `
      DELETE FROM public.workflows
      WHERE id = $1
    `,
      [workflow.id],
    );

    expect(deleted.rowCount).toBe(1);

    expect(await findWorkflowById(client, workflow.id)).toBeNull();

    await expect(
      insertWorkflowSteps(client, workflow.id, [createNewStep(1)]),
    ).rejects.toMatchObject({
      code: "23503",
    });
  });
});
