CREATE TABLE public.execution_events (
    event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    workflow_run_id BIGINT NOT NULL,
    step_run_id BIGINT,

    event_type TEXT NOT NULL,

    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    event_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_execution_events_workflow_runs
      FOREIGN KEY (workflow_run_id)
      REFERENCES public.workflow_runs(id)
      ON DELETE RESTRICT,

    CONSTRAINT fk_execution_events_step_runs
      FOREIGN KEY (workflow_run_id, step_run_id)
      REFERENCES public.step_runs(workflow_run_id, step_run_id)
      ON DELETE RESTRICT,

    CONSTRAINT chk_execution_events_event_type
      CHECK (char_length(btrim(event_type)) > 0),

    CONSTRAINT chk_execution_events_metadata_type
      CHECK (jsonb_typeof(metadata) = 'object')
);