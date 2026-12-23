-- A file can occur in several conversations. Feedback never crosses that boundary.
CREATE TABLE aib_cp_attachment_notes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES aib_cp_sessions(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    invite_id TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    quote TEXT NOT NULL DEFAULT '' CHECK (char_length(quote) <= 500),
    region JSONB,
    created_at TIMESTAMPTZ NOT NULL,
    resolved BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX aib_cp_attachment_notes_target
    ON aib_cp_attachment_notes (session_id, asset_id, created_at, id);

CREATE TABLE aib_cp_attachment_invites (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES aib_cp_sessions(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('project','public')),
    audience TEXT NOT NULL CHECK (audience IN ('all','members')),
    member_ids TEXT[] NOT NULL,
    permission TEXT NOT NULL CHECK (permission IN ('view','comment')),
    content_mode TEXT NOT NULL CHECK (content_mode IN ('live','snapshot')),
    snapshot_notes JSONB,
    max_views INTEGER CHECK (max_views BETWEEN 1 AND 1000000),
    view_count BIGINT NOT NULL DEFAULT 0 CHECK (view_count >= 0 AND view_count <= max_views),
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CHECK (scope <> 'project' OR project_id <> ''),
    CHECK ((audience='all' AND cardinality(member_ids)=0) OR
           (scope='project' AND audience='members' AND cardinality(member_ids) BETWEEN 1 AND 256)),
    CHECK ((content_mode='live' AND snapshot_notes IS NULL) OR
           (content_mode='snapshot' AND permission='view' AND snapshot_notes IS NOT NULL))
);

CREATE INDEX aib_cp_attachment_invites_target
    ON aib_cp_attachment_invites (session_id, asset_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE aib_cp_attachment_views (
    invite_id TEXT NOT NULL REFERENCES aib_cp_attachment_invites(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL,
    client_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (invite_id, actor_id, client_hash)
);
