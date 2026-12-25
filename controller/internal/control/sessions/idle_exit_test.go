package sessions

import "testing"

func TestIdleHarnessExitEligibility(t *testing.T) {
	idle := Session{Status: "idle", WorkIntent: intentWait, Details: Details{
		NativeSessionID: "original", Capabilities: Capabilities{Prompt: true, Resume: true},
	}}
	if !idle.canHibernateAfterExit() {
		t.Fatal("idle native thread should be recoverable")
	}
	dispatched := idle
	dispatched.beginInstruction(false)
	if !dispatched.canHibernateAfterExit() {
		t.Fatal("dispatch without a running observation must allow the exit pair to settle")
	}
	for name, change := range map[string]func(*Session){
		"active turn":        func(s *Session) { s.beginInstruction(false); s.turnStarted = true },
		"explicit stop":      func(s *Session) { s.WorkIntent = intentStop },
		"recovering":         func(s *Session) { s.beginInstruction(true) },
		"closed":             func(s *Session) { s.Status = "closed" },
		"permission pending": func(s *Session) { s.Status = "waiting_permission" },
		"account held":       func(s *Session) { s.AccountFailureHold = true },
		"already sleeping":   func(s *Session) { s.Hibernated = true },
		"missing thread":     func(s *Session) { s.NativeSessionID = "" },
		"cannot resume":      func(s *Session) { s.Capabilities.Resume = false },
		"cannot prompt":      func(s *Session) { s.Capabilities.Prompt = false },
		"worker archive":     func(s *Session) { s.WorkerMachineID = "worker" },
		"workspace removed":  func(s *Session) { s.WorktreeCleaned = true },
	} {
		t.Run(name, func(t *testing.T) {
			s := idle
			change(&s)
			if s.canHibernateAfterExit() {
				t.Fatal("must not turn this exit into a recoverable idle")
			}
		})
	}
}
