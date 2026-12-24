package app

import (
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type effectivePermission struct {
	sessionCapability
	Granted   bool       `json:"granted"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
}

func (m *messagePorts) registerSessionPermissions(r api.Registrar) {
	r.Handle("GET /api/v1/runtime/automation/permissions", api.BodyPolicy{}, func(w http.ResponseWriter, req *http.Request, _ []byte) {
		secret, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
		if !ok || len(req.Header.Values("Authorization")) != 1 || req.URL.RawQuery != "" {
			api.WriteError(w, messagingDenied())
			return
		}
		ctx := req.Context()
		var out []effectivePermission
		err := pgutil.Transact(ctx, m.app.state, func(tx pgx.Tx) error {
			s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, false)
			if err != nil {
				return err
			}
			if !configurationEligible(s) {
				return messagingDenied()
			}
			preset, err := presetConfigurationAccess(ctx, tx, s)
			if err != nil {
				return err
			}
			var admin bool
			if err = tx.QueryRow(ctx, "SELECT is_site_admin FROM aib_cp_users WHERE id=$1", s.OwnerID).Scan(&admin); err != nil {
				return err
			}
			t := grantTarget(s)
			rows, err := tx.Query(ctx, liveGrantsSQL+`SELECT capability,expires_at FROM live_grants WHERE project_id=$3 AND subject_kind=$4 AND subject_id=$5`, s.OwnerID, m.config.Now(), s.ProjectID, t.Kind, t.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			grants := map[string]*time.Time{}
			for rows.Next() {
				var id string
				var until *time.Time
				if err := rows.Scan(&id, &until); err != nil {
					return err
				}
				grants[id] = until
			}
			if err := rows.Err(); err != nil {
				return err
			}
			if preset {
				grants["automation_config"] = nil
			}
			full, all := grants["platform.admin"]
			catalog := capabilityCatalog
			if sessionScriptsEligible(s) {
				scriptCaps, err := projectScriptCapabilities(ctx, tx, s.OwnerID, s.ProjectID)
				if err != nil {
					return err
				}
				catalog = append(catalog[:len(catalog):len(catalog)], scriptCaps...)
			}
			for _, cap := range catalog {
				if cap.Platform && !admin {
					continue
				}
				until, granted := grants[cap.ID]
				if all && (!granted || full == nil || until != nil && full.After(*until)) {
					until, granted = full, true
				}
				out = append(out, effectivePermission{cap, granted, until})
			}
			return nil
		})
		if err != nil {
			api.WriteError(w, err)
			return
		}
		api.WriteJSON(w, 200, map[string]any{"capabilities": out})
	})
}
