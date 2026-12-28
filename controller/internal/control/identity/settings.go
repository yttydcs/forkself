package identity

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const MaxConfigurableAttachmentAssets = 500000

type AttachmentQuotaSettings struct {
	MaxAssetBytes   int64 `json:"maxAssetBytes"`
	MaxAccountBytes int64 `json:"maxAccountBytes"`
	MaxAssets       int   `json:"maxAssets"`
}

func ValidateAttachmentQuota(q AttachmentQuotaSettings) error {
	if q.MaxAssetBytes < 1 || q.MaxAssetBytes > 64<<20 {
		return contract.NewProblem(400, "INVALID_REQUEST", "单个附件大小上限须在 1 B 到 64 MiB 之间。")
	}
	if q.MaxAccountBytes < 0 || q.MaxAccountBytes > 1<<40 {
		return contract.NewProblem(400, "INVALID_REQUEST", "每账号附件总容量须在 0（不限）到 1 TiB 之间。")
	}
	if q.MaxAccountBytes > 0 && q.MaxAccountBytes < q.MaxAssetBytes {
		return contract.NewProblem(400, "INVALID_REQUEST", "每账号附件总容量不能小于单个附件大小上限（设为 0 表示不限制）。")
	}
	if q.MaxAssets < 0 || q.MaxAssets > MaxConfigurableAttachmentAssets {
		return contract.NewProblem(400, "INVALID_REQUEST", "每账号附件数量上限须在 0（不限）到 500,000 个之间。")
	}
	return nil
}

type SystemSettings struct {
	Version         int64                    `json:"version"`
	NodeUpdate      NodeUpdateSettings       `json:"nodeUpdate"`
	AttachmentQuota *AttachmentQuotaSettings `json:"attachmentQuota,omitempty"`
	UpdatedAt       time.Time                `json:"updatedAt"`
}

type NodeUpdateSettings struct {
	Channel                string     `json:"channel"`
	TargetVersion          string     `json:"targetVersion"`
	ReleaseSourceURL       string     `json:"releaseSourceUrl"`
	RolloutMode            string     `json:"rolloutMode"`
	RequireIdle            bool       `json:"requireIdle"`
	DefaultWorkerImage     string     `json:"defaultWorkerImage"`
	AutoCheck              bool       `json:"autoCheck"`
	CheckIntervalMinutes   int        `json:"checkIntervalMinutes"`
	AutoSetTarget          bool       `json:"autoSetTarget"`
	LastCheckedAt          *time.Time `json:"lastCheckedAt,omitempty"`
	LastCheckError         string     `json:"lastCheckError,omitempty"`
	LatestAvailableVersion string     `json:"latestAvailableVersion,omitempty"`
}

func (r *Repository) Settings(ctx context.Context) (SystemSettings, error) {
	var settings SystemSettings
	err := pgutil.Executor(ctx, r.pool).QueryRow(ctx, `SELECT version,node_update,attachment_quota,updated_at FROM aib_cp_system_settings WHERE id=1`).
		Scan(&settings.Version, &settings.NodeUpdate, &settings.AttachmentQuota, &settings.UpdatedAt)
	return settings, err
}

func (r *Repository) UpdateSettings(ctx context.Context, p Principal, expected int64, settings NodeUpdateSettings, now time.Time) (SystemSettings, error) {
	return r.UpdateFullSettings(ctx, p, expected, settings, nil, false, now)
}

func (r *Repository) UpdateFullSettings(ctx context.Context, p Principal, expected int64, nodeUpdate NodeUpdateSettings, quota *AttachmentQuotaSettings, setQuota bool, now time.Time) (SystemSettings, error) {
	var updated SystemSettings
	err := pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		if err := r.RequireSiteAdmin(ctx, tx, p, now); err != nil {
			return err
		}
		var err error
		updated, err = updateSettingsTx(ctx, tx, expected, nodeUpdate, quota, setQuota, now)
		return err
	})
	if err != nil {
		return SystemSettings{}, err
	}
	return updated, nil
}

// The runtime grant is checked by the caller in this same transaction.
func (r *Repository) UpdateRuntimeSettingsTx(ctx context.Context, tx pgx.Tx, owner string, expected int64, settings NodeUpdateSettings, now time.Time) (SystemSettings, error) {
	return r.UpdateRuntimeFullSettingsTx(ctx, tx, owner, expected, settings, nil, false, now)
}

func (r *Repository) UpdateRuntimeFullSettingsTx(ctx context.Context, tx pgx.Tx, owner string, expected int64, nodeUpdate NodeUpdateSettings, quota *AttachmentQuotaSettings, setQuota bool, now time.Time) (SystemSettings, error) {
	var admin bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_cp_users WHERE id=$1 AND is_site_admin FOR SHARE)`, owner).Scan(&admin); err != nil {
		return SystemSettings{}, err
	}
	if !admin {
		return SystemSettings{}, contract.NewProblem(403, "SITE_ADMIN_REQUIRED", "Only a site administrator can change system settings.")
	}
	return updateSettingsTx(ctx, tx, expected, nodeUpdate, quota, setQuota, now)
}

func updateSettingsTx(ctx context.Context, tx pgx.Tx, expected int64, settings NodeUpdateSettings, quota *AttachmentQuotaSettings, setQuota bool, now time.Time) (SystemSettings, error) {
	updated := SystemSettings{NodeUpdate: settings}
	var err error
	if setQuota {
		err = tx.QueryRow(ctx, `UPDATE aib_cp_system_settings SET version=version+1,node_update=$2,attachment_quota=$3,updated_at=$4
            WHERE id=1 AND version=$1 RETURNING version,attachment_quota,updated_at`, expected, settings, quota, now).
			Scan(&updated.Version, &updated.AttachmentQuota, &updated.UpdatedAt)
	} else {
		err = tx.QueryRow(ctx, `UPDATE aib_cp_system_settings SET version=version+1,node_update=$2,updated_at=$3
            WHERE id=1 AND version=$1 RETURNING version,attachment_quota,updated_at`, expected, settings, now).
			Scan(&updated.Version, &updated.AttachmentQuota, &updated.UpdatedAt)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return SystemSettings{}, contract.NewProblem(409, "VERSION_CONFLICT", "System settings changed. Read the latest version.")
	}
	return updated, err
}

func (r *Repository) RequireSiteAdmin(ctx context.Context, tx pgx.Tx, p Principal, now time.Time) error {
	_, admin, _, err := checkModule(ctx, tx, p, "", now, true)
	if err == nil && !admin {
		return contract.NewProblem(403, "SITE_ADMIN_REQUIRED", "Only a site administrator can change system settings.")
	}
	return err
}

func (r *Repository) FinishReleaseCheck(ctx context.Context, version int64, release string, checkErr error, now time.Time) error {
	return pgutil.Transact(ctx, r.pool, func(tx pgx.Tx) error {
		if release != "" {
			if err := pgutil.LockTransactionKey(ctx, tx, "node-release", release); err != nil {
				return err
			}
		}
		var settings NodeUpdateSettings
		err := tx.QueryRow(ctx, `SELECT node_update FROM aib_cp_system_settings WHERE id=1 AND version=$1 FOR UPDATE`, version).Scan(&settings)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		settings.LastCheckedAt = &now
		settings.LastCheckError = ""
		changed := false
		if checkErr != nil {
			s := []rune(checkErr.Error())
			settings.LastCheckError = string(slices.Clip(s[:min(len(s), 512)]))
		} else {
			settings.LatestAvailableVersion = release
			if settings.AutoSetTarget && settings.Channel != "pinned" && settings.TargetVersion != release {
				var available bool
				if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM aib_node_releases WHERE version=$1)`, release).Scan(&available); err != nil {
					return err
				}
				if available {
					settings.TargetVersion = release
					changed = true
				}
			}
		}
		_, err = tx.Exec(ctx, `UPDATE aib_cp_system_settings SET node_update=$1,version=version+CASE WHEN $2 THEN 1 ELSE 0 END,
          updated_at=CASE WHEN $2 THEN $3 ELSE updated_at END WHERE id=1`, settings, changed, now)
		return err
	})
}
