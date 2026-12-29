CREATE UNIQUE INDEX uq_execution_events_workflow_created
ON public.execution_events (workflow_run_id)
WHERE event_type = 'WORKFLOW_RUN_CREATED';