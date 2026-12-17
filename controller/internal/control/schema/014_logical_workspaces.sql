-- Logical identities survive the removal of their last physical directory.
CREATE TABLE aib_cp_logical_workspaces (
    project_id text NOT NULL,
    id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('main','branch')),
    name text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (project_id,id)
);
CREATE UNIQUE INDEX idx_aib_cp_logical_main ON aib_cp_logical_workspaces(project_id) WHERE kind='main';

CREATE FUNCTION aib_cp_logical_id(project text, branch_workspace text DEFAULT '') RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT 'lws_' || left(encode(sha256(convert_to(
        CASE WHEN branch_workspace='' THEN 'main:' || project ELSE 'branch:' || branch_workspace END,
        'UTF8')), 'hex'),32)
$$;

ALTER TABLE aib_cp_workspaces ADD COLUMN logical_workspace_id text,
    ADD COLUMN auto_directory boolean NOT NULL DEFAULT false;
INSERT INTO aib_cp_logical_workspaces(project_id,id,kind,name,created_at)
    SELECT id,aib_cp_logical_id(id),'main','Main',created_at FROM aib_cp_projects;
INSERT INTO aib_cp_logical_workspaces(project_id,id,kind,name,created_at)
    SELECT project_id,aib_cp_logical_id(project_id,id),'branch',coalesce(record#>>'{workspace,name}',id),updated_at
    FROM aib_cp_workspaces WHERE project_id<>'' AND record#>>'{workspace,kind}'='branch';
UPDATE aib_cp_workspaces w
    SET logical_workspace_id=aib_cp_logical_id(project_id,
        CASE WHEN record#>>'{workspace,kind}'='branch' THEN id ELSE '' END)
    WHERE project_id<>'' AND EXISTS(SELECT 1 FROM aib_cp_projects p WHERE p.id=w.project_id);
ALTER TABLE aib_cp_workspaces ADD FOREIGN KEY(project_id,logical_workspace_id)
    REFERENCES aib_cp_logical_workspaces(project_id,id);
CREATE UNIQUE INDEX idx_aib_cp_auto_replica ON aib_cp_workspaces(project_id,machine_id,logical_workspace_id)
    WHERE auto_directory AND NOT deleted;

-- Automatic Locations are internal containers. Only the individual workspace
-- rows grant access, never their common parent or a sibling's directory.
CREATE VIEW aib_cp_bound_locations AS
    SELECT id,project_id,machine_id,record,updated_at FROM aib_cp_locations
    WHERE record->>'autoDirectory' IS DISTINCT FROM 'true';
CREATE UNIQUE INDEX idx_aib_cp_auto_location ON aib_cp_locations(project_id,machine_id)
    WHERE record->>'autoDirectory'='true';
