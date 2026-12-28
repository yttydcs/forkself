package platform

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"testing/synctest"
	"time"
)

func TestACPDelayedCommandsPeer(t *testing.T) {
	mode := os.Args[len(os.Args)-1]
	if mode != "acp-delayed-commands" && mode != "acp-commands-only" {
		return
	}
	in := bufio.NewScanner(os.Stdin)
	out := json.NewEncoder(os.Stdout)
	for in.Scan() {
		var msg map[string]any
		if json.Unmarshal(in.Bytes(), &msg) != nil {
			os.Exit(2)
		}
		reply := func(result any) {
			_ = out.Encode(map[string]any{"jsonrpc": "2.0", "id": msg["id"], "result": result})
		}
		switch stringValue(msg, "method") {
		case "initialize":
			reply(map[string]any{"protocolVersion": 1, "agentCapabilities": map[string]any{"sessionCapabilities": map[string]any{"close": map[string]any{}}}})
		case "session/new":
			if mode == "acp-commands-only" {
				reply(map[string]any{"sessionId": "native"})
			} else {
				reply(map[string]any{"sessionId": "native", "models": map[string]any{
					"currentModelId": "default", "availableModels": []any{map[string]any{"modelId": "default", "name": "Default"}},
				}})
			}
			// Vibe 3.2.8 announces the commands in a separate notification.
			time.Sleep(80 * time.Millisecond)
			_ = out.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
				"sessionId": "native", "update": map[string]any{"sessionUpdate": "available_commands_update",
					"availableCommands": []any{map[string]any{"name": "help", "description": "Show help"}}},
			}})
		case "session/close":
			reply(map[string]any{})
		default:
			os.Exit(3)
		}
	}
	os.Exit(0)
}

func TestACPColdCatalogIncludesDelayedCommands(t *testing.T) {
	profile := corePeer(t, "acp-delayed-commands")
	profile.Args[0] = "-test.run=^TestACPDelayedCommandsPeer$"
	r := &Runtime{}
	result, err := r.catalogInspection(nativeContext(t), profile, t.TempDir(), InspectionRequest{Kind: "catalog", ForceRefresh: true})
	if err != nil || !result.Capabilities.Commands || len(result.Tokens) != 1 || result.Tokens[0].InsertText != "/help" {
		t.Fatalf("cold catalog missed the delayed command: %+v, %v", result, err)
	}
}

func TestACPInitialCommandsEmptyAndConcurrentReaders(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := &ACP{}
		started := time.Now()
		if _, err := a.Catalog(t.Context()); err != nil || !time.Now().Equal(started) {
			t.Fatal("a live catalog must not wait for commands")
		}
		readers := make(chan error, 3)
		for range cap(readers) {
			go func() { readers <- a.waitForInitialCommands(t.Context()) }()
		}
		synctest.Wait()
		if len(readers) != 0 {
			t.Fatal("cold catalog returned before notification")
		}
		a.acceptCommands([]any{})
		synctest.Wait()
		if len(readers) != cap(readers) {
			t.Fatal("an empty list must unblock every reader")
		}
		for range cap(readers) {
			if err := <-readers; err != nil {
				t.Fatal(err)
			}
		}
		if err := a.waitForInitialCommands(t.Context()); err != nil || !time.Now().Equal(started) {
			t.Fatal("known empty commands must return immediately")
		}
		a.acceptCommands([]any{map[string]any{"name": "later"}})
		got, err := a.Catalog(t.Context())
		if err != nil || len(got.Tokens) != 1 || got.Tokens[0].InsertText != "/later" {
			t.Fatalf("later updates were ignored: %+v, %v", got, err)
		}
	})
}

func TestACPInitialCommandsBoundedAndCancellable(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		a := &ACP{}
		started := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
		defer cancel()
		if err := a.waitForInitialCommands(ctx); !errors.Is(err, context.DeadlineExceeded) || time.Since(started) != time.Millisecond {
			t.Fatalf("ignored parent context: %v", err)
		}
		started = time.Now()
		if err := a.waitForInitialCommands(t.Context()); err != nil || time.Since(started) != acpInitialCommandsWait {
			t.Fatalf("missing notification should not fail a catalog or block indefinitely: %v", err)
		}
		if a.inspectionCaps.Commands {
			t.Fatal("a timeout must not advertise command support")
		}
	})
}
