CREATE SCHEMA IF NOT EXISTS saga;

CREATE TABLE IF NOT EXISTS saga.saga_instances (
    id           VARCHAR(255) NOT NULL,
    amount       NUMERIC(38,2),
    created_at   TIMESTAMP(6) WITH TIME ZONE,
    detail       VARCHAR(255),
    fail_step    VARCHAR(255),
    from_account VARCHAR(255),
    state        VARCHAR(255),
    to_account   VARCHAR(255),
    updated_at   TIMESTAMP(6) WITH TIME ZONE,
    CONSTRAINT saga_instances_pkey PRIMARY KEY (id)
);

ALTER TABLE saga.saga_instances
    DROP CONSTRAINT IF EXISTS saga_instances_state_check;

ALTER TABLE saga.saga_instances
    ADD CONSTRAINT saga_instances_state_check
    CHECK (
        state IN (
            'STARTED',
            'DEBITED',
            'CREDITED',
            'COMPLETED',
            'REVERSING_CREDIT',
            'REFUNDING_DEBIT',
            'COMPENSATED',
            'FAILED',
            'COMPENSATION_FAILED'
        )
    );

ALTER TABLE saga.saga_instances
    DROP CONSTRAINT IF EXISTS saga_instances_fail_step_check;

ALTER TABLE saga.saga_instances
    ADD CONSTRAINT saga_instances_fail_step_check
    CHECK (fail_step IN ('NONE', 'DEBIT', 'CREDIT', 'LEDGER'));