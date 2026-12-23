package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// The reference is minted by the session outbox, never by a tool argument.
func (item MessageInteraction) IsHarnessQuestion() bool {
	return item.InteractionKind == "agent" && item.EventType == "agent.question" &&
		item.SubjectKind == "session" && strings.HasPrefix(item.RequestRef, "ask_")
}

func (item MessageInteraction) NativeQuestionID() string {
	id, _ := item.Details["nativeRequestId"].(string)
	if item.IsHarnessQuestion() && strings.HasPrefix(id, "codex-question-") && item.RequestRef == "ask_"+id {
		return id
	}
	return ""
}

// Native answers are positional. Preserve each field (including line breaks)
// through transport and derive a stable representation for response receipts.
func nativeQuestionAnswers(item MessageInteraction, answers [][]string, text string) ([][]string, string, error) {
	questions, _ := item.Details["questions"].([]any)
	n := len(questions)
	if n == 0 || n > 16 {
		return nil, "", invalid("The native question is incomplete.")
	}
	if answers == nil {
		lines := []string{text}
		if n > 1 {
			lines = strings.Split(text, "\n")
		}
		if len(lines) == n {
			answers = make([][]string, n)
			for i, line := range lines {
				answers[i] = []string{strings.TrimSpace(line)}
			}
		}
	}
	if len(answers) != n {
		return nil, "", invalid("Answer each question in order, one answer per question.")
	}
	values := make([]string, n)
	for i, group := range answers {
		if len(group) != 1 || !bounded(group[0], 8000) || strings.TrimSpace(group[0]) == "" {
			return nil, "", invalid("Provide exactly one non-empty answer per native question.")
		}
		values[i] = group[0]
	}
	text = values[0]
	if n > 1 {
		data, err := json.Marshal(values)
		if err != nil {
			return nil, "", err
		}
		text = string(data)
	}
	if !bounded(text, 8000) {
		return nil, "", invalid("The combined answer is too long.")
	}
	return answers, text, nil
}

// Record only actual responsibility changes. Delivery attempts and reminders
// must not restart the recipient's clock.
func RecordQuestionHandoff(ctx context.Context, tx pgx.Tx, item MessageInteraction, at time.Time) error {
	step := map[string]any{"stage": item.CaseStage, "at": at.UTC()}
	if item.CaseStage == "parent_session" {
		step["sessionId"] = item.Details["parentSessionId"]
	}
	if item.EscalationReason != "" {
		step["reason"] = item.EscalationReason
	}
	_, err := tx.Exec(ctx, `UPDATE aib_interactions SET details=jsonb_set(
 (CASE WHEN jsonb_typeof(details)='object' THEN details ELSE '{}'::jsonb END),'{handoffs}',
 (CASE WHEN version=1 OR jsonb_typeof(details->'handoffs') IS DISTINCT FROM 'array' THEN '[]'::jsonb ELSE details->'handoffs' END)
 || jsonb_build_array($2::jsonb)) WHERE id=$1 AND status='open'`, item.ID, step)
	return err
}

func questionSummary(input any) (string, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	var questions []struct {
		Question string   `json:"question"`
		Options  []string `json:"options"`
		Multiple bool     `json:"multiple"`
	}
	if err := json.Unmarshal(raw, &questions); err != nil {
		return "", err
	}
	var b strings.Builder
	for i, q := range questions {
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%d. %s", i+1, q.Question)
		if q.Multiple {
			b.WriteString("（多选）")
		}
		for j, option := range q.Options {
			fmt.Fprintf(&b, "\n[%d] %s", j+1, option)
		}
	}
	return b.String(), nil
}

func (s *Store) projectHarnessQuestion(ctx context.Context, tx pgx.Tx, snap OutboxSnapshot, scope string, in OutboxItem) error {
	// Outbox workers can take successive batches concurrently. A late projection
	// must not resurrect a question already superseded by the next turn.
	var current bool
	err := tx.QueryRow(ctx, `SELECT true FROM aib_cp_sessions WHERE id=$1 AND owner_id=$2
 AND meta->>'openHarnessQuestion'=$3 AND archived_at IS NULL FOR SHARE`, snap.SessionID, snap.OwnerID, in.RequestID).Scan(&current)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	summary, err := questionSummary(in.Details["questions"])
	if err != nil {
		return err
	}
	stage := "human"
	if in.WorkCaseID != "" {
		stage = "case_owner"
	}
	if parent, _ := in.Details["parentSessionId"].(string); parent != "" && s.control.HandleParentQuestion != nil {
		stage = "parent_session"
	}
	id, err := newID("intr_")
	if err != nil {
		return err
	}
	item, err := ScanMessageInteraction(tx.QueryRow(ctx, `INSERT INTO aib_interactions
 (id,scope,project_id,owner_id,subject_kind,subject_id,request_ref,title,summary,details,created_at,updated_at,
  interaction_kind,event_type,work_case_id,case_owner_reply,case_stage)
 VALUES($1,$2,$3,$4,'session',$5,$6,$7,$8,$9,$10,$10,'agent','agent.question',$11,$12,$13)
 ON CONFLICT (subject_kind,subject_id,request_ref) DO NOTHING RETURNING `+InteractionFields,
		id, scope, snap.ProjectID, snap.OwnerID, snap.SessionID, in.RequestID, in.Title, summary, in.Details, in.CreatedAt,
		in.WorkCaseID, stage != "human", stage))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	item.SubjectName = snap.Title
	if stage == "parent_session" {
		sent, err := s.control.HandleParentQuestion(ctx, tx, item)
		if err != nil {
			return err
		}
		if !sent {
			item.CaseStage = "human"
			item.CaseOwnerReply = item.WorkCaseID != ""
			if item.CaseOwnerReply {
				item.CaseStage = "case_owner"
			}
			if _, err = tx.Exec(ctx, "UPDATE aib_interactions SET case_stage=$2,case_owner_reply=$3 WHERE id=$1", id, item.CaseStage, item.CaseOwnerReply); err != nil {
				return err
			}
		}
	}
	if err = RecordQuestionHandoff(ctx, tx, item, in.CreatedAt); err != nil {
		return err
	}
	// Ordinary private sessions have no Case subscriptions. Keep their text
	// out of the project's event feed and its external channels.
	if in.WorkCaseID == "" {
		return nil
	}
	in.CaseStage = item.CaseStage
	// The shared event is a routing reference. Only the authorized recipient
	// may read the actual form and its answer on the interaction.
	in.Details = nil
	_, err = s.EmitSessionMessage(ctx, tx, snap, scope, id, "agent.question", in, item.Title)
	return err
}
