-- Public handles must be independent of the cookie and its lookup hash.
ALTER TABLE aib_cp_account_sessions
    ADD COLUMN id TEXT NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
    ADD COLUMN created_at TIMESTAMPTZ,
    ADD COLUMN remember_me BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN device_name TEXT NOT NULL DEFAULT '';

UPDATE aib_cp_account_sessions SET created_at=updated_at;
ALTER TABLE aib_cp_account_sessions
    ALTER COLUMN created_at SET NOT NULL,
    ALTER COLUMN created_at SET DEFAULT now();
