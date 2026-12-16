import type { ScriptMilestoneState, ScriptRunProgress, ScriptRunStatus } from './script-contract'
import { Tooltip } from './ui'

function formatMilestoneDuration(durationMs?: number): string | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return undefined
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  const sec = durationMs / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const mins = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${mins}m ${rem}s`
}

function milestoneTooltip(m: ScriptMilestoneState, index: number, total: number): string {
  const detail = m.detail || formatMilestoneDuration(m.durationMs)
  const stateLabel = m.status === 'done'
    ? '已完成'
    : m.status === 'running'
      ? '进行中'
      : m.status === 'failed'
        ? '失败'
        : m.status === 'skipped'
          ? '已跳过'
          : '等待执行'
  return `${index + 1}/${total} ${m.label}（${detail ? `${stateLabel} · ${detail}` : stateLabel}）`
}

export function computeMilestoneRailPercent(progress: ScriptRunProgress, runStatus?: ScriptRunStatus): number {
  const list = progress.milestones
  const total = list.length
  if (total <= 1) {
    if (progress.percent !== undefined) return progress.percent
    if (runStatus === 'succeeded' || list[0]?.status === 'done') return 100
    if (list[0]?.status === 'running') return list[0].percent ?? 45
    return 0
  }
  const failedIdx = list.findIndex((item) => item.status === 'failed')
  if (failedIdx >= 0) return Math.round((failedIdx / (total - 1)) * 100)
  const runningIdx = list.findIndex((item) => item.status === 'running')
  if (runningIdx >= 0) {
    const base = (runningIdx / (total - 1)) * 100
    const span = 100 / (total - 1)
    const sub = (list[runningIdx].percent ?? 45) / 100
    return Math.min(100, Math.round(base + span * sub * 0.65))
  }
  const doneCount = list.filter((item) => item.status === 'done' || item.status === 'skipped').length
  if (doneCount >= total || runStatus === 'succeeded') return 100
  if (doneCount <= 0) return progress.percent !== undefined ? Math.min(100, progress.percent) : 0
  return Math.round(((doneCount - 1) / (total - 1)) * 100)
}

export function summarizeMilestoneSubtitle(
  runtimeLabel: string,
  progress?: ScriptRunProgress,
  runStatus?: ScriptRunStatus,
  durationText?: string,
): string {
  const list = progress?.milestones ?? []
  const failed = list.find((item) => item.status === 'failed')
  if (failed || runStatus === 'failed' || runStatus === 'timed_out') {
    if (failed) {
      return `${runtimeLabel} · ${failed.label}${failed.detail ? ` ${failed.detail}` : ''}`
    }
    return durationText && durationText !== '—' ? `${runtimeLabel} · ${durationText}` : runtimeLabel
  }
  const running = list.find((item) => item.status === 'running')
  if (running) {
    return `${runtimeLabel} · ${running.label}${running.detail ? ` ${running.detail}` : ''}`
  }
  if (progress?.detail) {
    return `${runtimeLabel} · ${progress.detail}`
  }
  if (durationText && durationText !== '—') {
    return `${runtimeLabel} · ${durationText}`
  }
  if (list.length > 0 && runStatus === 'succeeded') {
    return `${runtimeLabel} · ${list.length}/${list.length}`
  }
  return runtimeLabel
}

export function ScriptMilestoneTrack({
  progress,
  runStatus,
  inPane = false,
  onClick,
}: {
  progress: ScriptRunProgress
  runStatus?: ScriptRunStatus
  inPane?: boolean
  onClick?: () => void
}) {
  const milestones = progress.milestones
  const hasMilestones = milestones.length > 0
  const hasPercent = progress.percent !== undefined
  if (!hasMilestones && !hasPercent) return null

  const isFailed = runStatus === 'failed' || runStatus === 'timed_out' || milestones.some((m) => m.status === 'failed')
  const isRunning = !isFailed && (runStatus === 'running' || runStatus === 'starting' || runStatus === 'queued' || milestones.some((m) => m.status === 'running'))
  const railPct = hasMilestones ? computeMilestoneRailPercent(progress, runStatus) : (progress.percent ?? 0)
  const railTone = isFailed ? 'is-failed' : isRunning ? 'is-running' : 'is-done'

  return (
    <div
      className={`script-milestone-track${inPane ? ' in-pane' : ''}${onClick ? ' is-clickable' : ''}`}
      onClick={onClick}
      role={onClick ? 'presentation' : undefined}
    >
      <div className="script-milestone-rail-wrap" aria-label="脚本执行里程碑进度">
        <div className="script-milestone-rail" aria-hidden="true">
          <div className={`script-milestone-rail-fill ${railTone}`} style={{ width: `${railPct}%` }} />
        </div>
        {hasMilestones ? milestones.map((milestone, index) => {
          const tip = milestoneTooltip(milestone, index, milestones.length)
          return (
            <Tooltip key={milestone.id} content={tip}>
              <button
                type="button"
                className={`script-milestone-node is-${milestone.status}`}
                aria-label={tip}
                onClick={(event) => {
                  if (onClick) {
                    event.stopPropagation()
                    onClick()
                  }
                }}
              >
                <span className="script-milestone-dot" aria-hidden="true" />
              </button>
            </Tooltip>
          )
        }) : null}
      </div>
    </div>
  )
}
