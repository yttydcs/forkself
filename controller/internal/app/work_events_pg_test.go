package app

import (
	"fmt"
	"strings"
	"testing"
)

func TestWorkEventDeliveryGuards(t *testing.T) {
	a, user, node, _, _, project, open := setupWorkProject(t)
	ctx := t.Context()
	lead, secret := open("Lead")
	dev, devSecret := open("Staff")
	watcher, _ := open("Watch")
	// Advance the production event worker by hand to exercise pause, reassignment
	// and several completions while the owner's first wake-up is still unbound.
	a.cancel()
	a.workers.Wait()
	a.messageStore.Close()
	const base = "/api/v1/runtime/work-cases"
	seq := 0
	post := func(path, body, token string, status int) map[string]any {
		t.Helper()
		seq++
		_, data := node.request("POST", base+path+"?result=compact", body, token, fmt.Sprintf("6a32d050-cb82-470b-9f44-%012d", seq), status)
		return data
	}
	pump := func() {
		t.Helper()
		for i := 0; i < 30; i++ {
			ok, err := a.messageStore.DeliverNextEvent(ctx)
			require(t, err)
			if !ok {
				return
			}
		}
		t.Fatal("queue did not drain")
	}
	inbox := func(target string, want int, fragment string) {
		t.Helper()
		got, err := a.control.Sessions.Inbox(ctx, target, 20)
		require(t, err)
		if len(got) != want || want > 0 && !strings.Contains(got[0].Text, fragment) {
			t.Fatalf("expected %d inbox entries containing %q, got %+v", want, fragment, got)
		}
	}
	created := post("", `{"title":"Messaging","objective":"Test late delivery"}`, secret, 201)
	id := created["case"].(map[string]any)["id"].(string)
	path := "/" + id
	var source string
	require(t, a.state.QueryRow(ctx, `select id from aib_event_sources where project_id=$1 and origin_kind='work_case'`, project).Scan(&source))
	user.account("/api/v1/event-sources/"+source+"/emit", `{"summary":"forged"}`, 403)
	user.account("/api/v1/event-sources/"+source+"/delete", `{}`, 403)
	_, err := a.state.Exec(ctx, `insert into aib_event_subscriptions (id,source_id,scope,project_id,name,authorized_by,target_kind,target_id,created_at,updated_at)
 select 'sub_'||s.id,$1,'project',s.project_id,'Watch',s.owner_id,'session',s.id,now(),now() from aib_cp_sessions s where s.id in ($2,$3)`, source, dev, watcher)
	require(t, err)
	assign := func() string {
		t.Helper()
		data := post(path+"/tasks", fmt.Sprintf(`{"title":"Internal details","assigneeSessionId":%q}`, dev), secret, 200)
		return data["tasks"].([]any)[0].(map[string]any)["id"].(string)
	}
	first := assign()
	var deliveries, watchers int
	require(t, a.state.QueryRow(ctx, `select count(*),count(*) filter(where d.target_id=$2) from aib_event_deliveries d join aib_events e on e.id=d.event_id where e.subject_id=$1 and e.event_type='work_case.task.created' and e.payload::text not like '%Internal details%'`, id, watcher).Scan(&deliveries, &watchers))
	if deliveries != 2 || watchers != 1 {
		t.Fatal("role and subscription matching", deliveries, watchers)
	}
	_, err = a.state.Exec(ctx, `delete from aib_event_subscriptions where source_id=$1`, source)
	require(t, err)
	post(path+"/manage", `{"action":"pause","expectedVersion":2}`, secret, 200)
	pump()
	inbox(dev, 0, "")
	post(path+"/manage", `{"action":"resume","expectedVersion":3}`, secret, 200)
	pump()
	inbox(dev, 1, "task show "+first)
	submit := func(task string) {
		t.Helper()
		post(path+"/tasks/"+task+"/submissions", `{"expectedVersion":1,"summary":"done","artifactRef":"immutable"}`, devSecret, 200)
	}
	submit(first)
	second := assign()
	submit(second)
	pump()
	inbox(dev, 0, "")
	inbox(lead, 1, "--view ready")
	var merged int
	require(t, a.state.QueryRow(ctx, `select count(*) from aib_work_notices where case_id=$1 and last_error='coalesced'`, id).Scan(&merged))
	if merged != 1 {
		t.Fatal("owner wake was not coalesced", merged)
	}
	third := assign()
	post(path+"/tasks/"+third+"/manage", fmt.Sprintf(`{"action":"assign","expectedVersion":1,"sessionId":%q}`, watcher), secret, 200)
	pump()
	inbox(dev, 0, "")
	inbox(watcher, 1, third)
}
