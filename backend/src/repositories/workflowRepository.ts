import type { PoolClient } from "pg";

import type { Queryable } from "../db/queryable.js";

import type { NewWorkflow, WorkflowRecord } from "./types.js";

export async function insertWorkflow(
  client: PoolClient,
  input: NewWorkflow,
): Promise<WorkflowRecord> {
  const sql = `
    INSERT INTO public.workflows (
      name,
      description
    )
    VALUES ($1, $2)
    RETURNING
      id,
      name,
      description,
      created_at AS "createdAt";
  `;

  const result = await client.query<WorkflowRecord>(sql, [
    input.name,
    input.description,
  ]);

  if (result.rowCount !== 1) {
    throw new Error("Workflow insertion failed");
  }

  const workflow = result.rows[0];

  if (!workflow) {
    throw new Error("Workflow insertion returned no record");
  }

  return workflow;
}

export async function findWorkflowById(
  db: Queryable,
  workflowId: string,
): Promise<WorkflowRecord | null> {
  const sql = `
  SELECT
    id,
    name,
    description,
    created_at AS "createdAt"
  FROM public.workflows
  WHERE id = $1;
  `;

  const result = await db.query<WorkflowRecord>(sql, [workflowId]);

  return result.rows[0] ?? null;
}
