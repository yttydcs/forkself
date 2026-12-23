package messaging

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// ConversationRoutePreview is the public, comparable snapshot bound to a human
// decision. It never contains channel credentials or inbound message content.
type ConversationRoutePreview struct {
	SourceID          string `json:"sourceId"`
	ResidentID        string `json:"residentId"`
	SourceName        string `json:"sourceName"`
	ResidentName      string `json:"residentName"`
	ExistingRouteID   string `json:"existingRouteId,omitempty"`
	ChannelID         string `json:"channelId"`
	Provider          string `json:"provider"`
	ChannelVersion    int64  `json:"channelVersion"`
	SourceUpdatedAt   string `json:"sourceUpdatedAt"`
	ResidentUpdatedAt string `json:"residentUpdatedAt"`
	ChatID            string `json:"chatId,omitempty"`
}

func conversationInput(provider, sourceID, chatID string) (RouteSourceInput, error) {
	in := RouteSourceInput{SourceKind: "event_source", SourceRef: sourceID, EmitterMode: "inbound", EventTypes: []string{}}
	if chatID != "" {
		if provider != "feishu" || !validPrefixedID(chatID, "oc_") {
			return in, invalid("A group filter requires a Feishu channel and an oc_ chat ID.")
		}
		in.Filter.Equals = map[string]string{"payload.ai_builder.chatType": "group", "payload.ai_builder.chatId": chatID}
	}
	switch provider {
	case "feishu":
		in.EventTypes = []string{"im.message.receive_v1"}
	case "dingtalk":
		in.EventTypes = []string{"dingtalk.message"}
	case "email":
		in.EventTypes = []string{"email.received"}
	case "webhook":
		// Inbound webhooks carry user-defined event types.
	default:
		return in, invalid("Unsupported inbound channel provider.")
	}
	return in, nil
}

// An existing paused or differently filtered binding is an explicit choice.
// Creating a second, broader route would silently bypass that choice.
func existingConversation(ctx context.Context, tx pgx.Tx, src EventSource, resident string, in RouteSourceInput) (string, error) {
	var id string
	var matches bool
	err := tx.QueryRow(ctx, `SELECT r.id,
 (r.delivery_class='conversation' AND r.enabled AND t.enabled AND NOT t.paused_auth
  AND cardinality(b.severities)=0 AND b.filter=$6::jsonb AND
  (cardinality(b.event_types)=0 OR b.event_types=$7::text[])) AS matches
 FROM aib_route_sources b JOIN aib_message_routes r ON r.id=b.route_id
 JOIN aib_route_targets t ON t.route_id=r.id
 WHERE b.source_kind='event_source' AND b.source_ref=$1 AND t.target_kind='resident_agent' AND t.target_id=$2
 AND r.scope=$3 AND r.project_id=$4 AND ($3<>'personal' OR r.owner_id=$5)
 ORDER BY matches DESC, r.id LIMIT 1`,
		src.ID, resident, src.Scope, src.ProjectID, src.OwnerID, in.Filter, in.EventTypes).Scan(&id, &matches)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !matches {
		return "", conflict("This source already has a different or paused binding to the resident. Review the existing route before changing its scope.")
	}
	return id, nil
}

// ConversationRouteTx supports a single inbound source and a single resident.
// The caller must compare the refreshed snapshot with the approved preview and
// abort the transaction on any change.
func (s *Store) ConversationRouteTx(ctx context.Context, tx pgx.Tx, a Actor, target MessageTargetAsset, out *ConversationRoutePreview, apply bool) error {
	if !a.Write || !safeID(out.SourceID) || !safeID(out.ResidentID) || !editable(a.Role(target.Scope, target.Owner, target.Project)) {
		return Forbidden()
	}
	src, err := LoadSource(ctx, tx, out.SourceID)
	if err != nil {
		return err
	}
	if src.Kind != "channel" || src.ChannelID == "" || src.Scope != target.Scope || src.ProjectID != target.Project ||
		!editable(a.Role(src.Scope, src.OwnerID, src.ProjectID)) {
		return Forbidden()
	}
	// Serialize approvals on the channel before looking for an existing route.
	channel, err := LoadChannel(ctx, tx, src.ChannelID, apply)
	if err != nil {
		return err
	}
	if channel.SourceID != src.ID || channel.Scope != src.Scope || channel.ProjectID != src.ProjectID || channel.OwnerID != src.OwnerID {
		return Forbidden()
	}
	if apply {
		var updated time.Time
		err := tx.QueryRow(ctx, `SELECT updated_at FROM aib_event_sources
 WHERE id=$1 AND channel_id=$2 AND deleted_at IS NULL FOR SHARE`, src.ID, channel.ID).Scan(&updated)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && !updated.Equal(src.UpdatedAt) {
			return conflict("The channel source has changed. Preview the route again.")
		}
		if err != nil {
			return err
		}
	}
	cfg, err := s.ChannelConfiguration(channel)
	if err != nil {
		return err
	}
	if !ChannelReady(channel, cfg, true) {
		return conflict("Enable and configure incoming messages on this channel first.")
	}
	out.ChannelID, out.Provider, out.ChannelVersion = channel.ID, channel.Provider, channel.Version
	out.SourceName, out.SourceUpdatedAt = channel.Name, src.UpdatedAt.UTC().Format(time.RFC3339Nano)
	input, err := conversationInput(channel.Provider, src.ID, out.ChatID)
	if err != nil {
		return err
	}
	out.ExistingRouteID, err = existingConversation(ctx, tx, src, out.ResidentID, input)
	if err != nil || out.ExistingRouteID != "" {
		return err
	}
	id, err := newID("route_")
	if err != nil {
		return err
	}
	name, _ := truncateRunes(channel.Name+" → "+target.Name, 119)
	if !label(name, 120) {
		return invalid("Invalid channel or resident name.")
	}
	now := s.now()
	rt := MessageRoute{ID: id, Scope: src.Scope, ProjectID: src.ProjectID, OwnerID: a.UserID,
		Name: name, DeliveryClass: "conversation", Enabled: true, Version: 1, CreatedAt: now, UpdatedAt: now}
	rt.Policy, err = NormalizeRoutePolicy(RoutePolicy{})
	if err != nil {
		return err
	}
	bindings := MessageRouteInput{
		Sources: &[]RouteSourceInput{input},
		Targets: &[]RouteTargetInput{{TargetKind: "resident_agent", TargetID: out.ResidentID}},
	}
	rt.Sources, rt.Targets, err = s.routeBindingsDB(ctx, tx, a, rt, bindings, RouteHooks{
		Target: func(context.Context, EventSource, EventSubscription) (string, error) { return target.Name, nil },
	})
	if err != nil || !apply {
		return err
	}
	return insertRouteTx(ctx, tx, rt)
}
