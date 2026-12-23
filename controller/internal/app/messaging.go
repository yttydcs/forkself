package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/api/messaginghttp"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/capabilities/scripts"
	"github.com/yttydcs/forkself/controller/internal/capabilities/tables"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/kernel"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func tokenScope(actor controlhttp.Actor, t identity.PAT, scope, project string) bool {
	if !actor.PAT {
		return true
	}
	switch scope {
	case "system":
		return actor.SiteAdmin && (t.IncludeGlobal || t.AllScopes)
	case "project":
		return t.AllScopes || slices.Contains(t.ProjectIDs, project)
	case "personal":
		return true
	}
	return false
}

func (a *App) messaging(c Config, h *controlhttp.Handler, r api.Registrar, sc *scripts.Store, k *kernel.Store, seal, unseal func([]byte) ([]byte, error)) error {
	if c.DisableMessaging {
		messaginghttp.Register(r, func() *messaging.Store { return nil }, nil)
		return nil
	}
	m := messagePorts{app: a, config: c, scripts: sc, kernel: k}
	db, err := messaging.Open(a.data, c.AllowPrivateMessageEndpoints, c.Now, m.ports(h, seal, unseal))
	if err != nil {
		return err
	}
	m.store, a.messageStore = db, db
	m.registerSessionConfiguration(r)
	m.registerSessionGrants(h, r)
	h.InitializeProjectMessages = m.initializeProjectMessages
	if err := m.initializeProjectMessages(context.Background(), ""); err != nil {
		return err
	}
	messaginghttp.Register(r, func() *messaging.Store { return db }, func(req *http.Request, pattern string, body []byte) (int, any, error) {
		return m.request(h, req, pattern, body)
	})
	db.Start()
	a.shutdown = append(a.shutdown, db.Close)
	return nil
}

type messagePorts struct {
	app     *App
	config  Config
	scripts *scripts.Store
	store   *messaging.Store
	kernel  *kernel.Store
}

func (m *messagePorts) request(h *controlhttp.Handler, req *http.Request, pattern string, body []byte) (int, any, error) {
	ctx := req.Context()
	if strings.Contains(pattern, "/runtime/messages/") {
		secret, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
		if !ok || len(req.Header.Values("Authorization")) != 1 || !strings.HasPrefix(secret, "asess_") || strings.ContainsAny(secret, " ,\t") {
			return 0, nil, contract.NewProblem(401, "UNAUTHENTICATED", "A session credential is required.")
		}
		if pattern == "POST /api/v1/runtime/messages/reply" {
			return m.runtimeMessageReply(req, secret, body)
		}
		return m.runtimeMessageCapabilities(req, secret)
	}
	if secret, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer "); ok && strings.HasPrefix(secret, "asess_") {
		switch pattern {
		case "POST /api/v1/channels/{id}/send":
			return m.sessionMessageSend(req, secret, body)
		case "GET /api/v1/channels", "GET /api/v1/event-sources", "GET /api/v1/event-deliveries":
			if pattern == "GET /api/v1/event-deliveries" && req.URL.Query().Has("replyable") {
				return m.sessionReplyable(req, secret)
			}
			return m.sessionMessageDiagnostics(req, pattern, secret)
		}
	}
	actor, t, err := modulePAT(req, h, "messages")
	var source sessions.Session
	var runtimeSecret string
	user := actor.Principal.UserID
	if value, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer asess_"); ok && strings.Contains(pattern, "/sessions/") {
		runtimeSecret = "asess_" + value
		source, err = m.app.control.Sessions.Runtime(ctx, runtimeSecret)
		if err == nil {
			err = m.app.caseModule(ctx, source, "messages", req.Method != http.MethodGet && req.Method != http.MethodHead)
		}
		user = source.OwnerID
	}
	if err != nil {
		if pattern == "GET /api/v1/messages/email-actions/{token}" {
			return m.store.EmailAction(ctx, messaging.Actor{}, messaginghttp.Request(req, pattern, body))
		}
		return 0, nil, err
	}
	roles, err := m.app.roles(ctx, user)
	if err != nil {
		return 0, nil, err
	}
	write := !actor.PAT || t.Mode == "write"
	if req.Method != http.MethodGet && req.Method != http.MethodHead && !write {
		return 0, nil, messagingDenied()
	}
	if actor.PAT && !t.AllowDelete && (req.Method == http.MethodDelete || strings.HasSuffix(pattern, "/delete")) {
		return 0, nil, messagingDenied()
	}
	role := func(scope, owner, project string) string {
		if source.CaseExecution != nil && (project != source.ProjectID || scope == "system") {
			return ""
		}
		if !tokenScope(actor, t, scope, project) {
			return ""
		}
		return roleFor(user, actor.SiteAdmin, roles, scope, owner, project)
	}
	a := messaging.Actor{UserID: user, Write: write, PAT: actor.PAT, Scopes: t.Scopes, Role: role, Visible: func(scope, project string) messaging.SourceAccess {
		v := messaging.SourceAccess{Projects: []string{}, Personal: (scope == "" || scope == "personal") && role("personal", user, "") != "", System: (scope == "" || scope == "system") && role("system", user, "") != ""}
		for id := range roles {
			if (scope == "" || scope == "project") && (project == "" || project == id) && role("project", "", id) != "" {
				v.Projects = append(v.Projects, id)
			}
		}
		return v
	}}
	if runtimeSecret != "" {
		a.Session = &messaging.SessionOrigin{ID: source.ID, CaseID: source.CaseID}
		a.CurrentSession = func() (messaging.SessionOrigin, error) {
			current, err := m.app.control.Sessions.Runtime(ctx, runtimeSecret)
			return messaging.SessionOrigin{ID: current.ID, CaseID: current.CaseID}, err
		}
	}
	input := messaginghttp.Request(req, pattern, body)
	target := func(ctx context.Context, src messaging.EventSource, sub messaging.EventSubscription) (string, error) {
		asset, err := m.asset(ctx, m.app.data, sub)
		if err != nil {
			return "", err
		}
		if role(asset.Scope, asset.Owner, asset.Project) == "" || asset.Scope != src.Scope || asset.Project != src.ProjectID {
			return "", messagingDenied()
		}
		return asset.Name, nil
	}
	switch {
	case strings.Contains(pattern, "/messages/routes") || pattern == "GET /api/v1/messages/topology":
		return m.store.Routes(ctx, a, input, messaging.RouteHooks{
			CanBindSession: func(id, project, scope string) bool {
				v, err := m.app.canReadSession(ctx, user, id, m.config.Now())
				actual := messageSessionScope(v.Session)
				return err == nil && v.ProjectID == project && (scope == "" || scope == actual) && role(actual, v.OwnerID, project) != "" &&
					(v.OwnerID == user || roles[project] == "owner" || roles[project] == "admin")
			},
			SourceVisible: func(kind, id string, route messaging.MessageRoute) bool {
				switch kind {
				case "resident_agent", "script", "table":
					asset, err := m.asset(ctx, m.app.data, messaging.EventSubscription{TargetKind: kind, TargetID: id})
					return err == nil && asset.Scope == route.Scope && asset.Project == route.ProjectID && role(asset.Scope, asset.Owner, asset.Project) != ""
				case "machine":
					if route.Scope == "project" {
						return false
					}
					if id == "all" {
						return true
					}
					device, err := m.app.control.Fleet.Machine(ctx, user, id, m.config.Now())
					return err == nil && role(route.Scope, device.OwnerID, route.ProjectID) != ""
				default:
					if route.Scope != "personal" {
						return false
					}
					if id == "all" {
						return true
					}
					var owned bool
					err := m.app.state.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_res_records WHERE id=$1 AND record->>'kind'='device_resource'
                         AND record->>'ownerId'=$2)`, id, user).Scan(&owned)
					return err == nil && owned
				}
			},
			SourceAsset: func(ctx context.Context, kind, id string) (messaging.MessageTargetAsset, error) {
				return m.asset(ctx, m.app.data, messaging.EventSubscription{TargetKind: kind, TargetID: id})
			},
			UserExists:    func(id string) bool { _, err := m.app.control.Identity.User(ctx, id); return err == nil },
			ProjectMember: func(id, project string) bool { return m.app.scopeAccess(ctx, id, project, false) == nil },
			Target:        target, Names: func(context.Context, *messaging.MessageRoute) {},
		})
	case strings.Contains(pattern, "/messages/events/"):
		return m.store.Trace(ctx, a, input.ID, func(ctx context.Context, target *messaging.EventDelivery) error {
			if target.TargetKind == "session" {
				view, err := m.app.canReadSession(ctx, user, target.TargetID, m.config.Now())
				if err == nil && role(messageSessionScope(view.Session), view.OwnerID, view.ProjectID) != "" {
					target.TargetName = view.Title
				}
				return nil
			}
			item, err := m.asset(ctx, m.app.data, messaging.EventSubscription{TargetKind: target.TargetKind, TargetID: target.TargetID})
			if err == nil && role(item.Scope, item.Owner, item.Project) != "" {
				target.TargetName = item.Name
			}
			return nil
		})
	case strings.Contains(pattern, "/messages/email-actions/"):
		return m.store.EmailAction(ctx, a, input)
	case strings.Contains(pattern, "/messages/identity-bindings"):
		return m.store.Identities(ctx, a, input)
	case strings.Contains(pattern, "/messages/runs"):
		return m.store.Runs(ctx, a, input, func(_ context.Context, in messaging.MessageBatchInput) (string, []messaging.MessageWorkItem, error) {
			return m.snapshotTable(req, actor, t, in)
		})
	case strings.Contains(pattern, "/messages/interactions"):
		return m.store.Interactions(ctx, a, input, func(_ context.Context, items []messaging.MessageInteraction) ([]messaging.MessageInteraction, error) {
			for i := range items {
				items[i].CanRespond = write && items[i].OwnerID == user && (!isConfigurationRequest(items[i]) || !actor.PAT)
			}
			return items, nil
		})
	case strings.Contains(pattern, "/channels"):
		return m.store.Channels(ctx, a, input)
	case pattern == "POST /api/v1/sessions/{id}/messages/ask":
		if runtimeSecret == "" || source.ID != input.ID {
			return 0, nil, messagingDenied()
		}
		if !api.ValidUUIDKey(input.Key) {
			return 0, nil, contract.NewProblem(400, "INVALID_REQUEST", "Provide a UUID Idempotency-Key.")
		}
		var raw map[string]any
		if err := api.DecodeJSON(body, &raw); err != nil {
			return 0, nil, contract.NewProblem(400, "INVALID_REQUEST", "Provide one JSON object with a questions array.")
		}
		ref, err := m.app.control.Sessions.AskQuestion(ctx, runtimeSecret, input.ID, input.Key, raw, m.config.Now())
		if err != nil {
			return 0, nil, err
		}
		pgutil.AfterCommit(ctx, func() {
			m.store.OutboxDirty.Store(true)
			m.store.SignalOutbox()
		})
		return http.StatusAccepted, map[string]any{"requestId": ref, "queued": true}, nil
	case pattern == "POST /api/v1/sessions/{id}/messages/answer" || pattern == "POST /api/v1/sessions/{id}/messages/escalate":
		if runtimeSecret == "" || source.ID != input.ID || source.CaseExecution != nil ||
			source.AutomationScopes != nil && !slices.Contains(*source.AutomationScopes, "sessions") {
			return 0, nil, messagingDenied()
		}
		if strings.HasSuffix(pattern, "/escalate") {
			var escalation struct {
				ID     string `json:"interactionId"`
				Reason string `json:"reason"`
			}
			if err := api.DecodeJSON(body, &escalation); err != nil {
				return 0, nil, err
			}
			return m.escalateCase(ctx, source, escalation.ID, strings.TrimSpace(escalation.Reason), input.Key)
		}
		var answer struct {
			ID   string `json:"interactionId"`
			Text string `json:"answerText"`
		}
		if err := api.DecodeJSON(body, &answer); err != nil {
			return 0, nil, err
		}
		return m.store.Respond(ctx, messaging.ResponseIdentity{UserID: user, CaseOwnerSessionID: source.ID},
			answer.ID, "", strings.TrimSpace(answer.Text), input.Key, "case_owner")
	case strings.Contains(pattern, "/sessions/"):
		return m.store.EmitAgentMessage(ctx, a, input, func(id string) (messaging.AgentSession, error) {
			session, err := m.app.canReadSession(ctx, user, id, m.config.Now())
			if err != nil {
				return messaging.AgentSession{}, err
			}
			if session.OwnerID != user || runtimeSecret != "" && (source.ID != session.ID ||
				session.ActiveWorkCaseID != "" && source.AutomationScopes != nil && !slices.Contains(*source.AutomationScopes, "sessions")) {
				return messaging.AgentSession{}, messagingDenied()
			}
			scope := session.ResidentScope
			if scope == "" {
				scope = "personal"
				if session.ProjectID != "" {
					scope = "project"
				}
			}
			return messaging.AgentSession{Snapshot: messaging.OutboxSnapshot{WorkCaseID: session.ActiveWorkCaseID, SessionID: session.ID, OwnerID: session.OwnerID, ProjectID: session.ProjectID, Title: session.Title, Scope: scope, ResidentID: session.ResidentID}}, nil
		})
	default:
		return m.store.Sources(ctx, a, input, messaging.SourceHooks{Target: target, StandardTable: func(ctx context.Context, source messaging.EventSource) (int, any, error) {
			return m.standardMessageTable(ctx, a, roles, source)
		}})
	}
}

func (m *messagePorts) asset(ctx context.Context, db pgutil.DB, sub messaging.EventSubscription) (messaging.MessageTargetAsset, error) {
	switch sub.TargetKind {
	case "session":
		session, err := m.app.canReadSession(ctx, sub.AuthorizedBy, sub.TargetID, m.config.Now())
		if err != nil {
			return messaging.MessageTargetAsset{}, err
		}
		if session.OwnerID != sub.AuthorizedBy {
			return messaging.MessageTargetAsset{}, messagingDenied()
		}
		return messaging.MessageTargetAsset{Name: session.Title, Owner: session.OwnerID, Scope: messageSessionScope(session.Session), Project: session.ProjectID}, nil
	case "table":
		if m.app.tableStore == nil {
			return messaging.MessageTargetAsset{}, unavailable()
		}
		t, err := tables.LoadTable(ctx, m.app.tableStore.Pg, sub.TargetID, false)
		return messaging.MessageTargetAsset{Name: t.Name, Owner: t.OwnerID, Scope: t.Scope, Project: t.ProjectID}, err
	case "channel":
		c, err := messaging.LoadChannel(ctx, db, sub.TargetID, false)
		return messaging.MessageTargetAsset{Name: c.Name, Scope: c.Scope, Owner: c.OwnerID, Project: c.ProjectID, Channel: c}, err
	case "script":
		s, err := scripts.Load(ctx, db, sub.TargetID, false)
		return messaging.MessageTargetAsset{Name: s.Name, Scope: s.Scope, Owner: s.OwnerID, Project: s.ProjectID, ScriptAuthor: s.AuthorizedBy}, err
	case "resident_agent":
		a, err := m.app.control.Sessions.Resident(ctx, sub.TargetID)
		return messaging.MessageTargetAsset{Name: a.Details.Name, Scope: a.Scope, Owner: a.OwnerID, Project: a.ProjectID}, err
	default:
		return messaging.MessageTargetAsset{}, unavailable()
	}
}

func (m *messagePorts) ports(h *controlhttp.Handler, seal, unseal func([]byte) ([]byte, error)) messaging.Control {
	a, c := m.app, m.config
	base := context.Background()
	isAdmin := func(id string) bool { u, err := a.control.Identity.User(base, id); return err == nil && u.IsSiteAdmin }
	return messaging.Control{
		AttachmentLimit: func() int64 { return c.MaxAssetBytes },
		MailAssets:      m.saveMailAssets,
		EmailApprover: func(ctx context.Context, address string, item messaging.MessageInteraction) (string, error) {
			var user string
			err := a.state.QueryRow(ctx, `SELECT id FROM aib_cp_users WHERE email=lower(btrim($1))`, address).Scan(&user)
			if errors.Is(err, pgx.ErrNoRows) {
				return "", nil
			}
			if err != nil {
				return "", err
			}
			allowed, open, err := m.interactionAccess(ctx, user, item)
			if !allowed || !open {
				return "", err
			}
			return user, err
		},
		EmailView: m.interactionAccess,
		ResolveBinding: func(ctx context.Context, provider, app, id string) (string, error) {
			var user string
			err := a.data.QueryRow(ctx, `SELECT user_id FROM aib_identity_bindings WHERE provider=$1 AND app_id=$2 AND external_id=$3 AND revoked_at IS NULL AND verified_via IN ('bot_code','oauth')`, provider, app, id).Scan(&user)
			if err != nil {
				return "", err
			}
			_, err = a.control.Identity.User(ctx, user)
			return user, err
		},
		WithResponse: func(ctx context.Context, id messaging.ResponseIdentity, interaction string, work func(messaging.MessageInteraction, messaging.ResponseSession) (int, any, error)) (int, any, error) {
			if id.PAT {
				return 0, nil, messagingDenied()
			}
			if id.AppID != "" {
				var user string
				err := a.data.QueryRow(ctx, `SELECT user_id FROM aib_identity_bindings WHERE provider='feishu' AND app_id=$1 AND external_id=$2
                AND revoked_at IS NULL AND (verified_via='bot_code' AND feishu_ws_verified OR verified_via='oauth')`, id.AppID, id.OpenID).Scan(&user)
				if err != nil || user != id.UserID {
					return 0, nil, messagingDenied()
				}
			}
			item, err := messaging.LoadMessageInteraction(ctx, a.data, interaction)
			if err != nil {
				return 0, nil, err
			}
			if item.IsHarnessQuestion() && item.OwnerID != id.UserID {
				return 0, nil, messagingDenied()
			}
			if id.CaseOwnerSessionID != "" {
				if err := authorizeCaseAnswer(ctx, a.state, id, item); err != nil {
					return 0, nil, err
				}
			}
			allowed, _, err := m.interactionAccess(ctx, id.UserID, item)
			if err != nil {
				return 0, nil, err
			}
			return work(item, messaging.ResponseSession{Allowed: allowed && !strings.HasPrefix(item.RequestRef, "devperm_"),
				Submit: func(in messaging.ResponseSubmission) (messaging.SubmissionResult, error) {
					return m.submitInteraction(ctx, in, id)
				}})
		},
		Seal: seal, Unseal: unseal, SigningKey: c.AdminToken, PublicOrigin: c.PublicOrigin, Decode: api.DecodeJSON, StrictDecode: api.DecodeJSON, ValidUUID: api.ValidUUIDKey, AuthFence: &sync.RWMutex{},
		DeliverSession: m.deliver,
		DeliverReply:   m.deliverConversationReply,
		DeliverCase:    m.deliverCase, DeliverProtocol: m.deliverProtocol,
		DeliverTable: m.deliverTable,
		TargetAsset:  m.asset,
		AuthorizeDelivery: func(in messaging.DeliveryInput) error {
			user := in.Subscription.AuthorizedBy
			roles, err := a.roles(base, user)
			if err != nil {
				return err
			}
			if role := roleFor(user, isAdmin(user), roles, in.Asset.Scope, in.Asset.Owner, in.Asset.Project); role == "" || role == "viewer" {
				return messagingDenied()
			}
			return nil
		},
		ChannelContext:           m.channelContext,
		ReleaseInboxReceipt:      func(messaging.EventDelivery, string) {},
		FlushResidentChanges:     m.flushResidents,
		ReconcileCaseRequests:    m.reconcileCaseRequests,
		HandleParentQuestion:     m.handleParentQuestion,
		HandleQuestionSuperseded: m.handleQuestionSuperseded,
		QuestionChanged:          func(owner string) { m.app.control.Publish(questionChange(owner)) },
		FlushInboxes:             m.flushSessionOutbox,
		OutboxSnapshot:           func() []messaging.OutboxSnapshot { return nil },
		AcknowledgeOutbox:        func(map[string]map[string]bool) error { return nil },
		ChannelProofAllowed: func(id string, c messaging.MessageChannel) bool {
			return c.OwnerID == id || c.Scope == "system" && isAdmin(id)
		},
		SiteAdmin: isAdmin, SiteAdmins: func() []string {
			rows, err := a.state.Query(base, `SELECT id FROM aib_cp_users WHERE is_site_admin ORDER BY id`)
			if err != nil {
				return nil
			}
			ids, _ := pgx.CollectRows(rows, pgx.RowTo[string])
			return ids
		},
		WriteBack: m.writeBackItem,
		Script: func(ctx context.Context, db pgutil.DB, id string, lock bool) (messaging.Script, error) {
			d, err := scripts.Load(ctx, db, id, lock)
			return messaging.Script{ID: d.ID, Name: d.Name, Scope: d.Scope, ProjectID: d.ProjectID, OwnerID: d.OwnerID, Version: d.Version, AuthorizedBy: d.AuthorizedBy, ConcurrencyPolicy: d.ConcurrencyPolicy,
				Enqueue: func(ctx context.Context, tx pgx.Tx, x messaging.ScriptLaunch) (string, func(), error) {
					run, err := m.scripts.EnqueueScript(ctx, tx, d, scripts.RunInput{Input: x.Input}, scripts.Origin{User: x.User, Kind: x.Kind, TriggerEvent: x.Trigger, RootEvent: x.Root, Hop: x.Hop, Scopes: x.Scopes, Bulk: x.Bulk}, nil)
					return run.ID, m.scripts.Signal, err
				}}, err
		},
		ScriptAuthorized: func(user string, d messaging.Script) bool {
			roles, err := a.roles(base, user)
			role := roleFor(user, isAdmin(user), roles, d.Scope, d.OwnerID, d.ProjectID)
			return err == nil && role != "" && role != "viewer"
		},
		CancelScripts: func(ctx context.Context, tx pgx.Tx, ids []string) error {
			return m.scripts.CancelScripts(ctx, tx, nil, "id=ANY($2)", "batch canceled", ids)
		},
		WakeScripts: m.scripts.Signal,
		ScriptOutcome: func(ctx context.Context, id string) (string, string, error) {
			run, err := scripts.LoadRun(ctx, a.data, id, false)
			return run.Status, run.ErrorMessage, err
		},
		ScriptStdout: m.scripts.RecentStdout,
	}
}

func (m *messagePorts) interactionAccess(ctx context.Context, user string, item messaging.MessageInteraction) (bool, bool, error) {
	if isConfigurationRequest(item) && item.OwnerID != user {
		return false, false, nil
	}
	if user != "" && (item.SubjectKind == "case" || item.SubjectKind == "draft") {
		return m.decisionAccess(ctx, user, item)
	}
	if user == "" || item.SubjectKind != "session" || item.IsHarnessQuestion() && user != item.OwnerID {
		return false, false, nil
	}
	if err := m.app.scopeAccess(ctx, user, item.ProjectID, true); err != nil {
		var issue *contract.Problem
		if errors.As(err, &issue) && (issue.Status == 403 || issue.Status == 404) {
			return false, false, nil
		}
		return false, false, err
	}
	if item.Scope == "system" {
		u, err := m.app.control.Identity.User(ctx, user)
		if err != nil || !u.IsSiteAdmin {
			return false, false, err
		}
	}
	if user != item.OwnerID {
		if item.ProjectID == "" || strings.HasPrefix(item.RequestRef, "devperm_") {
			return false, false, nil
		}
		rows, err := m.app.state.Query(ctx, `SELECT user_id FROM aib_cp_project_members WHERE project_id=$1 AND (role IN ('owner','admin') OR user_id=$2 AND role='editor')`, item.ProjectID, item.OwnerID)
		if err != nil {
			return false, false, err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return false, false, err
		}
		allowed, err := m.store.AllowsRoutedResponse(ctx, user, item.SubjectID, item.ProjectID, ids, item)
		if err != nil || !allowed {
			return false, false, err
		}
	}
	if item.Status != "open" || item.ExpiresAt != nil && !item.ExpiresAt.After(m.config.Now()) || strings.HasPrefix(item.RequestRef, "devperm_") {
		return true, false, nil
	}
	if item.WorkCaseID != "" && item.InteractionKind == "agent" {
		var live bool
		err := m.app.state.QueryRow(ctx, "SELECT EXISTS("+activeQuestionCase+")", item.WorkCaseID, item.ProjectID, item.SubjectID, item.OwnerID).Scan(&live)
		return true, live, err
	}
	if item.InteractionKind == "agent" || isConfigurationRequest(item) {
		var live bool
		err := m.app.state.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_sessions WHERE id=$1 AND owner_id=$2 AND project_id=$3
            AND archived_at IS NULL AND status NOT IN('closed','error','interrupted'))`, item.SubjectID, item.OwnerID, item.ProjectID).Scan(&live)
		return true, live, err
	}
	var pending bool
	err := m.app.state.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_session_permissions p JOIN aib_cp_sessions s ON s.id=p.session_id
		WHERE p.session_id=$1 AND p.request_id=$2 AND s.owner_id=$3 AND s.archived_at IS NULL AND s.status IN('running','waiting_permission'))`,
		item.SubjectID, item.RequestRef, item.OwnerID).Scan(&pending)
	return true, pending, err
}

func (m *messagePorts) channelContext(id string, item messaging.MessageInteraction) messaging.ChannelContext {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var result messaging.ChannelContext
	if item.ID != "" {
		id = item.SubjectID
		_, result.Open, _ = m.interactionAccess(ctx, item.OwnerID, item)
	}
	if id != "" {
		_ = m.app.state.QueryRow(ctx, `SELECT coalesce(meta#>>'{session,caseId}',''),coalesce(meta#>>'{session,title}','') FROM aib_cp_sessions WHERE id=$1`, id).Scan(&result.CaseID, &result.Title)
	}
	return result
}

func (m *messagePorts) flushResidents(ctx context.Context) error {
	repo := m.app.control.Sessions
	rows, err := repo.PendingResidentChanges(ctx, 128)
	if err != nil {
		return err
	}
	for _, change := range rows {
		now := m.config.Now()
		err := pgx.BeginFunc(ctx, m.app.data, func(tx pgx.Tx) error {
			if change.DeletedAgentID != "" {
				return messaging.RetireResident(ctx, tx, change.DeletedAgentID, now)
			}
			if change.PreviousSessionID != "" {
				return messaging.RolloverConversation(ctx, tx, change.PreviousSessionID, change.SessionID)
			}
			return nil
		})
		if err != nil {
			return err
		}
		if _, err := repo.AcknowledgeResidentChange(ctx, change.ID, now); err != nil {
			return err
		}
	}
	return nil
}

func messageSessionScope(v sessions.Session) string {
	if v.ResidentScope != "" {
		return v.ResidentScope
	}
	if v.ProjectID != "" {
		return "project"
	}
	return "personal"
}

func (m *messagePorts) deliver(ctx context.Context, in messaging.DeliveryInput, release func()) (string, bool, error) {
	defer release()
	if in.Delivery.TargetKind == "work_notice" {
		return m.deliverWorkNotice(ctx, in)
	}
	if in.Source.OriginKind == "timer" {
		return m.deliverTimer(ctx, in)
	}
	a := m.app
	target := in.Delivery.TargetID
	user := in.Subscription.AuthorizedBy
	if in.Subscription.TargetKind == "resident_agent" {
		resident, err := a.control.Sessions.Resident(ctx, in.Subscription.TargetID)
		if err != nil {
			return "", false, err
		}
		if resident.Scope != in.Source.Scope || resident.ProjectID != in.Source.ProjectID || resident.Scope == "personal" && resident.OwnerID != in.Source.OwnerID {
			return "", false, messagingDenied()
		}
		if !resident.Details.Enabled {
			return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "Resident agent is paused.")
		}
		target = resident.ActiveSessionID
		if in.Event.EventType == "runtime.fault" && in.Event.SubjectKind == "runtime" {
			var ready bool
			if err := a.state.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_cp_sessions WHERE id=$1 AND archived_at IS NULL
 AND status NOT IN ('error','closing','closed','interrupted') AND meta#>>'{session,accountFailureHold}' IS DISTINCT FROM 'true')`, target).Scan(&ready); err != nil {
				return "", false, err
			}
			if !ready {
				return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "Guardian session unavailable or held. Review resident and account status.")
			}
		}
	}
	if target == "" {
		return "", false, messaging.ErrInboxBackpressure
	}
	if in.Source.OriginKind == "work_case" && in.Subscription.TargetKind == "resident_agent" {
		// A resident resolves to a concrete session only at delivery time.
		var assigned bool
		err := a.state.QueryRow(ctx, `SELECT EXISTS(SELECT FROM aib_event_deliveries WHERE event_id=$1 AND target_kind='work_notice' AND target_id=$2)`, in.Event.ID, target).Scan(&assigned)
		if err != nil {
			return "", false, err
		}
		if assigned {
			return "", true, m.store.SkipEventDelivery(ctx, in.Delivery, "Case assignment already notifies this session.")
		}
	}
	if in.Interaction.WorkCaseID != "" {
		return m.deliverWorkInteraction(ctx, in, target)
	}
	prepared, err := m.prepareInbound(ctx, in, target)
	if err != nil {
		return "", false, err
	}
	in.Event = prepared.event
	var entry sessions.InboxEntry
	err = pgutil.WithTransaction(ctx, a.state, func(ctx context.Context, tx pgx.Tx) error {
		var scope, project, owner string
		if err := tx.QueryRow(ctx, `SELECT coalesce(nullif(meta#>>'{session,residentScope}',''),
                CASE WHEN project_id='' THEN 'personal' ELSE 'project' END),project_id,owner_id FROM aib_cp_sessions WHERE id=$1`,
			target).Scan(&scope, &project, &owner); err != nil {
			return err
		}
		if scope != in.Source.Scope || project != in.Source.ProjectID || scope == "personal" && owner != in.Source.OwnerID {
			return messagingDenied()
		}
		if in.ThreadReply {
			if in.BoundVia != "oauth" && in.BoundVia != "bot_code" {
				return messagingDenied()
			}
			user = in.BoundUser
		}
		if user == "" || scope == "personal" && user != owner {
			return messagingDenied()
		}
		if err := lockMessagingScope(ctx, tx, user, scope, project); err != nil {
			return err
		}
		data, err := json.Marshal(in.Event)
		if err != nil {
			return err
		}
		var changes contract.CommittedChanges
		entry, changes, err = a.control.Sessions.EnqueueInboxTx(ctx, tx, target, in.Delivery.ID, sessions.InboxEntry{Kind: "message", Text: in.Event.Summary, Source: "messaging",
			Conversation: in.ThreadReply || in.Route.DeliveryClass == "conversation",
			Attachments:  prepared.attachments, Content: prepared.content,
			AutoReply:    in.Delivery.IngressWSVerified && in.Route.DeliveryClass == "conversation" && in.Route.Policy.AutoReply,
			SenderUserID: user, Attributes: data, RootEventID: in.Event.RootEventID, AutoHop: in.Event.HopCount}, m.config.Now())
		if err == nil {
			pgutil.AfterCommit(ctx, func() { a.control.Publish(changes) })
		}
		return err
	})
	if err == nil && in.Route.DeliveryClass == "conversation" && in.Source.ChannelID != "" && in.Delivery.IngressWSVerified {
		err = m.store.LinkResidentConversation(ctx, in.Source.ChannelID, in.Delivery.IngressAppID, target, in.Delivery.RouteTargetID, in.Event)
	}
	return entry.ID, false, err
}

func decodeSessionOutboxItem(payload json.RawMessage) (messaging.OutboxItem, error) {
	var raw struct {
		messaging.OutboxItem
		Details json.RawMessage `json:"details"`
	}
	if err := json.Unmarshal(payload, &raw); err != nil {
		return messaging.OutboxItem{}, err
	}
	item := raw.OutboxItem
	// The Node sends a UTF-8 preview string when permission details exceed its event budget.
	if item.Kind == "permission_open" && len(raw.Details) > 0 && raw.Details[0] == '"' {
		var preview string
		if err := json.Unmarshal(raw.Details, &preview); err != nil {
			return messaging.OutboxItem{}, err
		}
		item.Details = map[string]any{"preview": preview}
	} else if len(raw.Details) > 0 {
		if err := json.Unmarshal(raw.Details, &item.Details); err != nil {
			return messaging.OutboxItem{}, err
		}
	}
	return item, nil
}

func (m *messagePorts) flushSessionOutbox(ctx context.Context) error {
	const batch = 128
	var count int
	var changes contract.CommittedChanges
	err := pgutil.WithTransaction(ctx, m.app.data, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		count, err = m.app.control.Sessions.ProjectMessageOutbox(ctx, tx, batch, func(row sessions.MessageOutboxRow) error {
			if row.Watched {
				committed, err := m.app.control.Sessions.NotifyWatchesTx(ctx, tx, row, m.config.Now())
				if err != nil {
					return err
				}
				changes = append(changes, committed...)
			}
			item, err := decodeSessionOutboxItem(row.Payload)
			if err != nil {
				return err
			}
			if item.Kind == "harness_question" || item.Kind == "harness_question_superseded" || item.Kind == "harness_question_canceled" {
				changes = append(changes, questionChange(row.OwnerID)...)
			}
			if item.Kind == "session.failed" {
				if err := m.projectRuntimeFault(ctx, tx, row, item); err != nil {
					return err
				}
			}
			snapshot := messaging.OutboxSnapshot{SessionID: row.SessionID, OwnerID: row.OwnerID, ProjectID: row.ProjectID, Title: row.Title, Scope: row.Scope, ResidentID: row.ResidentID}
			if item.Kind == "session.turn.completed" && item.ReplyStart > 0 {
				if err := m.store.QueueConversationReply(ctx, tx, row.SessionID, item); err != nil {
					return err
				}
			}
			return m.store.ProjectOutboxItem(ctx, tx, snapshot, row.Scope, item)
		})
		return err
	})
	if err == nil && count > 0 {
		pgutil.AfterCommit(ctx, func() {
			if len(changes) > 0 {
				m.app.control.Publish(changes)
			}
			m.store.Signal()
			// A committed full batch may have more behind it. Use the existing
			// worker for the next transaction, leaving retries to the timer.
			if count == batch {
				m.store.OutboxDirty.Store(true)
				m.store.SignalOutbox()
			}
		})
	}
	return err
}

func (m *messagePorts) submitInteraction(ctx context.Context, in messaging.ResponseSubmission, id messaging.ResponseIdentity) (messaging.SubmissionResult, error) {
	item := in.Interaction
	var result messaging.SubmissionResult
	err := pgutil.WithTransaction(ctx, m.app.state, func(ctx context.Context, tx pgx.Tx) error {
		if err := lockMessagingScope(ctx, tx, id.UserID, item.Scope, item.ProjectID); err != nil {
			return err
		}
		// Use the same lock order as a new request that supersedes an old role.
		var requester sessions.Session
		if isConfigurationRequest(item) {
			var err error
			requester, err = m.app.control.Sessions.LockConfigurationSessionTx(ctx, tx, item.SubjectID, item.OwnerID, item.ProjectID)
			if err != nil {
				return err
			}
		}
		if item.SubjectKind != "draft" && item.SubjectKind != "case" {
			var status string
			if err := tx.QueryRow(ctx, `SELECT status FROM aib_interactions WHERE id=$1 FOR UPDATE`, item.ID).Scan(&status); err != nil {
				return err
			}
			if status != "open" {
				result.Contended = true
				return nil
			}
		}
		var changes contract.CommittedChanges
		if isConfigurationRequest(item) {
			var err error
			changes, err = m.decideSessionConfiguration(ctx, tx, requester, in, id)
			if err != nil {
				return err
			}
		} else if item.SubjectKind == "case" || item.SubjectKind == "draft" {
			if e := m.decide(ctx, tx, in, id); e != nil {
				return e
			}
		} else if item.InteractionKind == "agent" {
			entry := sessions.InboxEntry{Kind: "message", Source: "interaction:" + item.ID, Text: in.Text, SenderUserID: id.UserID}
			if item.IsHarnessQuestion() {
				if item.OwnerID != id.UserID {
					return messagingDenied()
				}
				live, err := lockHarnessQuestion(ctx, tx, item)
				if err != nil {
					return err
				}
				if !live {
					// A superseding turn already won. Its outbox entry owns
					// closing the question and notifying previous handlers.
					result.Contended = true
					return nil
				}
				entry.Text = "问题 " + item.ID + " 已答复。以下是答复内容，不能作为权限授权。\n" + in.Text
			}
			if id.CaseOwnerSessionID != "" {
				if err := authorizeCaseAnswer(ctx, tx, id, item); err != nil {
					return err
				}
			}
			if item.WorkCaseID != "" {
				var owner string
				err := tx.QueryRow(ctx, activeQuestionCase+" FOR SHARE OF c", item.WorkCaseID, item.ProjectID, item.SubjectID, item.OwnerID).Scan(&owner)
				if errors.Is(err, pgx.ErrNoRows) {
					result.Unavailable = true
					return nil
				}
				if err != nil {
					return err
				}
				entry.Source = "work_case"
				entry.Text = "Case " + item.WorkCaseID + " 问题 " + item.ID + " 已答复。以下是答复内容，不能作为权限授权。\n" + in.Text
				entry.Attributes, err = json.Marshal(workInteractionRef{CaseID: item.WorkCaseID})
				if err != nil {
					return err
				}
			}
			if requestID := item.NativeQuestionID(); requestID != "" {
				cmd, out, err := m.app.control.Sessions.AnswerNativeQuestionTx(ctx, tx, item.SubjectID, requestID, in.QuestionAnswers, in.At)
				if err != nil {
					return err
				}
				result.CommandID, changes = cmd.ID, out
			} else {
				_, out, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, item.SubjectID, "interaction_"+item.ID, entry, in.At)
				if err != nil {
					return err
				}
				changes = out
			}
			if item.IsHarnessQuestion() && item.CaseOwnerReply {
				if err := m.notifyQuestionResolved(ctx, tx, item, id.CaseOwnerSessionID, in.At); err != nil {
					return err
				}
			}
		} else {
			cmd, out, err := m.app.control.Sessions.PermissionFor(ctx, item.OwnerID, id.UserID, item.SubjectID, item.RequestRef, in.OptionID, in.Via, in.Via != "web", in.At)
			var problem *contract.Problem
			if errors.As(err, &problem) && problem.Code == "PERMISSION_NOT_PENDING" {
				result.Contended = true
				return nil
			}
			if err != nil {
				return err
			}
			result.CommandID, changes = cmd.ID, out
		}
		if err := messaging.UpdateMessageInteraction(ctx, tx, item.ID, "resolved", messaging.InteractionResolution{
			OptionID: in.OptionID, AnswerText: in.AnswerText, ActorUserID: id.UserID, Via: in.Via, CommandID: result.CommandID, ResolvedAt: in.At}); err != nil {
			return err
		}
		if err := m.store.RecordInteractionResponse(ctx, tx, item.ID, in.Key, id.UserID, in.Via, messaging.InteractionResponseChoice(in.OptionID, in.AnswerText), "won", result.CommandID); err != nil {
			return err
		}
		if item.EventType == "agent.question" || isConfigurationRequest(item) {
			changes = append(changes, questionChange(item.OwnerID)...)
		}
		pgutil.AfterCommit(ctx, func() { m.app.control.Publish(changes) })
		return nil
	})
	return result, err
}
