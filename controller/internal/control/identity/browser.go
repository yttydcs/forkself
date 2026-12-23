package identity

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type BrowserCredential struct {
	UserID    string
	Key       string
	SiteAdmin bool
	ExpiresAt time.Time
}

func (r *Repository) Browser(ctx context.Context, token string, now time.Time) (BrowserCredential, error) {
	return readBrowser(ctx, r.pool, tokenHash(token), now)
}

func (r *Repository) BrowserTx(ctx context.Context, tx pgx.Tx, key string, now time.Time) (BrowserCredential, error) {
	return readBrowser(ctx, tx, key, now)
}

func readBrowser(ctx context.Context, db pgutil.DB, key string, now time.Time) (BrowserCredential, error) {
	c := BrowserCredential{Key: key}
	err := db.QueryRow(ctx, `SELECT u.id,u.is_site_admin,s.expires_at FROM aib_cp_account_sessions s
        JOIN aib_cp_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2`, key, now).
		Scan(&c.UserID, &c.SiteAdmin, &c.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return BrowserCredential{}, unauthorized()
	}
	return c, err
}

func (p Principal) CredentialID() string { return p.hash }

type BrowserLogin struct {
	DeviceName string
	RememberMe bool
	CreatedAt  time.Time
	ExpiresAt  time.Time
}

const RememberDuration = 30 * 24 * time.Hour

type BrowserSession struct {
	ID           string    `json:"id"`
	DeviceName   string    `json:"deviceName"`
	Current      bool      `json:"current"`
	CreatedAt    time.Time `json:"createdAt"`
	LastActiveAt time.Time `json:"lastActiveAt"`
	ExpiresAt    time.Time `json:"expiresAt"`
	RememberMe   bool      `json:"rememberMe"`
}

func (r *Repository) BrowserSessions(ctx context.Context, p Principal, now time.Time) ([]BrowserSession, error) {
	db := pgutil.Executor(ctx, r.pool)
	rows, err := db.Query(ctx, `SELECT id, coalesce(nullif(device_name,''),'未知设备'), token_hash=$2,
        created_at,updated_at,expires_at,remember_me FROM aib_cp_account_sessions
        WHERE user_id=$1 AND expires_at>$3 ORDER BY 3 DESC,updated_at DESC,id`, p.UserID, p.hash, now)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[BrowserSession])
	if err == nil && (len(list) == 0 || !list[0].Current || p.pat) {
		return nil, unauthorized()
	}
	return list, err
}

// Only an explicit activity signal can move the deadline. Coalesce multiple
// tabs and preserve the original fixed expiry for short-lived logins.
func (r *Repository) BrowserActivity(ctx context.Context, p Principal, now time.Time) (time.Time, error) {
	var expires, active time.Time
	var remember bool
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `SELECT expires_at,updated_at,remember_me
        FROM aib_cp_account_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>$3`,
		p.hash, p.UserID, now).Scan(&expires, &active, &remember)
	if errors.Is(err, pgx.ErrNoRows) || p.pat {
		return time.Time{}, unauthorized()
	}
	if err != nil || now.Sub(active) < 5*time.Minute {
		return time.Time{}, err
	}
	if remember {
		expires = now.Add(RememberDuration)
	}
	if err := r.RenewCookie(ctx, p, now, expires); err != nil {
		return time.Time{}, err
	}
	if !remember {
		return time.Time{}, nil
	}
	return expires, nil
}

func (r *Repository) RevokeOtherBrowser(ctx context.Context, p Principal, id string, now time.Time) (string, error) {
	if p.pat {
		return "", unauthorized()
	}
	var key string
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `DELETE FROM aib_cp_account_sessions
        WHERE user_id=$1 AND id=$2 AND token_hash<>$3 AND expires_at>$4
        AND EXISTS(SELECT FROM aib_cp_account_sessions WHERE user_id=$1 AND token_hash=$3 AND expires_at>$4)
        RETURNING token_hash`, p.UserID, id, p.hash, now).Scan(&key)
	return key, notFound(err)
}

func (r *Repository) IssueBrowser(ctx context.Context, user string, login BrowserLogin) (string, error) {
	return r.issueBrowser(ctx, user, login, nil)
}

func (r *Repository) issueBrowser(ctx context.Context, user string, login BrowserLogin, passwordHash *string) (string, error) {
	if !login.ExpiresAt.After(login.CreatedAt) {
		return "", contract.NewProblem(400, "INVALID_REQUEST", "Cookie expiry must be in the future.")
	}
	secret := "account_" + randomHex(32)
	result, err := pgutil.Executor(ctx, r.pool).Exec(ctx, `INSERT INTO aib_cp_account_sessions
        (token_hash,user_id,created_at,updated_at,expires_at,remember_me,device_name)
        SELECT $1,id,$3,$3,$4,$5,$6 FROM aib_cp_users WHERE id=$2 AND ($7::text IS NULL OR password_hash=$7)`,
		tokenHash(secret), user, login.CreatedAt, login.ExpiresAt, login.RememberMe, login.DeviceName, passwordHash)
	if err != nil {
		return "", err
	}
	if result.RowsAffected() == 0 {
		return "", unauthorized()
	}
	return secret, nil
}

func (r *Repository) RequireTx(ctx context.Context, tx pgx.Tx, p Principal, module string, now time.Time) error {
	_, _, _, err := checkModule(ctx, tx, p, module, now, true)
	return err
}

func (r *Repository) Token(ctx context.Context, p Principal, module string, now time.Time) (PAT, error) {
	_, _, v, err := checkModule(ctx, pgutil.Executor(ctx, r.pool), p, module, now, false)
	return v, err
}

func (r *Repository) ListPATs(ctx context.Context, p Principal, now time.Time) ([]PAT, error) {
	db := pgutil.Executor(ctx, r.pool)
	user, _, _, err := checkModule(ctx, db, p, "", now, false)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `SELECT `+patRecord+`
        FROM aib_cp_pat_credentials WHERE user_id=$1 ORDER BY id`, user)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[PAT])
}
