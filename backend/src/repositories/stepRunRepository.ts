import type { PoolClient } from "pg";

export async function initializeStepRuns(
  client: PoolClient,
  workflowId: string,
  workflowRunId: string,
): Promise<number> {
  const sql = `
    INSERT INTO public.step_runs (
      workflow_id,
      workflow_run_id,
      step_definition_id
    )
    SELECT
      ws.workflow_id,
      $2::bigint,
      ws.id
    FROM public.workflow_steps AS ws
    WHERE ws.workflow_id = $1::bigint
  `;

  const result = await client.query(sql, [workflowId, workflowRunId]);

  if (result.rowCount === null) {
    throw new Error("Step run initialization returned an unexpected row count");
  }

  return result.rowCount;
}
