package sessions

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// The quote is an untrusted text selection from rendered Markdown. Bind it to
// the end of an actual reply in this session, without treating it as a verbatim
// event transcript or adding anything to the conversation.
func (r *Repository) CheckReviewReply(ctx context.Context, v View, sequence int64) error {
	if sequence <= 0 || sequence > v.LastSequence {
		return missing()
	}
	var kind, next string
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, replyTimeline+`
		SELECT kind, CASE WHEN kind='assistant_delta' THEN coalesce((
			SELECT kind FROM timeline WHERE sequence>$2 AND sequence<=$3 ORDER BY sequence LIMIT 1
		),'') ELSE '' END
		FROM timeline WHERE sequence=$2 AND kind IN ('assistant_message','assistant_delta')`,
		v.ID, sequence, v.LastSequence).Scan(&kind, &next)
	if err != nil {
		return missingRow(err)
	}
	if next == "assistant_delta" {
		return invalid("Use the final sequence of the assistant reply.")
	}
	if kind == "assistant_delta" && next == "" && (v.Status == "running" || v.Status == "waiting_permission" || v.Status == "opening") {
		return conflict("REVIEW_REPLY_STREAMING", "Wait for the assistant reply to finish.")
	}
	return nil
}

func (r *Repository) ReplyReviewNotes(ctx context.Context, v View) ([]ReviewNote, error) {
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT `+listedNoteColumns+` FROM aib_cp_attachment_notes
		WHERE session_id=$1 AND asset_id LIKE $2 ORDER BY created_at,id LIMIT $5`,
		v.ID, replyNotePrefix+"%", v.ProjectID, v.OwnerID, reviewNoteLimit+1)
	if err != nil {
		return nil, err
	}
	notes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ReviewNote, error) { return scanReviewNote(row, true) })
	if err != nil {
		return nil, err
	}
	if len(notes) > reviewNoteLimit {
		return nil, conflict("REVIEW_NOTE_LIMIT", "This session exceeds the limit of 500 reply notes.")
	}
	return notes, nil
}
