package platform

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"time"
)

const (
	accountAdapterRequestLimit  = 2*accountPayloadMaxBytes + 4096
	accountAdapterResponseLimit = accountPayloadMaxBytes + 4096
)

var errAccountAdapterOverflow = errors.New("account adapter response exceeds the size limit")

type accountAdapterOutput struct {
	buffer bytes.Buffer
	cancel context.CancelCauseFunc
}

func (out *accountAdapterOutput) Write(data []byte) (int, error) {
	if len(data) > accountAdapterResponseLimit-out.buffer.Len() {
		out.cancel(errAccountAdapterOverflow)
		return 0, errAccountAdapterOverflow
	}
	return out.buffer.Write(data)
}

// This is a separate, one-shot protocol for a trusted, locally installed
// executable. Neither its normal session arguments nor credentials flow in
// through the environment. All child output must be treated as secret.
func runAccountAdapter(ctx context.Context, profile HarnessConfig, request []byte) ([]byte, error) {
	if profile.external == nil || profile.external.digest == "" || !filepath.IsAbs(profile.Command) {
		return nil, errors.New("account conversion requires a locally installed package adapter")
	}
	if len(request) > accountAdapterRequestLimit {
		return nil, errors.New("account adapter request exceeds the size limit")
	}
	ctx, stop := context.WithTimeout(ctx, 10*time.Second)
	defer stop()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := verifyHarnessAdapter(profile); err != nil {
		return nil, errors.New("account adapter verification failed; reinstall from a trusted source")
	}

	runCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	out := &accountAdapterOutput{cancel: cancel}
	cmd := exec.CommandContext(runCtx, profile.Command, "--forkself-account-v1")
	cmd.Dir = filepath.Dir(profile.Command)
	cmd.Env = []string{} // os/exec supplies only required system variables on Windows.
	cmd.Stdin = bytes.NewReader(request)
	cmd.Stdout = out
	// Leave stderr unset (null device), even when the adapter exits abnormally.
	configureProcess(cmd)
	cmd.Cancel = func() error { return killOwnedProcess(cmd) }
	// Descendants may keep inherited pipes open after the adapter exits.
	cmd.WaitDelay = 250 * time.Millisecond
	if err := cmd.Start(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("unable to start account adapter")
	}
	if err := registerOwnedProcess(cmd); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, errors.New("unable to establish account adapter process ownership")
	}
	waitErr := cmd.Wait()
	if err := errors.Join(killOwnedProcess(cmd), releaseOwnedProcess(cmd)); err != nil {
		return nil, errors.New("account adapter process cleanup failed")
	}
	if errors.Is(context.Cause(runCtx), errAccountAdapterOverflow) {
		return nil, errAccountAdapterOverflow
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if waitErr != nil {
		return nil, errors.New("account adapter did not complete successfully")
	}
	return out.buffer.Bytes(), nil
}
