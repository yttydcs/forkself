package sessions

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

type ReviewPolicy struct {
	Scope       string   `json:"scope"`
	Audience    string   `json:"audience"`
	MemberIDs   []string `json:"memberIds"`
	Permission  string   `json:"permission"`
	ContentMode string   `json:"contentMode"`
	MaxViews    *int     `json:"maxViews,omitempty"`
}

type ReviewInviteInput struct {
	ReviewPolicy
	ExpiresInHours *int `json:"expiresInHours"`
}

type ReviewInvite struct {
	ReviewPolicy
	ID        string     `json:"id"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	ViewCount int64      `json:"viewCount"`
}

func (in ReviewInviteInput) validate(project string) error {
	if in.Scope != "public" && in.Scope != "project" || in.Scope == "project" && project == "" {
		return invalid("Project invitations require a project session. Otherwise choose public access.")
	}
	switch in.Audience {
	case "all":
		if len(in.MemberIDs) > 0 {
			return invalid("Omit member IDs for an unrestricted audience.")
		}
	case "members":
		if in.Scope != "project" || len(in.MemberIDs) < 1 || len(in.MemberIDs) > 256 {
			return invalid("Select 1–256 members for a project invitation.")
		}
		for _, id := range in.MemberIDs {
			if !contract.EntityID(id).Valid() {
				return invalid("Invalid project member ID.")
			}
		}
	default:
		return invalid("Choose all or selected project members.")
	}
	if in.Permission != "view" && in.Permission != "comment" || in.ContentMode != "live" && in.ContentMode != "snapshot" ||
		in.ContentMode == "snapshot" && in.Permission != "view" {
		return invalid("Choose view or comment access. Snapshots are view only.")
	}
	if in.ExpiresInHours == nil || !slices.Contains([]int{0, 1, 24, 168, 720}, *in.ExpiresInHours) {
		return invalid("Specify 0, 1, 24, 168 or 720 hours. Use 0 for permanent access.")
	}
	if in.MaxViews != nil && (*in.MaxViews < 1 || *in.MaxViews > 1000000) {
		return invalid("Set a limit of 1–1000000 views or omit it for unlimited views.")
	}
	return nil
}

func (r *Repository) ReviewInvites(ctx context.Context, target ReviewTarget, now time.Time) ([]ReviewInvite, error) {
	rows, err := pgutil.Executor(ctx, r.pool).Query(ctx, `SELECT id,scope,audience,member_ids,permission,content_mode,max_views,view_count,expires_at
		FROM aib_cp_attachment_invites WHERE session_id=$1 AND asset_id=$2 AND owner_id=$3 AND project_id=$4
		AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>$5) ORDER BY expires_at,id`,
		target.SessionID, target.AssetID, target.OwnerID, target.ProjectID, now)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ReviewInvite, error) {
		var v ReviewInvite
		err := row.Scan(&v.ID, &v.Scope, &v.Audience, &v.MemberIDs, &v.Permission, &v.ContentMode, &v.MaxViews, &v.ViewCount, &v.ExpiresAt)
		return v, err
	})
}

func (r *Repository) CreateReviewInvite(ctx context.Context, target ReviewTarget, in ReviewInviteInput, now time.Time) (ReviewInvite, string, error) {
	if err := in.validate(target.ProjectID); err != nil {
		return ReviewInvite{}, "", err
	}
	invite := ReviewInvite{ID: newID("ari_"), ReviewPolicy: in.ReviewPolicy}
	if invite.MemberIDs == nil {
		invite.MemberIDs = []string{}
	}
	if *in.ExpiresInHours > 0 {
		expires := now.Add(time.Duration(*in.ExpiresInHours) * time.Hour)
		invite.ExpiresAt = &expires
	}
	prefix := "arvtok_"
	if in.Scope == "project" {
		prefix = "arptok_"
	}
	token := newID(prefix)
	err := pgutil.WithTransaction(ctx, r.pool, func(ctx context.Context, tx pgx.Tx) error {
		if err := pgutil.LockTransactionKey(ctx, tx, "attachment-invite", target.SessionID+":"+target.AssetID); err != nil {
			return err
		}
		if in.Audience == "members" {
			var members int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM (SELECT user_id FROM aib_cp_project_members
				WHERE project_id=$1 AND user_id=ANY($2) ORDER BY user_id FOR SHARE) selected`, target.ProjectID, in.MemberIDs).Scan(&members); err != nil {
				return err
			}
			if members != len(in.MemberIDs) {
				return invalid("Choose distinct users who currently belong to this project.")
			}
		}
		var active int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM aib_cp_attachment_invites WHERE session_id=$1 AND asset_id=$2
			AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>$3)`, target.SessionID, target.AssetID, now).Scan(&active); err != nil {
			return err
		}
		if active >= 32 {
			return conflict("REVIEW_INVITE_LIMIT", "Revoke one of this file's 32 active invitations before creating another.")
		}
		var snapshot []ReviewNote
		if in.ContentMode == "snapshot" {
			var err error
			snapshot, err = r.ReviewNotes(ctx, target, false)
			if err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, `INSERT INTO aib_cp_attachment_invites
			(id,session_id,asset_id,owner_id,project_id,permission,expires_at,token_hash,scope,audience,member_ids,content_mode,max_views,snapshot_notes)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING expires_at`, invite.ID, target.SessionID, target.AssetID,
			target.OwnerID, target.ProjectID, in.Permission, invite.ExpiresAt, digest([]byte(token)), in.Scope, in.Audience, invite.MemberIDs,
			in.ContentMode, in.MaxViews, snapshot).Scan(&invite.ExpiresAt)
	})
	return invite, token, err
}

func (r *Repository) RevokeReviewInvite(ctx context.Context, target ReviewTarget, id string, now time.Time) error {
	tag, err := pgutil.Executor(ctx, r.pool).Exec(ctx, `UPDATE aib_cp_attachment_invites SET revoked_at=coalesce(revoked_at,$4)
		WHERE session_id=$1 AND asset_id=$2 AND id=$3`, target.SessionID, target.AssetID, id, now)
	if err == nil && tag.RowsAffected() == 0 {
		return missing()
	}
	return err
}

type ReviewVisitor struct {
	Token, ClientID, UserID string
}

type ReviewAccess struct {
	Target               ReviewTarget
	InviteID, Permission string
	Through              int64
	Snapshot             []ReviewNote
}

func reviewUnavailable() error {
	return contract.NewProblem(410, "SHARE_EXPIRED", "The file invitation is no longer available.")
}

// Reserve a view exactly once per browser page and identity. The reservation
// rolls back if authorization, the view limit or loading the review fails.
func consumeReviewView(ctx context.Context, tx pgx.Tx, tokenHash, user, clientHash string, now time.Time) error {
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO aib_cp_attachment_views (invite_id,actor_id,client_hash,created_at)
		SELECT id,$2,$3,$4 FROM aib_cp_attachment_invites WHERE token_hash=$1 AND revoked_at IS NULL
		AND (expires_at IS NULL OR expires_at>$4) ON CONFLICT DO NOTHING RETURNING invite_id`, tokenHash, user, clientHash, now).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE aib_cp_attachment_invites SET view_count=view_count+1
		WHERE id=$1 AND revoked_at IS NULL AND (max_views IS NULL OR view_count<max_views)`, id)
	if err == nil && tag.RowsAffected() == 0 {
		return reviewUnavailable()
	}
	return err
}

// The invitation, active project roles and page credential are rechecked on
// every read, write and replay. A link never creates a session share.
func (r *Repository) ReviewAccessTx(ctx context.Context, tx pgx.Tx, visitor ReviewVisitor, open, comment bool, now time.Time) (ReviewAccess, error) {
	var grant ReviewAccess
	tokenHash, clientHash := digest([]byte(visitor.Token)), digest([]byte(visitor.ClientID))
	if open {
		if err := consumeReviewView(ctx, tx, tokenHash, visitor.UserID, clientHash, now); err != nil {
			return grant, err
		}
	}
	var scope, audience string
	var members []string
	var viewed bool
	t := &grant.Target
	err := tx.QueryRow(ctx, `SELECT session_id,asset_id,owner_id,project_id,id,scope,audience,member_ids,permission,
		CASE WHEN $5 THEN snapshot_notes END,
		EXISTS (SELECT 1 FROM aib_cp_attachment_views WHERE invite_id=i.id AND actor_id=$3 AND client_hash=$4)
		FROM aib_cp_attachment_invites i WHERE token_hash=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>$2) FOR SHARE`,
		tokenHash, now, visitor.UserID, clientHash, open).Scan(&t.SessionID, &t.AssetID, &t.OwnerID, &t.ProjectID,
		&grant.InviteID, &scope, &audience, &members, &grant.Permission, &grant.Snapshot, &viewed)
	if errors.Is(err, pgx.ErrNoRows) {
		return grant, reviewUnavailable()
	}
	if err != nil {
		return grant, err
	}
	s, err := readSession(ctx, tx, t.SessionID, false)
	if err != nil {
		return grant, err
	}
	if s.OwnerID != t.OwnerID || s.ProjectID != t.ProjectID || s.ResidentScope == "system" {
		return grant, reviewUnavailable()
	}
	if s.ProjectID != "" {
		var role string
		err := tx.QueryRow(ctx, `SELECT role FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE`, s.ProjectID, s.OwnerID).Scan(&role)
		if errors.Is(err, pgx.ErrNoRows) || role == "viewer" {
			return grant, reviewUnavailable()
		}
		if err != nil {
			return grant, err
		}
	}
	if scope == "project" {
		var current bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_project_members WHERE project_id=$1 AND user_id=$2 FOR SHARE)`, s.ProjectID, visitor.UserID).Scan(&current)
		if err != nil {
			return grant, err
		}
		if !current || audience == "members" && !slices.Contains(members, visitor.UserID) {
			return grant, contract.NewProblem(403, "REVIEW_ACCESS_DENIED", "This invitation is restricted to selected project members.")
		}
	}
	if !viewed {
		return grant, contract.NewProblem(403, "REVIEW_VIEW_REQUIRED", "Open this file invitation before accessing the file or submitting notes.")
	}
	if comment && grant.Permission != "comment" {
		return grant, contract.NewProblem(403, "SHARE_READ_ONLY", "This invitation does not allow notes.")
	}
	grant.Through = s.LastSeq
	return grant, nil
}
