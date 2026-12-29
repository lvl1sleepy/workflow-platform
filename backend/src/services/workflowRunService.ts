import type { Pool } from "pg";

import type { SubmitWorkflowRunInput } from "../domain/workflowRun.js";

import type { WorkflowRunRecord } from "../repositories/types.js";

import { withTransaction } from "../db/withTransaction.js";

import { createRequestFingerprint } from "../domain/requestFingerprint.js";

import { findWorkflowById } from "../repositories/workflowRepository.js";

import {
  tryInsertWorkflowRun,
  findWorkflowRunByIdempotencyKey,
} from "../repositories/workflowRunRepository.js";

import { initializeStepRuns } from "../repositories/stepRunRepository.js";

import { insertExecutionEvent } from "../repositories/executionEventRepository.js";

import { WorkflowNotFoundError } from "../domain/workflowError.js";

import { IdempotencyConflictError } from "../domain/workflowRunError.js";

export interface SubmitWorkflowRunResult {
  readonly outcome: "created" | "replayed";
  readonly run: WorkflowRunRecord;
}

export async function submitWorkflowRun(
  pool: Pool,
  input: SubmitWorkflowRunInput,
): Promise<SubmitWorkflowRunResult> {
  const { workflowId, idempotencyKey } = input;

  const executionInput = structuredClone(input.input);

  const requestFingerprint = createRequestFingerprint(executionInput);

  return withTransaction<SubmitWorkflowRunResult>(pool, async (client) => {
    const workflow = await findWorkflowById(client, workflowId);

    if (!workflow) {
      throw new WorkflowNotFoundError(workflowId);
    }

    const insertedRun = await tryInsertWorkflowRun(client, {
      workflowId,
      input: executionInput,
      idempotencyKey,
      requestFingerprint,
    });

    if (insertedRun === null) {
      if (idempotencyKey === null) {
        throw new Error(
          "Workflow run insertion returned no record without an idempotency key",
        );
      }

      const existingRun = await findWorkflowRunByIdempotencyKey(
        client,
        workflowId,
        idempotencyKey,
      );

      if (existingRun === null) {
        throw new Error(
          "Existing workflow run not found after idempotency conflict",
        );
      }

      if (existingRun.requestFingerprint !== requestFingerprint) {
        throw new IdempotencyConflictError();
      }

      return {
        outcome: "replayed",
        run: existingRun,
      };
    }

    const stepCount = await initializeStepRuns(
      client,
      workflowId,
      insertedRun.id,
    );

    if (stepCount === 0) {
      throw new Error(
        "Cannot create an execution for a workflow without steps",
      );
    }

    await insertExecutionEvent(client, {
      workflowRunId: insertedRun.id,
      stepRunId: null,
      eventType: "WORKFLOW_RUN_CREATED",
      metadata: {
        stepCount,
      },
    });

    return {
      outcome: "created",
      run: insertedRun,
    };
  });
}
