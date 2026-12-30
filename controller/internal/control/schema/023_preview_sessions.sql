ALTER TABLE aib_cp_preview_plugins
    ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT '';

CREATE TABLE aib_cp_preview_sessions (
    id text PRIMARY KEY CHECK (id ~ '^psess_[0-9a-f]{32}$'),
    scope text NOT NULL CHECK (scope IN ('project', 'machine', 'personal')),
    owner_id text NOT NULL REFERENCES aib_cp_users(id) ON DELETE CASCADE,
    project_id text REFERENCES aib_cp_projects(id) ON DELETE CASCADE,
    machine_id text REFERENCES aib_cp_machines(id) ON DELETE CASCADE,
    source_kind text NOT NULL CHECK (source_kind IN ('url', 'asset', 'workspace_file')),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    url text NOT NULL DEFAULT '' CHECK (octet_length(url) <= 4096),
    asset_id text NOT NULL DEFAULT '' CHECK (length(asset_id) <= 128),
    asset_name text NOT NULL DEFAULT '' CHECK (length(asset_name) <= 255),
    asset_media_type text NOT NULL DEFAULT '' CHECK (length(asset_media_type) <= 255),
    asset_size bigint NOT NULL DEFAULT 0 CHECK (asset_size >= 0),
    asset_previewable boolean NOT NULL DEFAULT false,
    asset_sha256 text NOT NULL DEFAULT '',
    workspace_cwd text NOT NULL DEFAULT '' CHECK (length(workspace_cwd) <= 4096),
    workspace_path text NOT NULL DEFAULT '' CHECK (length(workspace_path) <= 2048),
    plugin_id text NOT NULL DEFAULT '' CHECK (length(plugin_id) <= 128),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (
        (scope = 'project' AND project_id IS NOT NULL) OR
        (scope = 'machine' AND project_id IS NULL AND machine_id IS NOT NULL) OR
        (scope = 'personal' AND project_id IS NULL AND machine_id IS NULL)
    ),
    CHECK (
        (source_kind = 'url' AND octet_length(url) >= 8) OR
        (source_kind = 'asset' AND length(asset_id) > 0) OR
        (source_kind = 'workspace_file' AND machine_id IS NOT NULL AND length(workspace_cwd) > 0 AND length(workspace_path) > 0)
    )
);

CREATE INDEX idx_aib_cp_preview_sessions_project ON aib_cp_preview_sessions(project_id, created_at, id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_aib_cp_preview_sessions_machine ON aib_cp_preview_sessions(owner_id, machine_id, created_at, id) WHERE scope = 'machine';
CREATE INDEX idx_aib_cp_preview_sessions_personal ON aib_cp_preview_sessions(owner_id, created_at, id) WHERE scope = 'personal';
CREATE INDEX idx_aib_cp_preview_sessions_asset ON aib_cp_preview_sessions(asset_id) WHERE asset_id <> '';
