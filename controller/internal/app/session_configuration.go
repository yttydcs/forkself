package app

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/messaging"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const sessionConfigurationEvent = "session.configuration.requested"
const sessionConfigurationLifetime = time.Hour

func isConfigurationRequest(item messaging.MessageInteraction) bool {
	return item.SubjectKind == "session" && item.InteractionKind == "decision" && item.EventType == sessionConfigurationEvent && strings.HasPrefix(item.RequestRef, "cfg_")
}

func configurationEligible(s sessions.Session) bool {
	return s.CaseExecution == nil && s.CaseRole != "reviewer" && s.ResidentScope != "system" &&
		s.AutomationTargetScope != "global" && !(s.AutomationTargetScope == "personal" && s.ProjectID != "") &&
		(s.AutomationScopes == nil || s.ResidentID != "" || slices.Equal(*s.AutomationScopes, []string{"automation_config"}))
}

// Configuration is additive. Changing AutomationScopes would restrict the
// conversation's unrelated tools and make a grant survive a resident handoff.
func presetConfigurationAccess(ctx context.Context, tx pgx.Tx, s sessions.Session) (bool, error) {
	if s.CaseExecution != nil {
		return false, messagingDenied()
	}
	if s.ResidentID != "" {
		var granted bool
		err := tx.QueryRow(ctx, `SELECT coalesce((record->'automationScopes') ? 'automation_config',false)
   FROM aib_cp_resident_agents WHERE id=$1 AND owner_id=$2 AND active_session_id=$3 AND epoch=$4
   AND project_id=$5 AND record->>'enabled'='true' AND record->>'scope'=$6
   AND coalesce(record->>'runtimeWorkspaceId','')=''`,
			s.ResidentID, s.OwnerID, s.ID, s.ResidentEpoch, s.ProjectID, messageSessionScope(s)).Scan(&granted)
		if errors.Is(err, pgx.ErrNoRows) {
			return false, messagingDenied()
		}
		return granted, err
	} else if s.AutomationScopes != nil && slices.Contains(*s.AutomationScopes, "automation_config") {
		return true, nil
	}
	return false, nil
}

func (a *App) requireSessionConfiguration(ctx context.Context, tx pgx.Tx, s sessions.Session, now time.Time) error {
	granted, err := a.sessionCapabilityAccess(ctx, tx, s, "automation_config", now)
	if err != nil {
		return err
	}
	if !granted {
		return contract.NewProblem(403, "CONFIGURATION_APPROVAL_REQUIRED", "Run forkself automation request-access --reason TEXT and wait for the session owner to approve.")
	}
	return nil
}

type configurationRequest struct {
	Capability string              `json:"capability,omitempty"`
	Duration   string              `json:"duration,omitempty"`
	Reason     string              `json:"reason"`
	SourceID   string              `json:"sourceId"`
	ResidentID string              `json:"residentId"`
	ChatID     configurationChatID `json:"chatId"`
}

// Omitting chatId proposes a channel-wide route. Never silently widen an
// explicitly supplied but empty, null or malformed group selector.
type configurationChatID string

func (id *configurationChatID) UnmarshalJSON(raw []byte) error {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil || !strings.HasPrefix(value, "oc_") ||
		len(value) <= 3 || !contract.EntityID(value).Valid() {
		return errors.New("invalid Feishu chat ID")
	}
	*id = configurationChatID(value)
	return nil
}

type configurationDetails struct {
	Capability          string        `json:"capability,omitempty"`
	Duration            string        `json:"duration,omitempty"`
	Action              string        `json:"configurationAction"`
	Reason              string        `json:"reason,omitempty"`
	RequesterResidentID string        `json:"requesterResidentId"`
	RequesterEpoch      int64         `json:"requesterEpoch"`
	Route               *routePreview `json:"route,omitempty"`
}

func (m *messagePorts) registerSessionConfiguration(r api.Registrar) {
	for _, op := range []string{"request-access", "route-preview", "route-request"} {
		r.Handle("POST /api/v1/runtime/automation/"+op, api.BodyPolicy{Limit: 8192, RequireJSON: true}, func(w http.ResponseWriter, req *http.Request, raw []byte) {
			key, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
			if !ok || len(req.Header.Values("Authorization")) != 1 || len(req.URL.Query()) > 0 {
				api.WriteError(w, messagingDenied())
				return
			}
			var in configurationRequest
			if !utf8.Valid(raw) || api.DecodeJSON(raw, &in) != nil || utf8.RuneCountInString(in.Reason) > 500 || strings.ContainsRune(in.Reason, 0) ||
				(op == "request-access" && (in.SourceID != "" || in.ResidentID != "" || in.ChatID != "")) ||
				(in.Duration != "" && in.Duration != "hour" && in.Duration != "always") ||
				(op != "request-access" && (in.Capability != "" || in.Duration != "" || !contract.EntityID(in.SourceID).Valid() || !contract.EntityID(in.ResidentID).Valid())) {
				api.WriteError(w, contract.NewProblem(400, "INVALID_ARGUMENT", "Use a valid configuration request with an optional reason up to 500 characters."))
				return
			}
			var result any
			err := pgutil.WithTransaction(req.Context(), m.app.state, func(ctx context.Context, tx pgx.Tx) error {
				s, err := m.app.control.Sessions.DelegatingSessionTx(ctx, tx, key)
				if err != nil {
					return err
				}
				if !configurationEligible(s) {
					return messagingDenied()
				}
				result, err = m.requestSessionConfiguration(ctx, tx, s, op, in)
				return err
			})
			if err != nil {
				api.WriteError(w, err)
				return
			}
			api.WriteJSON(w, 200, result)
		})
	}
}

func (m *messagePorts) requestSessionConfiguration(ctx context.Context, tx pgx.Tx, s sessions.Session, op string, in configurationRequest) (any, error) {
	now := m.config.Now()
	scope := messageSessionScope(s)
	place := "你的个人空间"
	if s.ProjectID != "" {
		var name string
		if err := tx.QueryRow(ctx, "SELECT record->>'name' FROM aib_cp_projects WHERE id=$1", s.ProjectID).Scan(&name); err != nil {
			return nil, err
		}
		place = fmt.Sprintf("项目「%s」", name)
	}
	details := configurationDetails{Action: "access", Reason: strings.TrimSpace(in.Reason), RequesterResidentID: s.ResidentID, RequesterEpoch: s.ResidentEpoch}
	var title, summary string
	allow := "允许 1 小时"
	expiredRoute := false
	if op == "request-access" {
		if in.Capability == "" {
			in.Capability = "automation_config"
		}
		cap, ok := findCapability(in.Capability)
		if !ok {
			return nil, contract.NewProblem(400, "INVALID_ARGUMENT", "Unknown capability.")
		}
		if scriptGrantKey.MatchString(cap.ID) {
			if !sessionScriptsEligible(s) {
				return nil, messagingDenied()
			}
			var err error
			cap, err = currentScriptCapability(ctx, tx, s.OwnerID, s.ProjectID, cap.ID)
			if err != nil {
				return nil, err
			}
		}
		details.Capability, details.Duration = cap.ID, in.Duration
		title = "允许" + cap.Name + "吗？"
		if cap.Platform {
			place = "平台级"
		}
		summary = place + "。" + cap.Description
		if in.Duration == "always" {
			summary += " 本次申请长期使用。"
		}
		if s.ResidentID != "" {
			summary += " 临时授权仅限当前会话，永久授权跟随此分身。"
		} else {
			summary += " 永久授权仅限此会话。"
		}
		granted, err := m.app.checkSessionGrant(ctx, tx, s, cap.ID, now, in.Duration == "always")
		if err != nil {
			return nil, err
		}
		if granted {
			return map[string]string{"status": "granted"}, nil
		}
		if cap.ID == "automation_config" {
			expiredRoute = true
			if in.Duration == "always" {
				current, err := m.app.sessionCapabilityAccess(ctx, tx, s, cap.ID, now)
				if err != nil {
					return nil, err
				}
				expiredRoute = !current
			}
		}
	} else {
		direct, err := m.app.sessionCapabilityAccess(ctx, tx, s, "messages.route", now)
		if err != nil {
			return nil, err
		}
		if !direct {
			if err := m.app.requireSessionConfiguration(ctx, tx, s, now); err != nil {
				return nil, err
			}
		}
		route, err := m.sessionConfigRoute(ctx, tx, s, in.SourceID, in.ResidentID, string(in.ChatID), direct && op == "route-request")
		if err != nil {
			return nil, err
		}
		if op == "route-preview" || route.ExistingRouteID != "" {
			status := "preview"
			if route.ExistingRouteID != "" {
				status = "exists"
			}
			return map[string]any{"status": status, "route": route}, nil
		}
		if direct {
			return map[string]any{"status": "applied", "route": route}, nil
		}
		details.Action, details.Route = "route", &route
		title, allow = "确认接入消息吗？", "确认接入"
		coverage := "该渠道的全部入站消息"
		if route.ChatID != "" {
			coverage = "飞书群 " + route.ChatID + " 的入站消息"
		}
		summary = fmt.Sprintf("%s中，事件源「%s」(%s) 将把%s持续转交给分身「%s」(%s)。确认即生效，不授予对外发送权限。", place, route.SourceName, route.SourceID, coverage, route.ResidentName, route.ResidentID)
	}
	// A role change invalidates the old approval target. A route awaiting
	// an expired grant must not block a fresh access request either.
	_, err := tx.Exec(ctx, `UPDATE aib_interactions SET status='superseded',version=version+1,updated_at=$6
 WHERE subject_kind='session' AND subject_id=$1 AND owner_id=$2 AND event_type=$3 AND status='open'
 AND (details->>'requesterResidentId' IS DISTINCT FROM $4 OR details->>'requesterEpoch' IS DISTINCT FROM $5
 OR (details->>'configurationAction'='route' AND $7))`, s.ID, s.OwnerID, sessionConfigurationEvent,
		s.ResidentID, fmt.Sprint(s.ResidentEpoch), now, expiredRoute)
	if err != nil {
		return nil, err
	}
	// Serialize requests on the session row. A CLI retry reuses the same
	// outstanding decision and cannot overwrite its proposed target.
	var id string
	var same bool
	err = tx.QueryRow(ctx, `SELECT id,details - 'reason' = $4::jsonb - 'reason' FROM aib_interactions
  WHERE subject_kind='session' AND subject_id=$1 AND owner_id=$2 AND event_type=$3 AND status='open'
  ORDER BY created_at DESC LIMIT 1`, s.ID, s.OwnerID, sessionConfigurationEvent, details).Scan(&id, &same)
	if errors.Is(err, pgx.ErrNoRows) {
		key := rand.Text()
		id = "intr_" + key
		options := []contract.PermissionOption{{ID: "allow", Name: allow}, {ID: "deny", Name: "拒绝"}}
		if details.Action == "access" {
			options = append(options, contract.PermissionOption{ID: "always", Name: "永久允许"})
		}
		_, err = tx.Exec(ctx, `INSERT INTO aib_interactions
    (id,scope,project_id,owner_id,subject_kind,subject_id,request_ref,title,summary,details,options,created_at,updated_at,interaction_kind,event_type,case_stage)
    VALUES ($1,$2,$3,$4,'session',$5,$6,$7,$8,$9,$10,$11,$11,'decision',$12,'human')`,
			id, scope, s.ProjectID, s.OwnerID, s.ID, "cfg_"+key, title, summary, details, options, now, sessionConfigurationEvent)
		if err != nil {
			return nil, err
		}
		pgutil.AfterCommit(ctx, func() { m.app.control.Publish(questionChange(s.OwnerID)) })
	} else if err != nil {
		return nil, err
	} else if !same {
		return nil, contract.NewProblem(409, "CONFIGURATION_REQUEST_PENDING", "A different configuration request is awaiting the owner.")
	}
	return map[string]string{"status": "pending", "interactionId": id, "hint": "结束本轮，等待用户本人在工作台确认。结果会送回当前会话，请勿重复申请。"}, nil
}

func (m *messagePorts) decideSessionConfiguration(ctx context.Context, tx pgx.Tx, s sessions.Session, in messaging.ResponseSubmission, id messaging.ResponseIdentity) (contract.CommittedChanges, error) {
	item := in.Interaction
	if id.UserID != item.OwnerID || id.PAT || id.CaseOwnerSessionID != "" || id.AppID != "" || in.Via != "web" || in.AnswerText != "" || (in.OptionID != "allow" && in.OptionID != "deny" && in.OptionID != "always") {
		return nil, messagingDenied()
	}
	var details configurationDetails
	if err := tx.QueryRow(ctx, "SELECT details FROM aib_interactions WHERE id=$1", item.ID).Scan(&details); err != nil {
		return nil, err
	}
	if in.OptionID == "deny" && (details.RequesterResidentID != s.ResidentID || details.RequesterEpoch != s.ResidentEpoch) {
		return nil, nil
	}
	if !configurationEligible(s) || messageSessionScope(s) != item.Scope || details.RequesterResidentID != s.ResidentID || details.RequesterEpoch != s.ResidentEpoch {
		return nil, messagingDenied()
	}
	text := "用户已拒绝本次平台配置请求。请勿重复申请。"
	if in.OptionID == "always" && (details.Action != "access" || details.Capability == "") {
		return nil, messagingDenied()
	}
	if in.OptionID == "allow" || in.OptionID == "always" {
		switch details.Action {
		case "access":
			capability := details.Capability
			if capability == "" {
				capability = "automation_config"
			}
			if _, err := m.app.sessionCapabilityAccess(ctx, tx, s, capability, in.At); err != nil {
				return nil, err
			}
			mode, period := "hour", "1 小时"
			if in.OptionID == "always" {
				mode, period = "always", "直到用户撤销"
			}
			if err := saveSessionGrant(ctx, tx, s.OwnerID, grantTarget(s), capability, mode, in.At, &s); err != nil {
				return nil, err
			}
			cap, _ := findCapability(capability)
			text = "用户已允许" + cap.Name + "，有效期为" + period + "。" + cap.Description + " 请继续之前的工作。"
		case "route":
			if details.Route == nil {
				return nil, messagingDenied()
			}
			if err := m.app.requireSessionConfiguration(ctx, tx, s, in.At); err != nil {
				return nil, err
			}
			saved := *details.Route
			live, err := m.sessionConfigRoute(ctx, tx, s, saved.SourceID, saved.ResidentID, saved.ChatID, true)
			if err != nil {
				return nil, err
			}
			if live != saved {
				return nil, contract.NewProblem(409, "CONFIGURATION_CHANGED", "The source, channel or resident changed. Reject this proposal and preview it again.")
			}
			text = "用户已确认接入消息，路由已经生效。可通过 forkself automation discover --kind message_routes 核对。"
		default:
			return nil, messagingDenied()
		}
	}
	_, changes, err := m.app.control.Sessions.EnqueueInboxTx(ctx, tx, s.ID, "interaction_"+item.ID, sessions.InboxEntry{Kind: "message", Source: "interaction:" + item.ID, Text: text, SenderUserID: id.UserID}, in.At)
	return changes, err
}
