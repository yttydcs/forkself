package controlhttp

import (
	"context"
	"testing"

	"github.com/yttydcs/forkself/controller/internal/control/fleet"
)

func TestManagedMachineNamespace(t *testing.T) {
	for _, tc := range []struct{ device, request, want string }{
		{"", "", "forkself-agents"},
		{"ai-builder-agents", "", "ai-builder-agents"},
		{"custom", "", "custom"},
		{"", "explicit", "explicit"},
	} {
		h := Handler{Remote: &RemoteTransport{Inventory: func(_ context.Context, owner, device string, secret bool) (RemoteProfile, error) {
			if secret || owner != "owner" || device != "device" || tc.request != "" {
				t.Fatal("unexpected inventory lookup")
			}
			return RemoteProfile{Namespace: tc.device}, nil
		}}}
		m := fleet.ManagedMachine{Cluster: &fleet.ClusterConfig{DeviceResourceID: "device", Namespace: tc.request}}
		if err := h.defaultMachineNamespace(t.Context(), "owner", m); err != nil || m.Cluster.Namespace != tc.want {
			t.Fatalf("%+v: got %q, %v", tc, m.Cluster.Namespace, err)
		}
	}
}
