import type { PoolClient } from "pg";

import type { NewExecutionEvent, ExecutionEventRecord } from "./types.js";

export async function insertExecutionEvent(
  client: PoolClient,
  event: NewExecutionEvent,
): Promise<ExecutionEventRecord> {
  const sql = `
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
  `;

  const values = [
    event.workflowRunId,
    event.stepRunId,
    event.eventType,
    JSON.stringify(event.metadata),
  ];

  const result = await client.query<ExecutionEventRecord>(sql, values);

  if (result.rowCount !== 1 || result.rows.length !== 1) {
    throw new Error(
      "Execution event insertion returned an unexpected number of records",
    );
  }

  const insertedEvent = result.rows[0];

  if (!insertedEvent) {
    throw new Error("Execution event insertion returned no record");
  }

  return insertedEvent;
}
