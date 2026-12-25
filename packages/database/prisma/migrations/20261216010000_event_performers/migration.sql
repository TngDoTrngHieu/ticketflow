ALTER TABLE events ADD COLUMN performers text NOT NULL DEFAULT ''
    CHECK (char_length(performers) <= 1200);
