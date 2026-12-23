package messaging

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// QueueConversationReply uses the original delivery and the exact boundaries
// of a completed turn. The worker never searches for the last active chat.
func (s *Store) QueueConversationReply(ctx context.Context, tx pgx.Tx, session string, item OutboxItem) error {
	id, err := newID("dlv_")
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO aib_event_deliveries
 (id,event_id,source_id,target_kind,target_id,status,next_retry_at,created_at,updated_at,reply_start,reply_end,lane)
 SELECT $1,d.event_id,d.source_id,'conversation_reply',$2,'pending',$5,$5,$5,$3,$4,'bulk'
 FROM aib_cp_session_events h
 JOIN aib_cp_session_receipts r ON r.session_id=h.session_id AND r.kind='inbox' AND r.entity_id=h.event_json#>>'{data,envelopeId}'
 JOIN aib_event_deliveries d ON d.id=r.receipt_id AND d.ingress_ws_verified
 JOIN aib_message_routes rt ON rt.id=d.route_id AND rt.delivery_class='conversation' AND rt.enabled AND rt.policy->>'autoReply'='true'
 WHERE h.session_id=$2 AND h.sequence=$3 AND h.event_json->>'type'='user_message' AND h.event_json#>>'{data,source}'='messaging'
 AND NOT EXISTS (SELECT FROM aib_channel_sends WHERE reply_to_event_id=d.event_id AND reply_to_event_id<>'')
 ON CONFLICT(event_id,target_id) WHERE target_kind='conversation_reply' DO NOTHING`,
		id, session, item.ReplyStart, item.ReplyEnd, s.now())
	return err
}
