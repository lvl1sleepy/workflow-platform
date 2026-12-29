import "dotenv/config";

import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
} from "vitest";

import { Client } from "pg";
import { fileURLToPath } from "node:url";

import { loadMigrations } from "../../src/db/migrations/loadMigrations.js";

import { acquireMigrationLock } from "../../src/db/migrations/migrationLock.js";

import { runMigrations } from "../../src/db/migrations/migrationRunner.js";

import {
  createStepRun,
  createWorkflow,
  createWorkflowRun,
  createWorkflowStep,
  createExecutionEvent,
} from "../fixtures/databaseFixtures.js";

describe("Database constraints", () => {
  let client: Client | undefined;
  let transactionStarted = false;
  let sessionError: Error | undefined;

  async function createPendingStepRun() {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const run = await createWorkflowRun(client, workflow.id);

    const step = await createWorkflowStep(client, workflow.id);

    const stepRun = await createStepRun(client, workflow.id, run.id, step.id);

    return {
      workflow,
      run,
      step,
      stepRun,
    };
  }

  function getTestClient(): Client {
    if (!client) {
      throw new Error("Test database client is not initialized");
    }

    if (sessionError) {
      throw sessionError;
    }

    return client;
  }

  async function closeTestClient(): Promise<void> {
    const currentClient = client;

    client = undefined;
    transactionStarted = false;

    if (currentClient) {
      await currentClient.end();
    }
  }

  async function discardFailedClient(error: unknown): Promise<never> {
    try {
      await closeTestClient();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Database operation and connection cleanup failed",
      );
    }

    throw error;
  }

  beforeAll(async () => {
    const databaseUrl = process.env.TEST_DATABASE_URL;

    if (!databaseUrl) {
      throw new Error("TEST_DATABASE_URL is required");
    }

    const parsedUrl = new URL(databaseUrl);

    if (
      parsedUrl.protocol !== "postgresql:" &&
      parsedUrl.protocol !== "postgres:"
    ) {
      throw new Error("Invalid test database protocol");
    }

    if (parsedUrl.pathname !== "/workflow_test") {
      throw new Error("Database constraint tests must use workflow_test");
    }

    client = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
      lock_timeout: 5000,
    });

    client.on("error", (error) => {
      sessionError = error;
    });

    try {
      await client.connect();

      const result = await client.query<{
        database_name: string;
      }>("SELECT current_database() AS database_name");

      if (result.rows[0]?.database_name !== "workflow_test") {
        throw new Error("Connected to an unexpected test database");
      }

      await acquireMigrationLock(client);

      const migrationDirectory = fileURLToPath(
        new URL("../../migrations/", import.meta.url),
      );

      const migrations = await loadMigrations(migrationDirectory);

      await runMigrations(client, migrations);
    } catch (error) {
      await discardFailedClient(error);
    }
  }, 30000);

  beforeEach(async () => {
    const testClient = getTestClient();

    try {
      await testClient.query("BEGIN");
      transactionStarted = true;
    } catch (error) {
      await discardFailedClient(error);
    }
  });

  afterEach(async () => {
    if (!transactionStarted) {
      return;
    }

    try {
      await getTestClient().query("ROLLBACK");
      transactionStarted = false;
    } catch (error) {
      await discardFailedClient(error);
    }
  });

  afterAll(async () => {
    await closeTestClient();
  }, 15000);

  it("connects to the dedicated test database", async () => {
    const result = await getTestClient().query<{
      database_name: string;
    }>("SELECT current_database() AS database_name");

    expect(result.rows[0]?.database_name).toBe("workflow_test");
  });

  it("has all required domain migrations applied", async () => {
    const result = await getTestClient().query<{
      version: number;
    }>(`
      SELECT version
      FROM public.schema_migrations
      ORDER BY version ASC
    `);

    const versions = result.rows.map((row) => row.version);

    expect(versions).toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6]));
  });

  it("allows inserting a valid workflow", async () => {
    const result = await getTestClient().query<{
      id: string;
      name: string;
      description: string | null;
    }>(
      `
        INSERT INTO public.workflows (name)
        VALUES ($1)
        RETURNING id, name, description
      `,
      ["Constraint Test Workflow"],
    );

    expect(result.rowCount).toBe(1);

    const workflow = result.rows[0];

    expect(workflow?.id).toMatch(/^[1-9]\d*$/);

    expect(workflow).toMatchObject({
      name: "Constraint Test Workflow",
      description: null,
    });
  });

  it("rejects an empty workflow name", async () => {
    await expect(
      getTestClient().query(
        `
          INSERT INTO public.workflows (name)
          VALUES ($1)
        `,
        [""],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflows_name",
    });
  });

  it("rejects a whitespace-only workflow name", async () => {
    await expect(createWorkflow(getTestClient(), "   ")).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflows_name",
    });
  });

  it("allows inserting a valid workflow step", async () => {
    const workflow = await createWorkflow(getTestClient());

    const result = await createWorkflowStep(getTestClient(), workflow.id);

    expect(result.id).toMatch(/^[1-9]\d*$/);

    expect(result).toMatchObject({
      workflowId: workflow.id,
      maxAttempts: 3,
      name: "Test Step",
      position: 1,
      stepType: "HTTP",
    });

    expect(result.config).toEqual({});
  });

  it("reject a non-positive step position", async () => {
    const workflow = await createWorkflow(getTestClient(), "Test Name");

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, {
        position: 0,
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_position",
    });
  });

  it("reject non-positive maximum attempts", async () => {
    const workflow = await createWorkflow(getTestClient(), "Test Name");

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, {
        maxAttempts: 0,
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_max_attempts",
    });
  });

  it("reject non-object configuration", async () => {
    const workflow = await createWorkflow(getTestClient(), "Test Name");

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, {
        config: ["invalid", "configuration"],
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_config_type",
    });
  });

  it("reject a blank step name", async () => {
    const workflow = await createWorkflow(getTestClient(), "Test Name");

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, {
        name: "",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_name",
    });
  });

  it("reject a blank step type", async () => {
    const workflow = await createWorkflow(getTestClient(), "Test Name");

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, {
        stepType: "   ",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_steps_step_type",
    });
  });

  it("rejects duplicate positions within a workflow", async () => {
    const workflow = await createWorkflow(getTestClient());

    await createWorkflowStep(getTestClient(), workflow.id, { position: 1 });

    await expect(
      createWorkflowStep(getTestClient(), workflow.id, { position: 1 }),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_workflow_steps_position",
    });
  });

  it("allows identical positions across different workflows", async () => {
    const workflowA = await createWorkflow(getTestClient(), "Test Name A");

    const workflowB = await createWorkflow(getTestClient(), "Test Name B");

    const stepA = await createWorkflowStep(getTestClient(), workflowA.id, {
      position: 1,
    });

    const stepB = await createWorkflowStep(getTestClient(), workflowB.id, {
      position: 1,
    });

    expect(stepA.workflowId).toBe(workflowA.id);
    expect(stepB.workflowId).toBe(workflowB.id);

    expect(stepA.position).toBe(1);
    expect(stepB.position).toBe(1);

    expect(stepA.id).not.toBe(stepB.id);
  });

  it("reject a nonexistent workflow reference", async () => {
    await expect(
      createWorkflowStep(getTestClient(), "-1"),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_workflow_steps_workflow",
    });
  });

  it("rejects deletion of a referenced workflow", async () => {
    const workflow = await createWorkflow(getTestClient(), "test name");

    await createWorkflowStep(getTestClient(), workflow.id);

    await expect(
      getTestClient().query(
        `
        DELETE FROM public.workflows
        WHERE id = $1;
      `,
        [workflow.id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_workflow_steps_workflow",
    });
  });

  it("allows a valid workflow run with database defaults", async () => {
    const workflow = await createWorkflow(getTestClient());

    const run = await createWorkflowRun(getTestClient(), workflow.id);

    expect(run.id).toMatch(/^[1-9]\d*$/);

    expect(run).toMatchObject({
      workflowId: workflow.id,
      status: "PENDING",
      idempotencyKey: null,
      requestFingerprint: "a".repeat(64),
      startedAt: null,
      finishedAt: null,
      claimedBy: null,
      leaseExpiresAt: null,
      claimVersion: "0",
    });

    expect(run.input).toEqual({});

    expect(run.createdAt).toBeInstanceOf(Date);
    expect(run.updatedAt).toBeInstanceOf(Date);
  });

  it("rejects duplicate idempotency keys within a workflow", async () => {
    const workflow = await createWorkflow(getTestClient());

    await createWorkflowRun(getTestClient(), workflow.id, {
      idempotencyKey: "request-123",
    });

    await expect(
      createWorkflowRun(getTestClient(), workflow.id, {
        idempotencyKey: "request-123",
      }),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_workflow_runs_workflow_id_idempotency_key",
    });
  });

  it("allows identical idempotency keys across different workflows", async () => {
    const workflowA = await createWorkflow(getTestClient(), "Workflow A");

    const workflowB = await createWorkflow(getTestClient(), "Workflow B");

    const runA = await createWorkflowRun(getTestClient(), workflowA.id, {
      idempotencyKey: "request-123",
    });

    const runB = await createWorkflowRun(getTestClient(), workflowB.id, {
      idempotencyKey: "request-123",
    });

    expect(runA.workflowId).toBe(workflowA.id);
    expect(runB.workflowId).toBe(workflowB.id);

    expect(runA.idempotencyKey).toBe("request-123");
    expect(runB.idempotencyKey).toBe("request-123");

    expect(runA.id).not.toBe(runB.id);
  });

  it("allows multiple runs without idempotency keys", async () => {
    const workflow = await createWorkflow(getTestClient());

    const runA = await createWorkflowRun(getTestClient(), workflow.id);

    const runB = await createWorkflowRun(getTestClient(), workflow.id);

    expect(runA.workflowId).toBe(workflow.id);
    expect(runB.workflowId).toBe(workflow.id);

    expect(runA.idempotencyKey).toBeNull();
    expect(runB.idempotencyKey).toBeNull();

    expect(runA.id).not.toBe(runB.id);
  });

  it("rejects blank idempotency keys", async () => {
    const workflow = await createWorkflow(getTestClient());

    await expect(
      createWorkflowRun(getTestClient(), workflow.id, {
        idempotencyKey: "   ",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_idempotency_key",
    });
  });

  it("rejects invalid request fingerprints", async () => {
    const workflow = await createWorkflow(getTestClient());

    await expect(
      createWorkflowRun(getTestClient(), workflow.id, {
        requestFingerprint: "invalid-fingerprint",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_request_fingerprint",
    });
  });

  it("rejects non-object workflow input", async () => {
    const workflow = await createWorkflow(getTestClient());

    await expect(
      createWorkflowRun(getTestClient(), workflow.id, {
        input: ["invalid", "input"],
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_input_type",
    });
  });

  it("rejects a nonexistent workflow reference in a run", async () => {
    await expect(
      createWorkflowRun(getTestClient(), "-1"),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_workflow_runs_workflows",
    });
  });

  it("rejects deletion of a workflow with associated runs", async () => {
    const workflow = await createWorkflow(getTestClient());

    await createWorkflowRun(getTestClient(), workflow.id);

    await expect(
      getTestClient().query(
        `
        DELETE FROM public.workflows
        WHERE id = $1
      `,
        [workflow.id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_workflow_runs_workflows",
    });
  });

  it("allows a workflow run to enter a valid running state", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const run = await createWorkflowRun(client, workflow.id);

    const result = await client.query(
      `
      UPDATE public.workflow_runs
      SET
        status = 'RUNNING',
        started_at = NOW(),
        claimed_by = $2,
        lease_expires_at = NOW() + INTERVAL '30 seconds',
        claim_version = claim_version + 1
      WHERE id = $1
      RETURNING
        status,
        started_at AS "startedAt",
        claimed_by AS "claimedBy",
        lease_expires_at AS "leaseExpiresAt",
        claim_version AS "claimVersion",
        finished_at AS "finishedAt"
    `,
      [run.id, "worker-A"],
    );

    expect(result.rowCount).toBe(1);

    const updatedRun = result.rows[0];

    expect(updatedRun).toMatchObject({
      status: "RUNNING",
      claimedBy: "worker-A",
      claimVersion: "1",
      finishedAt: null,
    });

    expect(updatedRun.startedAt).toBeInstanceOf(Date);

    expect(updatedRun.leaseExpiresAt).toBeInstanceOf(Date);

    expect(updatedRun.leaseExpiresAt.getTime()).toBeGreaterThan(
      updatedRun.startedAt.getTime(),
    );
  });

  it("allows a workflow run with an expired lease", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    const result = await client.query(
      `
      UPDATE public.workflow_runs
      SET
        status = 'RUNNING',
        created_at = NOW() - INTERVAL '60 seconds',
        started_at = NOW() - INTERVAL '60 seconds',
        claimed_by = $2,
        lease_expires_at = NOW() - INTERVAL '30 seconds',
        claim_version = claim_version + 1
      WHERE id = $1
      RETURNING
        status,
        started_at AS "startedAt",
        claimed_by AS "claimedBy",
        lease_expires_at AS "leaseExpiresAt",
        claim_version AS "claimVersion",
        finished_at AS "finishedAt",
        NOW() AS "databaseTime"
    `,
      [run.id, "worker-A"],
    );

    expect(result.rowCount).toBe(1);

    const updatedRun = result.rows[0];

    expect(updatedRun).toMatchObject({
      status: "RUNNING",
      claimedBy: "worker-A",
      claimVersion: "1",
      finishedAt: null,
      startedAt: expect.any(Date),
      leaseExpiresAt: expect.any(Date),
      databaseTime: expect.any(Date),
    });

    expect(updatedRun.leaseExpiresAt.getTime()).toBeGreaterThan(
      updatedRun.startedAt.getTime(),
    );

    expect(updatedRun.leaseExpiresAt.getTime()).toBeLessThan(
      updatedRun.databaseTime.getTime(),
    );
  });

  it("allows a workflow run to have a valid retry_wait state", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    const result = await client.query(
      `
      UPDATE public.workflow_runs
      SET
        status = 'RETRY_WAIT',
        started_at = NOW(),
        claimed_by = NULL,
        lease_expires_at = NULL,
        finished_at = NULL,
        claim_version = 1
      WHERE id = $1
      RETURNING
        status,
        started_at AS "startedAt",
        claimed_by AS "claimedBy",
        lease_expires_at AS "leaseExpiresAt",
        claim_version AS "claimVersion",
        finished_at AS "finishedAt"
    `,
      [run.id],
    );

    expect(result.rowCount).toBe(1);

    expect(result.rows[0]).toMatchObject({
      status: "RETRY_WAIT",
      claimedBy: null,
      claimVersion: "1",
      finishedAt: null,
      leaseExpiresAt: null,
      startedAt: expect.any(Date),
    });
  });

  it.each(["SUCCEEDED", "FAILED"])(
    "allows a workflow run to have a valid %s state",
    async (status) => {
      const client = getTestClient();

      const workflow = await createWorkflow(client);
      const run = await createWorkflowRun(client, workflow.id);

      const result = await client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = $2,
          started_at = NOW(),
          claimed_by = NULL,
          lease_expires_at = NULL,
          finished_at = NOW(),
          claim_version = 1
        WHERE id = $1
        RETURNING
          status,
          started_at AS "startedAt",
          claimed_by AS "claimedBy",
          lease_expires_at AS "leaseExpiresAt",
          claim_version AS "claimVersion",
          finished_at AS "finishedAt"
      `,
        [run.id, status],
      );

      expect(result.rowCount).toBe(1);

      const updatedRun = result.rows[0];

      expect(updatedRun).toMatchObject({
        status,
        claimedBy: null,
        claimVersion: "1",
        leaseExpiresAt: null,
        startedAt: expect.any(Date),
        finishedAt: expect.any(Date),
      });

      expect(updatedRun.finishedAt.getTime()).toBeGreaterThanOrEqual(
        updatedRun.startedAt.getTime(),
      );
    },
  );

  it("rejects an unsupported workflow run status", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'INVALID',
          started_at = NOW()
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_status",
    });
  });

  it("rejects a negative workflow run claim version", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET claim_version = -1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_claim_version",
    });
  });

  it("rejects a claimed workflow run without a lease", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'RUNNING',
          started_at = NOW(),
          claimed_by = 'worker-A',
          lease_expires_at = NULL,
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_claimed_by_lease_expires",
    });
  });

  it("rejects a workflow run with a lease but no worker", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          claimed_by = NULL,
          lease_expires_at = NOW() + INTERVAL '30 seconds'
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_claimed_by_lease_expires",
    });
  });

  it("rejects a blank workflow run worker identity", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'RUNNING',
          started_at = NOW(),
          claimed_by = '   ',
          lease_expires_at = NOW() + INTERVAL '30 seconds',
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_claimed_by",
    });
  });

  it("rejects a running workflow run without ownership", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'RUNNING',
          started_at = NOW(),
          claimed_by = NULL,
          lease_expires_at = NULL
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_status_ownership",
    });
  });

  it("rejects a pending workflow run with ownership", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          claimed_by = 'worker-A',
          lease_expires_at = NOW() + INTERVAL '30 seconds',
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_status_ownership",
    });
  });

  it("rejects a pending workflow run with a start timestamp", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET started_at = NOW()
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_started_at",
    });
  });

  it("rejects a running workflow run without a start timestamp", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'RUNNING',
          claimed_by = 'worker-A',
          lease_expires_at = NOW() + INTERVAL '30 seconds',
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_started_at",
    });
  });

  it("rejects a succeeded workflow run without a finish timestamp", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'SUCCEEDED',
          started_at = NOW(),
          finished_at = NULL,
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_finished_at",
    });
  });

  it("rejects a running workflow run with a finish timestamp", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'RUNNING',
          started_at = NOW(),
          finished_at = NOW(),
          claimed_by = 'worker-A',
          lease_expires_at = NOW() + INTERVAL '30 seconds',
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_finished_at",
    });
  });

  it("rejects a workflow run that finishes before it starts", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      client.query(
        `
        UPDATE public.workflow_runs
        SET
          status = 'SUCCEEDED',
          started_at = NOW(),
          finished_at = NOW() - INTERVAL '1 second',
          claim_version = 1
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_workflow_runs_timestamp_order",
    });
  });

  it("allows a valid step run with database defaults", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client, "Workflow A");

    const run = await createWorkflowRun(client, workflow.id);

    const step = await createWorkflowStep(client, workflow.id);

    const result = await createStepRun(client, workflow.id, run.id, step.id);

    expect(result.stepRunId).toMatch(/^[1-9]\d*$/);

    expect(result).toMatchObject({
      workflowId: workflow.id,
      workflowRunId: run.id,
      stepDefinitionId: step.id,
      status: "PENDING",
      attempts: 0,
      output: null,
      lastError: null,
      nextRetryAt: null,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
      startedAt: null,
      finishedAt: null,
      claimedBy: null,
      leaseExpiresAt: null,
      claimVersion: "0",
    });
  });

  it("rejects a step run referencing a different workflow's run", async () => {
    const client = getTestClient();

    const workflowA = await createWorkflow(client, "Workflow A");
    const workflowB = await createWorkflow(client, "Workflow B");

    const stepA = await createWorkflowStep(client, workflowA.id);

    const runB = await createWorkflowRun(client, workflowB.id);

    await expect(
      createStepRun(client, workflowA.id, runB.id, stepA.id),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_step_runs_workflow_run",
    });
  });

  it("rejects a step definition belonging to a different workflow", async () => {
    const client = getTestClient();

    const workflowA = await createWorkflow(client, "Workflow A");
    const workflowB = await createWorkflow(client, "Workflow B");

    const runA = await createWorkflowRun(client, workflowA.id);

    const stepB = await createWorkflowStep(client, workflowB.id);

    await expect(
      createStepRun(client, workflowA.id, runA.id, stepB.id),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_step_runs_step_definition",
    });
  });

  it("rejects duplicate step runs within an execution", async () => {
    const client = getTestClient();

    const workflowA = await createWorkflow(client, "Workflow A");

    const stepA = await createWorkflowStep(client, workflowA.id);

    const runA = await createWorkflowRun(client, workflowA.id);

    await createStepRun(client, workflowA.id, runA.id, stepA.id);

    await expect(
      createStepRun(client, workflowA.id, runA.id, stepA.id),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "uq_step_runs_workflow_run_id_step_definition_id",
    });
  });

  it("allows the same step definition across different executions", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client, "Workflow A");

    const step = await createWorkflowStep(client, workflow.id);

    const runA = await createWorkflowRun(client, workflow.id);
    const runB = await createWorkflowRun(client, workflow.id);

    const stepRunA = await createStepRun(client, workflow.id, runA.id, step.id);

    const stepRunB = await createStepRun(client, workflow.id, runB.id, step.id);

    expect(stepRunA).toMatchObject({
      workflowId: workflow.id,
      workflowRunId: runA.id,
      stepDefinitionId: step.id,
    });

    expect(stepRunB).toMatchObject({
      workflowId: workflow.id,
      workflowRunId: runB.id,
      stepDefinitionId: step.id,
    });

    expect(stepRunA.stepRunId).not.toBe(stepRunB.stepRunId);
  });

  it("allows different step definitions within the same execution", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const run = await createWorkflowRun(client, workflow.id);

    const stepA = await createWorkflowStep(client, workflow.id, {
      position: 1,
      name: "Step A",
    });

    const stepB = await createWorkflowStep(client, workflow.id, {
      position: 2,
      name: "Step B",
    });

    const stepRunA = await createStepRun(client, workflow.id, run.id, stepA.id);

    const stepRunB = await createStepRun(client, workflow.id, run.id, stepB.id);

    expect(stepRunA).toMatchObject({
      workflowId: workflow.id,
      workflowRunId: run.id,
      stepDefinitionId: stepA.id,
    });

    expect(stepRunB).toMatchObject({
      workflowId: workflow.id,
      workflowRunId: run.id,
      stepDefinitionId: stepB.id,
    });

    expect(stepRunA.stepRunId).not.toBe(stepRunB.stepRunId);
  });

  it("rejects deletion of a referenced workflow run", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const run = await createWorkflowRun(client, workflow.id);

    const step = await createWorkflowStep(client, workflow.id);

    await createStepRun(client, workflow.id, run.id, step.id);

    await expect(
      client.query(
        `
        DELETE FROM public.workflow_runs
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_step_runs_workflow_run",
    });
  });

  it("rejects deletion of a referenced step definition", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const run = await createWorkflowRun(client, workflow.id);

    const step = await createWorkflowStep(client, workflow.id);

    await createStepRun(client, workflow.id, run.id, step.id);

    await expect(
      client.query(
        `
        DELETE FROM public.workflow_steps
        WHERE id = $1
      `,
        [step.id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_step_runs_step_definition",
    });
  });

  it("allows a running step with one attempt", async () => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    const result = await client.query(
      `
      UPDATE public.step_runs
      SET
        status = 'RUNNING',
        attempts = 1,
        started_at = NOW(),
        claimed_by = 'worker-A',
        lease_expires_at = NOW() + INTERVAL '30 seconds',
        claim_version = 1
      WHERE step_run_id = $1
      RETURNING status, attempts
    `,
      [stepRun.stepRunId],
    );

    expect(result.rowCount).toBe(1);

    expect(result.rows[0]).toMatchObject({
      status: "RUNNING",
      attempts: 1,
    });
  });

  it.each(["30 seconds", "-30 seconds"])(
    "allows a retry_wait step with retry offset %s",
    async (offset) => {
      const client = getTestClient();

      const { stepRun } = await createPendingStepRun();

      const result = await client.query(
        `
        UPDATE public.step_runs
        SET
          status = 'RETRY_WAIT',
          attempts = 1,
          started_at = NOW(),
          next_retry_at = NOW() + $2::interval,
          last_error = $3::jsonb,
          claim_version = 1
        WHERE step_run_id = $1
        RETURNING
          status,
          attempts,
          next_retry_at AS "nextRetryAt",
          last_error AS "lastError",
          NOW() AS "databaseTime"
      `,
        [
          stepRun.stepRunId,
          offset,
          JSON.stringify({
            code: "TIMEOUT",
            message: "Request timed out",
          }),
        ],
      );

      expect(result.rowCount).toBe(1);

      const updatedRun = result.rows[0];

      expect(updatedRun).toMatchObject({
        status: "RETRY_WAIT",
        attempts: 1,
        nextRetryAt: expect.any(Date),
        lastError: {
          code: "TIMEOUT",
          message: "Request timed out",
        },
      });

      if (offset === "30 seconds") {
        expect(updatedRun.nextRetryAt.getTime()).toBeGreaterThan(
          updatedRun.databaseTime.getTime(),
        );
      } else {
        expect(updatedRun.nextRetryAt.getTime()).toBeLessThan(
          updatedRun.databaseTime.getTime(),
        );
      }
    },
  );

  it("allows a successful step with JSON object output", async () => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    const output = {
      paymentId: "payment-123",
      amount: 500,
    };

    const result = await client.query(
      `
      UPDATE public.step_runs
      SET
        status = 'SUCCEEDED',
        attempts = 1,
        started_at = NOW(),
        finished_at = NOW(),
        output = $2::jsonb,
        claim_version = 1
      WHERE step_run_id = $1
      RETURNING status, attempts, output
    `,
      [stepRun.stepRunId, JSON.stringify(output)],
    );

    expect(result.rowCount).toBe(1);

    expect(result.rows[0]).toMatchObject({
      status: "SUCCEEDED",
      attempts: 1,
    });

    expect(result.rows[0].output).toEqual(output);
  });

  it("allows JSON null as successful step output", async () => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    const result = await client.query(
      `
      UPDATE public.step_runs
      SET
        status = 'SUCCEEDED',
        attempts = 1,
        started_at = NOW(),
        finished_at = NOW(),
        output = 'null'::jsonb,
        claim_version = 1
      WHERE step_run_id = $1
      RETURNING
        status,
        output,
        output IS NULL AS "outputIsSqlNull",
        jsonb_typeof(output) AS "outputType"
    `,
      [stepRun.stepRunId],
    );

    expect(result.rowCount).toBe(1);

    expect(result.rows[0]).toMatchObject({
      status: "SUCCEEDED",
      output: null,
      outputIsSqlNull: false,
      outputType: "null",
    });
  });

  it("allows a failed step with error information", async () => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    const lastError = {
      code: "MAX_ATTEMPTS_EXCEEDED",
      message: "Step execution failed after three attempts",
    };

    const result = await client.query(
      `
      UPDATE public.step_runs
      SET
        status = 'FAILED',
        attempts = 3,
        started_at = NOW(),
        finished_at = NOW(),
        last_error = $2::jsonb,
        claim_version = 3
      WHERE step_run_id = $1
      RETURNING
        status,
        attempts,
        output,
        last_error AS "lastError",
        next_retry_at AS "nextRetryAt"
    `,
      [stepRun.stepRunId, JSON.stringify(lastError)],
    );

    expect(result.rowCount).toBe(1);

    expect(result.rows[0]).toMatchObject({
      status: "FAILED",
      attempts: 3,
      output: null,
      nextRetryAt: null,
    });

    expect(result.rows[0].lastError).toEqual(lastError);
  });

  it.each([
    {
      name: "negative attempt count",
      setClause: `
      status = 'RUNNING',
      attempts = -1,
      started_at = NOW(),
      claimed_by = 'worker-A',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_attempts",
    },

    {
      name: "pending step with non-zero attempts",
      setClause: `
      attempts = 1
    `,
      constraint: "chk_step_runs_status_attempts",
    },

    {
      name: "running step with zero attempts",
      setClause: `
      status = 'RUNNING',
      attempts = 0,
      started_at = NOW(),
      claimed_by = 'worker-A',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_status_attempts",
    },

    {
      name: "retry_wait step without a retry timestamp",
      setClause: `
      status = 'RETRY_WAIT',
      attempts = 1,
      started_at = NOW(),
      last_error = '{"code": "TIMEOUT"}'::jsonb,
      next_retry_at = NULL,
      claim_version = 1
    `,
      constraint: "chk_step_runs_next_retry_at",
    },

    {
      name: "pending step with a retry timestamp",
      setClause: `
      next_retry_at = NOW() + INTERVAL '30 seconds'
    `,
      constraint: "chk_step_runs_next_retry_at",
    },

    {
      name: "successful step without output",
      setClause: `
      status = 'SUCCEEDED',
      attempts = 1,
      started_at = NOW(),
      finished_at = NOW(),
      output = NULL,
      claim_version = 1
    `,
      constraint: "chk_step_runs_output",
    },

    {
      name: "pending step with output",
      setClause: `
      output = '{"result": "success"}'::jsonb
    `,
      constraint: "chk_step_runs_output",
    },

    {
      name: "non-object error information",
      setClause: `
      status = 'FAILED',
      attempts = 1,
      started_at = NOW(),
      finished_at = NOW(),
      last_error = '["TIMEOUT"]'::jsonb,
      claim_version = 1
    `,
      constraint: "chk_step_runs_last_error_type",
    },

    {
      name: "pending step with an error",
      setClause: `
      last_error = '{"code": "TIMEOUT"}'::jsonb
    `,
      constraint: "chk_step_runs_pending_error",
    },

    {
      name: "retry_wait step without error information",
      setClause: `
      status = 'RETRY_WAIT',
      attempts = 1,
      started_at = NOW(),
      next_retry_at = NOW() + INTERVAL '30 seconds',
      last_error = NULL,
      claim_version = 1
    `,
      constraint: "chk_step_runs_failure_error",
    },

    {
      name: "failed step without error information",
      setClause: `
      status = 'FAILED',
      attempts = 1,
      started_at = NOW(),
      finished_at = NOW(),
      last_error = NULL,
      claim_version = 1
    `,
      constraint: "chk_step_runs_failure_error",
    },
  ])("rejects $name", async ({ setClause, constraint }) => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    await expect(
      client.query(
        `
          UPDATE public.step_runs
          SET ${setClause}
          WHERE step_run_id = $1
        `,
        [stepRun.stepRunId],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint,
    });
  });

  it("allows a step run with an expired lease", async () => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    const result = await client.query(
      `
      UPDATE public.step_runs
      SET
        status = 'RUNNING',
        attempts = 1,
        created_at = NOW() - INTERVAL '60 seconds',
        started_at = NOW() - INTERVAL '60 seconds',
        claimed_by = 'worker-A',
        lease_expires_at = NOW() - INTERVAL '30 seconds',
        claim_version = 1
      WHERE step_run_id = $1
      RETURNING
        status,
        attempts,
        started_at AS "startedAt",
        claimed_by AS "claimedBy",
        lease_expires_at AS "leaseExpiresAt",
        claim_version AS "claimVersion",
        NOW() AS "databaseTime"
    `,
      [stepRun.stepRunId],
    );

    expect(result.rowCount).toBe(1);

    const updatedRun = result.rows[0];

    expect(updatedRun).toMatchObject({
      status: "RUNNING",
      attempts: 1,
      claimedBy: "worker-A",
      claimVersion: "1",
      startedAt: expect.any(Date),
      leaseExpiresAt: expect.any(Date),
      databaseTime: expect.any(Date),
    });

    expect(updatedRun.leaseExpiresAt.getTime()).toBeGreaterThan(
      updatedRun.startedAt.getTime(),
    );

    expect(updatedRun.leaseExpiresAt.getTime()).toBeLessThan(
      updatedRun.databaseTime.getTime(),
    );
  });

  it.each([
    {
      name: "unsupported step run status",
      setClause: `
      status = 'INVALID',
      attempts = 1,
      started_at = NOW()
    `,
      constraint: "chk_step_runs_status",
    },

    {
      name: "negative step run claim version",
      setClause: `
      claim_version = -1
    `,
      constraint: "chk_step_runs_claim_version",
    },

    {
      name: "claimed step run without a lease",
      setClause: `
      status = 'RUNNING',
      attempts = 1,
      started_at = NOW(),
      claimed_by = 'worker-A',
      lease_expires_at = NULL,
      claim_version = 1
    `,
      constraint: "chk_step_runs_claimed_by_lease_expires",
    },

    {
      name: "step run with a lease but no worker",
      setClause: `
      claimed_by = NULL,
      lease_expires_at = NOW() + INTERVAL '30 seconds'
    `,
      constraint: "chk_step_runs_claimed_by_lease_expires",
    },

    {
      name: "blank step run worker identity",
      setClause: `
      status = 'RUNNING',
      attempts = 1,
      started_at = NOW(),
      claimed_by = '   ',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_claimed_by",
    },

    {
      name: "running step without ownership",
      setClause: `
      status = 'RUNNING',
      attempts = 1,
      started_at = NOW(),
      claimed_by = NULL,
      lease_expires_at = NULL
    `,
      constraint: "chk_step_runs_status_ownership",
    },

    {
      name: "pending step with ownership",
      setClause: `
      claimed_by = 'worker-A',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_status_ownership",
    },

    {
      name: "pending step with a start timestamp",
      setClause: `
      started_at = NOW()
    `,
      constraint: "chk_step_runs_started_at",
    },

    {
      name: "running step without a start timestamp",
      setClause: `
      status = 'RUNNING',
      attempts = 1,
      started_at = NULL,
      claimed_by = 'worker-A',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_started_at",
    },

    {
      name: "successful step without a finish timestamp",
      setClause: `
      status = 'SUCCEEDED',
      attempts = 1,
      started_at = NOW(),
      finished_at = NULL,
      output = '{"success": true}'::jsonb,
      claim_version = 1
    `,
      constraint: "chk_step_runs_finished_at",
    },

    {
      name: "running step with a finish timestamp",
      setClause: `
      status = 'RUNNING',
      attempts = 1,
      started_at = NOW(),
      finished_at = NOW(),
      claimed_by = 'worker-A',
      lease_expires_at = NOW() + INTERVAL '30 seconds',
      claim_version = 1
    `,
      constraint: "chk_step_runs_finished_at",
    },

    {
      name: "step run that finishes before it starts",
      setClause: `
      status = 'SUCCEEDED',
      attempts = 1,
      started_at = NOW(),
      finished_at = NOW() - INTERVAL '1 second',
      output = '{"success": true}'::jsonb,
      claim_version = 1
    `,
      constraint: "chk_step_runs_timestamp_order",
    },
  ])("rejects $name", async ({ setClause, constraint }) => {
    const client = getTestClient();

    const { stepRun } = await createPendingStepRun();

    await expect(
      client.query(
        `
          UPDATE public.step_runs
          SET ${setClause}
          WHERE step_run_id = $1
        `,
        [stepRun.stepRunId],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint,
    });
  });

  it("allows a workflow-level event with database defaults", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    const result = await client.query(
      `
      INSERT INTO public.execution_events (
        workflow_run_id,
        event_type
      )
      VALUES ($1, $2)
      RETURNING
        event_id AS "eventId",
        workflow_run_id AS "workflowRunId",
        step_run_id AS "stepRunId",
        event_type AS "eventType",
        metadata,
        event_time AS "eventTime"
    `,
      [run.id, "WORKFLOW_CREATED"],
    );

    expect(result.rowCount).toBe(1);

    const event = result.rows[0];

    expect(event.eventId).toMatch(/^[1-9]\d*$/);

    expect(event).toMatchObject({
      workflowRunId: run.id,
      stepRunId: null,
      eventType: "WORKFLOW_CREATED",
      eventTime: expect.any(Date),
    });

    expect(event.metadata).toEqual({});
  });

  it("allows a valid step-level execution event", async () => {
    const client = getTestClient();

    const { run, stepRun } = await createPendingStepRun();

    const metadata = {
      attempt: 1,
      workerId: "worker-A",
    };

    const event = await createExecutionEvent(client, run.id, {
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
      metadata,
    });

    expect(event.eventId).toMatch(/^[1-9]\d*$/);

    expect(event).toMatchObject({
      workflowRunId: run.id,
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
      eventTime: expect.any(Date),
    });

    expect(event.metadata).toEqual(metadata);
  });

  it("rejects an event referencing another execution's step", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);

    const step = await createWorkflowStep(client, workflow.id);

    const runA = await createWorkflowRun(client, workflow.id);
    const runB = await createWorkflowRun(client, workflow.id);

    const stepRunB = await createStepRun(client, workflow.id, runB.id, step.id);

    await expect(
      createExecutionEvent(client, runA.id, {
        stepRunId: stepRunB.stepRunId,
        eventType: "STEP_CLAIMED",
      }),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_step_runs",
    });
  });

  it("rejects an event referencing a nonexistent workflow run", async () => {
    const client = getTestClient();

    await expect(createExecutionEvent(client, "-1")).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_workflow_runs",
    });
  });

  it("rejects an event referencing a nonexistent step run", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      createExecutionEvent(client, run.id, {
        stepRunId: "-1",
        eventType: "STEP_CLAIMED",
      }),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_step_runs",
    });
  });

  it("rejects a blank execution event type", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      createExecutionEvent(client, run.id, {
        eventType: "   ",
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_execution_events_event_type",
    });
  });

  it("rejects non-object execution event metadata", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await expect(
      createExecutionEvent(client, run.id, {
        metadata: ["worker-A", "TIMEOUT"],
      }),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "chk_execution_events_metadata_type",
    });
  });

  it("allows repeated event types for the same step run", async () => {
    const client = getTestClient();

    const { run, stepRun } = await createPendingStepRun();

    const eventA = await createExecutionEvent(client, run.id, {
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
      metadata: { attempt: 1 },
    });

    const eventB = await createExecutionEvent(client, run.id, {
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
      metadata: { attempt: 2 },
    });

    expect(eventA).toMatchObject({
      workflowRunId: run.id,
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
    });

    expect(eventB).toMatchObject({
      workflowRunId: run.id,
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CLAIMED",
    });

    expect(eventA.metadata).toEqual({ attempt: 1 });
    expect(eventB.metadata).toEqual({ attempt: 2 });

    expect(eventA.eventId).not.toBe(eventB.eventId);
  });

  it("rejects deletion of a workflow run referenced by an event", async () => {
    const client = getTestClient();

    const workflow = await createWorkflow(client);
    const run = await createWorkflowRun(client, workflow.id);

    await createExecutionEvent(client, run.id);

    await expect(
      client.query(
        `
        DELETE FROM public.workflow_runs
        WHERE id = $1
      `,
        [run.id],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_workflow_runs",
    });
  });

  it("rejects deletion of a step run referenced by an event", async () => {
    const client = getTestClient();

    const { run, stepRun } = await createPendingStepRun();

    await createExecutionEvent(client, run.id, {
      stepRunId: stepRun.stepRunId,
      eventType: "STEP_CREATED",
    });

    await expect(
      client.query(
        `
        DELETE FROM public.step_runs
        WHERE step_run_id = $1
      `,
        [stepRun.stepRunId],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "fk_execution_events_step_runs",
    });
  });
});
