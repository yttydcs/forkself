package app

import (
	"context"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/api"
	"github.com/yttydcs/forkself/controller/internal/api/controlhttp"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/control/identity"
	"github.com/yttydcs/forkself/controller/internal/control/sessions"
	"github.com/yttydcs/forkself/controller/internal/crypto"
)

func (a *App) modules(ctx, workers context.Context, c Config, keyring *crypto.MasterKeyring, h *controlhttp.Handler, r api.Registrar) error {
	if err := a.knowledge(c, keyring, h, r); err != nil {
		return err
	}
	if err := a.tables(c, keyring, h, r); err != nil {
		return err
	}
	if err := a.storage(c, keyring, h, r); err != nil {
		return err
	}
	if err := a.automation(ctx, workers, c, keyring, h, r); err != nil {
		return err
	}
	if a.tableStore != nil {
		a.tableStore.Start()
	}
	h.PurgeProjectCapabilities = a.purgeProjectCapabilities
	return nil
}

func (a *App) purgeProjectCapabilities(ctx context.Context, projectID string) error {
	var errs []error
	if a.knowledgeSvc != nil {
		errs = append(errs, a.knowledgeSvc.PurgeProject(projectID))
	}
	if a.resources != nil {
		errs = append(errs, a.resources.PurgeProject(projectID))
	}
	if a.tableStore != nil {
		errs = append(errs, a.tableStore.PurgeProject(ctx, projectID))
	}
	if a.storageStore != nil {
		errs = append(errs, a.storageStore.PurgeProject(projectID))
	}
	err := errors.Join(errs...)
	if err != nil {
		slog.Error("purge deleted project capabilities", "project", projectID, "error", err)
	}
	return err
}

func unavailable() error {
	return contract.NewProblem(503, "DATA_STORE_UNCONFIGURED", "The datastore is not configured.")
}

func modulePAT(r *http.Request, h *controlhttp.Handler, module string) (controlhttp.Actor, identity.PAT, error) {
	actor, err := h.Actor(r, module)
	if err != nil || !actor.PAT {
		return actor, identity.PAT{}, err
	}
	token, err := h.PAT(r, actor)
	return actor, token, err
}

func (a *App) roles(ctx context.Context, user string) (map[string]string, error) {
	rows, err := a.state.Query(ctx, `SELECT project_id,role FROM aib_cp_project_members WHERE user_id=$1`, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]string{}
	for rows.Next() {
		var project, role string
		if err := rows.Scan(&project, &role); err != nil {
			return nil, err
		}
		result[project] = role
	}
	return result, rows.Err()
}

func (a *App) canReadSession(ctx context.Context, user, id string, now time.Time) (sessions.View, error) {
	return a.control.Sessions.View(ctx, func(context.Context, pgx.Tx) (sessions.Viewer, error) { return sessions.Viewer{UserID: user}, nil }, id, now)
}

func reject(w http.ResponseWriter, _ *http.Request) { api.WriteError(w, unavailable()) }

func sealWith(cipher cipher.AEAD) func([]byte) ([]byte, error) {
	return func(data []byte) ([]byte, error) {
		nonce := make([]byte, cipher.NonceSize())
		rand.Read(nonce)
		return cipher.Seal(nonce, nonce, data, nil), nil
	}
}
func openWith(cipher cipher.AEAD) func([]byte) ([]byte, error) {
	return func(data []byte) ([]byte, error) {
		n := cipher.NonceSize()
		if len(data) < n+cipher.Overhead() {
			return nil, contract.NewProblem(500, "DATA_UNAVAILABLE", "Stored ciphertext is invalid.")
		}
		return cipher.Open(nil, data[:n], data[n:], nil)
	}
}

func signWith(secret, domain string) func(string, string, string) string {
	return func(value, target, viewer string) string {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write([]byte(domain + "\n" + value + "\n" + target + "\n" + viewer))
		return hex.EncodeToString(mac.Sum(nil))
	}
}
