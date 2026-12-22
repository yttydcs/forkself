package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestCaseRuntimeEnvironment(t *testing.T) {
	r := &Runtime{}
	c := Command{SessionID: "session_demo", Payload: map[string]any{"runtimeEndpoint": "http://localhost:24000", "sessionToken": "asess_" + strings.Repeat("a", 32), "caseId": "case_test", "projectId": "project_demo"}}
	profile, err := r.runtimeProfile(HarnessConfig{}, c)
	if err != nil || profile.runtimeEnv["AIB_PROJECT_ID"] != "project_demo" || profile.runtimeEnv["AIB_CASE_ID"] != "case_test" || profile.runtimeEnv["FORKSELF_CASE_ID"] != "case_test" {
		t.Fatal(profile.runtimeEnv["AIB_CASE_ID"], err)
	}
	c.Payload["caseId"] = []any{"case_test"}
	if _, err = r.runtimeProfile(HarnessConfig{}, c); err == nil {
		t.Fatal("invalid case context accepted")
	}
}

func TestAIBCaseUsesSavedSessionCredential(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, key := range []string{"AIB_SESSION_TOKEN", "AIB_RUNTIME_RELAY_KEY", "AIB_SESSION_ID", "AIB_RUN_ID", "AIB_SCRIPT_RUN_ID"} {
		t.Setenv(key, "")
	}
	token := "asess_" + strings.Repeat("c", 32)
	paths := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		paths <- r.Method + " " + r.URL.Path
		if !strings.HasPrefix(r.URL.Path, "/api/v1/runtime/") {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = io.WriteString(w, `{"case":{"id":"case_saved"}}`)
	}))
	defer server.Close()
	ctx := context.Background()
	if err := RunAIB(ctx, []string{"auth", "login", "--endpoint", server.URL, "--token-stdin"}, strings.NewReader(token), io.Discard); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"case", "list", "--project", "P"},
		{"case", "show", "case_saved"},
		{"case", "create", "--title", "Saved runtime", "--objective", "test"},
	} {
		if err := RunAIB(ctx, args, strings.NewReader(""), io.Discard); err != nil {
			t.Fatal(args, err)
		}
	}
	want := []string{"GET /api/v1/runtime/status", "GET /api/v1/runtime/projects/P/case-board", "GET /api/v1/runtime/work-cases/case_saved", "POST /api/v1/runtime/work-cases"}
	for _, expected := range want {
		if got := <-paths; got != expected {
			t.Fatalf("got %s, want %s", got, expected)
		}
	}
}

func caseTestServer(t *testing.T, handler http.HandlerFunc) {
	t.Helper()
	t.Setenv("AIB_RUNTIME_RELAY_KEY", "")
	t.Setenv("AIB_SESSION_TOKEN", "asess_"+strings.Repeat("c", 32))
	t.Setenv("AIB_PROJECT_ID", "P")
	t.Setenv("AIB_CASE_ID", "C")
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	t.Setenv("AIB_RUNTIME_ENDPOINT", srv.URL)
}

func TestAIBCaseQuestions(t *testing.T) {
	t.Setenv("AIB_SESSION_ID", "session_worker")
	for _, tc := range []struct{ args, path, body string }{
		{"case ask C --text pick", "emit", `{"caseOwnerReply":true,"eventType":"agent.question","summary":"pick","title":"Case 业务决策","workCaseId":"C"}`},
		{"case answer intr_1 --text yes", "answer", `{"answerText":"yes","interactionId":"intr_1"}`},
		{"case escalate intr_1 --text 超出决策权限", "escalate", `{"interactionId":"intr_1","reason":"超出决策权限"}`},
	} {
		t.Run(tc.args, func(t *testing.T) {
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				raw, _ := json.Marshal(body)
				if r.Method != "POST" || r.URL.Path != "/api/v1/sessions/session_worker/messages/"+tc.path || string(raw) != tc.body || !submissionKey.MatchString(r.Header.Get("Idempotency-Key")) {
					t.Errorf("%s %s %s", r.Method, r.URL.Path, raw)
				}
				_, _ = io.WriteString(w, `{"ok":true}`)
			})
			var out bytes.Buffer
			if err := RunAIB(context.Background(), strings.Fields(tc.args), strings.NewReader(""), &out); err != nil {
				t.Fatal(err)
			}
			if got := strings.TrimSpace(out.String()); got != `{"ok":true}` {
				t.Fatalf("unexpected response %q", got)
			}
		})
	}
	for _, args := range []string{"case ask C", "case answer C --text x", "case answer intr_1 --text x --option allow"} {
		if err := RunAIB(context.Background(), strings.Fields(args), strings.NewReader(""), io.Discard); err == nil {
			t.Fatal(args)
		}
	}
}

func TestAIBCaseEscalateRequiresDelegatedQuestionAndSession(t *testing.T) {
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
	})
	t.Setenv("AIB_SESSION_ID", "session_owner")
	for _, args := range [][]string{
		{"case", "escalate", "case_1", "--text", "reason"},
		{"case", "escalate", "intr_", "--text", "reason"},
		{"case", "escalate", "intr_1"},
		{"case", "escalate", "intr_1", "--text", "   "},
		{"case", "escalate", "intr_1", "--text", "reason", "--option", "allow"},
		{"case", "escalate", "intr_1", "--text", "reason", "--session", "session_other"},
	} {
		if err := RunAIB(t.Context(), args, strings.NewReader(""), io.Discard); err == nil {
			t.Fatalf("accepted %q", args)
		}
	}
	args := []string{"case", "escalate", "intr_1", "--text", "reason"}
	t.Setenv("AIB_SESSION_ID", "")
	if err := RunAIB(t.Context(), args, strings.NewReader(""), io.Discard); err == nil || !strings.Contains(err.Error(), "inside a Case session") {
		t.Fatalf("missing session ID: %v", err)
	}
	t.Setenv("AIB_SESSION_ID", "session_owner")
	t.Setenv("AIB_SESSION_TOKEN", "asrun_"+strings.Repeat("b", 32))
	if err := RunAIB(t.Context(), args, strings.NewReader(""), io.Discard); err == nil || !strings.Contains(err.Error(), "session runtime credential") {
		t.Fatalf("non-session token: %v", err)
	}
}

func TestAIBCaseCommands(t *testing.T) {
	const detail = `{"case":{"id":"C","version":9},"tasks":[{"id":"other","version":7},{"id":"T","version":3}],"reviews":null}`
	const board = `{"cases":[{"id":"C","title":"Builder","status":"open","version":9},{"id":"B","status":"active","objective":"builder"},{"id":"D","status":"open"}],"budget":{"project":{"maxPerAccount":2}}}`
	const base = "/work-cases/C"
	const manage = base + "/manage"
	const task = base + "/tasks/T/manage"
	const decision = base + "/reviews/Q/decisions"
	for _, tc := range []struct {
		args, path, body, input, want string
		lookup                        bool
	}{
		{"case list --status open --query build", "/projects/P/case-board", "", "", `{"cases":[{"id":"C","title":"Builder","status":"open","version":9}],"budget":{"project":{"maxPerAccount":2}}}`, false},
		{"case list --project B", "/projects/B/case-board", "", "", board, false},
		{"case budget", "/projects/P/case-board?view=budget", "", "", `{"project":{"maxPerAccount":2}}`, false},
		{"case list --limit 2 --after C --status active --query build", "/projects/P/case-board?after=C&limit=2&query=build&status=active&view=list", "", "", board, false},
		{"case create --title Demo --objective-file - --owner-session S --parent-case B --max-sessions 128 --workspace W --priority P0", "/work-cases", `{"projectId":"P","title":"Demo","objective":"需求","ownerSessionId":"S","parentCaseId":"B","maxSessions":128,"workspaceId":"W","priority":"P0"}`, "需求", "", false},
		{"case focus C --view ready --limit 5 --after T", base + "/focus?after=T&limit=5&view=ready", "", "", "", false},
		{"case summary C", base + "/focus?view=summary", "", "", "", false},
		{"task show T", base + "/focus?view=task&task=T", "", "", "", false},
		{"task show T --limit 2 --after F", base + "/focus?view=task&task=T&limit=2&after=F", "", "", "", false},
		{"case show C --format json", base, "", "", "", false},
		{"case work C", base + "/work", "", "", "", false},
		{"case join C", manage, `{"action":"join","expectedVersion":9}`, "", "", true},
		{"case create --title Demo --objective Ship --max-sessions 0", "/work-cases", `{"projectId":"P","title":"Demo","objective":"Ship","maxSessions":0}`, "", "", false},
		{"case configure C --max-sessions 0", manage, `{"action":"configure","maxSessions":0,"expectedVersion":9}`, "", "", true},
		{"case configure C --priority P3 --max-sessions 1 --expected-version 5", manage, `{"action":"configure","priority":"P3","maxSessions":1,"expectedVersion":5}`, "", "", false},
		{"case add-session C --session S", manage, `{"action":"add_session","sessionId":"S","expectedVersion":9}`, "", "", true},
		{"case create --title Demo --objective Ship --owner-resident agt_1", "/work-cases", `{"projectId":"P","title":"Demo","objective":"Ship","ownerResidentId":"agt_1"}`, "", "", false},
		{"case assign-owner C --owner-resident agt_1", manage, `{"action":"assign_owner","ownerResidentId":"agt_1","expectedVersion":9}`, "", "", true},
		{"case assign-owner C --session S", manage, `{"action":"assign_owner","sessionId":"S","expectedVersion":9}`, "", "", true},
		{"case pause C --reason stop", manage, `{"action":"pause","reason":"stop","expectedVersion":9}`, "", "", true},
		{"case resume C", manage, `{"action":"resume","expectedVersion":9}`, "", "", true},
		{"case cancel C", manage, `{"action":"cancel","expectedVersion":9}`, "", "", true},
		{"case finalize C", manage, `{"action":"finalize","expectedVersion":9}`, "", "", true},
		{"task create --case B --title A --acceptance pass --assign S --review S2 --test S3 --reviewer ux=S4 --depends-on X,Y", "/work-cases/B/tasks", `{"title":"A","acceptance":"pass","assigneeSessionId":"S","reviewers":[{"key":"ux","sessionId":"S4"},{"key":"code_review","sessionId":"S2"},{"key":"functional_test","sessionId":"S3"}],"dependsOn":["X","Y"]}`, "", "", false},
		{"task claim T", task, `{"action":"claim","expectedVersion":3}`, "", "", true},
		{"task assign T --session S", task, `{"action":"assign","sessionId":"S","expectedVersion":3}`, "", "", true},
		{"task cancel T --expected-version 4", task, `{"action":"cancel","expectedVersion":4}`, "", "", false},
		{"task submit T --artifact-ref sha256:abc --summary ready --resolves R1,R2", base + "/tasks/T/submissions", `{"artifactRef":"sha256:abc","summary":"ready","resolves":["R1","R2"],"expectedVersion":3}`, "", "", true},
		{"task submit T --artifact-ref ref --summary ready --expected-version 3 --idempotency-key 1a498b2b-d2fc-4bee-881f-f7bdafa04992", base + "/tasks/T/submissions", `{"artifactRef":"ref","summary":"ready","expectedVersion":3}`, "", "", false},
		{"task submit T --artifact-ref ref --summary ready --expected-version 3 --idempotency-key 1A498B2BD2FC4BEE881FF7BDAFA04992", base + "/tasks/T/submissions", `{"artifactRef":"ref","summary":"ready","expectedVersion":3}`, "", "", false},
		{"review approve Q --submission P1 --assignment-rev 2 --summary ok", decision, `{"decision":"approve","submissionId":"P1","assignmentRev":2,"summary":"ok"}`, "", "", false},
		{"review request-changes Q --submission P1 --assignment-rev 1 --summary fix --findings-file -", decision, `{"decision":"changes_requested","submissionId":"P1","assignmentRev":1,"summary":"fix","findings":[{"title":"new","acceptance":"pass"},{"title":"again","taskId":"T5"}]}`, `[{"title":"new","acceptance":"pass"},{"title":"again","taskId":"T5"}]`, "", false},
		{"review reassign Q --session S4 --assignment-rev 3 --reason offline", base + "/reviews/Q/reassign", `{"assignmentRev":3,"sessionId":"S4","reason":"offline"}`, "", "", false},
	} {
		t.Run(tc.args, func(t *testing.T) {
			calls := make(chan string, 4)
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				calls <- r.Method + " " + r.URL.RequestURI()
				if r.Method == "POST" {
					key := r.Header.Get("Idempotency-Key")
					_, expectedKey, explicit := strings.Cut(tc.args, "--idempotency-key ")
					if !submissionKey.MatchString(key) || explicit && key != expectedKey {
						t.Errorf("bad key %q", key)
					}
					var got, want any
					if json.NewDecoder(r.Body).Decode(&got) != nil || json.Unmarshal([]byte(tc.body), &want) != nil || !reflect.DeepEqual(got, want) {
						t.Errorf("body %v, want %s", got, tc.body)
					}
				}
				if strings.HasSuffix(r.URL.Path, "case-board") {
					io.WriteString(w, board)
				} else {
					io.WriteString(w, detail)
				}
			})
			var out bytes.Buffer
			if err := RunAIB(t.Context(), strings.Fields(tc.args), strings.NewReader(tc.input), &out); err != nil {
				t.Fatal(err)
			}
			var paths []string
			for len(calls) > 0 {
				paths = append(paths, <-calls)
			}
			var expected []string
			if tc.lookup {
				query := "/focus?view=summary"
				if strings.HasPrefix(tc.args, "task ") {
					query = "/focus?view=task&task=T"
				}
				expected = append(expected, "GET /api/v1/runtime"+base+query)
			}
			method := "GET"
			if tc.body != "" {
				method = "POST"
			}
			path := tc.path
			if method == "POST" && strings.HasPrefix(path, "/work-cases") {
				path += "?result=compact"
			}
			expected = append(expected, method+" /api/v1/runtime"+path)
			if !reflect.DeepEqual(paths, expected) {
				t.Fatalf("%v want %v", paths, expected)
			}
			want := tc.want
			if want == "" {
				want = detail
			}
			var a, b any
			if json.Unmarshal(out.Bytes(), &a) != nil || json.Unmarshal([]byte(want), &b) != nil || !reflect.DeepEqual(a, b) {
				t.Fatalf("output %s want %s", out.String(), want)
			}
		})
	}
}

func TestAIBCaseRejectsInvalidArguments(t *testing.T) {
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request %s", r.URL)
		http.Error(w, "invalid", 400)
	})
	for _, args := range []string{
		"case protocols", "case delegate", "case child C", "case handoff", "case events C", "case report", "case merge-back C", "case list --personal",
		"case assign-owner C", "case assign-owner C --session S --owner-resident agt_1", "case create --title A --objective X --owner-session S --owner-resident agt_1",
		"case list --status ready", "case list --project ../p", "case show ../c", "case create --title A", "case create --title A --objective X --objective-file -",
		"case create --title A --objective X --priority P4", "case configure C", "case configure C --max-sessions 129", "case configure C --max-sessions -1",
		"case add-session C", "case join C --expected-version 0", "case budget --scope project", "case budget --max-sessions 3",
		"case budget --scope user --max-sessions 0 --foreground-reserve 1", "case budget --scope user --max-sessions 2 --foreground-reserve 2",
		"case budget --scope user --max-sessions 4 --max-per-account 1", "case budget --scope project --max-sessions 1 --max-per-account -1",
		"task create --title A --review S --reviewer code_review=S2", "task create --title A --depends-on A,,B", "task create --title A --test ../S",
		"task submit T --artifact-ref HEAD --summary x", "task submit T --summary x", "task submit T --artifact-ref r --summary x --resolves T1,T1",
		"task submit T --artifact-ref r --summary x --idempotency-key k", "task claim T --case ../C", "task assign T",
		"task submit T --artifact-ref r --summary x --expected-version 3 --idempotency-key baseline-release-699731a",
		"task submit T --artifact-ref r --summary x --expected-version 3 --idempotency-key 1a498b2b-d2fc4bee-881f-f7bdafa04992",
		"task submit T --artifact-ref r --summary x --idempotency-key 1a498b2b-d2fc-4bee-881f-f7bdafa04992",
		"review approve Q --submission P --summary ok", "review approve Q --assignment-rev 1 --summary ok", "review reassign Q --assignment-rev 1 --session S",
		"review request-changes Q --submission P --assignment-rev 2 --summary fix --findings-file -",
	} {
		if err := RunAIB(t.Context(), strings.Fields(args), strings.NewReader(`[{"title":"X","unknown":1}]`), io.Discard); err == nil {
			t.Errorf("accepted %s", args)
		}
	}
	for _, args := range []string{"case list", "case budget", "task claim T"} {
		t.Setenv("AIB_PROJECT_ID", "")
		t.Setenv("AIB_CASE_ID", "")
		if err := RunAIB(t.Context(), strings.Fields(args), nil, io.Discard); err == nil {
			t.Errorf("missing context: %s", args)
		}
	}
}

func TestAIBCaseSubmitHandlesLostResponse(t *testing.T) {
	for _, tc := range []struct {
		name    string
		posts   int
		wantErr string
	}{
		{"replay", 2, ""},
		{"still lost", 2, "check forkself task show T --case C"},
		{"conflict", 1, "409"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			type attempt struct{ key, body string }
			reads := make(chan struct{}, 4)
			writes := make(chan attempt, 4)
			caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" {
					reads <- struct{}{}
					io.WriteString(w, `{"case":{"id":"C"},"tasks":[{"id":"T","version":7}]}`)
					return
				}
				body, _ := io.ReadAll(r.Body)
				writes <- attempt{r.Header.Get("Idempotency-Key"), string(body)}
				switch {
				case tc.name == "conflict":
					w.WriteHeader(http.StatusConflict)
					io.WriteString(w, `{"error":{"code":"STALE_TASK","message":"refresh"}}`)
				case len(writes) == 1 || tc.name == "still lost":
					w.Header().Set("Content-Length", "100")
					io.WriteString(w, `{"submitted":`)
				default:
					io.WriteString(w, `{"submitted":true}`)
				}
			})
			var out bytes.Buffer
			err := RunAIB(t.Context(), strings.Fields("task submit T --artifact-ref sha256:abc --summary ready"), nil, &out)
			if tc.wantErr == "" {
				if err != nil || !strings.Contains(out.String(), "submitted") {
					t.Fatalf("unexpected submit result: %v, %q", err, out.String())
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("want %q, got %v", tc.wantErr, err)
			}
			if len(reads) != 1 || len(writes) != tc.posts {
				t.Fatalf("version reads = %d, submissions = %d", len(reads), len(writes))
			}
			first := <-writes
			if !submissionKey.MatchString(first.key) || !strings.Contains(first.body, `"expectedVersion":7`) {
				t.Fatalf("missing generated key or version: %+v", first)
			}
			if tc.posts == 2 && first != <-writes {
				t.Fatal("replay changed the request key or body")
			}
		})
	}
}

func TestAIBCaseConflictsDoNotChangeRound(t *testing.T) {
	calls := make(chan string, 8)
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		calls <- r.Method
		if r.Method == "GET" {
			io.WriteString(w, `{"case":{"id":"C","version":3},"tasks":null}`)
			return
		}
		w.WriteHeader(http.StatusConflict)
		io.WriteString(w, `{"error":{"code":"STALE_REVIEW","message":"stale assignment"}}`)
	})
	err := RunAIB(t.Context(), strings.Fields("review approve Q --submission P1 --assignment-rev 2 --summary ok"), nil, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "409") || len(calls) != 1 || <-calls != "POST" {
		t.Fatalf("expected single stale decision: %v", err)
	}
	err = RunAIB(t.Context(), strings.Fields("task claim T"), nil, io.Discard)
	if err == nil || len(calls) != 1 || <-calls != "GET" {
		t.Fatalf("missing task must stop write: %v", err)
	}
}

func TestAIBCaseWebAndLargeDetail(t *testing.T) {
	summary := strings.Repeat("x", 1<<20)
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/work-cases/C" {
			t.Errorf("unexpected web path %s", r.URL)
		}
		json.NewEncoder(w).Encode(map[string]any{"case": map[string]string{"id": "C"}, "submissions": []map[string]string{{"summary": summary}}})
	})
	t.Setenv("AIB_SESSION_TOKEN", "amem_"+strings.Repeat("a", 32))
	var out bytes.Buffer
	if err := RunAIB(t.Context(), strings.Fields("case show C"), nil, &out); err != nil || !strings.Contains(out.String(), summary) {
		t.Fatalf("large case detail: %v", err)
	}
}

func TestAIBCaseHelp(t *testing.T) {
	for _, args := range []string{"case create", "case budget", "case ask", "case answer", "case escalate", "task submit", "review request-changes", "review reassign"} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), strings.Fields(args+" --help"), nil, &out); err != nil || !strings.Contains(out.String(), "forkself "+args) {
			t.Errorf("%s: %v %s", args, err, out.String())
		}
	}
	for _, old := range []string{"case handoff", "case protocols", "case merge-back", "case report", "case events", "case child", "case delegate"} {
		if strings.Contains(aibHelp, old) {
			t.Errorf("obsolete help %q", old)
		}
	}
}
func TestAIBCaseBudgetReadOnly(t *testing.T) {
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected budget write %s", r.URL) })
	for _, args := range []string{"--scope project --max-sessions 4", "--scope user --max-sessions 0", "--max-per-account 1", "--foreground-reserve 1"} {
		err := RunAIB(t.Context(), strings.Fields("case budget "+args), nil, io.Discard)
		if err == nil || !strings.Contains(err.Error(), "Dashboard") {
			t.Errorf("expected dashboard guidance for %s: %v", args, err)
		}
	}
}

func TestAIBCaseCompactWork(t *testing.T) {
	const work = `{"case":{"id":"C","objective":"ship","status":"active"},"sessions":[{"sessionId":"S"}],"tasks":[{"id":"T","title":"fix","acceptance":"works","currentSubmissionId":"P","version":5}],"submissions":[{"id":"P","taskId":"T","artifactRef":"sha256:x","summary":"fixed","resolves":["F"]}],"reviews":[{"id":"R","taskId":"T","submissionId":"P","key":"code","assignedSessionId":"S","status":"pending","assignmentRev":2}]}`
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/api/v1/runtime/work-cases/C/work" {
			t.Errorf("unexpected work request %s", r.URL)
		}
		io.WriteString(w, work)
	})
	t.Setenv("AIB_CASE_ID", "")
	var out bytes.Buffer
	if err := RunAIB(t.Context(), strings.Fields("case work C"), nil, &out); err != nil {
		t.Fatal(err)
	}
	var got, want any
	if json.Unmarshal(out.Bytes(), &got) != nil || json.Unmarshal([]byte(work), &want) != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("lost work details: %s", out.String())
	}
}

func TestAIBSessionStartQueued(t *testing.T) {
	const hint = "Waiting for a Session slot. End this turn to release it. Use session watch to receive the result."
	caseTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/v1/runtime/sessions/start" {
			t.Errorf("unexpected call %s", r.URL)
		}
		w.WriteHeader(http.StatusCreated)
		json.NewEncoder(w).Encode(map[string]any{"session": map[string]string{"id": "child"}, "watching": true, "queued": true, "hint": hint})
	})
	for _, format := range []string{"compact", "json"} {
		var out bytes.Buffer
		if err := RunAIB(t.Context(), strings.Fields("session start --harness pi --prompt inspect --format "+format), nil, &out); err != nil {
			t.Fatal(err)
		}
		var result struct {
			Queued, Watching bool
			Hint             string
			Session          struct{ ID string }
		}
		if json.Unmarshal(out.Bytes(), &result) != nil || !result.Queued || !result.Watching || result.Hint != hint || result.Session.ID != "child" {
			t.Fatalf("lost queue guidance: %s", out.String())
		}
	}
}
