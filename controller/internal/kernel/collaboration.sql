CREATE TABLE IF NOT EXISTS aib_work_cases (
    id text PRIMARY KEY,
    project_id text NOT NULL,
    title text NOT NULL,
    objective text NOT NULL,
    priority text NOT NULL CHECK (priority IN ('P0','P1','P2','P3')),
    max_sessions integer NOT NULL CONSTRAINT aib_work_case_limit CHECK (max_sessions BETWEEN 0 AND 128),
    status text NOT NULL CHECK (status IN ('open','active','paused','succeeded','canceled')),
    version bigint NOT NULL DEFAULT 1,
    owner_session_id text,
    source_session_id text,
    workspace_id text,
    parent_case_id text,
    created_by text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (project_id,id),
    FOREIGN KEY (project_id,parent_case_id) REFERENCES aib_work_cases(project_id,id)
);
CREATE INDEX IF NOT EXISTS aib_work_board ON aib_work_cases(project_id,updated_at DESC);
ALTER TABLE aib_work_cases ADD COLUMN IF NOT EXISTS owner_resident_id text;
CREATE INDEX IF NOT EXISTS aib_work_resident_owners ON aib_work_cases(owner_resident_id,id)
    WHERE owner_resident_id IS NOT NULL AND status IN ('open','active','paused');

CREATE TABLE IF NOT EXISTS aib_work_sessions (
    case_id text NOT NULL REFERENCES aib_work_cases(id),
    session_id text NOT NULL,
    joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (case_id,session_id)
);

CREATE TABLE IF NOT EXISTS aib_work_tasks (
    case_id text NOT NULL REFERENCES aib_work_cases(id),
    id text NOT NULL,
    title text NOT NULL,
    acceptance text NOT NULL,
    assignee_session_id text,
    version bigint NOT NULL DEFAULT 1,
    state text NOT NULL CHECK (state IN ('open','working','in_review','changes_requested','done','canceled')),
    reviewers jsonb NOT NULL DEFAULT '[]',
    current_submission_id text,
    origin_review_id text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (case_id,id),
    FOREIGN KEY (case_id,assignee_session_id) REFERENCES aib_work_sessions
);
CREATE INDEX IF NOT EXISTS aib_work_findings ON aib_work_tasks(case_id,origin_review_id);
CREATE INDEX IF NOT EXISTS aib_work_mine ON aib_work_tasks(case_id,assignee_session_id,id)
    WHERE state IN ('working','changes_requested');

CREATE TABLE IF NOT EXISTS aib_work_dependencies (
    case_id text NOT NULL,
    task_id text NOT NULL,
    prerequisite_id text NOT NULL,
    PRIMARY KEY (case_id,task_id,prerequisite_id),
    FOREIGN KEY (case_id,task_id) REFERENCES aib_work_tasks,
    FOREIGN KEY (case_id,prerequisite_id) REFERENCES aib_work_tasks,
    CHECK (task_id <> prerequisite_id)
);

CREATE INDEX IF NOT EXISTS aib_work_downstream ON aib_work_dependencies(case_id,prerequisite_id,task_id);
CREATE TABLE IF NOT EXISTS aib_work_submissions (
    case_id text NOT NULL,
    task_id text NOT NULL,
    id text NOT NULL,
    revision integer NOT NULL,
    artifact_ref text NOT NULL,
    summary text NOT NULL,
    submitted_by text NOT NULL,
    resolves text[] NOT NULL,
    requirements jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (case_id,task_id,id),
    UNIQUE (case_id,task_id,revision),
    FOREIGN KEY (case_id,task_id) REFERENCES aib_work_tasks,
    FOREIGN KEY (case_id,submitted_by) REFERENCES aib_work_sessions
);

CREATE TABLE IF NOT EXISTS aib_work_reviews (
    case_id text NOT NULL,
    task_id text NOT NULL,
    submission_id text NOT NULL,
    id text NOT NULL,
    requirement_key text NOT NULL,
    original_session_id text NOT NULL,
    assigned_session_id text NOT NULL,
    assignment_rev bigint NOT NULL DEFAULT 1,
    status text NOT NULL CHECK (status IN ('pending','approved','changes_requested','superseded')),
    summary text NOT NULL DEFAULT '',
    decided_at timestamptz,
    PRIMARY KEY (case_id,id),
    UNIQUE (case_id,task_id,submission_id,requirement_key),
    FOREIGN KEY (case_id,task_id,submission_id) REFERENCES aib_work_submissions,
    FOREIGN KEY (case_id,original_session_id) REFERENCES aib_work_sessions,
    FOREIGN KEY (case_id,assigned_session_id) REFERENCES aib_work_sessions
);
CREATE INDEX IF NOT EXISTS aib_work_pending_reviews ON aib_work_reviews(case_id,assigned_session_id,task_id)
    WHERE status='pending';
DO $links$
BEGIN
IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='aib_work_tasks'::regclass AND conname='aib_work_current') THEN
    ALTER TABLE aib_work_tasks ADD CONSTRAINT aib_work_current
        FOREIGN KEY (case_id,id,current_submission_id) REFERENCES aib_work_submissions,
        ADD CONSTRAINT aib_work_origin FOREIGN KEY (case_id,origin_review_id) REFERENCES aib_work_reviews;
END IF;
END $links$;

CREATE TABLE IF NOT EXISTS aib_work_events (
    case_id text NOT NULL REFERENCES aib_work_cases(id),
    seq bigint NOT NULL,
    actor_user_id text NOT NULL,
    actor_session_id text NOT NULL,
    kind text NOT NULL,
    subject_id text NOT NULL,
    payload jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (case_id,seq)
);

CREATE TABLE IF NOT EXISTS aib_work_notices (
    case_id text NOT NULL,
    seq bigint NOT NULL,
    recipient_session_id text NOT NULL,
    kind text NOT NULL,
    task_id text NOT NULL DEFAULT '',
    submission_id text NOT NULL DEFAULT '',
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','superseded','failed')),
    not_before timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    PRIMARY KEY (case_id,seq,recipient_session_id),
    FOREIGN KEY (case_id,seq) REFERENCES aib_work_events,
    FOREIGN KEY (case_id,recipient_session_id) REFERENCES aib_work_sessions
);
CREATE INDEX IF NOT EXISTS aib_work_pending ON aib_work_notices(not_before,case_id) WHERE status='pending';
ALTER TABLE aib_work_notices ADD COLUMN IF NOT EXISTS delivery_id text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS aib_work_unrouted ON aib_work_notices(not_before,case_id) WHERE status='pending' AND delivery_id='';
CREATE INDEX IF NOT EXISTS aib_work_task_notices ON aib_work_notices(case_id,task_id)
    WHERE status IN ('pending','sent');
CREATE INDEX IF NOT EXISTS aib_work_assignments ON aib_work_notices(case_id,seq)
    WHERE kind='task_assigned' AND status='sent';

-- Sent means handed to the inbox. Supersession can still cancel an unbound envelope.
CREATE OR REPLACE VIEW aib_cp_obsolete_work AS
    SELECT case_id,seq,recipient_session_id AS session_id FROM aib_work_notices WHERE status='superseded';

CREATE OR REPLACE VIEW aib_cp_work_schedule AS
    SELECT c.id AS case_id,c.project_id,s.session_id,c.priority,c.max_sessions,c.status
    FROM aib_work_cases c JOIN aib_work_sessions s ON c.id=s.case_id;
