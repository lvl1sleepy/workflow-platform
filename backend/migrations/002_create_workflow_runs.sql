CREATE TABLE public.workflow_runs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workflow_id BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    input JSONB NOT NULL,
    idempotency_key VARCHAR(255),
    request_fingerprint VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    claimed_by TEXT,
    lease_expires_at TIMESTAMPTZ,
    claim_version BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT fk_workflow_runs_workflows FOREIGN KEY (workflow_id) REFERENCES public.workflows(id) ON DELETE RESTRICT,

    CONSTRAINT uq_workflow_runs_workflow_id_idempotency_key UNIQUE (workflow_id, idempotency_key),
    CONSTRAINT uq_workflow_runs_workflow_id_id UNIQUE (workflow_id, id),

    CONSTRAINT chk_workflow_runs_request_fingerprint CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_workflow_runs_idempotency_key CHECK (idempotency_key IS NULL OR char_length(btrim(idempotency_key)) > 0),
    CONSTRAINT chk_workflow_runs_claim_version CHECK (claim_version >= 0),
    CONSTRAINT chk_workflow_runs_claimed_by_lease_expires CHECK ((claimed_by IS NULL) = (lease_expires_at IS NULL)),
    CONSTRAINT chk_workflow_runs_claimed_by CHECK (claimed_by IS NULL OR char_length(btrim(claimed_by)) > 0),
    CONSTRAINT chk_workflow_runs_input_type CHECK (jsonb_typeof(input) = 'object'),
    CONSTRAINT chk_workflow_runs_status CHECK (status IN ('PENDING','RUNNING','RETRY_WAIT','SUCCEEDED','FAILED')),
    CONSTRAINT chk_workflow_runs_status_ownership CHECK ((status = 'RUNNING') = (claimed_by IS NOT NULL)),
    CONSTRAINT chk_workflow_runs_started_at CHECK ((status = 'PENDING') = (started_at IS NULL)),
    CONSTRAINT chk_workflow_runs_finished_at CHECK ((status IN ('SUCCEEDED', 'FAILED'))  = (finished_at IS NOT NULL)),
    CONSTRAINT chk_workflow_runs_timestamp_order CHECK (finished_at >= started_at)
);