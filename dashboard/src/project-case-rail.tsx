import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, PanelsTopLeft } from 'lucide-react'
import type { BoardCase, CaseBoardData, ProjectActivity } from './case-board-contract'
import { statusLabel, type CaseFilter } from './project-case-filter'
import { Button } from './ui'
import { priorityLabels } from './work-case-detail'
import { CasePerson, sessionName } from './case-person'
import { describeActivity } from './project-case-activity'
import type { Session } from './types'

type Props = {
  board?: CaseBoardData
  sessions: ReadonlyMap<string, Session>
  residents: ReadonlyMap<string, string>
  openCase: (item: BoardCase) => void
  modal: boolean
  visible: BoardCase[]
  filter: CaseFilter
}

function useCardRail(count: number) {
  const rail = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ prev: false, next: false })
  useEffect(() => {
    const node = rail.current
    if (!node) return
    function update() {
      if (!node) return
      const prev = node.scrollLeft > 1
      const next = node.scrollLeft + node.clientWidth < node.scrollWidth - 1
      setEdges(last => last.prev === prev && last.next === next ? last : { prev, next })
    }
    function wheel(event: WheelEvent) {
      if (!node || event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const before = node.scrollLeft
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1
      node.scrollLeft += event.deltaY * unit
      if (node.scrollLeft !== before) event.preventDefault()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(node)
    node.addEventListener('scroll', update)
    node.addEventListener('wheel', wheel, { passive: false })
    update()
    return () => {
      observer?.disconnect()
      node.removeEventListener('scroll', update)
      node.removeEventListener('wheel', wheel)
    }
  }, [count])

  function move(direction: number) {
    const node = rail.current
    const first = node?.firstElementChild
    if (!node || !first) return
    const step = first.getBoundingClientRect().width + parseFloat(getComputedStyle(node).columnGap)
    const index = Math.round(node.scrollLeft / step) + direction
    node.scrollTo({ left: index * step, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  return { rail, edges, move }
}

function summary(item: BoardCase, event?: ProjectActivity) {
  if (item.status === 'canceled') return '查看取消前的工作'
  if (item.status === 'succeeded') return item.fixedCount ? '已修复 ' + item.fixedCount + ' 个问题，查看交付物' : '查看交付物与验收记录'
  if (item.status === 'paused') return '等待恢复'
  if (event && !event.kind.startsWith('case.')) return describeActivity(event)
  if (item.queued) return '有 ' + item.queued + ' 个会话等待运行'
  if (!item.taskCount) return '等待拆分任务'
  return item.status === 'open' ? '等待启动' : '查看任务进展'
}

export function ProjectCaseRail({ board, sessions, residents, openCase, modal, visible, filter }: Props) {
  const latest = new Map<string, ProjectActivity>()
  for (const event of board?.recent ?? []) if (!latest.has(event.caseId)) latest.set(event.caseId, event)
  const { rail, edges, move } = useCardRail(visible.length)
  useEffect(() => {
    if (rail.current) rail.current.scrollLeft = 0
  }, [rail, filter])
  return <div className="cb-rail">
    {edges.prev && <Button variant="quiet" className="cb-nav cb-prev" aria-label="上一个 Case" onClick={() => move(-1)}><ChevronLeft size={16} /></Button>}
    <div className="cb-list" ref={rail}>
      {board && !visible.length && <div className="cb-empty"><PanelsTopLeft size={18} />{board.cases.length ? '没有匹配的 Case' : '还没有 Case'}</div>}
      {visible.map(item => {
        const owner = item.ownerSessionId && sessions.get(item.ownerSessionId)
        const name = (item.ownerResidentId && residents.get(item.ownerResidentId)) || (owner && sessionName(owner, residents))
        const total = item.mainTaskCount ?? item.taskCount
        const done = item.mainDoneCount ?? item.doneCount
        const line = summary(item, latest.get(item.id))
        return <article key={item.id} className="cb-card">
          <button type="button" className={'cb-main cb-' + item.status} aria-haspopup={modal ? 'dialog' : undefined} onClick={() => openCase(item)}>
            <span className="cb-card-head">
              <span className={'cb-status cb-status-' + item.status}>{statusLabel(item.status)}</span>
              {name ? <CasePerson name={name} />
                : item.ownerResidentId || item.ownerSessionId ? '已指派' : !isFinished(item) && '待领取'}
            </span>
            <strong title={item.title}>{item.title}</strong>
            <span className="cb-meta">
              <span>{total ? (item.mainTaskCount == null ? '已完成 ' : '主任务 ') + done + '/' + total : item.taskCount ? '无主任务' : '未拆分任务'}</span>
              <span className={item.running ? 'is-running' : ''}>{item.running} 个会话运行中</span>
            </span>
            <span aria-hidden="true" className="cb-progress"><i style={{ width: (total ? done / total * 100 : 0) + '%' }} /></span>
            <span className="cb-card-footer">
              <b className={'cb-priority cb-' + item.priority}>{priorityLabels[item.priority]}{(item.priority === 'P1' || item.priority === 'P3') && '优先级'}</b>
              <span title={line}>{line}</span><ChevronRight size={13} />
            </span>
          </button>
        </article>
      })}
    </div>
    {edges.next && <Button variant="quiet" className="cb-nav cb-next" aria-label="下一个 Case" onClick={() => move(1)}><ChevronRight size={16} /></Button>}
  </div>
}

export function isFinished(item: BoardCase) {
  return item.status === 'succeeded' || item.status === 'canceled'
}
