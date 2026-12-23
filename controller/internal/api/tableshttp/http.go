package tableshttp

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/tables"
)

func TablesUnconfigured() error {
	return problem(503, "DATA_STORE_UNCONFIGURED", "Configure PostgreSQL and Elasticsearch to enable tables.")
}

func readTableAppendKey(r *http.Request, raw []byte) (*tables.AppendKey, error) {
	values := r.Header.Values("Idempotency-Key")
	if len(values) == 0 {
		return nil, nil
	}
	if len(values) != 1 || len(values[0]) < 1 || len(values[0]) > 128 ||
		strings.IndexFunc(values[0], func(c rune) bool { return c < 0x21 || c > 0x7e }) >= 0 {
		return nil, invalid("Provide one Idempotency-Key of 1 to 128 visible ASCII characters.")
	}
	return &tables.AppendKey{Key: values[0], Hash: digest(raw)}, nil
}

func writeTableResult(w http.ResponseWriter, status int, result any, err error) {
	if err != nil {
		writeError(w, tables.Error(err))
		return
	}
	writeJSON(w, status, result)
}

func (s *Handler) tableActor(r *http.Request, action string) (tables.Actor, error) {
	token, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !bearer || !strings.HasPrefix(token, "asess_") {
		actor, _, err := s.control.Actor(r)
		return actor, err
	}
	if len(r.Header.Values("Authorization")) != 1 || s.control.RuntimeActor == nil {
		return tables.Actor{}, problem(401, "UNAUTHORIZED", "A single current session credential is required.")
	}
	if len(r.Header.Values("X-Share-View-Token")) != 0 {
		return tables.Actor{}, problem(403, "RUNTIME_SCOPE_DENIED", "Session access cannot be combined with a share.")
	}
	// Query is a POST. New routes must opt in before they accept session credentials.
	write := false
	switch action {
	case "list", "schema", "query", "get-row":
	case "create", "append", "upsert", "patch", "claim", "release":
		write = true
	default:
		return tables.Actor{}, problem(403, "RUNTIME_SCOPE_DENIED", "This table action is unavailable to sessions.")
	}
	return s.control.RuntimeActor(r.Context(), token, write)
}

func (s *Handler) Table(w http.ResponseWriter, r *http.Request, action string) {
	if s.tables == nil {
		writeError(w, TablesUnconfigured())
		return
	}
	a, err := s.tableActor(r, action)
	if err != nil {
		writeError(w, err)
		return
	}
	raw, err := ReadBody(w, r)
	if err != nil {
		writeError(w, err)
		return
	}
	ctx := r.Context()
	if action == "list" {
		result, err := s.tables.List(ctx, a, r.URL.Query().Get("scope"), r.URL.Query().Get("projectId"))
		writeTableResult(w, 200, result, err)
		return
	}
	if action == "create" {
		var input tables.TableCreateInput
		if err := decodeBody(raw, &input); err != nil {
			writeError(w, err)
			return
		}
		id, err := newID("tbl_")
		if err != nil {
			writeTableResult(w, 0, nil, err)
			return
		}
		result, err := s.tables.Create(ctx, a, id, input)
		s.control.Activity(ctx, a, tables.TableSummary{}, action, "", result, err)
		writeTableResult(w, 201, result, err)
		return
	}
	id := r.PathValue("id")
	if !tables.TableIDs([]string{id}, "tbl_") {
		writeError(w, missing())
		return
	}
	needCols := action == "schema" || action == "query" || action == "get-row"
	t, err := s.tables.Schema(ctx, id, needCols)
	if err != nil {
		writeTableResult(w, 0, nil, err)
		return
	}
	if err = a.Authorize(t, "read"); err != nil {
		writeError(w, err)
		return
	}
	protected := action == "query" || action == "get-row" || action == "append" || action == "upsert" || action == "patch" || action == "delete" || action == "claim" || action == "release" || action == "presence"
	if err = s.tables.AuthorizeProjectView(ctx, &a, t, r.Header.Get("X-Share-View-Token"), protected); err != nil {
		writeTableResult(w, 0, nil, err)
		return
	}
	if action == "create-snapshot" || action == "delete-table" || action == "column" || action == "drop-column" || action == "append" || action == "upsert" {
		// Large snapshots, schema changes, and bulk row imports may outlive the common
		// HTTP write deadline. Client cancellation still cancels the PostgreSQL transaction.
		if err := http.NewResponseController(w).SetWriteDeadline(time.Time{}); err != nil && !errors.Is(err, http.ErrNotSupported) {
			writeTableResult(w, 0, nil, err)
			return
		}
	}
	req := tables.Request{Method: r.Method, Query: r.URL.Query(), RowID: r.PathValue("rowId"), ColumnID: r.PathValue("colId"), ShareID: r.PathValue("shareId"), Decode: decodeBody}
	req.Append = func() (*tables.AppendKey, error) { return readTableAppendKey(r, raw) }
	status, result, err := s.tables.Dispatch(ctx, req, a, t, raw, action)
	if receipt, ok := result.(tables.AppendResult); !ok || !receipt.IsReplay() {
		s.control.Activity(ctx, a, t, action, r.PathValue("colId"), result, err)
	}
	writeTableResult(w, status, result, err)
}
