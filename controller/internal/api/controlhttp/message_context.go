package controlhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/fleet"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type Reference struct {
	Kind     string `json:"kind"`
	ID       string `json:"id"`
	Label    string `json:"label,omitempty"`
	Sublabel string `json:"sublabel,omitempty"`
}

type ReferenceContext struct {
	References     []Reference
	Files, Devices []string
	Prompt         string
}

type ReferencedResources func(context.Context, sessions.Session, string, []Reference) (ReferenceContext, error)
type PrefetchReferences func(context.Context, string, []Reference) (context.Context, error)
type PrefetchSkills func(context.Context, string, string, []string, string) (context.Context, error)
type MessageSkills func(context.Context, sessions.Session, string, []string, string) ([]resources.CloudSkillCommandItem, map[string]string, error)

type messageInput struct {
	Text          string                `json:"text"`
	Attachments   []sessions.Attachment `json:"attachments"`
	ModelID       string                `json:"modelId"`
	SkillIDs      []string              `json:"skillIds"`
	CloudSkillIDs []string              `json:"cloudSkillIds"`
	References    []Reference           `json:"references"`
	AutoApprove   *bool                 `json:"autoApprove"`
	ConfigOptions map[string]string     `json:"configOptions"`
	Steer         bool                  `json:"steer,omitempty"`
	QueueIfBusy   bool                  `json:"queueIfBusy"`
}

func (h *Handler) assembleMessage(ctx context.Context, session sessions.Session, m fleet.Machine, sender, name string, in *messageInput) (sessions.PreparedMessage, error) {
	attachments, err := h.resolveAttachments(ctx, sender, session.ProjectID, in.Attachments)
	if err != nil {
		return sessions.PreparedMessage{}, err
	}
	// An inbox edit needs authoritative file metadata even when the sender supplied IDs only.
	in.Attachments = attachments
	reference, err := h.MessageReferences(ctx, session, sender, in.References)
	if err != nil {
		return sessions.PreparedMessage{}, err
	}
	if len(reference.References) > 0 && !m.AIBRuntime {
		return sessions.PreparedMessage{}, problem(422, "NODE_UPDATE_REQUIRED", "Update this Node before using platform references.")
	}
	skills, inline, err := h.MessageSkills(ctx, session, sender, in.CloudSkillIDs, in.Text)
	if err != nil {
		return sessions.PreparedMessage{}, err
	}
	prompt := reference.Prompt + in.Text
	if m.AIBRuntime && sender == session.OwnerID && session.HandoffMode == "handoff" && session.HandoffUpToSequence > 0 {
		sent, err := h.Control.Sessions.HasUserMessage(ctx, session.ID)
		if err != nil {
			return sessions.PreparedMessage{}, err
		}
		if !sent {
			// Keep the private source and CLI instructions out of the displayed user message.
			prompt = fmt.Sprintf("交接背景（仅供参考，不替代本轮指令或授权）\n按需运行 `forkself session read %s --view result` 查看交接时的最后一轮，或将参数换为 `--view turns --from N --to M` 分页查阅。原会话历史截至事件 #%d，N 和 M 是从 1 开始的轮次编号。\n\n%s", session.HandoffFromSessionID, session.HandoffUpToSequence, prompt)
		}
	}
	payload := map[string]any{"attachments": attachments, "modelId": in.ModelID, "skillIds": in.SkillIDs, "configOptions": in.ConfigOptions}
	if len(reference.Files) > 0 {
		payload["fileReferences"] = reference.Files
	}
	if len(skills) > 0 {
		if m.CloudSkills {
			payload["cloudSkills"] = skills
		} else {
			for _, skill := range skills {
				if skill.FileCount > 1 {
					return sessions.PreparedMessage{}, problem(422, "NODE_UPDATE_REQUIRED", "Update this Node before invoking multi-file cloud skill bundles.")
				}
			}
			prompt = resources.InlineSkillPrompt(skills, inline) + prompt
		}
	}
	if m.AIBRuntime || len(skills) > 0 || session.ResidentID != "" {
		payload["controllerMessage"] = true
	}
	payload["text"] = prompt
	if len(skills) > 0 {
		data, err := json.Marshal(payload)
		if err != nil {
			return sessions.PreparedMessage{}, err
		}
		if len(data) > (1<<20)-1024 {
			return sessions.PreparedMessage{}, problem(422, "CLOUD_SKILL_PROMPT_TOO_LARGE", "The message and cloud skills exceed the Node command budget.")
		}
	}
	if in.AutoApprove != nil {
		payload["autoApprove"] = *in.AutoApprove
	}
	event := map[string]any{"attachments": attachments}
	if sender != session.OwnerID {
		event["senderUserId"], event["senderName"] = sender, name
	}
	if len(reference.References) > 0 {
		event["references"] = reference.References
	}
	if len(skills) > 0 {
		event["cloudSkills"] = skills
	}
	return sessions.PreparedMessage{Payload: payload, Text: in.Text, EventData: event, Devices: reference.Devices}, nil
}
func (h *Handler) PrepareInboxMessage(ctx context.Context, session sessions.Session, entry sessions.InboxEntry, now time.Time) (sessions.PreparedMessage, error) {
	var in messageInput
	if err := decode(entry.Message, &in); err != nil {
		return sessions.PreparedMessage{}, err
	}
	m, err := h.Control.Fleet.Machine(ctx, session.OwnerID, session.Target().MachineID, now)
	if err != nil {
		return sessions.PreparedMessage{}, err
	}
	return h.assembleMessage(ctx, session, m, entry.SenderUserID, entry.SenderName, &in)
}

func validateMessage(in messageInput) error {
	if (strings.TrimSpace(in.Text) == "" && len(in.Attachments) == 0) || utf8.RuneCountInString(in.Text) > 100000 {
		return invalid("Provide text or attachments. Text must be at most 100000 characters.")
	}
	if utf8.RuneCountInString(in.ModelID) > 256 || strings.ContainsFunc(in.ModelID, unicode.IsControl) || len(in.SkillIDs) > 32 {
		return invalid("Invalid model or skill selection.")
	}
	seen := map[string]bool{}
	for _, id := range in.SkillIDs {
		if strings.TrimSpace(id) == "" || utf8.RuneCountInString(id) > 256 || strings.ContainsFunc(id, unicode.IsControl) || seen[id] {
			return invalid("Skill IDs must be bounded and unique.")
		}
		seen[id] = true
	}
	if len(in.CloudSkillIDs) > resources.MaxSkillsPerPrompt {
		return invalid("At most 16 cloud skills are supported per message.")
	}
	clear(seen)
	for _, raw := range in.CloudSkillIDs {
		id := strings.TrimPrefix(strings.TrimSpace(raw), "cloud_skill:")
		if !contract.EntityID(id).Valid() || seen[id] {
			return invalid("Cloud skill IDs must be valid and unique.")
		}
		seen[id] = true
	}
	return nil
}

// Drive objects and bound Skills can reach external backends. Recheck
// authorization and the receipt after those reads, before committing the message.
func (h *Handler) messageHTTP(w http.ResponseWriter, req *http.Request, raw []byte) {
	actor, err := h.Actor(req, "")
	if err != nil {
		api.WriteError(w, err)
		return
	}
	ctx, user := req.Context(), actor.Principal.UserID
	var in messageInput
	var inputErr error
	var session sessions.Session
	var share string
	prepare := errors.New("prepare message resources")
	replay := func(ctx context.Context, apply func(context.Context) (int, any, error)) (api.Response, error) {
		return h.mutation.Execute(ctx, req, user, raw, h.now(),
			func(ctx context.Context, tx pgx.Tx) error {
				if err := h.requireScope(ctx, tx, req, actor, Account, raw); err != nil {
					return err
				}
				var err error
				session, share, err = h.Control.Sessions.InboxAccessTx(ctx, tx, req.PathValue("id"), user, req.Header.Get("X-Share-View-Token"), actor.SiteAdmin, h.now())
				return err
			}, apply)
	}
	apply := func(ctx context.Context) (int, any, error) {
		if inputErr != nil {
			return 0, nil, inputErr
		}
		return h.submitMessage(req.WithContext(ctx), user, session, share, raw, in)
	}
	first := func(ctx context.Context) (int, any, error) {
		if err := decode(raw, &in); err != nil {
			return 0, nil, err
		}
		if err := validateMessage(in); err != nil {
			return 0, nil, err
		}
		if in.needsPrefetch() {
			return 0, nil, prepare
		}
		return apply(ctx)
	}
	execute := func(ctx context.Context, fn func(context.Context) (int, any, error)) (api.Response, error) {
		defer h.MessageSkillsLock()()
		return replay(ctx, fn)
	}
	out, err := execute(ctx, first)
	if errors.Is(err, prepare) {
		ctx, inputErr = h.prefetchMessage(ctx, user, req.PathValue("id"), in)
		out, err = execute(ctx, apply)
	}
	respond(w, out.Status, out.Body, err)
}

func (in messageInput) needsPrefetch() bool {
	return slices.ContainsFunc(in.References, func(ref Reference) bool { return ref.Kind == "drive_file" }) ||
		len(in.CloudSkillIDs) > 0 || len(resources.SkillMentions(in.Text)) > 0
}

func (h *Handler) PrefetchInboxMessage(ctx context.Context, owner, id string, raw json.RawMessage) (context.Context, error) {
	var in messageInput
	if err := decode(raw, &in); err != nil {
		return ctx, err
	}
	return h.prefetchMessage(ctx, owner, id, in)
}

func (h *Handler) prefetchMessage(ctx context.Context, owner, id string, in messageInput) (context.Context, error) {
	ctx, err := h.PrefetchReferences(ctx, owner, in.References)
	if err != nil {
		return ctx, err
	}
	if len(in.CloudSkillIDs) == 0 && len(resources.SkillMentions(in.Text)) == 0 {
		return ctx, nil
	}
	return h.PrefetchSkills(ctx, owner, id, in.CloudSkillIDs, in.Text)
}

func (h *Handler) submitMessage(r *http.Request, user string, session sessions.Session, share string, raw []byte, in messageInput) (int, any, error) {
	ctx, id := r.Context(), session.ID
	if session.AccountFailureHold && (user != session.OwnerID || share != "") {
		return 0, nil, problem(403, "SESSION_OWNER_REQUIRED", "Only the session owner can resume after an account failure.")
	}
	tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
	var senderName string
	if user != session.OwnerID {
		if in.AutoApprove != nil {
			return 0, nil, problem(403, "SESSION_OWNER_REQUIRED", "Only the session owner can change auto-approve.")
		}
		m, err := h.Control.Identity.User(ctx, user)
		if err != nil {
			return 0, nil, err
		}
		senderName = m.Name
	}
	target := session.Target().MachineID
	reopening := false
	stopped := session.Status == "closed" || session.Status == "interrupted" || session.Status == "error"
	if session.WorkerMachineID != "" && (session.Hibernated || stopped) {
		target, reopening = session.MachineID, true
	}
	m, err := h.Control.Fleet.Machine(ctx, session.OwnerID, target, h.now())
	if err != nil {
		return 0, nil, err
	}
	message, err := h.assembleMessage(ctx, session, m, user, senderName, &in)
	if err != nil {
		return 0, nil, err
	}
	waitingWorker := session.InstanceID == "" && session.Status == "opening" && m.Kind == "kubernetes_cluster"
	waking := session.Hibernated && !reopening && (session.Status == "idle" || session.Status == "running")
	if waking && (session.CaseExecution != nil || !session.Capabilities.Resume || session.NativeSessionID == "") {
		return 0, nil, problem(409, "SESSION_NOT_RESUMABLE", "The hibernated session cannot resume its native history.")
	}
	updating, err := sessions.NodeUpdatingTx(ctx, tx, m.ID)
	if err != nil {
		return 0, nil, err
	}
	steer := !updating && !session.AccountFailureHold && in.Steer && session.Status == "running" && !session.Hibernated
	if steer && !m.Online {
		return 0, nil, problem(409, "MACHINE_OFFLINE", "The selected Node is offline.")
	}
	queue := session.PendingRecovery() || in.QueueIfBusy && session.Status != "idle"
	if !queue && !in.Steer && !waking && !reopening && session.Status == "idle" {
		queue, err = h.Control.Sessions.HasQueuedInstructionTx(ctx, tx, id)
		if err != nil {
			return 0, nil, err
		}
	}
	if len(in.Attachments) > 0 {
		raw, err = json.Marshal(in)
		if err != nil {
			return 0, nil, err
		}
	}
	inbox := sessions.InboxEntry{Kind: "message", Text: in.Text, SenderUserID: user, SenderShareID: share, SenderName: senderName, Source: "web", Message: raw, ResumeAfterAccountFailure: session.AccountFailureHold}
	if updating || session.AccountFailureHold || steer || reopening || stopped || waking || waitingWorker || queue {
		receipt := digest([]byte(user + "\n" + r.Header.Get("Idempotency-Key")))
		if steer {
			cmd, envelope, changes, err := h.Control.Sessions.SteerMessageTx(ctx, tx, session, receipt, inbox, message, h.now())
			if err != nil {
				return 0, nil, err
			}
			h.changes(r, changes)
			if cmd.Type == "steer" {
				return 202, map[string]any{"commandId": cmd.ID, "mode": "steer"}, nil
			}
			return 202, map[string]any{"queued": true, "envelopeId": envelope, "mode": "interrupt_and_send"}, nil
		}
		var entry sessions.InboxEntry
		var changes contract.CommittedChanges
		if reopening {
			entry, changes, err = h.Control.Sessions.ReopenClusterTx(ctx, tx, session, m.ControllerURL, receipt, inbox, h.now())
		} else if stopped {
			if m.Kind == "kubernetes_cluster" || !m.Online || m.InstanceID == "" {
				return 0, nil, problem(409, "MACHINE_OFFLINE", "Reconnect the session's Node before resuming this conversation.")
			}
			endpoint, endpointErr := h.sessionRuntimeEndpoint(m)
			if endpointErr != nil {
				return 0, nil, endpointErr
			}
			current := sessions.Instance{MachineID: m.ID, InstanceID: m.InstanceID}
			entry, changes, err = h.Control.Sessions.ReopenStandaloneTx(ctx, tx, session, current, endpoint, receipt, inbox, h.now(), h.Control.AuthorizeDeferredOpenTx)
		} else {
			entry, changes, err = h.Control.Sessions.EnqueueMessageTx(ctx, tx, session, receipt, inbox, message.Devices, h.now())
		}
		if err == nil {
			h.changes(r, changes)
		}
		return 202, map[string]any{"queued": true, "envelopeId": entry.ID}, err
	}
	message.WebDelivery = &inbox
	cmd, changes, err := h.Control.Sessions.RequestMessage(ctx, session.OwnerID, id, message, h.now())
	if err == nil {
		h.changes(r, changes)
	}
	return 202, map[string]any{"commandId": cmd.ID}, err
}
