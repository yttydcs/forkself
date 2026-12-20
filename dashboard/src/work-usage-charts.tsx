import { useState } from 'react'
import { ChevronRight, ListChecks } from 'lucide-react'
import { Button, SegmentedControl } from './ui'
import { OverviewRing } from './work-overview-charts'
import type { UsageReport, UsageRow } from './work-usage-contract'
import { compactNumber, duration, number, tokenParts } from './work-usage-format'

type Trend = 'totalTokens' | 'runMs' | 'completedCount'
const trends = [
  { value: 'totalTokens', label: 'Token' }, { value: 'runMs', label: '时长', ariaLabel: '运行时长' },
  { value: 'completedCount', label: '任务', ariaLabel: '完成主任务' },
] as const

export function BreakdownCard({ report, loading, onOpenInfo }: {
  report?: UsageReport
  loading: boolean
  onOpenInfo: () => void
}) {
  const m = report?.summary
  const slices = m?.usageCount
    ? tokenParts.filter(part => m[part.key] > 0).map(part => ({ shade: part.color, count: m[part.key] }))
    : []
  return <section className="wo-card wu-breakdown" aria-label="用量构成">
    <div className="wo-head">
      <h3>用量构成</h3>
      {m && m.sessionCount > 0 && <button type="button" className="wo-link wo-secondary" onClick={onOpenInfo}
        title="查看统计口径与覆盖说明">
        {number(m.measuredSessions)} / {number(m.sessionCount)} 会话有记录
      </button>}
    </div>
    {m ? <div className="wo-distribution wu-distribution">
      <div className="wo-ring wu-ring" aria-hidden="true">
        <OverviewRing slices={slices} />
      </div>
      {m.usageCount > 0 ? <ul className="wo-legend wu-legend">
        {tokenParts.map(({ key, label, color }) => <li key={key}>
          <span className="wu-legend-name"><i className="wo-dot" style={{ background: color }} />{label}</span>
          <b className="wu-legend-value" title={number(m[key])}>
            {m[key] >= 1_000_000 ? compactNumber(m[key]) : number(m[key])}
          </b>
        </li>)}
      </ul> : <div className="wu-unreported-note">
        <p>{m.sessionCount > 0 ? '暂无 Token 上报' : '暂无用量记录'}</p>
        <small>{m.sessionCount > 0 ? '未收到模型用量数据' : '会话运行后显示构成'}</small>
      </div>}
    </div> : <p className="wo-empty">{loading ? '正在加载…' : '暂无用量数据'}</p>}
  </section>
}

export function TrendCard({ summary, rows, loading, onInspectDay, error, retry }: {
  summary?: UsageReport
  rows?: UsageRow[]
  loading: boolean
  onInspectDay: (row: UsageRow) => void
  error?: string
  retry: () => void
}) {
  const [metric, setMetric] = useState<Trend>('totalTokens')
  const format = metric === 'runMs' ? duration : number
  const metricLabel = trends.find(item => item.value === metric)!.label

  const values = rows
    ? rows.map(row => metric === 'totalTokens' && !row.usageCount ? undefined : row[metric])
    : []
  const peak = Math.max(0, ...values.map(value => value ?? 0))
  const hasActivity = Boolean(summary && (summary.summary.sessionCount > 0 || summary.completedCount > 0))

  const peakDay = rows?.[values.indexOf(peak)]?.id
  const unit = metric === 'totalTokens' ? ' Token' : metric === 'completedCount' ? ' 项' : ''
  return <section className="wo-card wo-chart wu-trend-card" aria-label="每日趋势">
    <div className="wo-head">
      <h3>每日趋势</h3>
      <SegmentedControl<Trend> value={metric} options={trends} onChange={setMetric} ariaLabel="趋势指标" size="sm" />
    </div>
    {error ? <div className="wo-empty"><p>{error}</p><Button size="sm" onClick={retry}>重试趋势</Button></div>
      : !rows ? <p className="wo-empty">{loading ? '正在加载…' : '暂无趋势数据'}</p> : <>
      <div className="wo-meta">
        {hasActivity && peakDay ? <>
          <span title={format(peak) + unit}><strong>{metric === 'totalTokens' && peak >= 1_000_000 ? compactNumber(peak) : format(peak)}</strong>{unit}</span>
          <span>{peak > 0 ? peakDay.slice(5) + ' 最高' : '单日最高'}</span>
        </> : <span>{hasActivity ? '暂无用量上报' : '暂无趋势数据'}</span>}
      </div>
      <div className={hasActivity ? 'wo-plot wu-plot' : 'wo-plot wu-plot wo-plot-empty'}>
          {hasActivity ? rows.map((row, index) => {
            const value = values[index]
            const status = value === undefined ? (metric === 'totalTokens' ? '未上报' : '无记录') : format(value)
            const tip = `${row.id} · ${metricLabel} ${status}`
            const height = value && peak ? `${100 * value / peak}%` : '0%'
            return <button key={row.id} type="button" className="wo-period wu-period"
              title={tip} aria-label={`${tip}，查看当日明细`} onClick={() => onInspectDay(row)}>
              {value === undefined
                ? <i className="wu-gap" aria-hidden="true" />
                : value > 0 ? <i style={{ height }} aria-hidden="true" /> : null}
            </button>
          }) : rows.map(row => <span className="wo-period" key={row.id} aria-hidden="true" />)}
        </div>
        <div className={rows.length === 1 ? 'wo-axis wu-axis-single' : 'wo-axis'} aria-hidden="true">
          {rows.map(({ id }, i) => i === 0 || i === rows.length - 1 ||
            (rows.length > 4 && i === Math.floor(rows.length / 2))
            ? <span key={id}>{id.slice(5)}</span> : null)}
        </div>
      </>}
  </section>
}

export function DeliveryCard({ report, loading, onViewTasks }: {
  report?: UsageReport
  loading: boolean
  onViewTasks: () => void
}) {
  const m = report?.summary
  return <section className="wo-card wu-delivery" aria-label="运行与交付">
    <div className="wo-head">
      <h3>运行与交付</h3>
      <button type="button" className="wo-link wo-secondary" aria-label="查看任务明细" onClick={onViewTasks} disabled={!report}>
        任务<ChevronRight size={13} />
      </button>
    </div>
    {report && m && !m.sessionCount && !report.taskCount
      ? <div className="wo-empty wo-empty-assignment">
        <span aria-hidden="true"><ListChecks size={26} strokeWidth={1.5} /></span>
        会话启动或任务创建后显示
      </div>
      : report && m ? <ul className="wu-metrics-list">
      <li>
        <div className="wu-metric-label">
          <span>会话运行</span>
          <small>{number(m.sessionCount)} 个会话{m.failedTurns > 0 && <span className="wu-warn"> · 失败 {number(m.failedTurns)} 轮</span>}</small>
        </div>
        <strong>{m.sessionCount ? duration(m.runMs) : '—'}</strong>
      </li>
      <li>
        <div className="wu-metric-label">
          <span>工具调用</span>
          {m.toolFailures > 0 && <small className="wu-warn">失败 {number(m.toolFailures)} 次</small>}
        </div>
        <strong>{m.sessionCount ? number(m.toolCalls) : '—'}</strong>
      </li>
      <li>
        <div className="wu-metric-label">
          <span>主任务交付</span>
          <small>提交 {number(report.submissionCount)} 次 · 返工 {number(report.reworkCount)} 次</small>
        </div>
        <div className="wu-metric-value">
          <strong>{number(report.completedCount)}{report.taskCount > 0 && <small> / {number(report.taskCount)}</small>}</strong>
          {report.taskCount > 0 && <progress className="wu-progress" aria-label="主任务完成进度"
            value={report.completedCount} max={report.taskCount} />}
        </div>
      </li>
    </ul> : <p className="wo-empty">{loading ? '正在加载…' : '暂无运行记录'}</p>}
  </section>
}
