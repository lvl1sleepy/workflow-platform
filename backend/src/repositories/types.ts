import type {
  CreateWorkflowInput,
  WorkflowStepInput,
} from "../domain/workflow.js";
import type { JsonObject, WorkflowRunStatus } from "../domain/workflowRun.js";

import type { ExecutionEventTarget } from "../domain/executionEvent.js";
export interface WorkflowRecord {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
}

export interface WorkflowStepRecord {
  id: string;
  workflowId: string;
  position: number;
  name: string;
  stepType: string;
  config: unknown;
  maxAttempts: number;
  createdAt: Date;
}

export type NewWorkflow = Pick<CreateWorkflowInput, "name" | "description">;

export type NewWorkflowStep = WorkflowStepInput & {
  position: number;
};

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  status: WorkflowRunStatus;
  input: JsonObject;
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

export interface NewWorkflowRun {
  workflowId: string;
  input: JsonObject;
  idempotencyKey: string | null;
  requestFingerprint: string;
}

export type NewExecutionEvent = ExecutionEventTarget & {
  workflowRunId: string;
  metadata: JsonObject;
};

export type ExecutionEventRecord = NewExecutionEvent & {
  eventId: string;
  eventTime: Date;
};
