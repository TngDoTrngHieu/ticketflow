CREATE TYPE user_role AS ENUM ('BUYER', 'ADMIN');

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email_normalized text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role user_role NOT NULL DEFAULT 'BUYER',
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE refresh_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family_id uuid NOT NULL,
    token_hash char(64) NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    revoked_at timestamptz
);

CREATE INDEX refresh_sessions_family_id_idx ON refresh_sessions(family_id);
CREATE INDEX refresh_sessions_user_id_idx ON refresh_sessions(user_id);
CREATE UNIQUE INDEX refresh_sessions_active_family_key ON refresh_sessions(family_id)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;
