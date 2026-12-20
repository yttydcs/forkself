import { useState } from 'react'
import { ChartColumn, ChartLine, ChevronRight } from 'lucide-react'
import { SegmentedControl } from './ui'
import type { WorkOverviewData } from './work-overview-contract'
import type { WorkGroup } from './use-work-overview'

type RingSlice = { shade: string; count: number }

export function OverviewRing({ slices }: { slices: readonly RingSlice[] }) {
  const total = slices.reduce((sum, item) => sum + item.count, 0)
  return <svg viewBox="0 0 100 100" aria-hidden="true">
    {total === 0 ? <circle cx="50" cy="50" r="43" fill="none" strokeWidth="12" stroke="var(--border)" />
      : slices.map((item, index) => {
        const share = 100 * item.count / total
        const offset = slices.slice(0, index).reduce((sum, it) => sum + it.count, 0)
        const gap = slices.length > 1 ? Math.min(0.9, share / 3) : 0
        return <circle key={index} cx="50" cy="50" r="43" fill="none" strokeWidth="12" stroke={item.shade}
          pathLength="100" strokeDasharray={`${share - gap} 100`} strokeDashoffset={-100 * offset / total} />
      })}
  </svg>
}

export function Distribution({ groups, total, color, show }: {
  groups: readonly WorkGroup[]
  total: number
  color: (id: string) => string
  show: (projectId?: string, others?: boolean) => void
}) {
  const slices = groups.slice(0, 3).map((group, i) => {
    if (i === 2 && groups.length > 3) {
      return { id: undefined, name: '其他', count: total - groups[0].rows.length - groups[1].rows.length, shade: 'var(--muted-foreground)' }
    }
    return { id: group.projectId, name: group.name, count: group.rows.length, shade: color(group.projectId) }
  })
  return <section className="wo-card" aria-label="会话分布">
    <button type="button" className="wo-head wo-link" onClick={() => show()}>会话分布<ChevronRight size={15} /></button>
    <div className="wo-distribution">
      <button type="button" className="wo-ring" onClick={() => show()} aria-label="查看全部会话" aria-description={`共 ${total} 个会话`}>
        <OverviewRing slices={slices} />
        <strong>{total}</strong><span>会话</span>
      </button>
      {total > 0 && <ul className="wo-legend">
        {slices.map(item => <li key={item.id ?? 'other'}>
          <button type="button" className="wo-link" onClick={() => show(item.id, item.id === undefined)} title={item.name}>
            <i className="wo-dot" style={{ background: item.shade }} /><span className="wo-text">{item.name}</span>
          </button>
        </li>)}
      </ul>}
    </div>
  </section>
}

type Mode = 'line' | 'bars'
const modes = [
  { value: 'line', ariaLabel: '累计折线图', label: <ChartLine size={14} /> },
  { value: 'bars', ariaLabel: '分时柱状图', label: <ChartColumn size={14} /> },
] as const
const hourText = (hour: number) => String(hour).padStart(2, '0')
const minuteOfDay = (time: Date) => time.getHours() * 60 + time.getMinutes() + time.getSeconds() / 60

export function CompletionChart({ data, now, color, show, error }: {
  data?: WorkOverviewData
  now: Date
  color: (id: string) => string
  show: (hour?: number) => void
  error: string
}) {
  const [mode, setMode] = useState<Mode>('line')
  const items = (data?.completed ?? []).map(item => ({ ...item, date: new Date(item.completedAt) }))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
  const truncated = data && data.total > items.length
  const recent = items.filter(item => item.date.getTime() >= now.getTime() - 3 * 3600000).length
  const start = now.getHours() < 8 || items.some(item => item.date.getHours() < 8) ? 0 : 8
  const periods = Array.from({ length: (24 - start) / 2 }, (_, i) => {
    const hour = start + i * 2
    const events = items.filter(item => Math.floor(item.date.getHours() / 2) * 2 === hour)
    return { hour, events, label: `${hourText(hour)}:00–${hourText(hour + 2)}:00，完成 ${events.length} 项` }
  })
  const peak = Math.max(1, ...periods.map(p => p.events.length))
  const x = (date: Date) => (minuteOfDay(date) - start * 60) / ((24 - start) * 60) * 300
  const points = items.map((item, i) => `L${x(item.date)} ${80 - (i + 1) * 74 / items.length}`).join(' ')
  const line = `M0 80 ${points} H${x(now)}`

  return <section className="wo-card wo-chart" aria-label="今日完成">
    <div className="wo-head">
      <button type="button" className="wo-link" onClick={() => show()} disabled={!data}>今日完成<ChevronRight size={14} /></button>
      <SegmentedControl<Mode> value={mode} options={modes} onChange={setMode} ariaLabel="完成图表" size="sm" />
    </div>
    {data ? <>
      <div className="wo-meta"><span><strong>{data.total}</strong> 项</span>
        <span>{truncated ? `图示最近 ${items.length} 项` : `近 3 小时 ${recent} 项`}</span>
      </div>
      {truncated && !items.length ? <p className="wo-empty">没有可显示的明细</p> : <>
        <div className={items.length ? 'wo-plot' : 'wo-plot wo-plot-empty'}>
          {mode === 'line' && <svg viewBox="0 0 300 80" preserveAspectRatio="none" aria-hidden="true">
            <path d={line + ' V80 H0 Z'} fill="currentColor" opacity=".07" />
            <path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>}
          {mode === 'line' && <i className="wo-point" style={{ left: `${x(now) / 3}%` }} />}
          {periods.map(({hour, events, label}) => <button key={hour} type="button" className="wo-period"
            title={label} aria-label={label} onClick={() => show(hour)}>
            {mode === 'bars' && events.map((event, i) => <i key={i} style={{background: color(event.projectId), height: `${100 / peak}%`}} />)}
          </button>)}
        </div>
        <div className="wo-axis" aria-hidden="true">{[0,1,2,3,4].map(i => <span key={i}>{hourText(start + (24 - start) * i / 4)}</span>)}</div>
      </>}
    </> : <p className="wo-empty">{error ? '未能加载完成记录' : '正在加载…'}</p>}
  </section>
}
