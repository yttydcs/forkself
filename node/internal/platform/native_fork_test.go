package platform

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNativeForkPeer(t *testing.T) {
	mode := os.Args[len(os.Args)-1]
	if !strings.HasPrefix(mode, "fork-test-") {
		return
	}
	cwd, _ := os.Getwd()
	source := filepath.Join(cwd, "parent.jsonl")
	file := source
	send := json.NewEncoder(os.Stdout).Encode
	scan := bufio.NewScanner(os.Stdin)
	for scan.Scan() {
		var q map[string]any
		if json.Unmarshal(scan.Bytes(), &q) != nil {
			os.Exit(3)
		}
		id := q["id"]
		params := objectValue(q, "params")
		if cmd := stringValue(q, "type"); cmd != "" {
			body := map[string]any{}
			switch cmd {
			case "switch_session":
				if q["sessionPath"] != source {
					os.Exit(4)
				}
			case "get_state":
				body["sessionFile"] = file
			case "get_entries":
				entries := []any{piForkTestEntry("a", nil, "assistant", "answer")}
				leaf := "a"
				if file == source || mode == "fork-test-pi-leak" {
					entries = append(entries, piForkTestEntry("b", "a", "user", "later"))
					leaf = "b"
				}
				body["entries"], body["leafId"] = entries, leaf
			case "fork":
				if q["entryId"] != "b" {
					os.Exit(5)
				}
				file = filepath.Join(cwd, "child.jsonl")
			case "clone":
				if mode != "fork-test-pi-clone" {
					os.Exit(6)
				}
				file = filepath.Join(cwd, "cloned.jsonl")
			default:
				os.Exit(7)
			}
			_ = send(map[string]any{"type": "response", "id": id, "command": cmd, "data": body, "success": true})
			continue
		}
		result := map[string]any{}
		switch q["method"] {
		case "initialize":
			result["protocolVersion"] = 1
			caps := map[string]any{}
			if mode != "fork-test-acp-unsupported" {
				caps["fork"] = map[string]any{}
			}
			result["agentCapabilities"] = map[string]any{"sessionCapabilities": caps, "loadSession": true}
		case "initialized":
			continue
		case "thread/start":
			if mode != "fork-test-integration" {
				os.Exit(13)
			}
			result["thread"] = map[string]any{"id": "parent", "cwd": cwd}
		case "session/fork":
			if params["sessionId"] != "parent" || params["cwd"] != cwd || params["cursorId"] != nil {
				os.Exit(8)
			}
			result["sessionId"] = "child"
			if mode == "fork-test-acp-reuse" {
				result["sessionId"] = "parent"
			}
			_ = send(map[string]any{"method": "session/update", "params": map[string]any{"sessionId": "child", "update": map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "source replay"}}}})
		case "thread/read":
			if params["threadId"] != "parent" {
				os.Exit(9)
			}
			result["thread"] = map[string]any{"id": "parent", "cwd": cwd}
		case "thread/fork":
			if params["threadId"] != "parent" || params["lastTurnId"] != "a" || params["excludeTurns"] != true {
				os.Exit(10)
			}
			sourceID := "parent"
			if mode == "fork-test-codex-wrong" {
				sourceID = "other"
			}
			result["thread"] = map[string]any{"id": "child", "cwd": cwd, "forkedFromId": sourceID}
		case "thread/turns/list":
			if params["threadId"] != "child" || params["sortDirection"] != "desc" {
				os.Exit(11)
			}
			last := "a"
			if mode == "fork-test-codex-leak" {
				last = "b"
			}
			result["data"] = []any{map[string]any{"id": last, "status": "completed"}}
		default:
			os.Exit(12)
		}
		_ = send(map[string]any{"id": id, "result": result})
	}
	os.Exit(0)
}

func piForkTestEntry(id string, parent any, role, text string) map[string]any {
	return map[string]any{"id": id, "type": "message", "parentId": parent, "message": map[string]any{"timestamp": float64(42), "role": role, "content": text, "stopReason": "stop"}}
}

func TestNativeForkOpen(t *testing.T) {
	for _, tc := range []struct{ mode, protocol, anchor, reject string }{
		{"codex", "codex-app-server", "a", ""},
		{"codex-leak", "codex-app-server", "a", "selected completed turn"},
		{"codex-wrong", "codex-app-server", "a", "requested thread"},
		{"acp", "acp", "", ""},
		{"acp-unsupported", "acp", "", "did not advertise"},
		{"acp-reuse", "acp", "", "original session"},
		{"acp-no-cursor", "acp", "a", "verified cursor"},
		{"pi", "pi-rpc", "a", ""},
		{"pi-clone", "pi-rpc", "", ""},
		{"pi-leak", "pi-rpc", "a", "later messages"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			profile := v2Profile(t, tc.protocol, "fork-test-"+tc.mode)
			profile.Args[0] = "-test.run=^TestNativeForkPeer$"
			r := catalogRuntime(t, profile)
			r.client.nativeFork.Store(true)
			cwd, err := canonicalDirectory(r.cfg.Roots[0])
			if err != nil {
				t.Fatal(err)
			}
			source := "parent"
			fork := map[string]any{"sourceSessionId": "source"}
			if tc.anchor != "" {
				fork["anchor"] = tc.anchor
			}
			if tc.protocol == "pi-rpc" {
				source = filepath.Join(cwd, "parent.jsonl")
				if tc.anchor != "" {
					fork["anchor"] = piForkAnchor(objectValue(piForkTestEntry("a", nil, "assistant", "answer"), "message"), "answer")
				}
			}
			fork["nativeSessionId"] = source
			if err := r.store.SaveNativeBinding(profileFingerprint(profile), source, cwd, ""); err != nil {
				t.Fatal(err)
			}
			cmd := Command{ID: "new-branch", Type: "open", SessionID: "branch", Payload: map[string]any{"nativeFork": fork, "harnessId": profile.ID, "cwd": cwd}}
			err = r.open(cmd)
			if tc.reject != "" {
				if err == nil || !strings.Contains(err.Error(), tc.reject) {
					t.Fatalf("want %q, got %v", tc.reject, err)
				}
				if _, err := r.session(cmd.SessionID); err == nil {
					t.Fatal("failed fork became usable")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			r.wg.Wait()
			s, err := r.session(cmd.SessionID)
			if err != nil || s.nativeSessionID == source || !s.caps.Fork || s.caps.ForkAt != (tc.protocol != "acp") {
				t.Fatalf("branch status: %v %v", s, err)
			}
			if _, ok := r.store.NativeBinding(profileFingerprint(profile), s.nativeSessionID); !ok {
				t.Fatal("branch binding unavailable")
			}
			if events := sessionEventsOfType(t, r, cmd.SessionID, "capabilities"); len(events) != 1 || !boolValue(events[0].Data, "fork") {
				t.Fatalf("missing fork capability: %v", events)
			}
			for _, kind := range []string{"user_message", "assistant_message", "assistant_delta"} {
				if len(sessionEventsOfType(t, r, cmd.SessionID, kind)) > 0 {
					t.Fatal("parent replay escaped")
				}
			}
		})
	}
}

func TestNativeForkOnlyFinalMessagesCarryAnchors(t *testing.T) {
	for _, phase := range []string{"commentary", "partial_answer", "", "final_answer"} {
		sink := newNativeSink()
		c := &Codex{emit: sink.emit}
		c.onMessage(map[string]any{"method": "item/completed", "params": map[string]any{"turnId": "turn", "item": map[string]any{"type": "agentMessage", "phase": phase, "text": "reply"}}})
		e := sink.wait(t, "assistant_message")
		if (e.data["forkAnchor"] == "turn") != (phase == "final_answer") {
			t.Fatal(phase, e.data)
		}
	}
	sink := newNativeSink()
	p := &Pi{emit: sink.emit}
	msg := objectValue(piForkTestEntry("a", nil, "assistant", "answer"), "message")
	p.onMessage(map[string]any{"type": "message_end", "message": msg})
	anchor := stringValue(sink.wait(t, "assistant_message").data, "forkAnchor")
	if anchor == "" {
		t.Fatal("missing Pi anchor")
	}
	msg["stopReason"] = "toolUse"
	if piForkPoint(msg, "answer") != nil {
		t.Fatal("tool step exposed as final reply")
	}
	tree := map[string]any{"entries": []any{piForkTestEntry("a", nil, "assistant", "answer"), piForkTestEntry("b", nil, "assistant", "other")}, "leafId": "b"}
	if _, err := piForkBoundary(tree, anchor); err == nil {
		t.Fatal("accepted a reply from a different path")
	}
}

func TestNativeForkOwnershipAndNegotiation(t *testing.T) {
	r, cmd := reclaimRuntime(t, 2)
	profile := r.cfg.Harnesses[0]
	profile.Protocol = "codex-app-server"
	hash := profileFingerprint(profile)
	cwd, err := canonicalDirectory(stringValue(cmd.Payload, "cwd"))
	if err != nil {
		t.Fatal(err)
	}
	fork := &nativeFork{nativeID: "native", sourceID: "source"}
	if err := r.verifyFork(profile, hash, cwd, "", fork); err == nil {
		t.Fatal("unbound source accepted")
	}
	if err := r.store.SaveNativeBinding(hash, "native", cwd, ""); err != nil {
		t.Fatal(err)
	}
	if err := r.verifyFork(profile, hash, cwd, "different", fork); err == nil {
		t.Fatal("foreign project accepted")
	}
	if err := r.verifyFork(profile, hash, t.TempDir(), "", fork); err == nil {
		t.Fatal("foreign directory accepted")
	}
	original := addReclaimSession(t, r, fork.sourceID, time.Now())
	original.nativeSessionID, original.cwd, original.harnessID, original.busy = fork.nativeID, cwd, profile.ID, true
	if err := r.verifyFork(profile, hash, cwd, "", fork); err == nil {
		t.Fatal("busy tail accepted")
	}
	fork.anchor = "immutable-turn"
	if err := r.verifyFork(profile, hash, cwd, "", fork); err != nil {
		t.Fatal(err)
	}
	if r.heartbeatPayload()["nativeFork"] != nil {
		t.Fatal("old controller sent unknown heartbeat field")
	}
	r.client.nativeFork.Store(true)
	if !boolValue(r.heartbeatPayload(), "nativeFork") {
		t.Fatal("missing negotiated heartbeat")
	}
	value := map[string]any{"sourceSessionId": "source", "nativeSessionId": "native"}
	cmd.Payload["nativeFork"] = value
	for _, bad := range []any{true, nil, "", "nul\x00anchor"} {
		value["anchor"] = bad
		if _, err := decodeNativeFork(cmd); err == nil {
			t.Fatal("invalid anchor degraded to tail")
		}
	}
	delete(value, "anchor")
	cmd.Payload["resumeSessionId"] = "native"
	if _, err := decodeNativeFork(cmd); err == nil {
		t.Fatal("combined fork/resume accepted")
	}
}
