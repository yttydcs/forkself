import { useId, useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { ArrowUpRight, Eye, GitFork, Plus, UserRound } from 'lucide-react'
import type { BoardDetail } from './case-board-contract'
import { CasePerson } from './case-person'
import type { Session } from './types'
import { Button, Notice, SegmentedControl } from './ui'
import './work-case-map.css'

type Task = BoardDetail['tasks'][number]
type SessionLinks = { sessions: ReadonlyMap<string, Session>; onOpenSession: (id: string) => void; onOpenTask: (id: string) => void }
type Props = SessionLinks & { detail: BoardDetail; decisions?: ReactNode; timeline?: ReactNode; onCreate?: () => void }

export const taskStates = { open: '待处理', working: '执行中', in_review: '复查中', changes_requested: '需修改', done: '已完成', canceled: '已取消' }
const columns = ['open', 'working', 'in_review', 'done'] as const

function TaskCard({ task, tasks, sessions, onOpenSession, onOpenTask, inGraph, reviewers }: SessionLinks & {
  task: Task
  tasks: ReadonlyMap<string, Task>
  inGraph?: boolean
  reviewers?: ReadonlySet<string>
}) {
  const session = task.assigneeSessionId ? sessions.get(task.assigneeSessionId) : undefined
  const dependencies = [...new Set(task.dependsOn)].filter(id => inGraph || tasks.get(id)?.state !== 'done')
    .map(id => tasks.get(id)?.title ?? '任务不可用')
  return <article className="wcm-card" aria-label={task.title} data-state={task.state}>
    {(inGraph || task.state === 'changes_requested') && <span className="wcm-state">{taskStates[task.state]}</span>}
    <button type="button" className="wcm-open" aria-haspopup="dialog" title={inGraph ? task.title : undefined} onClick={() => onOpenTask(task.id)}>
      <strong>{task.title}</strong>
    </button>
    {dependencies.length > 0 && (inGraph
      ? <span className="wcm-parents">前置任务为{dependencies.join('、')}</span>
      : <span className="wcm-deps" title={dependencies.join('、')}><GitFork size={14} />等待 {dependencies.length} 项前置任务</span>)}
    <div className="wcm-assignment">
      {reviewers?.size ? [...reviewers].map(id => {
        const reviewer = sessions.get(id)
        return reviewer
          ? <button key={id} type="button" className="wcm-session" aria-label={`打开复查会话 ${reviewer.title}`} onClick={() => onOpenSession(id)}>
            <CasePerson name={reviewer.title} /><ArrowUpRight size={14} />
          </button>
          : <span key={id} className="wcm-session"><Eye size={14} />复查会话不可用</span>
      }) : session ? (
        <button type="button" className="wcm-session" aria-label={`打开执行会话 ${session.title}`} onClick={() => onOpenSession(session.id)}>
          {inGraph ? <><UserRound size={14} /><span>{session.title}</span></> : <CasePerson name={session.title} />}
          <ArrowUpRight size={14} />
        </button>
      ) : <span className="wcm-session"><UserRound size={14} />{task.assigneeSessionId ? '会话不可用' : '待指派'}</span>}
      {session && task.state === 'working' && (session.hibernated || session.status === 'idle') &&
        <span className="wcm-state wcm-inactive">{session.accountFailureHold ? '账号受限' : session.hibernated ? '会话已休眠' : '会话空闲'}</span>}
      {!inGraph && task.state === 'working' && session?.status === 'running' && !session.hibernated &&
        <span className="cs-live">运行中</span>}
    </div>
  </article>
}

type TaskView = SessionLinks & { tasks: ReadonlyMap<string, Task> }

function TaskBoard({ tasks, reviews, ...links }: TaskView & Pick<BoardDetail, 'reviews'>) {
  const pending = new Map<string, Set<string>>()
  for (const review of reviews) {
    const task = tasks.get(review.taskId)
    if (task?.state !== 'in_review' || task.currentSubmissionId !== review.submissionId || review.status !== 'pending') continue
    const reviewers = pending.get(task.id) ?? new Set<string>()
    reviewers.add(review.assignedSessionId)
    pending.set(task.id, reviewers)
  }
  const items = [...tasks.values()]
  const canceled = items.filter(task => task.state === 'canceled')
  const card = (task: Task) => <TaskCard key={task.id} task={task} tasks={tasks} reviewers={pending.get(task.id)} {...links} />
  return <>
    <div className="wcm-board">
      {columns.map(state => {
        const group = items.filter(task => task.state === state || (state === 'open' && task.state === 'changes_requested'))
        if (!group.length) return null
        return <section key={state} aria-label={taskStates[state]} className="wcm-column" data-state={state}>
          <h4>{taskStates[state]}<span>{group.length}</span></h4>
          {group.map(card)}
        </section>
      })}
    </div>
    {canceled.length > 0 && <details className="wcm-canceled">
      <summary>已取消</summary>
      <div className="wcm-grid">{canceled.map(card)}</div>
    </details>}
  </>
}

const cardWidth = 244
const cardHeight = 124
const columnGap = 88
const rowGap = 12
type Node = { task: Task; x: number; y: number }

function layout(tasks: ReadonlyMap<string, Task>, reviews: BoardDetail['reviews']) {
  const children = new Map<string, Task[]>()
  const reviewed = new Map(reviews.map(review => [review.id, review.taskId]))
  const findings = new Map<string, Task>()
  const incoming = new Map<string, number>()
  const missing: string[] = []
  for (const task of tasks.values()) {
    let count = 0
    const parents = new Set(task.dependsOn)
    // A review explains where a finding came from. Its later resolution is not a reverse dependency.
    const source = task.originReviewId && reviewed.get(task.originReviewId)
    const origin = source && tasks.get(source)
    if (origin && origin.id !== task.id && !parents.has(origin.id)) {
      parents.add(origin.id)
      findings.set(task.id, origin)
    }
    for (const id of parents) {
      if (!tasks.has(id)) {
        missing.push(`「${task.title}」缺少前置任务`)
        continue
      }
      const list = children.get(id) ?? []
      list.push(task)
      children.set(id, list)
      count++
    }
    incoming.set(task.id, count)
  }
  const independent: Task[] = []
  const layers: Task[][] = []
  let ready: Task[] = []
  for (const task of tasks.values()) {
    if (!task.dependsOn.length && !findings.has(task.id) && !children.has(task.id)) independent.push(task)
    else if (!incoming.get(task.id)) ready.push(task)
  }
  while (ready.length) {
    layers.push(ready)
    const next: Task[] = []
    for (const task of ready) {
      for (const child of children.get(task.id) ?? []) {
        const remaining = incoming.get(child.id)! - 1
        incoming.set(child.id, remaining)
        if (!remaining) next.push(child)
      }
    }
    ready = next
  }
  // Nodes downstream of a cycle cannot be ordered either. Keep all of them visible.
  const unresolved = [...tasks.values()].filter(task => incoming.get(task.id))
  if (unresolved.length) layers.push(unresolved)
  const rows = layers.reduce((max, layer) => Math.max(max, layer.length), 0)
  const positions = new Map<string, Node>()
  layers.forEach((layer, col) => layer.forEach((task, row) => {
    const x = 16 + col * (cardWidth + columnGap)
    const y = 28 + (row + (rows - layer.length) / 2) * (cardHeight + rowGap)
    positions.set(task.id, { task, x, y })
  }))
  const edges = [...children].flatMap(([id, targets]) => targets.map(target => ({
    from: positions.get(id)!, to: positions.get(target.id)!,
    relation: findings.get(target.id)?.id === id ? 'review' : 'dependency',
  })))
  return {
    nodes: [...positions.values()], edges, independent, missing, findings,
    hasCycle: Boolean(unresolved.length),
    mixedCycle: unresolved.some(task => incoming.get(findings.get(task.id)?.id ?? '')),
    width: 32 + layers.length * (cardWidth + columnGap) - columnGap + (unresolved.length ? 42 : 0),
    height: 28 + rows * (cardHeight + rowGap),
  }
}

function edgePath(from: Node, to: Node) {
  const x = from.x + cardWidth
  const y = from.y + cardHeight / 2
  const end = to.x - 2
  const bottom = to.y + cardHeight / 2
  if (from.x === to.x) {
    const bend = from.y <= to.y ? 46 : 24
    return `M ${x} ${y - 14} C ${x + bend} ${y - 14}, ${x + bend} ${bottom + 14}, ${x + 2} ${bottom + 14}`
  }
  // Route shortcuts outside intermediate cards, even when all tasks share a row.
  if (to.x - x > columnGap) return `M ${x} ${y} h 17 V 12 H ${end - 17} V ${bottom} H ${end}`
  return `M ${x} ${y} C ${x + 30} ${y}, ${end - 30} ${bottom}, ${end} ${bottom}`
}

function TaskGraph({ tasks, reviews, ...links }: TaskView & Pick<BoardDetail, 'reviews'>) {
  const graph = useMemo(() => layout(tasks, reviews), [tasks, reviews])
  const marker = useId()
  const [active, setActive] = useState<string>()
  return <>
    {graph.missing.length > 0 && <Notice>{graph.missing.join('。')}</Notice>}
    {graph.hasCycle && <Notice>{graph.mixedCycle ? '部分任务关系相互指向，已并列显示。' : '存在循环依赖，受影响的任务列在最右侧。'}</Notice>}
    {graph.edges.length > 0 ? <div className="wcm-legend">
      {graph.edges.some(edge => edge.relation === 'dependency') && <span>前置依赖</span>}
      {graph.findings.size > 0 && <span className="wcm-review-key">复查发现</span>}
    </div> : !graph.missing.length && <p className="wcm-no-links">这些任务之间还没有登记前置依赖或复查关系。</p>}
    {graph.nodes.length > 0 && <div className="wcm-scroll" role="region" aria-label="任务依赖图" tabIndex={0}>
      <div className="wcm-canvas" style={{ '--map-width': `${graph.width}px`, '--map-height': `${graph.height}px`,
        '--node-width': `${cardWidth}px`, '--node-height': `${cardHeight}px` } as CSSProperties}>
        <svg width={graph.width} height={graph.height} aria-hidden="true">
          <defs>
            <marker id={marker} viewBox="0 0 8 8" markerWidth="8" markerHeight="8" refX="8" refY="4" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0 0 8 4 0 8Z" fill="currentColor" />
            </marker>
          </defs>
          {graph.edges.map(({ from, to, relation }) => <path data-relation={relation}
            key={JSON.stringify([from.task.id, to.task.id])}
            className={active && active !== from.task.id && active !== to.task.id ? 'is-dimmed' : undefined}
            d={edgePath(from, to)} markerEnd={`url(#${marker})`}
          />)}
        </svg>
        {graph.nodes.map(({ task, x, y }, index) => {
          const origin = graph.findings.get(task.id)
          const repeated = origin && index > 0 && graph.findings.get(graph.nodes[index - 1].task.id) === origin
          return <div className="wcm-node" key={task.id} style={{ left: x, top: y }}
            onMouseEnter={() => setActive(task.id)} onMouseLeave={() => setActive(undefined)}
            onFocus={() => setActive(task.id)} onBlur={() => setActive(undefined)}>
            {origin && <span className={repeated ? 'wcm-origin sr-only' : 'wcm-origin'}>来自「{origin.title}」的复查</span>}
            <TaskCard task={task} tasks={tasks} {...links} inGraph />
          </div>
        })}
      </div>
    </div>}
    {graph.independent.length > 0 && <section className="wcm-independent" aria-label="独立任务">
      <h4>独立任务</h4>
      <div className="wcm-grid">{graph.independent.map(task => <TaskCard key={task.id} task={task} tasks={tasks} {...links} inGraph />)}</div>
    </section>}
  </>
}

export function WorkCaseMap({ detail, decisions, timeline, onCreate, ...links }: Props) {
  const [view, setView] = useState<'board' | 'graph' | 'decisions' | 'timeline'>(timeline ? 'timeline' : 'board')
  const tasks = useMemo(() => new Map(detail.tasks.map(task => [task.id, task])), [detail.tasks])
  if (tasks.size !== detail.tasks.length) return <Notice tone="error">任务记录重复，请刷新后重试。</Notice>
  return <section className="work-case-map" aria-label="任务视图">
    <div className="wcm-tools">
      <SegmentedControl size="sm" ariaLabel="切换任务视图" value={view} onChange={setView} options={[
        ...(timeline ? [{ value: 'timeline' as const, label: '交付时间线' }] : []),
        { value: 'board', label: '看板' },
        { value: 'graph', label: '依赖图' },
        ...(decisions ? [{ value: 'decisions' as const, label: '决策记录' }] : []),
      ]} />
      {onCreate && view !== 'decisions' && <Button variant="primary" size="sm" onClick={onCreate}><Plus size={14} />新建任务</Button>}
    </div>
    {view === 'timeline' ? timeline : view === 'decisions' ? decisions : !tasks.size ? <div className="wcm-empty">尚未拆分任务。</div>
      : view === 'board' ? <TaskBoard tasks={tasks} reviews={detail.reviews} {...links} /> : <TaskGraph tasks={tasks} reviews={detail.reviews} {...links} />}
  </section>
}
