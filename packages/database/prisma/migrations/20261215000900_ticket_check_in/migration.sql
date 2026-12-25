CREATE TABLE ticket_check_ins (
    ticket_id uuid PRIMARY KEY REFERENCES tickets(id) ON DELETE RESTRICT,
    checked_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    checked_in_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
