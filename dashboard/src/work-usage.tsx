import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ChartColumn, ChevronLeft, ChevronRight,
  FolderKanban, Info, ListChecks, RefreshCw, X,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { SelectControl } from './select-control'
import type { Project, Session } from './types'
import { Button, Modal, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import { BreakdownCard, DeliveryCard, TrendCard } from './work-usage-charts'
import { GroupRows, RowMetricsDetail, TaskRows } from './work-usage-details'
import { duration, number, utc, views } from './work-usage-format'
import type { UsageQuery, UsageReport, UsageRow, UsageView } from './work-usage-contract'
import type { Resource } from './workspace-state'
import './work-overview.css'
import './work-usage.css'

type Props = {
  api: Pick<PlatformApi, 'getWorkUsage'>
  active: boolean
  projects: readonly Project[]
  sessions: readonly Session[]
  dragHandle?: ReactNode
  actions?: ReactNode
  open: (resource: Resource) => void
}
type CaseFilter = Pick<UsageRow, 'id' | 'label'>
type SortBy = 'tokens' | 'duration'

const ranges = [
  { value: '1', label: '近 24 小时' }, { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' }, { value: '90', label: '近 90 天' },
] as const
type Range = typeof ranges[number]['value']

function rangeEndingNow(days: Range) {
  const now = Date.now()
  return { days, since: new Date(now - Number(days) * 86400000).toISOString(), until: new Date(now).toISOString() }
}

function headlineText(summary?: UsageReport) {
  if (!summary) return '运行概况'
  const { summary: m } = summary
  if (m.usageCount > 0) return `已上报 ${number(m.totalTokens)} Token`
  if (m.sessionCount > 0) return `运行 ${duration(m.runMs)} · 用量未上报`
  if (summary.completedCount > 0) return `完成 ${number(summary.completedCount)} 项主任务`
  return '此范围暂无运行记录'
}

function useUsageReport(api: Props['api'], active: boolean, query: UsageQuery) {
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<{ query: UsageQuery; reload: number; report?: UsageReport; error?: string }>()
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    api.getWorkUsage(query, signal).then(report => {
      if (!signal.aborted) setResult({ query, reload, report })
    }, error => {
      if (!signal.aborted) setResult({ query, reload, error: errorMessage(error) })
    })
    return () => controller.abort()
  }, [api, active, query, reload])
  const current = active && result?.query === query && result.reload === reload ? result : undefined
  return { report: current?.report, error: current?.error, retry: () => setReload(count => count + 1) }
}

function EmptyProjectsState() {
  return <div className="wo-empty-projects">
    <div className="wo-project-mark" aria-hidden="true">
      <ChartColumn strokeWidth={1.75} />
      <FolderKanban strokeWidth={1.75} />
      <ListChecks strokeWidth={1.75} />
    </div>
    <p>暂无可查看运行统计的项目。</p>
  </div>
}

export function WorkUsage({ actions, dragHandle, ...props }: Props) {
  return <section className="work-overview" aria-label="运行统计">
    <header className="wo-header">
      {dragHandle}<h2>运行统计</h2>
      <div>{actions}</div>
    </header>
    <UsageContent {...props} />
  </section>
}

function UsageContent({ api, active, projects, sessions, open }: Props) {
  const options = useMemo(
    () => projects.filter(project => !project.isPersonal && project.id !== 'personal')
      .map(project => ({ value: project.id, label: project.name })),
    [projects],
  )
  const [selected, setSelected] = useState(() => options[0]?.value)
  const projectId = selected ?? options[0]?.value ?? ''
  const available = options.some(option => option.value === projectId)
  const [range, setRange] = useState(() => rangeEndingNow('7'))
  const [view, setView] = useState<UsageView>('days')
  const [caseFilter, setCaseFilter] = useState<CaseFilter>()
  const [sort, setSort] = useState<SortBy>('tokens')
  const sortable = view !== 'days' && view !== 'tasks'
  const [offset, setOffset] = useState(0)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [showInfo, setShowInfo] = useState(false)
  const [dayModal, setDayModal] = useState<UsageRow>()

  // The daily series belongs to the filter scope. Switching detail tabs
  // reuses it, and the initial date table shares the same request.
  const daysQuery = useMemo<UsageQuery>(() => ({
    projectId, since: range.since, until: range.until, caseId: caseFilter?.id,
    view: 'days', limit: 100, offset: 0,
  }), [projectId, range, caseFilter])
  const detailQuery = useMemo<UsageQuery>(() => ({
    ...daysQuery, view, offset, limit: 50, sort: sortable ? sort : undefined,
  }), [daysQuery, view, offset, sort, sortable])
  const daily = useUsageReport(api, active && available, daysQuery)
  const detail = useUsageReport(api, active && available && view !== 'days', detailQuery)
  const { report, error, retry } = view === 'days' ? daily : detail
  const summary = daily.report ?? report
  const loading = !summary && !daily.error

  const resetInteraction = () => { setExpanded({}); setDayModal(undefined) }
  const refresh = (days: Range) => {
    setOffset(0)
    resetInteraction()
    setRange(rangeEndingNow(days))
  }
  const changeView = (next: UsageView) => {
    setOffset(0)
    setExpanded({})
    setView(next)
  }
  const changeSort = (next: SortBy) => {
    if (next === sort) return
    setOffset(0)
    setExpanded({})
    setSort(next)
  }
  const filterCase = (row: CaseFilter) => {
    setCaseFilter({ id: row.id, label: row.label })
    setOffset(0)
    resetInteraction()
    setView('sessions')
  }
  const clearCase = () => {
    setCaseFilter(undefined)
    setOffset(0)
    resetInteraction()
  }
  const toggleRow = (key: string) => setExpanded(prev => ({ ...prev, [key]: !prev[key] }))

  const hasRows = Boolean(
    report && (view === 'tasks' ? report.tasks.length : report.rows.length) > 0 &&
    (view !== 'days' || report.summary.sessionCount > 0 || report.completedCount > 0),
  )
  const page = report ? Math.floor(offset / report.limit) + 1 : 1
  const totalPages = report ? Math.max(1, Math.ceil(report.total / report.limit)) : 1

  return <div className="wo-scroll">
    <div className="wo-content wu-content">
      {!options.length ? <EmptyProjectsState /> : <>
        <div className="wu-hero">
          <div className="wu-hero-title">
            <h1>{available ? headlineText(summary) : '运行统计'}</h1>
            {caseFilter && <div className="wu-filter-chips">
              <Button variant="quiet" size="sm" onClick={clearCase}
                aria-label="清除 Case 筛选" title={caseFilter.label}>
                <span className="wo-text">Case · {caseFilter.label}</span>
                <X size={13} />
              </Button>
            </div>}
          </div>
          <div className="wu-controls">
            <SelectControl label="项目" options={options} value={available ? projectId : ''}
              searchable={options.length > 6}
              onChange={id => { setSelected(id); setCaseFilter(undefined); setOffset(0); resetInteraction() }} />
            <div className="wu-range-bar">
              <SegmentedControl<Range> value={range.days} options={ranges} onChange={refresh}
                ariaLabel="统计时间" size="sm" />
              <Button variant="quiet" size="sm" aria-label="刷新统计" title="刷新统计"
                onClick={() => refresh(range.days)}>
                <RefreshCw size={14} />
              </Button>
              <Button variant="quiet" size="sm" aria-label="统计口径与范围" title="统计口径与范围"
                onClick={() => setShowInfo(true)}>
                <Info size={14} />
              </Button>
            </div>
          </div>
        </div>

        {!available ? <Notice>所选项目已不可用，请重新选择。</Notice> : <>
          <section className="work-overview-grid wu-grid" aria-label="运行概况">
            <BreakdownCard report={summary} loading={loading} onOpenInfo={() => setShowInfo(true)} />
            <TrendCard summary={summary} rows={daily.report?.rows} loading={!daily.report && !daily.error}
              onInspectDay={setDayModal} error={view !== 'days' ? daily.error : undefined} retry={daily.retry} />
            <DeliveryCard report={summary} loading={loading} onViewTasks={() => changeView('tasks')} />
          </section>

          <div className="wo-head wo-project-heading wu-detail-heading">
            <div className="wu-detail-title">
              <h2>统计明细</h2>
              <SegmentedControl<UsageView> value={view} options={views} onChange={changeView}
                ariaLabel="统计分组" size="sm" />
            </div>
            <div className="wu-detail-actions">
              {sortable && <SegmentedControl<SortBy> value={sort} onChange={changeSort} size="sm" ariaLabel="排序"
                options={[{ value: 'tokens', label: '按 Token' }, { value: 'duration', label: '按时长' }]} />}
              {view === 'tasks' && <button type="button" className="wo-link wo-secondary wu-note-trigger"
                onClick={() => setShowInfo(true)}>
                <Info size={13} />周期口径
              </button>}
            </div>
          </div>

          <section className="wo-card wu-detail" aria-label="统计明细">
            {error ? <Notice tone="error">{error} <Button size="sm" onClick={retry}>重试</Button></Notice>
              : !report ? <p className="wo-empty" role="status">正在读取运行统计…</p>
              : !hasRows ? <div className="wo-empty wu-empty-detail">
                <span className="wu-empty-mark" aria-hidden="true"><ChartColumn size={24} strokeWidth={1.5} /></span>
                <p>{caseFilter
                  ? `该 Case 在此范围内没有${view === 'tasks' ? '任务' : '运行记录'}。`
                  : `此范围内没有${view === 'tasks' ? '任务' : '运行记录'}。`}</p>
                {caseFilter && <Button variant="quiet" size="sm" onClick={clearCase}>清除 Case 筛选</Button>}
              </div>
              : <>
                <div className="wu-table-wrap">
                  {view === 'tasks'
                    ? <TaskRows report={report} sessions={sessions} expanded={expanded} toggle={toggleRow} open={open} />
                    : <GroupRows report={report} expanded={expanded} toggle={toggleRow} filter={filterCase} open={open} />}
                </div>
                {(report.total > report.limit || offset > 0) && <footer className="wu-pagination">
                  <span className="wo-secondary">共 {number(report.total)} 条 · 第 {page} / {totalPages} 页</span>
                  <div className="wu-pages">
                    <Button variant="quiet" size="sm" aria-label="上一页" disabled={offset <= 0}
                      onClick={() => { setExpanded({}); setOffset(Math.max(0, offset - report.limit)) }}>
                      <ChevronLeft size={14} />上一页
                    </Button>
                    <Button variant="quiet" size="sm" aria-label="下一页"
                      disabled={offset + report.limit >= report.total}
                      onClick={() => { setExpanded({}); setOffset(offset + report.limit) }}>
                      下一页<ChevronRight size={14} />
                    </Button>
                  </div>
                </footer>}
              </>}
          </section>
        </>}
      </>}
    </div>

    {active && available && showInfo && <Modal title="统计口径与范围" className="wo-modal wu-modal"
      close={() => setShowInfo(false)} dismissOnBackdrop>
      <div className="wu-info-body">
        <dl className="wu-info-list">
          <div>
            <dt>统计时间 (UTC)</dt>
            <dd>{utc(range.since)} 至 {utc(range.until)} UTC</dd>
          </div>
          {caseFilter && <div>
            <dt>筛选 Case</dt>
            <dd>{caseFilter.label}</dd>
          </div>}
          <div>
            <dt>会话与用量口径</dt>
            <dd>会话用量只汇总本人在此项目中已上报的数据，普通输入不含缓存。任务按项目权限统计。</dd>
          </div>
          <div>
            <dt>未上报与 0 的区别</dt>
            <dd>“未上报”表示没有收到用量数据。只有收到真实的零值时才显示 0。</dd>
          </div>
          <div>
            <dt>任务周期口径</dt>
            <dd>任务周期和等待评审仅计算所选时段内的时间。任务周期包含等待时间，不能用作实际工时。</dd>
          </div>
        </dl>
      </div>
    </Modal>}

    {active && available && dayModal && <Modal title={`${dayModal.id} · 当日明细 (UTC)`} className="wo-modal wu-modal"
      close={() => setDayModal(undefined)} dismissOnBackdrop>
      <div className="wu-day-modal">
        <div className="wu-day-modal-head">
          <strong>{dayModal.usageCount ? `${number(dayModal.totalTokens)} Token` : 'Token 未上报'}</strong>
          <span className="wo-secondary">{number(dayModal.measuredSessions)} / {number(dayModal.sessionCount)} 个会话有记录</span>
        </div>
        <RowMetricsDetail row={dayModal} hasCompleted />
      </div>
    </Modal>}
  </div>
}
