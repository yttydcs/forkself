CREATE TABLE aib_cp_preview_plugins (
    user_id text NOT NULL REFERENCES aib_cp_users(id) ON DELETE CASCADE,
    id text NOT NULL CHECK (length(id) BETWEEN 1 AND 64),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    version text NOT NULL CHECK (length(version) BETWEEN 1 AND 32),
    extensions text[] NOT NULL CHECK (cardinality(extensions) BETWEEN 1 AND 16),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    enabled boolean NOT NULL,
    html text NOT NULL CHECK (octet_length(html) BETWEEN 1 AND 1048576),
    PRIMARY KEY (user_id, id)
);
