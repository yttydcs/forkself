package platform

import "context"

// A protocol can serve several Harness plugins. Discovery reports its defaults
// until Open negotiates the actual capabilities with the local executable.
type harnessProtocol struct {
	// Empty for shared protocols such as ACP, which cannot identify the tool.
	vendor              string
	defaultCapabilities Capabilities
	create              func(HarnessConfig, string, Emit) (Adapter, error)
	bind                func(*Runtime, string, *ownedSession, Adapter)
	inspect             func(context.Context, HarnessConfig, string, InspectionRequest) (InspectionResult, error)
	inspectAccount      func(context.Context, HarnessConfig, string) (InspectionResult, error)
	// Protocols that cannot verify the native history directory require a
	// persisted Node binding before an inspection may reach the subprocess.
	verifiesHistoryDirectory bool
	// Without a verifier, only native IDs already bound by this Node can be resumed.
	verifyUnbound func(context.Context, HarnessConfig, string, string, bool) error
}

func lookupHarnessProtocol(protocol string) (*harnessProtocol, bool) {
	switch protocol {
	case "acp":
		return &harnessProtocol{
			defaultCapabilities:      Capabilities{Prompt: true, Interrupt: true, Permissions: true, Inspect: true},
			create:                   NewACP,
			bind:                     bindACPCatalog,
			inspect:                  inspectACP,
			verifiesHistoryDirectory: true,
			verifyUnbound: func(ctx context.Context, profile HarnessConfig, cwd, nativeID string, project bool) error {
				_, err := verifiedACPSession(ctx, profile, cwd, nativeID, project)
				return err
			},
		}, true
	case "codex-app-server":
		return &harnessProtocol{
			vendor:              "codex",
			defaultCapabilities: Capabilities{Prompt: true, Interrupt: true, Permissions: true, Resume: true, Inspect: true},
			create:              NewCodex,
			bind: func(r *Runtime, _ string, _ *ownedSession, adapter Adapter) {
				if r.client != nil {
					adapter.(*Codex).nativeQuestions = r.client.nativeQuestions
				}
			},
			inspect:                  inspectCodex,
			inspectAccount:           inspectCodexAccount,
			verifiesHistoryDirectory: true,
			// Codex.Open checks thread metadata against the working directory before resuming.
			verifyUnbound: func(context.Context, HarnessConfig, string, string, bool) error { return nil },
		}, true
	case "pi-rpc":
		return &harnessProtocol{
			vendor:              "pi",
			defaultCapabilities: Capabilities{Prompt: true, Interrupt: true, Resume: true, Inspect: true},
			create:              NewPi,
			inspect:             inspectPi,
		}, true
	default:
		return nil, false
	}
}

func (p *harnessProtocol) newAdapter(r *Runtime, id string, session *ownedSession, profile HarnessConfig, cwd string, emit Emit) (Adapter, error) {
	adapter, err := p.create(profile, cwd, emit)
	if err == nil && p.bind != nil {
		p.bind(r, id, session, adapter)
	}
	return adapter, err
}

func bindACPCatalog(r *Runtime, id string, session *ownedSession, adapter Adapter) {
	acp := adapter.(*ACP)
	acp.onCatalogUpdate = func() {
		r.mu.Lock()
		ready := session.ready && !session.closed && session.adapter == acp
		r.mu.Unlock()
		if ready {
			r.observeCatalog(id, session, acp)
		}
	}
}
