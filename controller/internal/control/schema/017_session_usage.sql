-- Small projection of execution telemetry. Context-window snapshots and
-- transcript payloads are deliberately excluded. Attribution is immutable.
CREATE TABLE aib_cp_session_usage (
    session_id text NOT NULL REFERENCES aib_cp_sessions(id) ON DELETE CASCADE,
    project_id text NOT NULL,
    owner_id text NOT NULL,
    work_case_id text NOT NULL,
    resident_id text NOT NULL,
    model_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('tokens','run','tool','tool_failed','turn_failed')),
    observed_at timestamptz NOT NULL,
    finished_at timestamptz,
    usage_id text,
    input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    cached_tokens bigint NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
    cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
    output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    CHECK (finished_at IS NULL OR kind = 'run' AND finished_at >= observed_at)
);
CREATE INDEX aib_cp_usage_scope_time ON aib_cp_session_usage(project_id,owner_id,observed_at);
CREATE INDEX aib_cp_usage_by_session ON aib_cp_session_usage(session_id);
CREATE UNIQUE INDEX aib_cp_usage_response ON aib_cp_session_usage(session_id,usage_id) WHERE usage_id IS NOT NULL;
CREATE UNIQUE INDEX aib_cp_usage_active ON aib_cp_session_usage(session_id) WHERE kind='run' AND finished_at IS NULL;
CREATE INDEX aib_cp_usage_span_end ON aib_cp_session_usage(project_id,owner_id,finished_at) WHERE kind='run';

-- Node status transitions are timed by the event writer. A controller-side
-- stop (loss of a machine, archive, cancellation) may have no closing event.
-- Binding a running creator to its Case can also occur between Node events.
CREATE FUNCTION aib_cp_finish_session_usage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    boundary timestamptz;
    prior aib_cp_session_usage%ROWTYPE;
BEGIN
    boundary := CASE WHEN NEW.updated_at IS DISTINCT FROM OLD.updated_at
                     THEN NEW.updated_at ELSE statement_timestamp() END;
    UPDATE aib_cp_session_usage SET finished_at=greatest(observed_at,boundary)
    WHERE session_id=NEW.id AND kind='run' AND finished_at IS NULL
    RETURNING * INTO prior;
    IF FOUND AND NEW.status='running' AND NEW.archived_at IS NULL AND OLD.execution_epoch=NEW.execution_epoch THEN
        INSERT INTO aib_cp_session_usage
            (session_id,project_id,owner_id,work_case_id,resident_id,model_id,kind,observed_at)
        VALUES (NEW.id,NEW.project_id,NEW.owner_id,NEW.work_case_id,coalesce(NEW.resident_id,''),
                prior.model_id,'run',prior.finished_at);
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER aib_cp_stop_usage AFTER UPDATE OF status,archived_at,execution_epoch,work_case_id,resident_id ON aib_cp_sessions
    FOR EACH ROW WHEN (OLD.status='running' AND
        (NEW.status<>'running' OR NEW.archived_at IS NOT NULL OR OLD.execution_epoch<>NEW.execution_epoch OR
         OLD.work_case_id IS DISTINCT FROM NEW.work_case_id OR OLD.resident_id IS DISTINCT FROM NEW.resident_id))
    EXECUTE FUNCTION aib_cp_finish_session_usage();
