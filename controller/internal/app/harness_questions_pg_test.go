package app

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func TestHarnessQuestionParents(t *testing.T) {
	a, user, node, _, _, project, open := setupWorkProject(t)
	ctx := t.Context()
	root, rootToken := open("Lead")
	parent, parentToken := open("Delegate")
	child, childToken := open("Worker")
	_, err := a.state.Exec(ctx, `UPDATE aib_cp_machines SET record=jsonb_set(record,'{machine,capacity}','4')`)
	require(t, err)
	delegate, delegateToken := open("Sub-team")
	var owner string
	require(t, a.state.QueryRow(ctx, `SELECT owner_id FROM aib_cp_sessions WHERE id=$1`, child).Scan(&owner))
	setParent := func(id, parent string) {
		t.Helper()
		_, err := a.state.Exec(ctx, `UPDATE aib_cp_sessions SET parent_session_id=nullif($2,'') WHERE id=$1`, id, parent)
		require(t, err)
	}
	setParent(child, parent)
	setParent(parent, root)
	// setupWorkProject's fake Node opens sessions without a capability report.
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET meta=jsonb_set(meta,'{session,capabilities,prompt}','true') WHERE project_id=$1`, project)
	require(t, err)
	currentParent, caseID := parent, ""
	ask := func(key string) string {
		t.Helper()
		ref := "ask_" + key
		var id string
		require(t, pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE aib_cp_sessions SET harness_id='antigravity',
 meta=jsonb_set(meta,'{openHarnessQuestion}',to_jsonb($2::text)) WHERE id=$1`, child, ref)
			if err != nil {
				return err
			}
			item := messaging.OutboxItem{Key: key, RequestID: ref, Kind: "harness_question", Title: "Please choose", CreatedAt: time.Now(), WorkCaseID: caseID,
				Details: map[string]any{"sourceEventId": key, "parentSessionId": currentParent,
					"questions": []any{map[string]any{"question": "Which environment?", "options": []string{"A", "B"}}}}}
			for range 2 {
				if err := a.messageStore.ProjectOutboxItem(ctx, tx, messaging.OutboxSnapshot{Scope: "project", SessionID: child, ProjectID: project, OwnerID: owner}, "project", item); err != nil {
					return err
				}
			}
			return tx.QueryRow(ctx, `SELECT id FROM aib_interactions WHERE subject_id=$1 AND request_ref=$2`, child, ref).Scan(&id)
		}))
		return id
	}
	check := func(id, stage, handler string, steps int) {
		t.Helper()
		var gotStage, gotHandler string
		var count int
		require(t, a.state.QueryRow(ctx, `SELECT case_stage,details->>'parentSessionId',jsonb_array_length(details->'handoffs') FROM aib_interactions WHERE id=$1`, id).Scan(&gotStage, &gotHandler, &count))
		if stage != gotStage || handler != gotHandler || steps != count {
			t.Fatalf("got %s/%s/%d, want %s/%s/%d", gotStage, gotHandler, count, stage, handler, steps)
		}
	}
	n := 0
	post := func(id, source, token, action string, status int) {
		t.Helper()
		n++
		key := "answerText"
		if action == "escalate" {
			key = "reason"
		}
		node.request("POST", "/api/v1/sessions/"+source+"/messages/"+action,
			fmt.Sprintf(`{"interactionId":%q,%q:"My decision"}`, id, key), token, fmt.Sprintf("ab92c06e-d21c-4b26-97de-%012d", n), status)
	}
	recipients := func(id string, want int) {
		t.Helper()
		var count int
		require(t, a.state.QueryRow(ctx, `SELECT count(*) FROM aib_cp_session_receipts WHERE kind='inbox' AND receipt_id=$1`, id).Scan(&count))
		if count != want {
			t.Fatalf("receipt %s: got %d recipients, want %d", id, count, want)
		}
	}
	first := ask("first")
	check(first, "parent_session", parent, 1)
	const pendingURL = "/api/v1/messages/interactions?questionsOnly=1"
	_, index := user.request("GET", pendingURL+"&sessionIndex=1", "", "", "", 200)
	if ids, _ := index["sessionIds"].([]any); len(ids) != 1 || ids[0] != child {
		t.Fatalf("expected just the originating session, got %v", index)
	}
	_, human := user.request("GET", pendingURL+"&humanOnly=1", "", "", "", 200)
	if human["openCount"] != float64(1) || human["humanCount"] != float64(0) || len(human["interactions"].([]any)) != 0 {
		t.Fatalf("parent question must remain discoverable but not require human action: %v", human)
	}
	_, older := user.request("GET", pendingURL+"&before="+first, "", "", "", 200)
	if len(older["interactions"].([]any)) != 0 {
		t.Fatal("pagination repeated the cursor")
	}
	user.request("GET", pendingURL+"&humanOnly=0", "", "", "", 400)
	recipients("parent_"+first, 1)
	post(first, child, childToken, "answer", 403)
	post(first, root, rootToken, "answer", 403)
	post(first, parent, parentToken, "escalate", 200)
	check(first, "parent_session", root, 2)
	recipients("parent_"+first, 2)
	post(first, parent, parentToken, "answer", 403)
	post(first, root, rootToken, "escalate", 200)
	check(first, "human", root, 3)
	post(first, root, rootToken, "answer", 403)
	reply := func(id string, status int) {
		t.Helper()
		user.account("/api/v1/messages/interactions/"+id+"/respond", `{"answerText":"Choose B"}`, status)
	}
	reply(first, 200)
	reply(first, 409)
	recipients("interaction_"+first, 1)
	recipients("answered_"+first, 2)

	second := ask("second")
	reply(second, 200)
	recipients("answered_"+second, 1)
	recipients("interaction_"+second, 1)

	third := ask("third")
	post(third, parent, parentToken, "answer", 200)
	recipients("interaction_"+third, 1)
	recipients("answered_"+third, 0)

	// A stale or fabricated parent id cannot redirect a private question.
	currentParent = delegate
	unrelated := ask("wrong-parent")
	check(unrelated, "human", delegate, 1)
	recipients("parent_"+unrelated, 0)
	post(unrelated, delegate, delegateToken, "answer", 403)
	reply(unrelated, 200)
	currentParent = parent
	m := messagePorts{app: a, store: a.messageStore, config: Config{Now: time.Now}}
	contested := ask("race")
	item, err := messaging.LoadMessageInteraction(ctx, a.state, contested)
	require(t, err)
	checkQuestionRace(t, &m, item, parent)
	recipients("interaction_"+contested, 1)
	var pending bool
	require(t, a.state.QueryRow(ctx, `SELECT meta ? 'openHarnessQuestion' FROM aib_cp_sessions WHERE id=$1`, child).Scan(&pending))
	if pending {
		t.Fatal("winning response left a stale native question reference")
	}

	stale := ask("stale")
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET meta=meta-'openHarnessQuestion' WHERE id=$1`, child)
	require(t, err)
	reply(stale, 409)
	for range 2 {
		require(t, pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
			return a.messageStore.ProjectOutboxItem(ctx, tx, messaging.OutboxSnapshot{SessionID: child, OwnerID: owner, ProjectID: project}, "project",
				messaging.OutboxItem{Kind: "harness_question_superseded", RequestID: "ask_stale"})
		}))
	}
	recipients("interaction_"+stale, 0)
	recipients("answered_"+stale, 1)

	fourth := ask("fourth")
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET status='interrupted' WHERE id=$1`, parent)
	require(t, err)
	require(t, m.reconcileCaseRequests(ctx))
	check(fourth, "parent_session", root, 2)
	require(t, m.reconcileCaseRequests(ctx))
	check(fourth, "parent_session", root, 2)
	setParent(root, child) // Simulate a corrupt cycle. No handler may see this request twice.
	post(fourth, root, rootToken, "escalate", 200)
	check(fourth, "human", root, 3)
	reply(fourth, 200)

	// The immediate parent is also the Case owner, and the next parent
	// doubles as coordinator. After both escalate, no role gets a second turn.
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET status='idle' WHERE id=$1`, parent)
	require(t, err)
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET parent_session_id=NULL WHERE id=$1`, root)
	require(t, err)
	user.request("PATCH", "/api/v1/projects/"+project, fmt.Sprintf(`{"superAgentSessionId":%q}`, root), "", "301ae049-7050-4d26-82fa-a821a662bc24", 200)
	_, created := node.request("POST", "/api/v1/runtime/work-cases", `{"title":"Relay","objective":"Take decisions"}`, parentToken, "01654643-9e74-449d-a6cf-95fac0b44912", 201)
	caseID = created["case"].(map[string]any)["id"].(string)
	node.request("POST", "/api/v1/runtime/work-cases/"+caseID+"/tasks", fmt.Sprintf(`{"title":"Work","assigneeSessionId":%q}`, child), parentToken, "01654643-9e74-449d-a6cf-95fac0b44913", 200)
	overlap := ask("overlap")
	check(overlap, "parent_session", parent, 1)
	post(overlap, parent, parentToken, "escalate", 200)
	check(overlap, "parent_session", root, 2)
	post(overlap, root, rootToken, "escalate", 200)
	check(overlap, "human", root, 3)
	reply(overlap, 200)
	recipients("answered_"+overlap, 2)

	// A distinct ancestor hands the same question to the established Case routes.
	currentParent = delegate
	setParent(child, delegate)
	withCase := ask("with-case")
	check(withCase, "parent_session", delegate, 1)
	invite := user.account("/api/v1/projects/"+project+"/invitations", `{"role":"editor","permanent":true}`, 201)
	other := &client{testing: t, url: user.url}
	other.signIn("register", "question-editor@example.test", invite["inviteToken"].(string))
	_, hidden := other.request("GET", pendingURL+"&sessionIndex=1", "", "", "", 200)
	if ids, _ := hidden["sessionIds"].([]any); len(ids) != 0 {
		t.Fatal("another project member received private question markers")
	}
	other.account("/api/v1/messages/interactions/"+withCase+"/respond", `{"answerText":"Not authorized"}`, 403)
	post(withCase, delegate, delegateToken, "escalate", 200)
	waitHandler := func(kind string) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); time.Now().Before(end); {
			var delivered bool
			require(t, a.state.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_event_deliveries WHERE interaction_id=$1 AND target_kind=$2 AND status='succeeded')`, withCase, kind).Scan(&delivered))
			if delivered {
				return
			}
			time.Sleep(30 * time.Millisecond)
		}
		t.Fatalf("missing %s delivery", kind)
	}
	waitHandler("case_owner")
	check(withCase, "case_owner", delegate, 2)
	// Simulate the owner's next turn after the earlier personal notifications.
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_sessions SET work_case_id=$2 WHERE id=$1`, parent, caseID)
	require(t, err)
	post(withCase, parent, parentToken, "escalate", 200)
	waitHandler("project_coordinator")
	check(withCase, "project_coordinator", delegate, 3)
	reply(withCase, 200)
	recipients("answered_"+withCase, 3)
	var eventID string
	require(t, a.state.QueryRow(ctx, `SELECT id FROM aib_events WHERE payload->>'interactionId'=$1`, withCase).Scan(&eventID))
	_, trace := other.request("GET", "/api/v1/messages/events/"+eventID+"/trace", "", "", "", 200)
	if content := fmt.Sprint(trace); strings.Contains(content, "Which environment?") || strings.Contains(content, "Choose B") {
		t.Fatal("shared event trace exposed the private question or its answer")
	}

	// A missing coordinator must not start a billable session. The Case
	// owner already received this question as the immediate parent.
	setParent(child, parent)
	setParent(parent, "")
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_projects SET record=record-'superAgentSessionId' WHERE id=$1`, project)
	require(t, err)
	_, err = a.state.Exec(ctx, `UPDATE aib_cp_resident_agents SET record=record||'{"enabled":false}'::jsonb WHERE project_id=$1`, project)
	require(t, err)
	currentParent = parent
	noCoordinator := ask("no-coordinator")
	post(noCoordinator, parent, parentToken, "escalate", 200)
	check(noCoordinator, "human", parent, 2)
}

// Both callers loaded the open question. The transaction must revalidate it.
func checkQuestionRace(t *testing.T, m *messagePorts, item messaging.MessageInteraction, parent string) {
	t.Helper()
	type submission struct {
		result messaging.SubmissionResult
		err    error
	}
	start := make(chan struct{})
	done := make(chan submission, 2)
	for via, session := range map[string]string{"web": "", "case_owner": parent} {
		go func() {
			<-start
			answer := messaging.ResponseSubmission{Interaction: item, Key: "race_" + via, Via: via, Text: via, AnswerText: via, At: time.Now()}
			result, err := m.submitInteraction(t.Context(), answer, messaging.ResponseIdentity{UserID: item.OwnerID, CaseOwnerSessionID: session})
			done <- submission{result, err}
		}()
	}
	close(start)
	first, second := <-done, <-done
	require(t, first.err)
	require(t, second.err)
	if first.result.Contended == second.result.Contended || first.result.Unavailable || second.result.Unavailable {
		t.Fatalf("expected one winner, got %+v and %+v", first.result, second.result)
	}
}
