CREATE TYPE event_status AS ENUM ('DRAFT', 'PUBLISHED');
CREATE TYPE seat_status AS ENUM ('AVAILABLE', 'HELD', 'SOLD');

CREATE TABLE venues (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL
);

CREATE TABLE venue_seats (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
    section text NOT NULL,
    row_label text NOT NULL,
    seat_number text NOT NULL,
    UNIQUE (venue_id, section, row_label, seat_number),
    UNIQUE (venue_id, id)
);

CREATE TABLE events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
    title text NOT NULL,
    status event_status NOT NULL DEFAULT 'DRAFT',
    sale_starts_at timestamptz NOT NULL,
    sale_ends_at timestamptz NOT NULL,
    starts_at timestamptz NOT NULL,
    price_minor bigint NOT NULL CHECK (price_minor > 0),
    currency text NOT NULL CHECK (currency = 'VND'),
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    UNIQUE (id, venue_id),
    CHECK (sale_starts_at < sale_ends_at AND sale_ends_at <= starts_at)
);

CREATE INDEX events_status_starts_at_id_idx ON events(status, starts_at, id);

CREATE TABLE event_seats (
    event_id uuid NOT NULL,
    seat_id uuid NOT NULL,
    venue_id uuid NOT NULL,
    status seat_status NOT NULL DEFAULT 'AVAILABLE',
    reservation_id uuid,
    PRIMARY KEY (event_id, seat_id),
    FOREIGN KEY (event_id, venue_id) REFERENCES events(id, venue_id) ON DELETE RESTRICT,
    FOREIGN KEY (venue_id, seat_id) REFERENCES venue_seats(venue_id, id) ON DELETE RESTRICT,
    CHECK ((status = 'HELD') = (reservation_id IS NOT NULL))
);
