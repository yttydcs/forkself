package resourceshttp

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/yttydcs/forkself/controller/internal/capabilities/resources"
)

func TestAssetUploadRequiresAccountAndSlotBeforeRead(t *testing.T) {
	for _, allowed := range []bool{false, true} {
		// The zero store has no free write slots.
		h := NewHandler(&resources.Store{}, Control{PersonalAccount: func(*http.Request) (string, error) {
			if !allowed {
				return "", problem(401, "UNAUTHORIZED", "Sign in first.")
			}
			return "user", nil
		}}, time.Now, "")
		body := strings.NewReader("{}")
		r := httptest.NewRequest("POST", "/api/v1/assets", body)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", "5a2b8d2f-97ab-4bc7-8c00-000000000012")
		w := httptest.NewRecorder()
		h.Personal(w, r)
		want := http.StatusUnauthorized
		if allowed {
			want = http.StatusTooManyRequests
		}
		if w.Code != want || body.Len() != 2 {
			t.Fatalf("allowed=%v: status=%d, unread bytes=%d", allowed, w.Code, body.Len())
		}
	}
}
