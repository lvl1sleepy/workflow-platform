import type { Pool } from "pg";

import type { CreateWorkflowInput } from "../domain/workflow.js";

import type {
  NewWorkflowStep,
  WorkflowRecord,
  WorkflowStepRecord,
} from "../repositories/types.js";

import { withTransaction } from "../db/withTransaction.js";

import { insertWorkflow } from "../repositories/workflowRepository.js";

import { insertWorkflowSteps } from "../repositories/workflowStepRepository.js";

export type CreatedWorkflow = WorkflowRecord & {
  steps: WorkflowStepRecord[];
};

export type CreateWorkflowOperation = (
  input: CreateWorkflowInput,
) => Promise<CreatedWorkflow>;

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
