ALTER TABLE tickets ADD COLUMN revoked_at timestamptz;
ALTER TABLE tickets ADD COLUMN refund_pending boolean NOT NULL DEFAULT false;
ALTER TABLE tickets ADD CONSTRAINT tickets_refund_state_check CHECK (revoked_at IS NULL OR NOT refund_pending);
ALTER TABLE tickets DROP CONSTRAINT tickets_event_id_seat_id_key;
CREATE UNIQUE INDEX tickets_active_event_seat_idx ON tickets(event_id, seat_id) WHERE revoked_at IS NULL;

CREATE TABLE ticket_refunds (
    ticket_id uuid PRIMARY KEY REFERENCES tickets(id) ON DELETE RESTRICT,
    refunded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    provider text NOT NULL CHECK (provider IN ('simulator', 'momo', 'vnpay')),
    provider_reference text,
    refunded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (provider, provider_reference),
    CHECK ((provider = 'simulator') = (provider_reference IS NULL))
);
