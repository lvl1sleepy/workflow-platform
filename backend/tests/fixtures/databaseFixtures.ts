import type { Client } from "pg";

interface WorkflowFixture {
  id: string;
  name: string;
  description: string | null;
}

interface WorkflowStepFixtureOptions {
  position?: number;
  name?: string;
  stepType?: string;
  config?: unknown;
  maxAttempts?: number;
}

interface WorkflowStepFixture {
  id: string;
  workflowId: string;
  position: number;
  name: string;
  stepType: string;
  config: Record<string, unknown>;
  maxAttempts: number;
}

interface WorkflowRunFixtureOptions {
  input?: unknown;
  idempotencyKey?: string | null;
  requestFingerprint?: string;
}

interface WorkflowRunFixture {
  id: string;
  workflowId: string;
  status: string;
  input: Record<string, unknown>;
  idempotencyKey: string | null;
  requestFingerprint: string;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  claimedBy: string | null;
  leaseExpiresAt: Date | null;
  claimVersion: string;
}

interface StepRunFixture {
  stepRunId: string;
  workflowId: string;
  workflowRunId: string;
  stepDefinitionId: string;
  status: string;
  attempts: number;
  output: unknown;
  lastError: Record<string, unknown> | null;
  nextRetryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  claimedBy: string | null;
  leaseExpiresAt: Date | null;
  claimVersion: string;
}

interface ExecutionEventFixtureOptions {
  stepRunId?: string | null;
  eventType?: string;
  metadata?: unknown;
}

interface ExecutionEventFixture {
  eventId: string;
  workflowRunId: string;
  stepRunId: string | null;
  eventType: string;
  metadata: Record<string, unknown>;
  eventTime: Date;
}

export async function createWorkflow(
  client: Client,
  name = "Test Workflow",
  description: string | null = null,
): Promise<WorkflowFixture> {
  const result = await client.query<WorkflowFixture>(
    `
      INSERT INTO public.workflows (
        name,
        description
      )
      VALUES ($1, $2)
      RETURNING id, name, description
    `,
    [name, description],
  );

  const workflow = result.rows[0];

  if (!workflow) {
    throw new Error("Failed to create workflow fixture");
  }

  return workflow;
}

export async function createWorkflowStep(
  client: Client,
  workflowId: string,
  options: WorkflowStepFixtureOptions = {},
): Promise<WorkflowStepFixture> {
  const {
    position = 1,
    name = "Test Step",
    stepType = "HTTP",
    config = {},
    maxAttempts = 3,
  } = options;

  const result = await client.query<WorkflowStepFixture>(
    `
      INSERT INTO public.workflow_steps (
        workflow_id,
        position,
        name,
        step_type,
        config,
        max_attempts
      )
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING
        id,
        workflow_id AS "workflowId",
        position,
        name,
        step_type AS "stepType",
        config,
        max_attempts AS "maxAttempts"
    `,
    [workflowId, position, name, stepType, JSON.stringify(config), maxAttempts],
  );

  const workflowStep = result.rows[0];

  if (!workflowStep) {
    throw new Error("Failed to create workflow step fixture");
  }

  return workflowStep;
}

export async function createWorkflowRun(
  client: Client,
  workflowId: string,
  options: WorkflowRunFixtureOptions = {},
): Promise<WorkflowRunFixture> {
  const {
    input = {},
    idempotencyKey = null,
    requestFingerprint = "a".repeat(64),
  } = options;

  const result = await client.query<WorkflowRunFixture>(
    `
      INSERT INTO public.workflow_runs (
        workflow_id,
        input,
        idempotency_key,
        request_fingerprint
      )
      VALUES ($1, $2, $3, $4)
      RETURNING
        id,
        workflow_id AS "workflowId",
        status,
        input,
        idempotency_key AS "idempotencyKey",
        request_fingerprint AS "requestFingerprint",
        created_at AS  "createdAt",
        updated_at AS "updatedAt",
        started_at AS "startedAt",
        finished_at AS "finishedAt",
        claimed_by AS "claimedBy",
        lease_expires_at AS "leaseExpiresAt",
        claim_version AS "claimVersion"
    `,
    [workflowId, JSON.stringify(input), idempotencyKey, requestFingerprint],
  );

  const workflowRun = result.rows[0];

  if (!workflowRun) {
    throw new Error("Failed to create workflow run fixture");
  }

  return workflowRun;
}

export async function createStepRun(
  client: Client,
  workflowId: string,
  workflowRunId: string,
  stepDefinitionId: string,
): Promise<StepRunFixture> {
  const result = await client.query<StepRunFixture>(
    `
    INSERT INTO public.step_runs (
      workflow_id,
      workflow_run_id,
      step_definition_id
    )
    VALUES ($1, $2, $3)
    RETURNING
      step_run_id AS "stepRunId",
      workflow_id AS "workflowId",
      workflow_run_id AS "workflowRunId",
      step_definition_id AS "stepDefinitionId",
      status,
      attempts,
      output,
      last_error AS "lastError",
      next_retry_at AS "nextRetryAt",
      created_at AS "createdAt",
      updated_at AS "updatedAt",
      started_at AS "startedAt",
      finished_at AS "finishedAt",
      claimed_by AS "claimedBy",
      lease_expires_at AS "leaseExpiresAt",
      claim_version AS "claimVersion"
    `,
    [workflowId, workflowRunId, stepDefinitionId],
  );

  const stepRun = result.rows[0];

  if (!stepRun) {
    throw new Error("Failed to create step run fixture");
  }

  return stepRun;
}

export async function createExecutionEvent(
  client: Client,
  workflowRunId: string,
  options: ExecutionEventFixtureOptions = {},
): Promise<ExecutionEventFixture> {
  const {
    stepRunId = null,
    eventType = "WORKFLOW_CREATED",
    metadata = {},
  } = options;

  const result = await client.query<ExecutionEventFixture>(
    `
      INSERT INTO public.execution_events (
        workflow_run_id,
        step_run_id,
        event_type,
        metadata
      )
      VALUES ($1, $2, $3, $4::jsonb)
      RETURNING
        event_id AS "eventId",
        workflow_run_id AS "workflowRunId",
        step_run_id AS "stepRunId",
        event_type AS "eventType",
        metadata,
        event_time AS "eventTime"
    `,
    [workflowRunId, stepRunId, eventType, JSON.stringify(metadata)],
  );

  const event = result.rows[0];

  if (!event) {
    throw new Error("Failed to create execution event fixture");
  }

  return event;
}
