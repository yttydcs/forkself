package control

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

//go:embed workspace_layout.sql
var workspaceLayoutSchema string

func MigrateWorkspaceLayoutTx(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, workspaceLayoutSchema)
	return err
}

const maxLayoutRevision = 1<<53 - 1

type layoutHeader struct {
	revision int64
	order    []string
	active   string
	bytes    int
	sidebar  *string
}

func readLayoutHeader(ctx context.Context, tx pgx.Tx, user string, includeSidebar bool) (layoutHeader, error) {
	var h layoutHeader
	err := tx.QueryRow(ctx, `SELECT revision,tab_order,active_tab_id,total_bytes,CASE WHEN $2 THEN sidebar END
 FROM aib_cp_workspace_layouts WHERE user_id=$1`, user, includeSidebar).
		Scan(&h.revision, &h.order, &h.active, &h.bytes, &h.sidebar)
	if errors.Is(err, pgx.ErrNoRows) {
		return layoutHeader{}, nil
	}
	return h, err
}

// WorkspaceLayout returns a single coherent revision. Deltas always include
// the full order so the client can remove closed tabs without a deletion log.
func (s *Service) WorkspaceLayout(ctx context.Context, user string, since int64, includeSidebar bool) (map[string]any, error) {
	out := make(map[string]any)
	err := pgx.BeginTxFunc(ctx, s.pool, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		h, err := readLayoutHeader(ctx, tx, user, includeSidebar)
		if err != nil {
			return err
		}
		out["revision"] = h.revision
		if since == h.revision {
			return nil
		}
		if h.revision == 0 {
			out["layout"] = nil
			return nil
		}
		// A cursor ahead of the server can follow a restore from backup.
		full := since < 0 || since > h.revision
		if full {
			since = 0
		}
		rows, err := tx.Query(ctx, `SELECT t.content FROM unnest($2::text[]) WITH ORDINALITY AS o(id,pos)
 JOIN aib_cp_workspace_tabs t ON t.user_id=$1 AND t.tab_id=o.id
 WHERE t.revision>$3 ORDER BY o.pos`, user, h.order, since)
		if err != nil {
			return err
		}
		tabs, err := pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
		if err != nil {
			return err
		}
		target := out
		if full {
			if len(tabs) != len(h.order) {
				return errors.New("incomplete workspace layout")
			}
			target = map[string]any{"tabs": tabs, "activeTabId": h.active}
			out["layout"] = target
		} else {
			out["tabs"], out["activeTabId"], out["order"] = tabs, h.active, h.order
		}
		if h.sidebar != nil {
			target["sidebar"] = json.RawMessage(*h.sidebar)
		}
		return nil
	})
	return out, err
}

func (s *Service) SaveWorkspaceLayout(ctx context.Context, user string, raw []byte) (int64, error) {
	p, err := parseLayoutPatch(raw)
	if err != nil {
		return 0, err
	}
	err = pgutil.WithTransaction(ctx, s.pool, func(ctx context.Context, tx pgx.Tx) error {
		// Serialize even the very first write when no header exists to lock.
		if err := pgutil.LockTransactionKey(ctx, tx, "workspace-layout", user); err != nil {
			return err
		}
		h, err := readLayoutHeader(ctx, tx, user, false)
		if err != nil {
			return err
		}
		if h.revision != p.revision {
			return contract.NewProblem(409, "WORKSPACE_LAYOUT_CONFLICT", "Workspace changed on another device. Reload the layout and retry.")
		}
		if err := p.apply(ctx, tx, user, h); err != nil {
			return err
		}
		s.publishAfter(ctx, contract.CommittedChanges{{Kind: "workspace_layout", ID: contract.EntityID(user), LastSequence: p.revision + 1}})
		return nil
	})
	return p.revision + 1, err
}

func (p layoutPatch) apply(ctx context.Context, tx pgx.Tx, user string, h layoutHeader) error {
	if p.active == "" {
		p.active = h.active
	}
	if p.order == nil {
		p.order = h.order
	}
	if !slices.Contains(p.order, p.active) {
		return invalidLayout("The active tab must be in the final order.")
	}
	kept := make(map[string]bool, len(p.order))
	for _, id := range p.order {
		kept[id] = true
	}
	var remove []string
	for _, id := range h.order {
		if !kept[id] || p.tabs[id] != nil {
			remove = append(remove, id)
		}
		delete(kept, id)
	}
	for id := range kept {
		if p.tabs[id] == nil {
			return invalidLayout("Provide the contents of every newly opened tab.")
		}
	}
	var tabIDs, contents, parents, nodeIDs []string
	for _, id := range p.order {
		if t := p.tabs[id]; t != nil {
			tabIDs = append(tabIDs, id)
			contents = append(contents, t.content)
			h.bytes += len(t.content)
			for _, node := range t.ids {
				parents = append(parents, id)
				nodeIDs = append(nodeIDs, node)
			}
		}
	}
	if len(tabIDs) != len(p.tabs) {
		return invalidLayout("Updated tabs must appear in the final order.")
	}
	// Release all replaced IDs before inserting their new owners. This also
	// supports moving panes between tabs in one atomic patch.
	if len(remove) > 0 {
		var freed int
		err := tx.QueryRow(ctx, `WITH deleted AS (
 DELETE FROM aib_cp_workspace_tabs WHERE user_id=$1 AND tab_id=ANY($2)
 RETURNING octet_length(content) AS size)
 SELECT coalesce(sum(size),0) FROM deleted`, user, remove).Scan(&freed)
		if err != nil {
			return err
		}
		h.bytes -= freed
	}
	if h.bytes > 64<<20 {
		return contract.NewProblem(413, "WORKSPACE_LAYOUT_TOO_LARGE", "The layout exceeds 64 MiB. Close some tabs and retry.")
	}
	next := h.revision + 1
	if len(tabIDs) == 0 && len(remove) == 0 && slices.Equal(p.order, h.order) {
		_, err := tx.Exec(ctx, `UPDATE aib_cp_workspace_layouts SET revision=$2,active_tab_id=$3,
 sidebar=coalesce($4,sidebar) WHERE user_id=$1`, user, next, p.active, p.sidebar)
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO aib_cp_workspace_layouts(user_id,revision,tab_order,active_tab_id,total_bytes,sidebar)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET revision=$2,tab_order=$3,active_tab_id=$4,total_bytes=$5,
 sidebar=coalesce(excluded.sidebar,aib_cp_workspace_layouts.sidebar)`,
		user, next, p.order, p.active, h.bytes, p.sidebar)
	if err != nil || len(tabIDs) == 0 {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO aib_cp_workspace_tabs(user_id,tab_id,revision,content)
 SELECT $1,id,$2,content FROM unnest($3::text[],$4::text[]) t(id,content)`, user, next, tabIDs, contents)
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO aib_cp_workspace_layout_ids(user_id,tab_id,node_id)
 SELECT $1,parent,id FROM unnest($2::text[],$3::text[]) t(parent,id) ON CONFLICT DO NOTHING`, user, parents, nodeIDs)
	if err == nil && tag.RowsAffected() != int64(len(nodeIDs)) {
		return invalidLayout("Tab, pane and split IDs must be unique across the entire workspace.")
	}
	return err
}
