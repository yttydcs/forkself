package controlhttp

import (
	"context"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

func (h *Handler) setResidentManagement(req *http.Request, a Actor, raw []byte) (int, any, error) {
	var in struct {
		Enabled *bool `json:"enabled"`
	}
	if err := decode(raw, &in); err != nil {
		return 0, nil, err
	}
	if in.Enabled == nil {
		return 0, nil, invalid("Specify whether this conversation can manage Residents.")
	}
	ctx := req.Context()
	tx := pgutil.CurrentTransaction(ctx, h.mutation.Pool)
	repo := h.Control.Sessions
	s, err := repo.OwnedTx(ctx, tx, a.Principal.UserID, req.PathValue("id"))
	if err != nil {
		return 0, nil, err
	}
	now := h.now()
	if *in.Enabled && s.ProjectID != "" {
		if _, err := h.Control.Identity.AuthorizeProjectWrite(ctx, tx, a.Principal, s.ProjectID, identity.Admin, now); err != nil {
			return 0, nil, err
		}
	}
	s, changes, err := repo.SetResidentManagementTx(ctx, tx, s, *in.Enabled, now)
	if err != nil {
		return 0, nil, err
	}
	if len(changes) > 0 {
		h.changes(req, changes)
	}
	return 200, map[string]any{"session": s}, nil
}

func managementDenied() error {
	return problem(403, "RESIDENT_MANAGEMENT_DENIED", "Ask the session owner to allow Resident management for this conversation.")
}

func (h *Handler) authorizedResidentManager(ctx context.Context, tx pgx.Tx, source sessions.Session, allowBoundReplay bool) (sessions.Session, error) {
	// A self-promotion consumes the grant. A retry may read its original receipt,
	// but the write callback below always requires an unconsumed grant.
	if !source.ResidentManagement && !(allowBoundReplay && source.ResidentID != "") {
		return sessions.Session{}, managementDenied()
	}
	current, err := h.Control.Sessions.LockResidentManagerTx(ctx, tx, source)
	if err != nil {
		return sessions.Session{}, err
	}
	if !current.ResidentManagement && !(allowBoundReplay && current.ResidentID != "") {
		return sessions.Session{}, managementDenied()
	}
	return current, nil
}

func (h *Handler) promoteRuntimeSession(w http.ResponseWriter, req *http.Request, raw []byte) {
	repo := h.Control.Sessions
	secret := bearer(req)
	original, err := repo.Runtime(req.Context(), secret)
	if err != nil {
		api.WriteError(w, err)
		return
	}
	var in struct {
		SessionID    *string `json:"sessionId"`
		Name         string  `json:"name"`
		Instructions string  `json:"instructions"`
	}
	// Only omission means self. An explicit null or empty value must not
	// silently promote the caller when a child ID was expected.
	defaultID := original.ID
	in.SessionID = &defaultID
	if err := decode(raw, &in); err != nil {
		api.WriteError(w, err)
		return
	}
	if in.SessionID == nil || !strings.HasPrefix(*in.SessionID, "session_") || !contract.EntityID(*in.SessionID).Valid() || strings.TrimSpace(in.Instructions) == "" {
		api.WriteError(w, invalid("Provide a valid conversation and a specialist assignment."))
		return
	}
	id := *in.SessionID
	self := id == original.ID
	now := h.now()
	var tx pgx.Tx
	var source sessions.Session
	result, err := h.mutation.Execute(req.Context(), req, "runtime:"+original.ID, raw, now, func(ctx context.Context, tr pgx.Tx) error {
		tx = tr
		s, err := repo.RuntimeTx(ctx, tx, secret, true)
		if err != nil {
			return err
		}
		if s.ID != original.ID {
			return managementDenied()
		}
		source, err = h.authorizedResidentManager(ctx, tx, s, self)
		if err != nil || self {
			return err
		}
		if source.DelegationDepth != 0 || source.ParentSessionID != "" {
			return managementDenied()
		}
		target, err := repo.RuntimeTargetTx(ctx, tx, source, id)
		if err != nil {
			return err
		}
		if target.ParentSessionID != source.ID || target.DelegationDepth != 1 {
			return missing()
		}
		return nil
	}, func(ctx context.Context) (int, any, error) {
		if !source.ResidentManagement {
			return 0, nil, managementDenied()
		}
		scope := "personal"
		if source.ProjectID != "" {
			scope = "project"
		}
		details := sessions.ResidentDetails{Name: strings.TrimSpace(in.Name), Instructions: strings.TrimSpace(in.Instructions), Enabled: true, RoleKind: "specialist"}
		if err := h.validateResidentDetails(ctx, tx, "", source.OwnerID, scope, source.ProjectID, details); err != nil {
			return 0, nil, err
		}
		bound, err := repo.BindResidentTx(ctx, tx, sessions.Resident{Scope: scope, ProjectID: source.ProjectID, OwnerID: source.OwnerID, Details: details}, id, now)
		if err != nil {
			return 0, nil, err
		}
		if !self && (bound.Session.ParentSessionID != source.ID || bound.Session.DelegationDepth != 1) {
			return 0, nil, missing()
		}
		h.changes(req.WithContext(ctx), bound.Changes)
		return 201, map[string]any{"agent": runtimeResidentView(bound.Resident, false), "sessionId": bound.Session.ID}, nil
	})
	respond(w, result.Status, result.Body, err)
}
