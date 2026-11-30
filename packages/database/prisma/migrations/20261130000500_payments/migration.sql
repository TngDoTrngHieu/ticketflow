CREATE TYPE payment_status AS ENUM ('PENDING', 'FAILED', 'SUCCEEDED', 'REFUNDED');

CREATE TABLE payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id uuid NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
    provider text NOT NULL CHECK (provider = 'simulator'),
    provider_ref uuid NOT NULL DEFAULT gen_random_uuid(),
    status payment_status NOT NULL DEFAULT 'PENDING',
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    currency text NOT NULL CHECK (currency = 'VND'),
    review_required boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (id, reservation_id),
    UNIQUE (provider_ref)
);

CREATE TABLE simulator_results (
    provider_ref uuid PRIMARY KEY REFERENCES payments(provider_ref) ON DELETE RESTRICT,
    provider_event_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    result payment_status NOT NULL CHECK (result IN ('SUCCEEDED', 'FAILED')),
    delay_seconds integer NOT NULL CHECK (delay_seconds BETWEEN 0 AND 600),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    currency text NOT NULL CHECK (currency = 'VND'),
    occurred_at timestamptz NOT NULL,
    next_delivery_at timestamptz NOT NULL,
    delivered_at timestamptz,
    delivery_attempts integer NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
    lease_token uuid
);

CREATE INDEX simulator_results_delivery_idx ON simulator_results(next_delivery_at, provider_event_id)
WHERE delivered_at IS NULL;
