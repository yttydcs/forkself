package sessions

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// A CLI question survives the turn that created it. Its receipt must survive
// the answer too, so a retried request cannot reopen an answered question.
func (r *Repository) AskQuestion(ctx context.Context, secret, sessionID, key string, raw map[string]any, now time.Time) (string, error) {
	questions := parseHarnessQuestions(raw)
	if len(raw) != 1 || questions == nil {
		return "", invalid("Provide 1–16 questions with text and a list of unique options (empty for free text).")
	}
	for _, item := range raw["questions"].([]any) {
		for field := range item.(map[string]any) {
			if field != "question" && field != "options" && field != "is_multi_select" {
				return "", invalid("Unexpected question field. Use question, options and is_multi_select only.")
			}
		}
	}
	payload, err := json.Marshal(questions)
	if err != nil {
		return "", err
	}
	hash := digest(payload)
	var ref string
	err = pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		s, err := runtimeSource(ctx, tx, secret, true, true)
		if err != nil {
			return err
		}
		if s.ID != sessionID || s.AutomationScopes != nil && !slices.Contains(*s.AutomationScopes, "sessions") {
			return contract.NewProblem(403, "FORBIDDEN", "This runtime cannot ask questions for this session.")
		}
		var previous string
		err = tx.QueryRow(ctx, `SELECT payload_hash,entity_id FROM aib_cp_session_receipts
 WHERE session_id=$1 AND kind='question' AND receipt_id=$2`, s.ID, key).Scan(&previous, &ref)
		if err == nil {
			if hash != previous {
				return conflict("IDEMPOTENCY_CONFLICT", "This key was used for a different question.")
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if s.openHarnessQuestion != "" {
			return conflict("QUESTION_PENDING", "Wait for the existing question to be answered before asking another.")
		}
		id := newID("cli_")
		if err := openQuestion(ctx, tx, &s, id, id, questions, now); err != nil {
			return err
		}
		if err := saveSession(ctx, tx, s, now); err != nil {
			return err
		}
		ref = s.openHarnessQuestion
		_, err = tx.Exec(ctx, `INSERT INTO aib_cp_session_receipts(session_id,kind,receipt_id,payload_hash,entity_id)
 VALUES($1,'question',$2,$3,$4)`, s.ID, key, hash, ref)
		return err
	})
	return ref, err
}

// Reply to the live tool on its original execution. Starting another turn
// would leave the RPC waiting and could consume a second concurrency slot.
func (r *Repository) AnswerNativeQuestionTx(ctx context.Context, tx pgx.Tx, sessionID, requestID string, answers [][]string, now time.Time) (Command, contract.CommittedChanges, error) {
	s, err := readSession(ctx, tx, sessionID, true)
	if err != nil {
		return Command{}, nil, err
	}
	if !s.nativeQuestionOpen() || !s.nativeQuestionActive() || s.openHarnessQuestion != "ask_"+requestID {
		return Command{}, nil, conflict("QUESTION_NOT_PENDING", "This native question has ended.")
	}
	return r.QueueTx(ctx, tx, s.Target(), Command{SessionID: s.ID, Type: "question_answer", Payload: map[string]any{
		"requestId": requestID, "answers": answers,
	}}, now)
}
