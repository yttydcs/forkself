package sessions

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
)

type usageDelta struct {
	Model  string `json:"modelId"`
	ID     string `json:"usageId"`
	Input  int64  `json:"inputTokens"`
	Cached int64  `json:"cachedTokens"`
	Write  int64  `json:"cacheWriteTokens"`
	Output int64  `json:"outputTokens"`
	Total  int64  `json:"totalTokens"`
}

func decodeUsage(data map[string]any) (usageDelta, error) {
	var d usageDelta
	raw, err := json.Marshal(data)
	if err != nil || json.Unmarshal(raw, &d) != nil || len(d.ID) > 256 || len(d.Model) > 512 ||
		strings.ContainsFunc(d.ID, unicode.IsControl) || strings.ContainsFunc(d.Model, unicode.IsControl) ||
		d.Total <= 0 || d.Total > 1<<53-1 || d.Input < 0 || d.Cached < 0 || d.Write < 0 || d.Output < 0 ||
		d.Input > d.Total || d.Output > d.Total || d.Cached > d.Total || d.Write > d.Total ||
		d.Total != d.Input+d.Cached+d.Write+d.Output {
		return usageDelta{}, invalid("Token usage requires bounded identifiers and a positive total equal to the four nonnegative counts.")
	}
	return d, nil
}

func toolFailure(data map[string]any) bool {
	if data["isError"] == true || data["status"] == "failed" || data["success"] == false {
		return true
	}
	switch code := data["exitCode"].(type) {
	case float64:
		return code != 0
	case int:
		return code != 0
	}
	return false
}

func finishRunUsage(ctx context.Context, tx pgx.Tx, id string, at time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE aib_cp_session_usage SET finished_at=greatest(observed_at,$2::timestamptz)
          WHERE session_id=$1 AND kind='run' AND finished_at IS NULL`, id, at)
	return err
}

// The existing event receipt prevents transport retries from duplicating any
// metric. Native response IDs also cover replays with a different event ID.
func projectUsage(ctx context.Context, tx pgx.Tx, s *Session, e contract.IncomingEvent, prior string, started bool, now time.Time) error {
	var d usageDelta
	if e.Type == "token_usage" {
		var err error
		d, err = decodeUsage(e.Data)
		if err != nil {
			return err
		}
	}
	if s.ProjectID == "" || s.ResidentScope == "system" || e.Data["replayed"] == true {
		return nil
	}
	var kind string
	switch e.Type {
	case "token_usage":
		kind = "tokens"
	case "tool_call", "tool_result":
		// Codex also represents non-tool transcript items as generic item events.
		switch e.Text {
		case "reasoning", "plan", "contextCompaction", "enteredReviewMode", "exitedReviewMode":
			return nil
		}
		if e.Type == "tool_call" {
			kind = "tool"
		} else if toolFailure(e.Data) {
			kind = "tool_failed"
		} else {
			return nil
		}
	case "status", "permission_request", "permission_resolved":
		// A command can reserve a running slot before the Node starts the turn.
		if s.Status == "running" && s.turnStarted && !(prior == "running" && started) {
			kind = "run"
		}
	default:
		return nil
	}
	at, err := time.Parse(time.RFC3339Nano, e.CreatedAt)
	if err != nil || at.After(now) {
		at = now
	}
	if prior == "running" && started && (s.Status != "running" || !s.turnStarted) {
		if err := finishRunUsage(ctx, tx, s.ID, at); err != nil {
			return err
		}
	}
	if e.Type == "status" && (prior == "running" || prior == "waiting_permission" && started) &&
		(s.Status == "error" || s.Status == "idle" && e.Data["turnFailed"] == true) &&
		e.Data["turnInterrupted"] != true {
		kind = "turn_failed"
	}
	if kind == "" {
		return nil
	}
	if d.Model == "" {
		d.Model = s.ModelID
	}
	tag, err := tx.Exec(ctx, `INSERT INTO aib_cp_session_usage
        (session_id,project_id,owner_id,work_case_id,resident_id,model_id,kind,observed_at,usage_id,
         input_tokens,cached_tokens,cache_write_tokens,output_tokens)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,nullif($9,''),$10,$11,$12,$13)
        ON CONFLICT DO NOTHING`,
		s.ID, s.ProjectID, s.OwnerID, s.ActiveWorkCaseID, s.ResidentID, d.Model, kind, at, d.ID, d.Input, d.Cached, d.Write, d.Output)
	if err != nil || tag.RowsAffected() != 0 || kind == "run" {
		return err
	}
	var same bool
	if err = tx.QueryRow(ctx, `SELECT (input_tokens,cached_tokens,cache_write_tokens,output_tokens)=($3,$4,$5,$6)
        FROM aib_cp_session_usage WHERE session_id=$1 AND usage_id=$2`,
		s.ID, d.ID, d.Input, d.Cached, d.Write, d.Output).Scan(&same); err != nil {
		return err
	}
	if !same {
		// A provider can reuse its own IDs. Rejecting the batch would stop
		// delivery for every session sharing this Node's durable event queue.
		slog.Warn("Conflicting usage for one native response, kept first measurement", "sessionId", s.ID, "eventId", e.EventID)
	}
	return nil
}
