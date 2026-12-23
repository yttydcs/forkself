package app

import (
	"context"
	"net/http"

	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/api/stream"
	"github.com/yttydcs/forkself/controller/internal/api/tableshttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/tables"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/crypto"
)

func (a *App) runtimeTableActor(ctx context.Context, secret string, write bool) (tables.Actor, error) {
	s, err := a.control.Sessions.Runtime(ctx, secret)
	if err != nil {
		return tables.Actor{}, err
	}
	if s.ProjectID == "" || s.Hibernated || s.ResidentScope == "system" {
		return tables.Actor{}, contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "Table access requires an active project session.")
	}
	var scopes []string
	if s.AutomationScopes != nil {
		scopes = *s.AutomationScopes
		if !contract.AllowsModule(scopes, "tables") {
			return tables.Actor{}, contract.NewProblem(403, "RUNTIME_SCOPE_DENIED", "Tables are outside this session's granted scope.")
		}
	}
	settings, err := a.caseModuleSettings(ctx, s, "tables", write)
	if err != nil {
		return tables.Actor{}, err
	}
	role, err := a.control.Identity.Role(ctx, s.OwnerID, s.ProjectID)
	if err != nil {
		return tables.Actor{}, err
	}
	// Schema reads must advertise the same write ceiling as mutations.
	if s.CaseExecution != nil && settings.Capabilities["tables"] != "write" {
		role = "viewer"
	}
	if write && role == "viewer" {
		return tables.Actor{}, contract.NewProblem(403, "PROJECT_READ_ONLY", "The current project role does not allow runtime writes.")
	}
	return tables.Actor{
		UserID: s.OwnerID, Roles: map[string]string{s.ProjectID: string(role)},
		RuntimeProject: &s.ProjectID, SessionID: s.ID, SessionScopes: scopes,
	}, nil
}

func (a *App) tables(c Config, keyring *crypto.MasterKeyring, h *controlhttp.Handler, r api.Registrar) error {
	cipher, err := keyring.DomainAEAD("ai-builder-idempotency-v1:")
	if err != nil {
		return err
	}
	sign := signWith(c.AdminToken, "table-share-view")
	viewerName := func(id string) string {
		user, err := a.control.Identity.User(context.Background(), id)
		if err != nil {
			return ""
		}
		return user.Name
	}
	shares := tables.ShareServices{Seal: sealWith(cipher), Open: openWith(cipher), Signature: sign, ViewerName: viewerName,
		Membership: func(user, project string, members []string) (map[string]string, map[string]bool) {
			roles, _ := a.roles(context.Background(), user)
			allowed := map[string]bool{}
			for _, id := range members {
				if role, err := a.control.Identity.Role(context.Background(), id, project); err == nil && role != "" {
					allowed[id] = true
				}
			}
			return roles, allowed
		},
	}
	db, err := tables.Open(tables.Config{PostgresDSN: c.PostgresDSN, ElasticsearchURL: c.ElasticsearchURL, ElasticsearchUser: c.ElasticsearchUser, ElasticsearchPassword: c.ElasticsearchPassword, DisableTables: c.DisableTables, OutboxConcurrency: c.TableOutboxConcurrency, Now: c.Now, Shares: shares, Ledger: tableshttp.Ledger{}}, c.ElasticsearchIndex)
	if err != nil {
		return err
	}
	a.tableStore = db
	if db != nil {
		a.shutdown = append(a.shutdown, db.Close)
		db.MessageRowsChanged = a.emitTableMessageChange
	}
	table := tableshttp.NewHandler(db, tableshttp.Control{
		RuntimeActor: a.runtimeTableActor,
		Actor: func(r *http.Request) (tables.Actor, tableshttp.WatchBrowser, error) {
			actor, token, err := modulePAT(r, h, "tables")
			if err != nil {
				return tables.Actor{}, nil, err
			}
			roles, err := a.roles(r.Context(), actor.Principal.UserID)
			out := tables.Actor{UserID: actor.Principal.UserID, Roles: roles, SystemAccess: actor.SiteAdmin}
			if actor.PAT {
				out.Token = &tables.TokenScope{Mode: token.Mode, AllScopes: token.AllScopes, IncludeGlobal: token.IncludeGlobal, AllowDelete: token.AllowDelete, ProjectIDs: token.ProjectIDs}
				return out, nil, err
			}
			watch := func(ctx context.Context) (context.Context, context.CancelFunc, error) {
				viewer := stream.Actor{UserID: out.UserID, CredentialID: actor.Principal.CredentialID()}
				return a.control.Stream.WatchCredential(ctx, viewer, func(ctx context.Context) (stream.Actor, error) {
					login, err := a.control.Identity.Browser(ctx, actor.Token, c.Now())
					return stream.Actor{UserID: login.UserID, CredentialID: login.Key, ExpiresAt: login.ExpiresAt}, err
				})
			}
			return out, watch, err
		},
		Browser: func(r *http.Request) error { return h.BrowserRequest(r, false, false) },
		Origin:  func(r *http.Request) bool { return h.AllowsOrigin(r, r.Header.Get("Origin")) },
		Attachment: func(w http.ResponseWriter, _ string, _ bool) {
			api.WriteError(w, contract.NewProblem(404, "NOT_FOUND", "Attachment was not found."))
		},
		ViewerName: viewerName, Activity: func(context.Context, tables.Actor, tables.TableSummary, string, string, any, error) {},
	}, c.Now)
	tableshttp.Register(r, tableshttp.Routes{Table: table.Table, PublicTable: table.PublicTable, Collaboration: table.Collaboration, PublicCollaboration: table.PublicCollaboration, PublicAsset: table.PublicAsset})
	return nil
}
