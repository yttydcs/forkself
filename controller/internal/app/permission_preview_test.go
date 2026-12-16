package app

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/control"
	"github.com/yttydcs/forkself/controller/internal/control/schema"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func TestAppPostgresPermissionPreviewOutbox(t *testing.T) {
	ctx := t.Context()
	pool, err := pgxpool.New(ctx, testkit.Postgres(t))
	require(t, err)
	defer pool.Close()
	require(t, schema.Migrate(ctx, pool))
	store, err := messaging.Open(pool, false, time.Now, messaging.Control{})
	require(t, err)
	defer store.Close()
	// Drive a single real flush with the scheduler stopped so we can inspect rollback.
	m := messagePorts{app: &App{data: pool, control: &control.Service{Sessions: sessions.New(pool, nil)}}, store: store}
	preview := `{"command":"write_file","content":"` + strings.Repeat("x", 59000)
	_, err = pool.Exec(ctx, `INSERT INTO aib_cp_session_message_outbox
		(session_id,row_key,project_id,owner_id,title,scope,resident_id,payload) VALUES
		('s1','first','p','u','','project','','{"kind":"permission_open","options":[{"id":"allow_once","name":"Allow once","kind":"allow_once"}],"requestId":"first","details":{"path":"kept"}}'),
		('s1','write','p','u','','project','',jsonb_build_object('kind','permission_open','requestId','write','options','[{"id":"allow_once","name":"Allow once","kind":"allow_once"}]'::jsonb,'details',$1::text)),
		('s1','reply','p','u','','project','','{"kind":"permission_resolved","requestId":"write","optionId":"allow_once"}'),
		('s2','last','p','u','','project','','{"kind":"permission_open","options":[{"id":"allow_once","name":"Allow once","kind":"allow_once"}],"requestId":"last"}')`, preview)
	require(t, err)

	flushErr := m.flushSessionOutbox(ctx)
	var pending, projected int
	require(t, pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM aib_cp_session_message_outbox),
		(SELECT count(*) FROM aib_interactions)`).Scan(&pending, &projected))
	if flushErr != nil || pending != 0 || projected != 3 {
		t.Fatalf("pending=%d projected=%d flush=%v", pending, projected, flushErr)
	}
	t.Logf("pending=%d projected=%d", pending, projected)
	var ok bool
	require(t, pool.QueryRow(ctx, `SELECT
		EXISTS(SELECT FROM aib_interactions WHERE request_ref='first' AND details->>'path'='kept') AND
		EXISTS(SELECT FROM aib_interactions WHERE request_ref='write' AND status='resolved' AND details->>'preview'=$1) AND
		EXISTS(SELECT FROM aib_interactions WHERE subject_id='s2' AND request_ref='last' AND status='open')`, preview).Scan(&ok))
	if !ok {
		t.Fatal("lost permission details, response order or following session")
	}

	// Only a permission preview may be a string. Other contract errors must abort the batch.
	for _, bad := range []string{
		`{"kind":"permission_open","requestId":"bad","details":42}`,
		`{"kind":"session.failed","details":"wrong type"}`,
		`{"kind":"permission_open","details":"preview","options":true}`,
	} {
		_, err := pool.Exec(ctx, `INSERT INTO aib_cp_session_message_outbox
			(session_id,row_key,project_id,owner_id,title,scope,resident_id,payload)
			VALUES ('s1','bad','p','u','','project','',$1::jsonb)
			ON CONFLICT(session_id,row_key) DO UPDATE SET payload=EXCLUDED.payload`, bad)
		require(t, err)
		var typeErr *json.UnmarshalTypeError
		if err := m.flushSessionOutbox(ctx); !errors.As(err, &typeErr) {
			t.Fatalf("expected type error for %s, got %v", bad, err)
		}
		require(t, pool.QueryRow(ctx, "SELECT count(*) FROM aib_cp_session_message_outbox").Scan(&pending))
		if pending != 1 {
			t.Fatal("discarded invalid payload")
		}
	}
}
