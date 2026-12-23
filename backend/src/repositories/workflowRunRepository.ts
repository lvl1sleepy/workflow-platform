import type { PoolClient } from "pg";

import type { NewWorkflowRun, WorkflowRunRecord } from "./types.js";
import type { Queryable } from "../db/queryable.js";

export async function tryInsertWorkflowRun(
  client: PoolClient,
  input: NewWorkflowRun,
): Promise<WorkflowRunRecord | null> {
  const serializedInput = JSON.stringify(input.input);

  const sql = `
  INSERT INTO public.workflow_runs (
    workflow_id, input, idempotency_key, request_fingerprint
  )
  VALUES (
    $1, $2::jsonb, $3, $4
  )
  ON CONFLICT (workflow_id, idempotency_key)
  DO NOTHING
  RETURNING
    id,
    workflow_id AS "workflowId",
    status,
    input,
    idempotency_key AS "idempotencyKey",
    request_fingerprint AS "requestFingerprint",
    created_at AS "createdAt",
    updated_at AS "updatedAt",
    started_at AS "startedAt",
    finished_at AS "finishedAt",
    claimed_by AS "claimedBy",
    lease_expires_at AS "leaseExpiresAt",
    claim_version AS "claimVersion"
  `;

  const result = await client.query<WorkflowRunRecord>(sql, [
    input.workflowId,
    serializedInput,
    input.idempotencyKey,
    input.requestFingerprint,
  ]);

  return result.rows[0] ?? null;
}

export async function findWorkflowRunByIdempotencyKey(
  db: Queryable,
  workflowId: string,
  idempotencyKey: string,
): Promise<WorkflowRunRecord | null> {
  const sql = `
  SELECT
    id,
    workflow_id AS "workflowId",
    status,
    input,
    idempotency_key AS "idempotencyKey",
    request_fingerprint AS "requestFingerprint",
    created_at AS "createdAt",
    updated_at AS "updatedAt",
    started_at AS "startedAt",
    finished_at AS "finishedAt",
    claimed_by AS "claimedBy",
    lease_expires_at AS "leaseExpiresAt",
    claim_version AS "claimVersion"
  FROM public.workflow_runs
  WHERE workflow_id = $1 AND idempotency_key = $2
  `;

  const result = await db.query<WorkflowRunRecord>(sql, [
    workflowId,
    idempotencyKey,
  ]);

  return result.rows[0] ?? null;
}
