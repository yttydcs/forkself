package sessions

import "testing"

func TestRuntimeFaultClassification(t *testing.T) {
	for _, tc := range []struct{ message, category string }{
		{"429 WorkBuddy: 您的使用量已超出频率限制，将在 2026-12-22 10:33:51 UTC+8 重置 (out of its allowance: not asked again before Dec 22 02:33 UTC+0)", "rate_limit"},
		{"429 WorkBuddy AI: Credits exhausted. Please top up.", "quota"},
		{"HTTP 429 Other Provider", "rate_limit"},
		{"out of its allowance: not asked again before Dec 22 02:33 UTC+0", "rate_limit"},
		{"http 401 unauthorized", "authentication"},
		{"dial tcp: connection refused", "network"},
		{"harness_exited", "exit"},
		{"429 bytes read", "runtime"},
		{"1429", "runtime"},
	} {
		f := ClassifyFault(tc.message)
		if f.Category != tc.category {
			t.Errorf("%q: expected %s, got %s", tc.message, tc.category, f.Category)
		}
	}
}
