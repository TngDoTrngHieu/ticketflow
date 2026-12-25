ALTER TABLE events ADD COLUMN sales_closed_at timestamptz
    CHECK (sales_closed_at IS NULL OR status = 'PUBLISHED');
