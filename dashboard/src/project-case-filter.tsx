import { useRef, useState } from 'react'
import { Check, ChevronDown, Plus, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import type { BoardCase, BudgetInput } from './case-board-contract'
import { boardCaseStatusLabels } from './case-board-contract'
import { SearchInput } from './components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from './components/ui/popover'
import { Button } from './ui'

const statuses = ['all', 'active', 'paused', 'open', 'succeeded', 'canceled'] as const
type Status = typeof statuses[number]
export type CaseFilter = { status: Status; search: string }
export const allCases: CaseFilter = { status: 'all', search: '' }
export const scopeLabels = { project: '项目共享', user: '我的全局' }

export function statusLabel(status: Status) {
  if (status === 'all') return '全部'
  return status === 'succeeded' ? '已交付' : boardCaseStatusLabels[status]
}

export function filterCases(cases: readonly BoardCase[], filter: CaseFilter) {
  const query = filter.search.trim().toLowerCase()
  return cases.filter(item => (filter.status === 'all' || item.status === filter.status)
    && (!query || [item.title, item.objective, item.id].some(text => text.toLowerCase().includes(query))))
}

type Props = {
  cases?: readonly BoardCase[]
  filter: CaseFilter
  matches: number
  onFilter: (next: CaseFilter) => void
  onCreate?: () => void
  onRefresh: () => void
  onBudget: (scope: BudgetInput['scope']) => void
}

export function CaseFilterMetric({ cases, filter, matches, onFilter, onCreate, onRefresh, onBudget }: Props) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const total = cases?.length ?? 0
  const counts = new Map<Status, number>([['all', total]])
  for (const item of cases ?? []) counts.set(item.status, (counts.get(item.status) ?? 0) + 1)
  const active = counts.get('active') ?? 0
  const delivered = counts.get('succeeded') ?? 0
  const activeEnd = active / (total || 1) * 100
  const doneEnd = (active + delivered) / (total || 1) * 100
  const query = filter.search.trim()
  const filtered = filter.status !== 'all' || Boolean(query)
  const label = filtered ? [filter.status === 'all' ? '搜索' : statusLabel(filter.status), query].filter(Boolean).join(' · ') : '进行中的 Case'
  const hint = filtered ? label + '，匹配 ' + matches + ' 个 Case' : '进行中 ' + active + ' · 已交付 ' + delivered + ' · 全部 ' + total

  return <div className="cb-case-metric">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger ref={trigger} className={'cb-metric' + (filtered ? ' is-filtered' : '')}
        aria-label={'筛选 Case，' + hint} title={'搜索与筛选 Case · ' + hint}>
        <span className="cb-metric-label"><span>{label}</span><ChevronDown size={13} /></span>
        <span className="cb-metric-row">
          <strong>{!cases ? '—' : filtered ? <>{matches}<small>/ {total}</small></> : active}</strong>
          {!filtered && <span aria-hidden="true" className="cb-ring" style={{
            background: 'conic-gradient(var(--cb-blue) ' + activeEnd + '%, var(--success) 0 ' + doneEnd + '%, var(--border) 0)',
          }} />}
        </span>
      </PopoverTrigger>
      <PopoverContent className="cb-filter-panel" aria-label="搜索与筛选 Case" collisionPadding={10}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return
          event.preventDefault()
          setOpen(false)
        }}>
        <SearchInput ariaLabel="搜索 Case" placeholder="搜索 Case" value={filter.search}
          onChange={search => onFilter({ ...filter, search })} />
        <div role="group" aria-label="Case 状态" className="cb-filter-options">
          {statuses.filter(key => counts.has(key) || key === filter.status).map(key =>
            <Button key={key} variant="quiet" aria-pressed={key === filter.status}
              onClick={() => { onFilter({ ...filter, status: key }); setOpen(false) }}>
              <Check size={14} visibility={key === filter.status ? 'visible' : 'hidden'} />
              {statusLabel(key)} <span>{counts.get(key) ?? 0}</span>
            </Button>)}
        </div>
        <Button variant="quiet" onClick={() => { setOpen(false); onRefresh() }}><RefreshCw size={14} />刷新看板</Button>
        {(['project', 'user'] as const).map(key => <Button key={key} variant="quiet" disabled={!cases}
          onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); onBudget(key) }}>
          <SlidersHorizontal size={14} />{scopeLabels[key]} · 会话预算
        </Button>)}
      </PopoverContent>
    </Popover>
    {onCreate && <Button variant="quiet" className="cb-create" aria-label="新建 Case" title="新建 Case" onClick={onCreate}>
      <Plus size={16} />
    </Button>}
    {filtered && <Button variant="quiet" className="cb-reset" aria-label="清除筛选" title="清除筛选"
      onClick={() => { onFilter(allCases); trigger.current?.focus({ preventScroll: true }) }}>
      <X size={15} />
    </Button>}
  </div>
}
