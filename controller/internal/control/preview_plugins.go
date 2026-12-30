package control

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

const previewPluginColumns = `id,name,'preview',version,extensions,'index.html',coalesce(icon,''),sha256,enabled`
const maxPersonalPreviewPlugins = 32

func (s *Service) PreviewPlugins(ctx context.Context, user string) ([]PreviewPlugin, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+previewPluginColumns+` FROM aib_cp_preview_plugins WHERE user_id=$1 ORDER BY id`, user)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[PreviewPlugin])
}

func readPreviewPlugin(ctx context.Context, db pgutil.DB, user, id string, withHTML bool) (PreviewPluginDetail, error) {
	var p PreviewPluginDetail
	if !validPreviewPluginID(id) {
		return p, invalidPreviewPlugin("Invalid preview plugin id.")
	}
	err := db.QueryRow(ctx, `SELECT `+previewPluginColumns+`,CASE WHEN $3 THEN html ELSE '' END
		FROM aib_cp_preview_plugins WHERE user_id=$1 AND id=$2`, user, id, withHTML).
		Scan(&p.ID, &p.Name, &p.Type, &p.Version, &p.Extensions, &p.Entry, &p.Icon, &p.SHA256, &p.Enabled, &p.HTML)
	return p, err
}

func previewPluginMissing() error {
	return contract.NewProblem(404, "NOT_FOUND", "No such personal preview plugin.")
}

func (s *Service) PreviewPlugin(ctx context.Context, user, id string) (PreviewPluginDetail, error) {
	p, err := readPreviewPlugin(ctx, s.pool, user, id, true)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, previewPluginMissing()
	}
	return p, err
}

func (s *Service) changePreviewPlugin(ctx context.Context, user, id, expected string, install bool, apply func(pgx.Tx, PreviewPlugin) error) error {
	if (!install || expected != "") && !previewPluginDigest.MatchString(expected) {
		return invalidPreviewPlugin("Supply the installed plugin's lowercase SHA-256 digest.")
	}
	return pgutil.Transact(ctx, s.pool, func(tx pgx.Tx) error {
		// The account lock also protects the quota and first install, where no
		// plugin row exists to lock yet.
		if err := pgutil.LockTransactionKey(ctx, tx, "preview-plugins", user); err != nil {
			return err
		}
		current, err := readPreviewPlugin(ctx, tx, user, id, false)
		if errors.Is(err, pgx.ErrNoRows) {
			if !install {
				return previewPluginMissing()
			}
		} else if err != nil {
			return err
		}
		if current.SHA256 != expected {
			return contract.NewProblem(409, "PREVIEW_PLUGIN_CONFLICT", "The installed plugin has changed. Refresh the list and confirm again.")
		}
		if current.SHA256 == "" {
			var count int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM aib_cp_preview_plugins WHERE user_id=$1`, user).Scan(&count); err != nil {
				return err
			}
			if count >= maxPersonalPreviewPlugins {
				return contract.NewProblem(409, "PREVIEW_PLUGIN_LIMIT", "Uninstall a plugin before adding more than 32 personal preview plugins.")
			}
		}
		return apply(tx, current.PreviewPlugin)
	})
}

func (s *Service) InstallPreviewPlugin(ctx context.Context, user string, p PreviewPluginDetail, expected string) (PreviewPlugin, error) {
	err := s.changePreviewPlugin(ctx, user, p.ID, expected, true, func(tx pgx.Tx, current PreviewPlugin) error {
		// Replacing a disabled plugin must not silently reactivate it.
		p.Enabled = current.SHA256 == "" || current.Enabled
		_, err := tx.Exec(ctx, `INSERT INTO aib_cp_preview_plugins(user_id,id,name,version,extensions,icon,sha256,enabled,html)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
			ON CONFLICT(user_id,id) DO UPDATE SET name=excluded.name,version=excluded.version,
			extensions=excluded.extensions,icon=excluded.icon,sha256=excluded.sha256,html=excluded.html`,
			user, p.ID, p.Name, p.Version, p.Extensions, p.Icon, p.SHA256, p.Enabled, p.HTML)
		return err
	})
	return p.PreviewPlugin, err
}

func (s *Service) SetPreviewPluginEnabled(ctx context.Context, user, id, expected string, enabled bool) (PreviewPlugin, error) {
	var p PreviewPlugin
	err := s.changePreviewPlugin(ctx, user, id, expected, false, func(tx pgx.Tx, current PreviewPlugin) error {
		p = current
		p.Enabled = enabled
		_, err := tx.Exec(ctx, `UPDATE aib_cp_preview_plugins SET enabled=$3 WHERE user_id=$1 AND id=$2`, user, id, enabled)
		return err
	})
	return p, err
}

func (s *Service) DeletePreviewPlugin(ctx context.Context, user, id, expected string) error {
	return s.changePreviewPlugin(ctx, user, id, expected, false, func(tx pgx.Tx, _ PreviewPlugin) error {
		_, err := tx.Exec(ctx, `DELETE FROM aib_cp_preview_plugins WHERE user_id=$1 AND id=$2`, user, id)
		return err
	})
}
