package stream

import (
	"context"
	"testing"
	"time"
)

func TestStreamWatchCredentialRenewal(t *testing.T) {
	h := NewHub(nil)
	defer h.Close()
	owner := Actor{UserID: "owner", CredentialID: "browser"}
	renewed := make(chan struct{})
	ctx, stop, err := h.WatchCredential(t.Context(), owner, func(context.Context) (Actor, error) {
		if owner.ExpiresAt.IsZero() {
			owner.ExpiresAt = time.Now().Add(20 * time.Millisecond)
		} else {
			owner.ExpiresAt = time.Now().Add(time.Hour)
			close(renewed)
		}
		return owner, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	select {
	case <-renewed:
	case <-time.After(2 * time.Second):
		t.Fatal("the original deadline was not checked")
	}
	h.RevokeCredential("another browser")
	if ctx.Err() != nil {
		t.Fatal("an unrelated revocation closed the renewed stream")
	}
	h.RevokeCredential("browser")
	if ctx.Err() == nil {
		t.Fatal("revoked browser retained access")
	}
	stop()
	if len(h.byCredential) != 0 {
		t.Fatal("credential subscription leaked")
	}
}

func TestStreamWatchCredentialExpires(t *testing.T) {
	h := NewHub(nil)
	defer h.Close()
	owner := Actor{UserID: "owner", CredentialID: "browser"}
	credential := owner
	credential.ExpiresAt = time.Now().Add(30 * time.Millisecond)
	ctx, stop, err := h.WatchCredential(t.Context(), owner, func(context.Context) (Actor, error) {
		return credential, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("expired browser retained access")
	}
	credential.ExpiresAt = time.Now().Add(time.Hour)
	credential.UserID = "another owner"
	if _, _, err := h.WatchCredential(t.Context(), owner, func(context.Context) (Actor, error) {
		return credential, nil
	}); err == nil {
		t.Fatal("accepted a different account")
	}
}
