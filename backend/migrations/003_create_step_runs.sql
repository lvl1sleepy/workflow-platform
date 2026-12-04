CREATE TABLE public.step_runs (
    step_run_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    workflow_id BIGINT NOT NULL,
    workflow_run_id BIGINT NOT NULL,
    step_definition_id BIGINT NOT NULL,

    status TEXT NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0,

    output JSONB,
    last_error JSONB,
    next_retry_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,

    claimed_by TEXT,
    lease_expires_at TIMESTAMPTZ,
    claim_version BIGINT NOT NULL DEFAULT 0,

    -- Unique constraints
    CONSTRAINT uq_step_runs_workflow_run_id_step_definition_id
        UNIQUE (workflow_run_id, step_definition_id),

    CONSTRAINT uq_step_runs_workflow_run_id_step_run_id
        UNIQUE (workflow_run_id, step_run_id),

    -- NEW: Composite foreign keys
    CONSTRAINT fk_step_runs_workflow_run
        FOREIGN KEY (workflow_id, workflow_run_id)
        REFERENCES public.workflow_runs(workflow_id, id)
        ON DELETE RESTRICT,

    CONSTRAINT fk_step_runs_step_definition
        FOREIGN KEY (workflow_id, step_definition_id)
        REFERENCES public.workflow_steps(workflow_id, id)
        ON DELETE RESTRICT,

    -- Status validation
    CONSTRAINT chk_step_runs_status
        CHECK (
            status IN (
                'PENDING',
                'RUNNING',
                'RETRY_WAIT',
                'SUCCEEDED',
                'FAILED'
            )
        ),

    -- NEW: Attempt validation
    CONSTRAINT chk_step_runs_attempts
        CHECK (attempts >= 0),

    CONSTRAINT chk_step_runs_status_attempts
        CHECK (
            (status = 'PENDING') = (attempts = 0)
        ),

    -- NEW: Retry scheduling
    CONSTRAINT chk_step_runs_next_retry_at
        CHECK (
            (status = 'RETRY_WAIT') = (next_retry_at IS NOT NULL)
        ),

    -- NEW: Output validation
    CONSTRAINT chk_step_runs_output
        CHECK (
            (status = 'SUCCEEDED') = (output IS NOT NULL)
        ),

    -- NEW: Error validation
    CONSTRAINT chk_step_runs_last_error_type
        CHECK (
            last_error IS NULL
            OR jsonb_typeof(last_error) = 'object'
        ),

    CONSTRAINT chk_step_runs_pending_error
        CHECK (
            status <> 'PENDING' OR last_error IS NULL
        ),

    CONSTRAINT chk_step_runs_failure_error
        CHECK (
            status NOT IN ('RETRY_WAIT', 'FAILED')
            OR last_error IS NOT NULL
        ),

    -- Worker ownership validation
    CONSTRAINT chk_step_runs_claim_version
        CHECK (claim_version >= 0),

    CONSTRAINT chk_step_runs_claimed_by_lease_expires
        CHECK (
            (claimed_by IS NULL) = (lease_expires_at IS NULL)
        ),

    CONSTRAINT chk_step_runs_claimed_by
        CHECK (
            claimed_by IS NULL
            OR char_length(btrim(claimed_by)) > 0
        ),

    CONSTRAINT chk_step_runs_status_ownership
        CHECK (
            (status = 'RUNNING') = (claimed_by IS NOT NULL)
        ),

    -- Lifecycle timestamps
    CONSTRAINT chk_step_runs_started_at
        CHECK (
            (status = 'PENDING') = (started_at IS NULL)
        ),

    CONSTRAINT chk_step_runs_finished_at
        CHECK (
            (status IN ('SUCCEEDED', 'FAILED'))
            = (finished_at IS NOT NULL)
        ),

    CONSTRAINT chk_step_runs_timestamp_order
        CHECK (finished_at >= started_at)
);