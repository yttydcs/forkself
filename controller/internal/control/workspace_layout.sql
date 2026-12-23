CREATE TABLE IF NOT EXISTS aib_cp_workspace_layouts (
    user_id text PRIMARY KEY REFERENCES aib_cp_users(id) ON DELETE CASCADE,
    revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    tab_order text[] NOT NULL CHECK (cardinality(tab_order) BETWEEN 1 AND 1000),
    active_tab_id text NOT NULL CHECK (active_tab_id = ANY(tab_order)),
    total_bytes integer NOT NULL CHECK (total_bytes BETWEEN 1 AND 67108864)
);

-- NULL is a workspace whose sidebar has never been saved. An explicit {}
-- resets saved preferences and must still reach other devices.
ALTER TABLE aib_cp_workspace_layouts ADD COLUMN IF NOT EXISTS sidebar text
    CHECK (octet_length(sidebar) BETWEEN 2 AND 262144);

CREATE TABLE IF NOT EXISTS aib_cp_workspace_tabs (
    user_id text NOT NULL REFERENCES aib_cp_workspace_layouts(user_id) ON DELETE CASCADE,
    tab_id text NOT NULL,
    revision bigint NOT NULL,
    content text NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
    PRIMARY KEY (user_id,tab_id)
);

-- A tab, split or pane can move between tabs in a single patch. Keep the
-- uniqueness check indexed so saving one tab never reads other tab bodies.
CREATE TABLE IF NOT EXISTS aib_cp_workspace_layout_ids (
    user_id text NOT NULL,
    tab_id text NOT NULL,
    node_id text NOT NULL,
    PRIMARY KEY (user_id,node_id),
    FOREIGN KEY (user_id,tab_id) REFERENCES aib_cp_workspace_tabs(user_id,tab_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS aib_cp_workspace_layout_ids_by_tab ON aib_cp_workspace_layout_ids(user_id,tab_id);
