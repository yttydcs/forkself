package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/api/knowledgehttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/knowledge"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/crypto"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func sessionMemoryToken(source sessions.Session, user string) *knowledge.TokenRecord {
	token := knowledge.MemoryToken{Mode: "write", Scopes: []string{"memory"},
		IncludeGlobal: source.ProjectID == "" && source.OwnerID == user && source.CaseExecution == nil && source.ResidentScope != "system"}
	if source.ProjectID != "" {
		token.ProjectIDs = []string{source.ProjectID}
	}
	return &knowledge.TokenRecord{OwnerID: user, Token: token}
}

func bindMemorySession(access *knowledge.Access, source sessions.Session) {
	access.RuntimeSessionID = source.ID
	if source.OwnerID == access.UserID && source.CaseExecution == nil {
		access.RuntimeResidentID, access.RuntimeResidentEpoch = source.ResidentID, source.ResidentEpoch
	}
}

func (a *App) applyProjectsManageMemoryScope(ctx context.Context, access *knowledge.Access, now time.Time) error {
	if access == nil || access.Token == nil || !access.Token.Token.IncludeGlobal || access.RuntimeSessionID == "" {
		return nil
	}
	var granted bool
	err := pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
		s, err := a.control.Sessions.OwnedTx(ctx, tx, access.UserID, access.RuntimeSessionID)
		if err != nil {
			if cErr, ok := err.(*contract.Problem); ok && cErr.Status == 404 {
				return nil
			}
			return err
		}
		if s.ProjectID != "" || s.CaseExecution != nil || s.Status == "closed" || s.ArchivedAt != nil {
			return nil
		}
		var accessErr error
		granted, accessErr = a.sessionCapabilityAccess(ctx, tx, s, "projects.manage", now)
		if accessErr != nil {
			if cErr, ok := accessErr.(*contract.Problem); ok && cErr.Status == 403 {
				granted = false
				return nil
			}
			return accessErr
		}
		return nil
	})
	if err != nil {
		return err
	}
	if !granted {
		access.Token.Token.ProjectIDs = nil
		return nil
	}
	var ids []string
	for id, role := range access.Roles {
		if role == "owner" || role == "admin" {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	access.Token.Token.ProjectIDs = ids
	return nil
}

// Recheck the current assignment for every guarded operation. Role changes
// and handoffs must apply without issuing a fresh session credential.
func (a *App) residentMemoryAccess(ctx context.Context, access *knowledge.Access) error {
	if access.RuntimeResidentID == "" {
		return nil
	}
	role, err := a.control.Sessions.Resident(ctx, access.RuntimeResidentID)
	if err != nil {
		return err
	}
	if !role.Details.Enabled || role.ActiveSessionID != access.RuntimeSessionID || role.OwnerID != access.UserID || role.Epoch != access.RuntimeResidentEpoch {
		return nil
	}
	personal := role.Scope == "personal" && role.ProjectID == "" && access.Token.Token.IncludeGlobal
	project := role.Scope == "project" && len(access.Token.Token.ProjectIDs) == 1 && role.ProjectID == access.Token.Token.ProjectIDs[0] && access.Roles[role.ProjectID] != ""
	if !personal && !project {
		return nil
	}
	access.PersonalMemoryWrite = personal && role.Details.RoleKind == "router" && role.Details.ParentAgentID == "" && role.Details.PersonalMemoryWrite
	access.ResidentLibraries = make(map[string]string, len(role.Details.MemoryLibraryBindings))
	for _, binding := range role.Details.MemoryLibraryBindings {
		mode := binding.Mode
		if project && access.Roles[role.ProjectID] == "viewer" {
			mode = "read"
		}
		access.ResidentLibraries[binding.LibraryID] = mode
	}
	return nil
}

func (a *App) knowledge(c Config, keyring *crypto.MasterKeyring, h *controlhttp.Handler, r api.Registrar) error {
	if c.DisableKnowledge {
		knowledgehttp.Register(r, knowledgehttp.Routes{ExternalTokens: true, REST: func(*http.Request, bool) (knowledgehttp.RESTSession, error) {
			return knowledgehttp.RESTSession{}, unavailable()
		}, MCP: func(*http.Request) (knowledgehttp.MCPCall, error) { return nil, unavailable() }, MCPGet: func(*http.Request) error { return unavailable() }})
		return nil
	}
	cipher, err := keyring.DomainAEAD("ai-builder-memories-v1:")
	if err != nil {
		return err
	}
	var svc *knowledge.Service
	snapshot := func(ctx context.Context, user string, token *knowledge.TokenRecord) (*knowledge.Access, error) {
		projects, err := a.control.Identity.Projects(ctx, user)
		if err != nil {
			return nil, err
		}
		out := &knowledge.Access{UserID: user, Cookie: token == nil, Token: token, Roles: map[string]string{}, Names: map[string]string{},
			ProjectLibraries: map[string][]string{}, ProjectLibraryWrites: map[string][]string{}}
		for _, p := range projects {
			out.Roles[p.ID], out.Names[p.ID], out.ProjectLibraries[p.ID] = string(p.MyRole), p.Name, p.MemoryLibraryIDs
			out.ProjectLibraryWrites[p.ID] = p.MemoryLibraryWriteIDs
		}
		svc.RefreshRoles(out)
		return out, nil
	}
	svc, err = knowledge.Open(a.state, cipher, c.Now, knowledge.DefaultLimits(), knowledge.Control{
		Fence: &sync.RWMutex{}, Generation: func() uint64 { return 0 },
		Refresh: func(v *knowledge.Access) (*knowledge.Access, error) {
			next, err := snapshot(context.Background(), v.UserID, v.Token)
			if err != nil {
				return nil, err
			}
			next.Verify, next.RuntimeSessionID = v.Verify, v.RuntimeSessionID
			next.RuntimeResidentID, next.RuntimeResidentEpoch = v.RuntimeResidentID, v.RuntimeResidentEpoch
			if err := a.applyProjectsManageMemoryScope(context.Background(), next, c.Now()); err != nil {
				return nil, err
			}
			return next, a.residentMemoryAccess(context.Background(), next)
		},
		ReadableSession: func(user, id string) (string, string, bool) {
			v, err := a.canReadSession(context.Background(), user, id, c.Now())
			return v.OwnerID, v.ProjectID, err == nil
		},
		UnbindLibrary: func(id string) error {
			ctx := context.Background()
			return pgutil.Transact(ctx, a.state, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `UPDATE aib_cp_projects SET record=jsonb_set(jsonb_set(record,'{memoryLibraryIds}',(record->'memoryLibraryIds')-$1),
					'{memoryLibraryWriteIds}',coalesce(record->'memoryLibraryWriteIds','[]'::jsonb)-$1),updated_at=now()
					WHERE record->'memoryLibraryIds' ? $1`, id); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `UPDATE aib_cp_resident_agents SET record=jsonb_set(record,'{memoryLibraryBindings}',
					jsonb_path_query_array(record->'memoryLibraryBindings', '$[*] ? (@.libraryId != $id)', jsonb_build_object('id',$1::text))),updated_at=now()
					WHERE record->'memoryLibraryBindings' @> jsonb_build_array(jsonb_build_object('libraryId',$1::text))`, id)
				return err
			})
		},
		PublishActivity: func(session string, event contract.ResourceActivity) {},
	}, knowledgehttp.Ledger{Pool: a.state})
	if err != nil {
		return err
	}
	a.knowledgeSvc = svc
	a.memoryReference = func(ctx context.Context, user string, source sessions.Session, id string) (knowledge.MemoryItemSummary, string, error) {
		access, err := snapshot(ctx, user, sessionMemoryToken(source, user))
		if err != nil {
			return knowledge.MemoryItemSummary{}, "", err
		}
		bindMemorySession(access, source)
		err = a.residentMemoryAccess(ctx, access)
		if err != nil {
			return knowledge.MemoryItemSummary{}, "", err
		}
		return svc.ReferenceItem(access, id)
	}
	handler := knowledgehttp.NewHandler(svc)
	access := func(r *http.Request, tokenForbidden bool) (*knowledge.Access, error) {
		if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer asess_"); ok {
			if tokenForbidden {
				return nil, knowledge.AccountRequired("This action requires an account session.")
			}
			secret := "asess_" + token
			source, err := a.control.Sessions.Runtime(r.Context(), secret)
			if err != nil {
				return nil, err
			}
			write := knowledgehttp.Mutates(r.Pattern)
			if err = a.caseModule(r.Context(), source, "memory", write); err != nil {
				return nil, err
			}
			sum := sha256.Sum256([]byte(secret))
			hash := hex.EncodeToString(sum[:])
			record := sessionMemoryToken(source, source.OwnerID)
			record.Hash, record.Token.ID = hash, source.ID+"_"+hash
			if source.CaseExecution != nil && !write {
				record.Token.Mode = "read"
			}
			acc, err := snapshot(r.Context(), source.OwnerID, record)
			if err != nil {
				return nil, err
			}
			bindMemorySession(acc, source)
			if err = a.applyProjectsManageMemoryScope(r.Context(), acc, c.Now()); err != nil {
				return nil, err
			}
			acc.Verify = func() error { _, err := a.control.Sessions.Runtime(r.Context(), secret); return err }
			return acc, nil
		}
		actor, token, err := modulePAT(r, h, "memory")
		if err != nil {
			return nil, err
		}
		var record *knowledge.TokenRecord
		if actor.PAT {
			if tokenForbidden {
				return nil, knowledge.AccountRequired("This action requires the account session.")
			}
			record = &knowledge.TokenRecord{OwnerID: actor.Principal.UserID, Hash: actor.Principal.CredentialID(), Token: knowledge.MemoryToken{ID: token.ID, Name: token.Name, Mode: token.Mode, Scopes: token.Scopes, AllowDelete: token.AllowDelete, AllScopes: token.AllScopes, IncludeGlobal: token.IncludeGlobal, ProjectIDs: token.ProjectIDs}}
		}
		acc, err := snapshot(r.Context(), actor.Principal.UserID, record)
		if err != nil {
			return nil, err
		}
		if actor.PAT {
			acc.Verify = func() error {
				_, err := a.control.Identity.Token(r.Context(), actor.Principal, "memory", c.Now())
				return err
			}
		}
		return acc, nil
	}
	mcp := func(req *http.Request) (knowledgehttp.MCPCall, error) {
		if req.Header.Get("Authorization") == "" {
			return nil, knowledge.Unauthorized()
		}
		acc, err := access(req, false)
		if err != nil {
			return nil, err
		}
		return func(r knowledgehttp.MCPRequest) knowledgehttp.MCPResponse { return handler.MCPResponse(acc, r) }, nil
	}
	knowledgehttp.Register(r, knowledgehttp.Routes{
		ExternalTokens: true,
		REST: func(req *http.Request, tokensOnly bool) (knowledgehttp.RESTSession, error) {
			acc, err := access(req, tokensOnly)
			if err != nil {
				return knowledgehttp.RESTSession{}, err
			}
			return knowledgehttp.RESTSession{Subject: contract.Subject{ID: contract.EntityID(acc.UserID), BrowserSession: acc.Cookie}, Dispatch: func(raw []byte) (int, []byte, error) { return handler.Dispatch(acc, req, raw) }}, nil
		},
		MCP:    mcp,
		MCPGet: func(r *http.Request) error { _, err := mcp(r); return err },
	})
	return nil
}
