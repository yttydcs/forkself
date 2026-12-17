-- A baseline is scoped to two physical copies, never to a branch name or wall clock.
CREATE TABLE aib_cp_file_baselines (
    project_id text NOT NULL,
    replica_a text NOT NULL,
    replica_b text NOT NULL,
    path text NOT NULL,
    sha256 text NOT NULL,
    PRIMARY KEY (project_id, replica_a, replica_b, path)
);

CREATE TABLE aib_cp_file_deliveries (
    id text PRIMARY KEY,
    project_id text NOT NULL,
    owner_id text NOT NULL,
    source_session_id text NOT NULL,
    source_replica text NOT NULL,
    recipient_id text NOT NULL,
    name text NOT NULL,
    file_count integer NOT NULL,
    total_bytes bigint NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz,
    CHECK ((recipient_id = '') = (expires_at IS NULL))
);
CREATE INDEX aib_cp_delivery_inbox ON aib_cp_file_deliveries(project_id, recipient_id, created_at DESC);
CREATE INDEX aib_cp_delivery_expiry ON aib_cp_file_deliveries(expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE aib_cp_delivery_files (
    delivery_id text NOT NULL REFERENCES aib_cp_file_deliveries(id) ON DELETE CASCADE,
    path text NOT NULL,
    size_bytes bigint NOT NULL,
    sha256 text NOT NULL,
    asset_id text,
    sealed bytea,
    CHECK ((asset_id IS NULL) <> (sealed IS NULL)),
    PRIMARY KEY(delivery_id,path)
);
