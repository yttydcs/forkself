package app

import (
	"context"
	"fmt"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/yttydcs/forkself/controller/internal/contract"
	"github.com/yttydcs/forkself/controller/internal/pgutil"
)

// The capability itself pins the execution definition. A changed script needs
// a separate approval, even if an old approval card is still open.
var scriptGrantKey = regexp.MustCompile(`^scripts\.(run|cancel):(scr_[a-f0-9]{32}):[1-9][0-9]{0,18}$`)

func scriptRunCapability(id string, version int64) string {
	return fmt.Sprintf("scripts.run:%s:%d", id, version)
}

func scriptCancelCapability(id string, version int64) string {
	return fmt.Sprintf("scripts.cancel:%s:%d", id, version)
}

// Script metadata is an allowlist shared by Session discovery and approvals.
// Neither the source nor the environment should enter a model's context.
type projectScript struct {
	ID                string `json:"id"`
	ProjectID         string `json:"projectId"`
	Name              string `json:"name"`
	Version           int64  `json:"version"`
	Runtime           string `json:"runtime"`
	ExecMode          string `json:"execMode"`
	MachineID         string `json:"machineId"`
	Branch            string `json:"repoBranch,omitempty"`
	ConcurrencyPolicy string `json:"concurrencyPolicy"`
	Timeout           int    `json:"timeoutSeconds"`
}

func projectScripts(ctx context.Context, db pgutil.DB, user, project, id string, writable bool) ([]projectScript, error) {
	rows, err := db.Query(ctx, `SELECT d.id,d.project_id,d.name,d.version,d.runtime,d.exec_mode,d.machine_id,d.repo_branch,d.concurrency_policy,d.timeout_seconds
 FROM aib_scripts d JOIN aib_cp_project_members m ON m.project_id=d.project_id AND m.user_id=$1
 WHERE d.scope='project' AND ($2='' OR d.project_id=$2) AND ($3='' OR d.id=$3)
 AND (NOT $4 OR (m.role IN ('owner','admin','editor') AND (d.machine_id='' OR EXISTS (
   SELECT FROM aib_cp_machines x WHERE x.id=d.machine_id AND x.owner_id=$1 AND NOT x.revoked AND x.record#>>'{machine,scriptExecution}'='true'))))
 ORDER BY d.project_id,d.name,d.id`, user, project, id, writable)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[projectScript])
}

func (d projectScript) runCapability() sessionCapability {
	target := "执行设备固定为 " + d.MachineID + "。"
	if d.MachineID == "" {
		target = "可在你名下已接入此项目的脚本设备中选择执行机，默认使用会话所在设备。"
	}
	if d.ExecMode == "repo" {
		target += "仓库分支由脚本配置决定，分支内容可能更新。"
	}
	return sessionCapability{
		ID:          scriptRunCapability(d.ID, d.Version),
		Name:        fmt.Sprintf("运行「%s」v%d", d.Name, d.Version),
		Description: d.ID + "。" + target + "授权期内可多次传入任意参数执行，使用脚本配置的环境和密钥，并读取自己发起的运行日志。脚本可能对外发布或修改数据。版本变化后须重新授权。",
		ProjectID:   d.ProjectID,
	}
}

func (d projectScript) cancelCapability() sessionCapability {
	return sessionCapability{
		ID:          scriptCancelCapability(d.ID, d.Version),
		Name:        fmt.Sprintf("取消「%s」v%d 的运行", d.Name, d.Version),
		Description: d.ID + "。仅可取消当前会话自己发起的本版本运行。不会授予启动脚本的权限，也不会撤销脚本已经产生的更改。",
		ProjectID:   d.ProjectID,
	}
}

func projectScriptCapabilities(ctx context.Context, tx pgx.Tx, user, project string) ([]sessionCapability, error) {
	items, err := projectScripts(ctx, tx, user, project, "", true)
	if err != nil {
		return nil, err
	}
	out := make([]sessionCapability, 0, 2*len(items))
	for _, d := range items {
		if c := d.runCapability(); scriptGrantKey.MatchString(c.ID) {
			out = append(out, c, d.cancelCapability())
		}
	}
	return out, nil
}

func currentScriptCapability(ctx context.Context, tx pgx.Tx, user, project, capability string) (sessionCapability, error) {
	parts := scriptGrantKey.FindStringSubmatch(capability)
	if project == "" || parts == nil {
		return sessionCapability{}, messagingDenied()
	}
	items, err := projectScripts(ctx, tx, user, project, parts[2], true)
	if err != nil {
		return sessionCapability{}, err
	}
	if len(items) != 1 {
		return sessionCapability{}, messagingDenied()
	}
	current := items[0].runCapability()
	if parts[1] == "cancel" {
		current = items[0].cancelCapability()
	}
	if capability != current.ID {
		return sessionCapability{}, contract.NewProblem(409, "SCRIPT_CHANGED", "Reload the script and request access to its current version.")
	}
	return current, nil
}
