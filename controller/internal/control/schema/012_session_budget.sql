CREATE TABLE aib_cp_session_budgets (
    scope text NOT NULL CHECK (scope IN ('user','project')),
    scope_id text NOT NULL CHECK (scope_id <> ''),
    max_sessions integer NOT NULL CHECK (max_sessions BETWEEN 0 AND 1024),
    foreground_reserve integer NOT NULL CHECK (foreground_reserve BETWEEN 0 AND greatest(max_sessions-1,0)),
    max_per_account integer NOT NULL CHECK (max_per_account BETWEEN 0 AND 1024),
    PRIMARY KEY (scope,scope_id)
);

-- Reading and admitting work must agree even before the first settings save.
-- Both scopes default to unlimited. An explicit zero remains configured until reset.
CREATE FUNCTION aib_cp_effective_budgets(uid text, pid text)
 RETURNS TABLE(scope text,scope_id text,max_sessions integer,foreground_reserve integer,
               max_per_account integer,default_max integer,configured boolean) LANGUAGE sql STABLE AS $$
 SELECT v.scope,v.scope_id,coalesce(b.max_sessions,v.default_max),
        coalesce(b.foreground_reserve,0),coalesce(b.max_per_account,0),v.default_max,b.scope_id IS NOT NULL
 FROM (VALUES ('user',uid,0),('project',pid,0)) AS v(scope,scope_id,default_max)
 LEFT JOIN aib_cp_session_budgets b USING(scope,scope_id)
 WHERE v.scope_id<>''
$$;

-- A session can serve multiple Cases. Only the current turn owns a slot.
ALTER TABLE aib_cp_sessions ADD COLUMN work_case_id text NOT NULL DEFAULT '',
    ADD COLUMN background_turn boolean NOT NULL DEFAULT false;
ALTER TABLE aib_cp_session_inbox ADD COLUMN queued_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX aib_cp_slot_case ON aib_cp_sessions(work_case_id)
    WHERE archived_at IS NULL AND work_case_id<>'';
CREATE INDEX aib_cp_inbox_case ON aib_cp_session_inbox((record#>>'{attributes,workCaseId}'),session_id)
    WHERE command_id IS NULL AND record->>'source'='work_case';
CREATE INDEX aib_cp_pending_turn ON aib_cp_commands(session_id,session_epoch)
    WHERE kind='message' AND result IS NULL AND NOT retired;

-- The optional collaboration schema supplies this projection when installed.
CREATE VIEW aib_cp_obsolete_work AS
    SELECT NULL::text case_id,NULL::bigint seq,NULL::text session_id WHERE false;
CREATE VIEW aib_cp_work_schedule AS
    SELECT NULL::text case_id,NULL::text project_id,NULL::text session_id,
           NULL::text priority,NULL::integer max_sessions,NULL::text status WHERE false;

CREATE VIEW aib_cp_session_slots AS
 SELECT s.id,s.owner_id,s.project_id,s.work_case_id,s.background_turn,b.account_id
 FROM aib_cp_sessions s LEFT JOIN aib_cp_account_bindings b
 ON b.machine_id=coalesce(s.worker_machine_id,s.machine_id) AND b.harness_id=s.harness_id AND b.purpose='default'
 WHERE s.archived_at IS NULL AND NOT coalesce((s.meta->>'hibernated')::boolean,false)
 AND (s.status='running' OR (s.status='opening' AND s.instance_id<>'')
      OR (s.status='idle' AND EXISTS(SELECT FROM aib_cp_commands c WHERE c.session_id=s.id
          AND c.session_epoch=s.execution_epoch AND c.kind='message' AND c.result IS NULL AND NOT c.retired))
      OR (s.status='waiting_permission' AND NOT EXISTS(
          SELECT FROM aib_cp_session_permissions p WHERE p.session_id=s.id)));

CREATE FUNCTION aib_cp_budget_reason(sid text, work_id text, background boolean, delegated_by text DEFAULT '')
 RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
    uid text; pid text; account text; cap integer; phase text;
    budget record; used integer; automated integer; on_account integer;
BEGIN
    SELECT s.owner_id,s.project_id,b.account_id INTO STRICT uid,pid,account
    FROM aib_cp_sessions s LEFT JOIN aib_cp_account_bindings b
      ON b.machine_id=coalesce(s.worker_machine_id,s.machine_id) AND b.harness_id=s.harness_id AND b.purpose='default'
    WHERE s.id=sid;
    IF work_id<>'' THEN
        SELECT max_sessions,status INTO cap,phase FROM aib_cp_work_schedule
          WHERE project_id=pid AND case_id=work_id AND session_id=coalesce(nullif(delegated_by,''),sid);
        IF phase='paused' THEN RETURN 'CASE_PAUSED'; END IF;
        IF phase IS NULL OR phase NOT IN ('open','active') THEN RETURN 'CASE_INACTIVE'; END IF;
        IF cap>0 AND (SELECT count(*) FROM aib_cp_session_slots WHERE work_case_id=work_id AND id<>sid)>=cap
          THEN RETURN 'CASE_LIMIT'; END IF;
    END IF;
    FOR budget IN SELECT * FROM aib_cp_effective_budgets(uid,pid)
        WHERE max_sessions>0 OR max_per_account>0 ORDER BY scope
    LOOP
        SELECT count(*),count(*) FILTER (WHERE background_turn),count(*) FILTER (WHERE account_id=account)
          INTO used,automated,on_account FROM aib_cp_session_slots
          WHERE id<>sid AND CASE WHEN budget.scope='user' THEN owner_id=uid ELSE project_id=pid END;
        IF budget.max_sessions>0 AND used>=budget.max_sessions THEN RETURN upper(budget.scope)||'_LIMIT'; END IF;
        IF background AND budget.foreground_reserve>0 AND automated>=budget.max_sessions-budget.foreground_reserve
          THEN RETURN 'FOREGROUND_RESERVED'; END IF;
        IF account<>'' AND budget.max_per_account>0 AND on_account>=budget.max_per_account
          THEN RETURN 'ACCOUNT_LIMIT'; END IF;
    END LOOP;
    RETURN '';
END $$;

CREATE VIEW aib_cp_inbox_schedule AS
 SELECT i.session_id,i.id,i.ord,i.work_id,i.background,
        -- Age background work one tier every five minutes. FIFO breaks ties.
        CASE WHEN NOT i.background THEN -1 ELSE greatest(0,
          coalesce(right(w.priority,1)::integer,2) - floor(extract(epoch FROM now()-i.queued_at)/300)::integer) END AS priority,
        aib_cp_budget_reason(i.session_id,i.work_id,i.background) AS reason
 FROM (
    SELECT session_id,id,ord,queued_at,
      CASE WHEN record->>'source'='work_case' THEN record#>>'{attributes,workCaseId}' ELSE '' END AS work_id,
      coalesce(record->>'source','')<>'web' AND NOT record?'message' AS background
    FROM aib_cp_session_inbox WHERE command_id IS NULL
 ) i LEFT JOIN aib_cp_work_schedule w ON w.case_id=i.work_id AND w.session_id=i.session_id;

-- Selection is advisory. The final command admission rechecks the binding
-- under the scope locks, after account synchronization has completed.
CREATE FUNCTION aib_cp_account_available(uid text,pid text,account text)
 RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT NOT EXISTS(
    SELECT FROM aib_cp_session_budgets b
    WHERE b.max_per_account>0 AND ((b.scope='user' AND b.scope_id=uid) OR (b.scope='project' AND b.scope_id=pid))
      AND (SELECT count(*) FROM aib_cp_session_slots a WHERE a.account_id=account
           AND CASE WHEN b.scope='user' THEN a.owner_id=uid ELSE a.project_id=pid END)>=b.max_per_account
 )
$$;
