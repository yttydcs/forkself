import { Fragment, useMemo } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react'
import type { Session } from './types'
import { taskStates } from './work-case-map'
import type { UsageReport, UsageRow } from './work-usage-contract'
import { compactNumber, duration, number, tokenParts, utc, views } from './work-usage-format'
import type { Resource } from './workspace-state'

type DetailProps = {
  report: UsageReport
  expanded: Readonly<Record<string, boolean>>
  toggle: (key: string) => void
  open: (resource: Resource) => void
}

function TokenBar({ metrics }: { metrics: UsageReport['summary'] }) {
  if (!metrics.usageCount || !metrics.totalTokens) return null
  return <div className="wu-token-bar" aria-hidden="true">
    {tokenParts.map(({ key, color }) => metrics[key] > 0
      ? <i key={key} style={{ flexGrow: metrics[key], background: color }} /> : null)}
  </div>
}

export function RowMetricsDetail({ row, hasCompleted }: { row: UsageRow; hasCompleted: boolean }) {
  return <div className="wu-row-detail">
    <TokenBar metrics={row} />
    <dl className="wu-detail-grid">
      {tokenParts.map(({ key, label }) => <div key={key}>
        <dt>{label}</dt><dd>{row.usageCount ? number(row[key]) : '—'}</dd>
      </div>)}
      <div>
        <dt>有上报的会话</dt>
        <dd>{number(row.measuredSessions)} / {number(row.sessionCount)}</dd>
      </div>
      <div>
        <dt>运行时长</dt>
        <dd>{duration(row.runMs)}</dd>
      </div>
      <div>
        <dt>工具调用 / 失败</dt>
        <dd>{number(row.toolCalls)} / <span className={row.toolFailures > 0 ? 'wu-warn' : undefined}>{number(row.toolFailures)}</span></dd>
      </div>
      <div>
        <dt>失败轮次</dt>
        <dd className={row.failedTurns > 0 ? 'wu-warn' : undefined}>{number(row.failedTurns)}</dd>
      </div>
      {hasCompleted && <div>
        <dt>完成主任务</dt>
        <dd>{row.completedCount === undefined ? '—' : number(row.completedCount)}</dd>
      </div>}
      {row.modelId && <div>
        <dt>模型</dt>
        <dd className="wu-break">{row.modelId}</dd>
      </div>}
    </dl>
  </div>
}

export function GroupRows({ report, expanded, toggle, filter, open }: DetailProps & {
  filter: (item: Pick<UsageRow, 'id' | 'label'>) => void
}) {
  const { view, rows } = report
  const hasCompleted = view === 'days' || view === 'cases'
  const title = view === 'days' ? '日期 (UTC)' : views.find(item => item.value === view)!.label
  const colSpan = hasCompleted ? 6 : 5

  return <table className="wu-data-table" aria-label={title + '统计'}>
    <thead>
      <tr>
        <th>{title}</th>
        <th className="wu-num">总 Token</th>
        <th className="wu-num wu-col-dur">运行时长</th>
        <th className="wu-num wu-col-opt">工具调用</th>
        {hasCompleted && <th className="wu-num wu-col-opt">完成主任务</th>}
        <th className="wu-col-act"><span className="wu-sr-only">详情</span></th>
      </tr>
    </thead>
    <tbody>
      {rows.map(row => {
        const key = `${view}:${row.id}`
        const isOpen = Boolean(expanded[key])
        const nameLabel = view === 'days' ? row.id : row.label
        return <Fragment key={row.id}>
          <tr className={isOpen ? 'is-expanded' : undefined}>
            <th scope="row">
              {view === 'cases' && row.id
                ? <button type="button" className="wo-link wu-row-link" title={'筛选 Case · ' + row.label}
                    onClick={() => filter(row)}>
                    <span className="wo-text">{row.label}</span><ChevronRight size={14} />
                  </button>
                : view === 'sessions' && row.id
                  ? <button type="button" className="wo-link wu-row-link" title={row.label}
                      onClick={() => open({ kind: 'session', sessionId: row.id })}>
                      <span className="wo-text">{row.label}</span><ArrowUpRight size={14} />
                    </button>
                  : <span className="wo-text wu-row-title" title={nameLabel}>{nameLabel}</span>}
              {view === 'sessions' && row.modelId && <small className="wo-text wu-sub">{row.modelId}</small>}
              <small className="wu-sub wu-mobile-sub">
                {duration(row.runMs)} · {number(row.sessionCount)} 个会话
              </small>
            </th>
            <td className="wu-num">
              {row.usageCount ? <b title={number(row.totalTokens)}>{row.totalTokens >= 10_000_000 ? compactNumber(row.totalTokens) : number(row.totalTokens)}</b> : <span className="wu-unreported">未上报</span>}
            </td>
            <td className="wu-num wu-col-dur">
              <span>{duration(row.runMs)}</span>
            </td>
            <td className="wu-num wu-col-opt">
              <span>{number(row.toolCalls)}</span>
            </td>
            {hasCompleted && <td className="wu-num wu-col-opt">
              {row.completedCount === undefined ? '—' : number(row.completedCount)}
            </td>}
            <td className="wu-col-act">
              <button type="button" className={isOpen ? 'wu-expand is-open' : 'wu-expand'}
                aria-expanded={isOpen} aria-label={`${isOpen ? '收起' : '展开'} ${nameLabel} 详细指标`}
                title={isOpen ? '收起详细指标' : '展开详细指标'}
                onClick={() => toggle(key)}>
                <ChevronDown size={15} />
              </button>
            </td>
          </tr>
          {isOpen && <tr className="wu-expanded-row">
            <td colSpan={colSpan}><RowMetricsDetail row={row} hasCompleted={hasCompleted} /></td>
          </tr>}
        </Fragment>
      })}
    </tbody>
  </table>
}

export function TaskRows({ report, sessions, expanded, toggle, open }: DetailProps & { sessions: readonly Session[] }) {
  const names = useMemo(() => new Map(sessions.map(s => [s.id, s.title])), [sessions])

  return <table className="wu-data-table wu-task-table" aria-label="任务明细">
    <thead>
      <tr>
        <th>任务</th>
        <th className="wu-col-state">状态</th>
        <th className="wu-num">任务周期</th>
        <th className="wu-num wu-col-opt">提交 / 返工</th>
        <th className="wu-col-act"><span className="wu-sr-only">详情</span></th>
      </tr>
    </thead>
    <tbody>
      {report.tasks.map((task) => {
        const id = task.caseId + ':' + task.taskId
        const key = 'tasks:' + id
        const isOpen = Boolean(expanded[key])
        const sessionId = task.assigneeSessionId
        const assignee = sessionId ? (names.get(sessionId) ?? sessionId) : '待指派'
        return <Fragment key={id}>
          <tr className={isOpen ? 'is-expanded' : undefined}>
            <th scope="row">
              <button type="button" className="wo-link wu-row-link" title={'打开所属 Case · ' + task.title}
                onClick={() => open({ kind: 'case', projectId: report.projectId, caseId: task.caseId })}>
                <span className="wo-text">{task.title}</span><ArrowUpRight size={14} />
              </button>
              <small className="wo-text wu-sub">
                <span className="wu-mobile-state">{taskStates[task.state]} · </span>{assignee}
              </small>
            </th>
            <td className="wu-col-state"><span className="wu-state">{taskStates[task.state]}</span></td>
            <td className="wu-num">
              <span>{duration(task.durationMs)}</span>
              {task.waitMs !== null && <small className="wu-sub">等待 {duration(task.waitMs)}</small>}
            </td>
            <td className="wu-num wu-col-opt">
              <span>{number(task.submissionCount)} 次</span>
              {task.reworkCount > 0 && <small className="wu-sub wu-warn">返工 {number(task.reworkCount)}</small>}
            </td>
            <td className="wu-col-act">
              <button type="button" className={isOpen ? 'wu-expand is-open' : 'wu-expand'}
                aria-expanded={isOpen} aria-label={`${isOpen ? '收起' : '展开'} ${task.title} 详情`}
                title={isOpen ? '收起任务详情' : '展开任务详情'}
                onClick={() => toggle(key)}>
                <ChevronDown size={15} />
              </button>
            </td>
          </tr>
          {isOpen && <tr className="wu-expanded-row">
            <td colSpan={5}>
              <div className="wu-row-detail">
                <dl className="wu-detail-grid">
                  <div><dt>状态</dt><dd>{taskStates[task.state]}</dd></div>
                  <div><dt>任务周期</dt><dd>{duration(task.durationMs)}</dd></div>
                  <div><dt>等待评审</dt><dd>{duration(task.waitMs)}</dd></div>
                  <div><dt>提交 / 返工</dt><dd>{number(task.submissionCount)} / {number(task.reworkCount)}</dd></div>
                  <div>
                    <dt>执行会话</dt>
                    <dd className="wu-break">
                      {sessionId
                        ? <button type="button" className="wo-link wu-inline-link"
                            onClick={() => open({ kind: 'session', sessionId })}>
                            <span className="wo-text">{assignee}</span><ArrowUpRight size={13} />
                          </button>
                        : '待指派'}
                    </dd>
                  </div>
                  <div><dt>完成时间 (UTC)</dt><dd>{task.completedAt ? utc(task.completedAt) : '—'}</dd></div>
                </dl>
              </div>
            </td>
          </tr>}
        </Fragment>
      })}
    </tbody>
  </table>
}
