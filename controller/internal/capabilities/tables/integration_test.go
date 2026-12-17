package tables

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/yttydcs/forkself/controller/internal/testkit"
)

func IntegrationTable(t *testing.T, d *Store, a Actor, input TableCreateInput) TableSummary {
	t.Helper()
	id, err := newID("tbl_test_")
	if err != nil {
		t.Fatal(err)
	}
	result, err := d.Create(context.Background(), a, id, input)
	if err != nil {
		t.Fatal(Error(err))
	}
	return result.(map[string]any)["table"].(TableSummary)
}

func TableText(s string) *string { return &s }

func testTableColumn(name, kind string) TableColumnInput {
	return TableColumnInput{Name: TableText(name), Type: TableText(kind)}
}

func NasTableFailure(err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return fmt.Errorf("PostgreSQL SQLSTATE %s", pg.Code)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	var api *apiError
	if errors.As(err, &api) {
		return api
	}
	return fmt.Errorf("table backend error type %T", err)
}

type TableTestTransport func(*http.Request) (*http.Response, error)

func (transport TableTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func TestTableSessionWritersPostgres(t *testing.T) {
	ctx := t.Context()
	pool, err := OpenPostgres(ctx, testkit.Postgres(t))
	if err != nil {
		t.Fatal(NasTableFailure(err))
	}
	defer pool.Close()
	d := &Store{Pg: pool, Now: time.Now, PatchCtx: ctx, WriteGates: map[string]*TableWriteGate{}}
	first := Actor{UserID: "user_owner", SessionID: "session_first", Roles: map[string]string{"project_test": "owner"}}
	second := first
	second.SessionID = "session_second"
	table := IntegrationTable(t, d, first, TableCreateInput{Name: "Shared", ProjectID: "project_test"})
	if table.OwnerID != first.UserID {
		t.Fatal("table ownership must remain with the user")
	}
	write := func(actor Actor, action string, input TableRowsInput) map[string]any {
		t.Helper()
		_, result, err := d.WriteRows(ctx, actor, table.ID, action, input)
		if err != nil {
			t.Fatal(action, NasTableFailure(err))
		}
		return result.(map[string]any)
	}
	ids := write(first, "append", TableRowsInput{Rows: []map[string]any{{"Title": "one"}, {"Title": "two"}}})["rowIds"].([]string)
	lease := write(second, "claim", TableRowsInput{Limit: 1})
	row := lease["claimed"].([]TableRow)[0]
	if row.UpdatedBy != first.SessionID || row.ClaimedBy != second.SessionID {
		t.Fatalf("unexpected writer/claimant: %s/%s", row.UpdatedBy, row.ClaimedBy)
	}
	release := TableRowsInput{ClaimToken: lease["claimToken"].(string)}
	if write(first, "release", release)["released"] != int64(0) || write(second, "release", release)["released"] != int64(1) {
		t.Fatal("lease was not bound to the claiming session")
	}

	// Force one revision for two same-account sessions without relying on timing.
	patch := func(actor Actor, id, title string) PreparedTablePatch {
		return PreparedTablePatch{Waiter: &tablePatchWaiter{ctx: ctx, Actor: actor, input: TableRowsInput{
			Patches: []map[string]any{{"rowId": id, "cells": map[string]any{"Title": title}}},
		}}}
	}
	var writers []Actor
	d.MessageRowsChanged = func(_ context.Context, _ pgx.Tx, _ TableSummary, actor Actor, sources []Actor) error {
		if actor.writerID() != "" {
			t.Error("a coalesced revision attributed to just one writer")
		}
		writers = sources
		return nil
	}
	_, replay, err := d.commitTablePatchGroup(table.ID, []PreparedTablePatch{
		patch(second, ids[0], "new one"), patch(first, ids[1], "new two"),
	})
	if err != nil || replay || len(writers) != 2 || writers[0].SessionID != second.SessionID || writers[1].SessionID != first.SessionID {
		t.Fatalf("unexpected group result: replay=%v writers=%d err=%v", replay, len(writers), err)
	}
	rows, err := FetchTableRows(ctx, pool, table.ID, ids)
	if err != nil || len(rows) != 2 {
		t.Fatalf("read back %d rows: %v", len(rows), err)
	}
	want := map[string]string{ids[0]: second.SessionID, ids[1]: first.SessionID}
	for _, r := range rows {
		if r.UpdatedBy != want[r.ID] || r.ClaimedBy != "" {
			t.Fatalf("unexpected writer/claimant for %s: %s/%s", r.ID, r.UpdatedBy, r.ClaimedBy)
		}
	}
}
