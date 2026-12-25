ALTER TABLE events ADD COLUMN description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000);

CREATE TABLE event_images (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
    position integer NOT NULL CHECK (position > 0),
    mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
    UNIQUE (event_id, position),
    UNIQUE (event_id, digest)
);
