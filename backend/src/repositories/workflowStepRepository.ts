import type { PoolClient } from "pg";

import type { Queryable } from "../db/queryable.js";

import type { NewWorkflowStep, WorkflowStepRecord } from "./types.js";

export async function insertWorkflowSteps(
  client: PoolClient,
  workflowId: string,
  steps: readonly NewWorkflowStep[],
): Promise<WorkflowStepRecord[]> {
  if (steps.length === 0) return [];

  const placeholders = steps.map((_, index) => {
    const offset = index * 6;

    return `(
    $${offset + 1},
    $${offset + 2},
    $${offset + 3},
    $${offset + 4},
    $${offset + 5}::jsonb,
    $${offset + 6}
  )`;
  });

  const valuesClause = placeholders.join(", ");

  const sql = `
  INSERT INTO public.workflow_steps (
    workflow_id,
    position,
    name,
    step_type,
    config,
    max_attempts
  )
  VALUES ${valuesClause}
  RETURNING
    id,
    workflow_id AS "workflowId",
    position,
    name,
    step_type AS "stepType",
    config,
    max_attempts AS "maxAttempts",
    created_at AS "createdAt";
`;

  const values = steps.flatMap((step) => [
    workflowId,
    step.position,
    step.name,
    step.stepType,
    JSON.stringify(step.config),
    step.maxAttempts,
  ]);

  const result = await client.query<WorkflowStepRecord>(sql, values);

  if (result.rowCount !== steps.length || result.rows.length !== steps.length) {
    throw new Error(
      "Workflow step insertion returned an unexpected number of records",
    );
  }

  return result.rows.sort((a, b) => a.position - b.position);
}

export async function listWorkflowSteps(
  db: Queryable,
  workflowId: string,
): Promise<WorkflowStepRecord[]> {
  const sql = `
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
  ORDER BY position ASC;
  `;

  const result = await db.query<WorkflowStepRecord>(sql, [workflowId]);

  return result.rows;
}
