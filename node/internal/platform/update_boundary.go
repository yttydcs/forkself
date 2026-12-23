package platform

import (
	"errors"
	"fmt"
	"strings"
)

// The opt-in flag is outside the legacy, strictly validated payload. Older
// Nodes ignore it and still enforce requireIdle.
func parseUpdateCommand(c Command) (selfUpdatePayload, error) {
	update, err := parseSelfUpdate(c.Payload)
	if err != nil {
		return selfUpdatePayload{}, err
	}
	if c.ResumeAfterUpdate && !update.guardIdle {
		return selfUpdatePayload{}, errors.New("resumeAfterUpdate requires requireIdle=true and force=false")
	}
	update.commandID, update.resumeAfterUpdate = c.ID, c.ResumeAfterUpdate
	return update, nil
}

// The Controller retains commands until a durable response. Never register
// work after the switch barrier or report that it ran on the retiring Node.
func (r *Runtime) beginCommand(c Command, hash string) (bool, error) {
	r.admissionMu.Lock()
	defer r.admissionMu.Unlock()
	r.mu.Lock()
	retiring := r.updating
	r.mu.Unlock()
	if retiring {
		return false, nil
	}
	return r.store.Begin(c, hash)
}

// Fence new work only after download and verification. Registration precedes
// queueing, so even work not yet picked up by a worker is visible in the Store.
func (r *Runtime) beginNodeSwitch(update selfUpdatePayload) error {
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	r.admissionMu.Lock()
	defer r.admissionMu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.updating {
		return errors.New("busy: another Node update is in progress")
	}
	if update.guardIdle {
		if len(r.scriptRuns) > 0 {
			return errors.New("busy: hosted scripts must finish before updating")
		}
		active := make(map[string]bool)
		for id, s := range r.sessions {
			if s.closed {
				continue
			}
			if !s.ready || s.interrupt != nil || s.processExited {
				return fmt.Errorf("busy: session %s is changing state", id)
			}
			if !update.resumeAfterUpdate {
				if s.busy {
					return fmt.Errorf("busy: session %s is running", id)
				}
				continue
			}
			if !s.caps.Resume || !s.caps.Prompt || strings.TrimSpace(s.nativeSessionID) == "" || s.execution.CaseID != "" {
				return fmt.Errorf("busy: session %s cannot restore native history", id)
			}
			if checker, ok := s.adapter.(interface{ HasPendingPermissions() bool }); ok && checker.HasPendingPermissions() {
				return fmt.Errorf("busy: session %s is waiting for approval", id)
			}
			if checker, ok := s.adapter.(interface{ HasPendingQuestion() bool }); ok && checker.HasPendingQuestion() {
				return fmt.Errorf("busy: session %s is waiting for a native question answer", id)
			}
			if s.busy {
				if s.turnStartCommandID == "" {
					return fmt.Errorf("busy: session %s has not accepted its prompt", id)
				}
				active[s.turnStartCommandID] = true
			}
		}
		if r.store != nil && r.store.hasUnsettledWork(update.commandID, active) {
			return errors.New("busy: a pending command must settle before updating")
		}
	}
	r.updating = true
	return nil
}

func (s *Store) hasUnsettledWork(updateID string, active map[string]bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, record := range s.data.Commands {
		if !record.Complete && id != updateID && !active[id] {
			return true
		}
	}
	return false
}
