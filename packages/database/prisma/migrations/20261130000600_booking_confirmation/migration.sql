CREATE TABLE payment_webhook_events (
    provider text NOT NULL CHECK (provider = 'simulator'),
    provider_event_id uuid NOT NULL,
    payment_id uuid REFERENCES payments(id) ON DELETE RESTRICT,
    payload_hash char(64) NOT NULL,
    disposition text NOT NULL CHECK (disposition IN ('CONFIRMED', 'REFUNDED', 'FAILED_RECORDED', 'NOOP', 'REVIEW')),
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (provider, provider_event_id)
);

CREATE TABLE payment_refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id uuid NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    reason text NOT NULL CHECK (reason IN ('HOLD_EXPIRED', 'HOLD_CANCELLED')),
    status text NOT NULL CHECK (status = 'SIMULATED'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE bookings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id uuid NOT NULL UNIQUE,
    payment_id uuid NOT NULL UNIQUE,
    event_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, event_id, reservation_id),
    FOREIGN KEY (event_id, reservation_id) REFERENCES reservations(event_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (payment_id, reservation_id) REFERENCES payments(id, reservation_id) ON DELETE RESTRICT
);

CREATE INDEX bookings_created_at_idx ON bookings(created_at DESC, id DESC);

CREATE TABLE tickets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL,
    event_id uuid NOT NULL,
    reservation_id uuid NOT NULL,
    seat_id uuid NOT NULL,
    code uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    UNIQUE (event_id, seat_id),
    FOREIGN KEY (booking_id, event_id, reservation_id) REFERENCES bookings(id, event_id, reservation_id) ON DELETE RESTRICT,
    FOREIGN KEY (event_id, reservation_id, seat_id)
      REFERENCES reservation_items(event_id, reservation_id, seat_id) ON DELETE RESTRICT
);

CREATE INDEX tickets_booking_id_seat_id_idx ON tickets(booking_id, seat_id);

CREATE TABLE outbox_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type text NOT NULL,
    aggregate_id uuid NOT NULL,
    schema_version integer NOT NULL CHECK (schema_version > 0),
    payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    lease_token uuid,
    lease_until timestamptz,
    published_at timestamptz,
    last_error text,
    UNIQUE (event_type, aggregate_id),
    CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX outbox_events_due_idx ON outbox_events(available_at, id) WHERE published_at IS NULL;
CREATE INDEX payments_pending_created_idx ON payments(created_at) WHERE status = 'PENDING';
