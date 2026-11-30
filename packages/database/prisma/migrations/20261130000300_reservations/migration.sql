CREATE TYPE reservation_status AS ENUM ('HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED');

CREATE TABLE reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    status reservation_status NOT NULL DEFAULT 'HELD',
    expires_at timestamptz NOT NULL,
    total_minor bigint NOT NULL CHECK (total_minor > 0),
    currency text NOT NULL CHECK (currency = 'VND'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (event_id, id)
);

CREATE INDEX reservations_held_expiry_idx ON reservations(expires_at, id) WHERE status = 'HELD';
CREATE INDEX reservations_user_id_created_at_id_idx ON reservations(user_id, created_at, id);

CREATE TABLE reservation_items (
    reservation_id uuid NOT NULL,
    event_id uuid NOT NULL,
    seat_id uuid NOT NULL,
    price_minor bigint NOT NULL CHECK (price_minor > 0),
    PRIMARY KEY (reservation_id, seat_id),
    UNIQUE (event_id, reservation_id, seat_id),
    FOREIGN KEY (event_id, reservation_id) REFERENCES reservations(event_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (event_id, seat_id) REFERENCES event_seats(event_id, seat_id) ON DELETE RESTRICT
);

ALTER TABLE event_seats
    ADD CONSTRAINT event_seats_event_id_reservation_id_fkey
    FOREIGN KEY (event_id, reservation_id) REFERENCES reservations(event_id, id) ON DELETE RESTRICT;

ALTER TABLE event_seats
    ADD CONSTRAINT event_seats_held_item_fkey
    FOREIGN KEY (event_id, reservation_id, seat_id)
    REFERENCES reservation_items(event_id, reservation_id, seat_id) ON DELETE RESTRICT;

CREATE TABLE idempotency_keys (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    operation text NOT NULL,
    key text NOT NULL,
    request_hash char(64) NOT NULL,
    status_code integer,
    response_json jsonb,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, operation, key),
    CHECK ((status_code IS NULL) = (response_json IS NULL))
);

CREATE INDEX idempotency_keys_expires_at_idx ON idempotency_keys(expires_at);
