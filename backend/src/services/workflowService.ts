import type { Pool } from "pg";

import type { CreateWorkflowInput } from "../domain/workflow.js";

import type {
  NewWorkflowStep,
  WorkflowRecord,
  WorkflowStepRecord,
} from "../repositories/types.js";

import { withTransaction } from "../db/withTransaction.js";

import {
  findWorkflowById,
  insertWorkflow,
} from "../repositories/workflowRepository.js";

import {
  insertWorkflowSteps,
  listWorkflowSteps,
} from "../repositories/workflowStepRepository.js";
import type { Queryable } from "../db/queryable.js";
import { WorkflowNotFoundError } from "../domain/workflowError.js";

export type WorkflowWithSteps = WorkflowRecord & {
  steps: WorkflowStepRecord[];
};

export type CreatedWorkflow = WorkflowWithSteps;

export type CreateWorkflowOperation = (
  input: CreateWorkflowInput,
) => Promise<CreatedWorkflow>;

export type GetWorkflowByIdOperation = (
  workflowId: string,
) => Promise<WorkflowWithSteps>;

export async function createWorkflow(
  pool: Pool,
  input: CreateWorkflowInput,
): Promise<CreatedWorkflow> {
  if (input.steps.length === 0) {
    throw new Error("Workflow must contain at least one step");
  }

  const steps: NewWorkflowStep[] = input.steps.map((step, index) => ({
    ...step,
    position: index + 1,
  }));

  return withTransaction(pool, async (client) => {
    const workflow = await insertWorkflow(client, input);

    const workflowSteps = await insertWorkflowSteps(client, workflow.id, steps);

    return {
      ...workflow,
      steps: workflowSteps,
    };
  });
}

export async function getWorkflowById(
  db: Queryable,
  workflowId: string,
): Promise<WorkflowWithSteps> {
  const workflow = await findWorkflowById(db, workflowId);

  if (!workflow) {
    throw new WorkflowNotFoundError(workflowId);
  }

  const steps = await listWorkflowSteps(db, workflow.id);

  return {
    ...workflow,
    steps,
  };
}
