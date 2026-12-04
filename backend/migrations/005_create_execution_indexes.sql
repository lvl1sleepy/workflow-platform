-- List recent executions of a workflow.
CREATE INDEX idx_workflow_runs_workflow_created_at
ON public.workflow_runs (
    workflow_id,
    created_at DESC,
    id DESC
);

-- Retrieve execution history chronologically.
CREATE INDEX idx_execution_events_run_timeline
ON public.execution_events (
    workflow_run_id,
    event_time ASC,
    event_id ASC
);

-- Find workflow runs eligible for lease recovery.
CREATE INDEX idx_workflow_runs_expired_leases
ON public.workflow_runs (
    lease_expires_at,
    id
)
WHERE status = 'RUNNING';

-- Find step runs eligible for lease recovery.
CREATE INDEX idx_step_runs_expired_leases
ON public.step_runs (
    lease_expires_at,
    step_run_id
)
WHERE status = 'RUNNING';

-- Find step runs eligible for retry.
CREATE INDEX idx_step_runs_due_retries
ON public.step_runs (
    next_retry_at,
    step_run_id
)
WHERE status = 'RETRY_WAIT';