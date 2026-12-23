CREATE TABLE aib_cp_session_capabilities (
    grant_id TEXT NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
    parent_grant_id TEXT REFERENCES aib_cp_session_capabilities(grant_id) ON DELETE CASCADE,
    delegated_by TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL REFERENCES aib_cp_users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    subject_kind TEXT NOT NULL CHECK (subject_kind IN ('session','resident')),
    subject_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    granted_by TEXT NOT NULL REFERENCES aib_cp_users(id) ON DELETE CASCADE,
    granted_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ,
    bound_session_id TEXT NOT NULL DEFAULT '',
    bound_epoch BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY(owner_id,project_id,subject_kind,subject_id,capability),
    CHECK ((parent_grant_id IS NULL) = (delegated_by='')),
    CHECK (parent_grant_id IS DISTINCT FROM grant_id)
);
CREATE INDEX aib_cp_session_capabilities_parent ON aib_cp_session_capabilities(parent_grant_id)
    WHERE parent_grant_id IS NOT NULL;

-- Preserve the remaining time of approvals issued before the grant registry.
-- The messaging module is optional and may not be installed on a fresh database.
DO $$
BEGIN
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema=current_schema()
               AND table_name='aib_interactions' AND column_name='event_type') THEN
        INSERT INTO aib_cp_session_capabilities
            (owner_id, project_id, subject_kind, subject_id, capability, granted_by,
             granted_at, expires_at, bound_session_id, bound_epoch)
        SELECT DISTINCT ON (s.id) s.owner_id, s.project_id,
            CASE WHEN coalesce(s.resident_id, '')='' THEN 'session' ELSE 'resident' END,
            coalesce(nullif(s.resident_id,''),s.id), 'automation_config', s.owner_id,
            (i.resolution->>'resolvedAt')::timestamptz,
            (i.resolution->>'resolvedAt')::timestamptz + interval '1 hour', s.id, s.resident_epoch
        FROM aib_interactions i JOIN aib_cp_sessions s ON i.subject_id=s.id
        WHERE i.subject_kind='session' AND i.owner_id=s.owner_id AND i.project_id=s.project_id
          AND i.scope=CASE WHEN s.project_id='' THEN 'personal' ELSE 'project' END
          AND i.interaction_kind='decision' AND i.event_type='session.configuration.requested'
          AND i.status='resolved' AND left(i.request_ref,4)='cfg_' AND NOT (i.details ? 'capability')
          AND i.details->>'configurationAction'='access'
          AND i.details->>'requesterResidentId'=coalesce(s.resident_id,'')
          AND i.details->>'requesterEpoch'=s.resident_epoch::text
          AND i.resolution->>'actorUserId'=s.owner_id AND i.resolution->>'via'='web'
          AND i.resolution->>'optionId'='allow' AND (i.resolution->>'resolvedAt')::timestamptz>now()-interval '1 hour'
          AND (coalesce(s.resident_id,'')='' OR EXISTS (
              SELECT FROM aib_cp_resident_agents a WHERE a.id=s.resident_id AND a.active_session_id=s.id AND a.epoch=s.resident_epoch))
        ORDER BY s.id, (i.resolution->>'resolvedAt')::timestamptz DESC;
    END IF;
END $$;
