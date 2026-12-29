package platform

import (
	"errors"
	"strings"
	"unicode/utf8"
)

type nativeFork struct {
	sourceID string
	nativeID string
	anchor   string
}

func (r *Runtime) nativeForkEnabled() bool {
	return r.client != nil && r.client.nativeFork != nil && r.client.nativeFork.Load()
}

func validForkValue(value string) bool {
	return value != "" && len(value) <= 4096 && utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

func decodeNativeFork(c Command) (*nativeFork, error) {
	if _, exists := c.Payload["nativeFork"]; !exists {
		return nil, nil
	}
	value := objectValue(c.Payload, "nativeFork")
	if value == nil || payloadKeys(value, "sourceSessionId", "nativeSessionId", "anchor") != nil {
		return nil, errors.New("invalid nativeFork payload")
	}
	fork := &nativeFork{
		sourceID: stringValue(value, "sourceSessionId"),
		nativeID: stringValue(value, "nativeSessionId"),
		anchor:   stringValue(value, "anchor"),
	}
	if !safeID.MatchString(fork.sourceID) || fork.sourceID == c.SessionID || !validForkValue(fork.nativeID) {
		return nil, errors.New("invalid native fork source identity")
	}
	if _, exists := value["anchor"]; exists && !validForkValue(fork.anchor) {
		return nil, errors.New("invalid native fork anchor")
	}
	if _, resume := c.Payload["resumeSessionId"]; resume || boolValue(c.Payload, "restoreArchive") ||
		boolValue(c.Payload, "createDirectory") || boolValue(c.Payload, "worktree") || boolValue(c.Payload, "worktreeIfGit") {
		return nil, errors.New("native fork requires the original workspace and cannot be combined with resume or restore")
	}
	return fork, nil
}

// A fork must refer to an existing local binding, even for protocols that
// allow importing unbound native sessions through the resume API.
func (r *Runtime) verifyFork(profile HarnessConfig, fingerprint, cwd, projectID string, fork *nativeFork) error {
	binding, ok := r.store.NativeBinding(fingerprint, fork.nativeID)
	if !ok || binding.ProjectID != projectID || profile.acpResumeDisabled() {
		return errors.New("native fork source is not bound to this project and Harness on this Node")
	}
	if _, err := validateNativeDirectory(cwd, binding.Cwd, true); err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if source := r.sessions[fork.sourceID]; source != nil {
		immutableTurn := profile.Protocol == "codex-app-server" && fork.anchor != ""
		if !source.ready || source.closed || source.busy && !immutableTurn || source.nativeSessionID != fork.nativeID ||
			source.harnessID != profile.ID || source.projectID != projectID || !sameDirectory(source.cwd, cwd) {
			return errors.New("native fork source is busy or has changed, refresh the source conversation")
		}
	}
	return nil
}
