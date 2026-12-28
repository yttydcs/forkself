package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type sessionCapability struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Platform    bool   `json:"platform"`
	ProjectID   string `json:"projectId,omitempty"`
}

var capabilityCatalog = []sessionCapability{
	{"automation_config", "自动化配置", "查看当前范围的资源清单、预演和提交配置草案。发布和接入消息仍需确认。", false, ""},
	{"projects.manage", "创建与配置项目", "可查看你名下的在线机器与允许目录，创建项目并绑定代码仓库或机器执行目录。", false, ""},
	{"messages.inspect", "消息投递诊断", "查看当前范围的消息渠道、事件源、投递状态和发送错误摘要，不含消息正文和密钥。", false, ""},
	{"messages.reply", "回复收到的消息", "可引用回复本会话收到的飞书消息。开启自动引用回复的路由会回传最终答复，不能另选收件人。", false, ""},
	{"messages.send", "主动发送消息", "可使用当前范围的渠道直接向指定收件人发送消息。", false, ""},
	{"messages.route", "接入消息", "可将当前范围的事件源持续转交给分身，无需逐次确认。", false, ""},
	{"platform.inspect", "平台资源清单", "查看系统级自动化资源清单。仅平台管理员可授予，不包含其他项目或个人数据。", true, ""},
	{"platform.settings", "系统设置", "可修改全站 Node 更新策略、发布源、目标版本和默认镜像，可能触发自动更新。", true, ""},
	{"platform.devices", "设备与版本管理", "可同步、上传和删除 Node 版本，修改设备标签并批量更新设备。", true, ""},
	{"platform.admin", "全部平台权限", "包含此处全部权限，可修改系统设置、更新设备、对外发送消息，并可将权限继续授予你名下的其他会话或分身。撤销或缩短授权将同时撤销其下级授权。", true, ""},
}

func findCapability(id string) (sessionCapability, bool) {
	for _, c := range capabilityCatalog {
		if c.ID == id {
			return c, true
		}
	}
	if parts := scriptGrantKey.FindStringSubmatch(id); parts != nil {
		if parts[1] == "cancel" {
			return sessionCapability{ID: id, Name: "取消自己发起的指定版本脚本运行", Description: id}, true
		}
		return sessionCapability{ID: id, Name: "运行指定版本的项目脚本", Description: id}, true
	}
	return sessionCapability{}, false
}

type grantSubject struct {
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	ProjectID string `json:"projectId"`
}

type sessionGrant struct {
	Kind        string     `json:"kind"`
	ID          string     `json:"id"`
	Capability  string     `json:"capability"`
	Mode        string     `json:"mode"`
	Source      string     `json:"source"`
	DelegatedBy string     `json:"delegatedBy,omitempty"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
}

type grantEdit struct {
	Kind       string `json:"kind"`
	ID         string `json:"id"`
	Capability string `json:"capability"`
	Mode       string `json:"mode"`
}

func grantTarget(s sessions.Session) grantSubject {
	if s.ResidentID != "" {
		return grantSubject{Kind: "resident", ID: s.ResidentID, ProjectID: s.ProjectID}
	}
	return grantSubject{Kind: "session", ID: s.ID, ProjectID: s.ProjectID}
}

func canGrantCapability(ctx context.Context, tx pgx.Tx, user string, capability string) error {
	cap, ok := findCapability(capability)
	if !ok {
		return contract.NewProblem(400, "INVALID_ARGUMENT", "Unknown session capability.")
	}
	if !cap.Platform {
		return nil
	}
	var admin bool
	err := tx.QueryRow(ctx, "SELECT is_site_admin FROM aib_cp_users WHERE id=$1 FOR SHARE", user).Scan(&admin)
	if err != nil {
		return err
	}
	if !admin {
		return messagingDenied()
	}
	return nil
}

func (a *App) sessionCapabilityAccess(ctx context.Context, tx pgx.Tx, s sessions.Session, capability string, now time.Time) (bool, error) {
	return a.checkSessionGrant(ctx, tx, s, capability, now, false)
}

func (a *App) checkSessionGrant(ctx context.Context, tx pgx.Tx, s sessions.Session, capability string, now time.Time, permanent bool) (bool, error) {
	if err := canGrantCapability(ctx, tx, s.OwnerID, capability); err != nil {
		return false, err
	}
	if capability == "automation_config" {
		granted, err := presetConfigurationAccess(ctx, tx, s)
		if err != nil || granted {
			return granted, err
		}
	}
	if !configurationEligible(s) || a.messageStore == nil {
		return false, messagingDenied()
	}
	if s.ResidentID != "" && capability != "automation_config" {
		var current bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_resident_agents WHERE id=$1 AND owner_id=$2 AND project_id=$3 AND active_session_id=$4 AND epoch=$5 AND record->>'enabled'='true'
     AND record->>'scope'=$6 AND coalesce(record->>'runtimeWorkspaceId','')='')`, s.ResidentID, s.OwnerID, s.ProjectID, s.ID, s.ResidentEpoch, messageSessionScope(s)).Scan(&current); err != nil {
			return false, err
		}
		if !current {
			return false, messagingDenied()
		}
	}
	t := grantTarget(s)
	var ok bool
	err := tx.QueryRow(ctx, liveGrantsSQL+`SELECT EXISTS(SELECT 1 FROM live_grants
 WHERE project_id=$3 AND subject_kind=$4 AND subject_id=$5 AND capability IN ($6,'platform.admin')
 AND (expires_at IS NULL OR NOT $7))`, s.OwnerID, now, t.ProjectID, t.Kind, t.ID, capability, permanent).Scan(&ok)
	return ok, err
}

func (a *App) requireSessionCapability(ctx context.Context, tx pgx.Tx, s sessions.Session, capability string, now time.Time) error {
	granted, err := a.sessionCapabilityAccess(ctx, tx, s, capability, now)
	if err != nil {
		return err
	}
	if !granted {
		return contract.NewProblem(403, "CONFIGURATION_APPROVAL_REQUIRED", "Run forkself automation request-access --capability "+capability+" --reason TEXT and wait for the session owner to approve.")
	}
	return nil
}

func saveSessionGrant(ctx context.Context, tx pgx.Tx, owner string, t grantSubject, capability, mode string, at time.Time, requester *sessions.Session) error {
	return editGrant(ctx, tx, owner, t, capability, mode, at, requester, nil)
}

func editGrant(ctx context.Context, tx pgx.Tx, owner string, t grantSubject, capability, mode string, at time.Time, requester, issuer *sessions.Session) error {
	if err := canGrantCapability(ctx, tx, owner, capability); err != nil {
		return err
	}
	if scriptGrantKey.MatchString(capability) {
		if issuer != nil && (!sessionScriptsEligible(*issuer) || issuer.ProjectID != t.ProjectID) {
			return messagingDenied()
		}
		if mode != "revoke" {
			if _, err := currentScriptCapability(ctx, tx, owner, t.ProjectID, capability); err != nil {
				return err
			}
		}
	}
	if err := pgutil.LockTransactionKey(ctx, tx, "session-grants", owner); err != nil {
		return err
	}
	var expires *time.Time
	var bound string
	var epoch int64
	switch mode {
	case "revoke":
	case "hour":
		deadline := at.Add(sessionConfigurationLifetime)
		expires = &deadline
		if requester != nil {
			bound, epoch = requester.ID, requester.ResidentEpoch
		}
	case "always":
	default:
		return contract.NewProblem(400, "INVALID_ARGUMENT", "Use hour, always or revoke.")
	}
	var parent *string
	var delegatedBy string
	if issuer != nil {
		from := grantTarget(*issuer)
		if from.Kind == t.Kind && from.ID == t.ID {
			return messagingDenied()
		}
		delegatedBy = from.ID
		var ceiling *time.Time
		err := tx.QueryRow(ctx, liveGrantsSQL+`SELECT grant_id,expires_at FROM live_grants WHERE subject_kind=$3 AND subject_id=$4 AND project_id=$5 AND capability='platform.admin'`, owner, at, from.Kind, from.ID, from.ProjectID).Scan(&parent, &ceiling)
		if errors.Is(err, pgx.ErrNoRows) {
			return messagingDenied()
		}
		if err != nil {
			return err
		}
		if ceiling != nil && mode == "always" {
			return contract.NewProblem(403, "GRANT_DURATION_EXCEEDED", "Temporary authority cannot issue permanent grants.")
		}
		if ceiling != nil && expires != nil && ceiling.Before(*expires) {
			expires = ceiling
		}
	}
	var blocked, sameSource bool
	err := tx.QueryRow(ctx, `SELECT ($6::text IS NOT NULL AND parent_grant_id IS DISTINCT FROM $6 AND (expires_at IS NULL OR expires_at>$7)),
     (parent_grant_id IS NOT DISTINCT FROM $6)
 FROM aib_cp_session_capabilities WHERE owner_id=$1 AND project_id=$2 AND subject_kind=$3 AND subject_id=$4 AND capability=$5`, owner, t.ProjectID, t.Kind, t.ID, capability, parent, at).Scan(&blocked, &sameSource)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if blocked {
		return contract.NewProblem(403, "GRANT_MANAGED_ELSEWHERE", "Only the owner or original issuer can change this grant.")
	}
	if issuer != nil && mode == "revoke" && errors.Is(err, pgx.ErrNoRows) {
		return messagingDenied()
	}
	if sameSource && mode == "hour" {
		// Renewals do not extend or invalidate previously delegated deadlines.
		tag, updateErr := tx.Exec(ctx, `UPDATE aib_cp_session_capabilities SET expires_at=$7
 WHERE owner_id=$1 AND project_id=$2 AND subject_kind=$3 AND subject_id=$4 AND capability=$5
 AND expires_at>$6 AND expires_at<=$7 AND bound_session_id=$8 AND bound_epoch=$9`,
			owner, t.ProjectID, t.Kind, t.ID, capability, at, expires, bound, epoch)
		if updateErr != nil || tag.RowsAffected() != 0 {
			return updateErr
		}
	}
	if sameSource && mode == "always" {
		// Only upgrade a still-live grant. Never reactivate an expired chain.
		tag, updateErr := tx.Exec(ctx, liveGrantsSQL+`UPDATE aib_cp_session_capabilities SET
  granted_at=CASE WHEN expires_at IS NULL THEN granted_at ELSE $2 END,expires_at=NULL,bound_session_id='',bound_epoch=0
  WHERE grant_id IN (SELECT grant_id FROM live_grants WHERE project_id=$3 AND subject_kind=$4 AND subject_id=$5 AND capability=$6)`,
			owner, at, t.ProjectID, t.Kind, t.ID, capability)
		if updateErr != nil || tag.RowsAffected() != 0 {
			return updateErr
		}
	}
	// Replacement invalidates the entire old delegation chain atomically.
	if err == nil {
		if _, err = tx.Exec(ctx, `DELETE FROM aib_cp_session_capabilities WHERE owner_id=$1 AND project_id=$2 AND subject_kind=$3 AND subject_id=$4 AND capability=$5`, owner, t.ProjectID, t.Kind, t.ID, capability); err != nil {
			return err
		}
	}
	if mode == "revoke" {
		return nil
	}
	_, err = tx.Exec(ctx, `INSERT INTO aib_cp_session_capabilities
 (owner_id,project_id,subject_kind,subject_id,capability,granted_by,granted_at,expires_at,bound_session_id,bound_epoch,parent_grant_id,delegated_by)
 VALUES($1,$2,$3,$4,$5,$1,$6,$7,$8,$9,$10,$11)`,
		owner, t.ProjectID, t.Kind, t.ID, capability, at, expires, bound, epoch, parent, delegatedBy)
	return err
}

// An administrator can explicitly delegate within their own account.
func (m *messagePorts) registerSessionGrants(h *controlhttp.Handler, r api.Registrar) {
	m.registerSessionPermissions(r)
	for _, method := range []string{"GET", "PUT"} {
		policy := api.BodyPolicy{}
		if method == "PUT" {
			policy = api.BodyPolicy{Limit: 4096, RequireJSON: true}
		}
		r.Handle(method+" /api/v1/session-grants", policy, func(w http.ResponseWriter, req *http.Request, raw []byte) {
			var actor controlhttp.Actor
			var err error
			secret, runtime := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
			if runtime && strings.HasPrefix(secret, "asess_") && len(req.Header.Values("Authorization")) == 1 {
				if m.app.messageStore == nil {
					api.WriteError(w, messagingDenied())
					return
				}
			} else {
				runtime = false
				actor, err = h.Actor(req, "")
				if err != nil {
					api.WriteError(w, err)
					return
				}
			}
			var change grantEdit
			if method == "PUT" && (api.DecodeJSON(raw, &change) != nil || !contract.EntityID(change.ID).Valid() || change.Kind != "resident" && change.Kind != "session") {
				api.WriteError(w, contract.NewProblem(400, "INVALID_ARGUMENT", "Choose a session or resident and a capability."))
				return
			}
			var out any
			err = pgutil.WithTransaction(req.Context(), m.app.state, func(ctx context.Context, tx pgx.Tx) error {
				now := m.config.Now()
				var issuer *sessions.Session
				owner, admin := actor.Principal.UserID, actor.SiteAdmin
				if runtime {
					s, err := m.app.control.Sessions.RuntimeTx(ctx, tx, secret, method == "PUT")
					if err != nil {
						return err
					}
					if err = m.app.requireSessionCapability(ctx, tx, s, "platform.admin", now); err != nil {
						return err
					}
					issuer, owner, admin = &s, s.OwnerID, true
				} else if err := m.app.control.Identity.RequireTx(ctx, tx, actor.Principal, "", now); err != nil {
					return err
				}
				if method == "GET" {
					var err error
					out, err = m.grantInventory(ctx, tx, owner, admin, now, issuer)
					return err
				}
				t := grantSubject{Kind: change.Kind, ID: change.ID}
				activeID := change.ID
				var err error
				if change.Kind == "resident" {
					err = tx.QueryRow(ctx, `SELECT project_id,active_session_id FROM aib_cp_resident_agents WHERE id=$1 AND owner_id=$2 AND record->>'scope' IN ('personal','project')
     AND coalesce(record->>'runtimeWorkspaceId','')='' FOR UPDATE`, change.ID, owner).Scan(&t.ProjectID, &activeID)
				} else {
					err = tx.QueryRow(ctx, `SELECT project_id FROM aib_cp_sessions WHERE id=$1 AND owner_id=$2 AND coalesce(resident_id,'')='' AND archived_at IS NULL FOR UPDATE`, change.ID, owner).Scan(&t.ProjectID)
					if err == nil {
						s, e := m.app.control.Sessions.OwnedTx(ctx, tx, owner, t.ID)
						if e != nil {
							return e
						}
						if !configurationEligible(s) || s.Status == "closed" {
							return messagingDenied()
						}
					}
				}
				if errors.Is(err, pgx.ErrNoRows) {
					return messagingDenied()
				}
				if err != nil {
					return err
				}
				if t.ProjectID != "" && change.Mode != "revoke" {
					if err := m.app.control.Identity.AuthorizeProjectWriteTx(ctx, tx, owner, t.ProjectID); err != nil {
						return err
					}
				}
				out = map[string]bool{"ok": true}
				return m.updateSessionGrant(ctx, tx, owner, t, activeID, change, now, issuer)
			})
			if err != nil {
				api.WriteError(w, err)
				return
			}
			api.WriteJSON(w, 200, out)
		})
	}
}
