import { useState } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import type { BoardDetail } from './case-board-contract'
import { CasePerson } from './case-person'
import type { Session } from './types'
import { time } from './ui'

type Task = BoardDetail['tasks'][number]
type Props = {
  detail: BoardDetail
  completion: 'pending' | 'ready' | 'missing'
  sessions: ReadonlyMap<string, Session>
  ownerName?: string
  compact?: boolean
  queueReason?: string
  openSession: (id: string) => void
  openTask: (id: string) => void
}

const statuses: Record<string, string> = {
  running: '运行中', waiting_permission: '等待授权', idle: '空闲', opening: '启动中', closing: '关闭中',
  closed: '已关闭', error: '执行失败', disconnected: '已断开', interrupted: '已中断',
}

function workStatus(session: Session | undefined) {
  if (!session) return '会话不可用'
  if (session.accountFailureHold && session.status === 'idle') return '账号受限，等待恢复'
  if (session.hibernated) return '休眠中'
  return statuses[session.status] ?? '状态未知'
}

function CurrentWork({ detail, completion, sessions, openSession, openTask }: Props) {
  const [expanded, setExpanded] = useState(false)
  const tasks = new Map(detail.tasks.map(task => [task.id, task]))
  const assignments: { task: Task; session?: Session; reviewing: boolean; key: string }[] = []
  const pending = new Set<string>()
  for (const review of detail.reviews) {
    const task = tasks.get(review.taskId)
    if (!task || review.status !== 'pending' || task.currentSubmissionId !== review.submissionId) continue
    const key = JSON.stringify([task.id, review.assignedSessionId])
    if (pending.has(key)) continue
    pending.add(key)
    assignments.push({ task, session: sessions.get(review.assignedSessionId), reviewing: true, key: review.id })
  }
  for (const task of tasks.values()) {
    if (task.assigneeSessionId && (task.state === 'working' || task.state === 'changes_requested')) {
      assignments.push({ task, session: sessions.get(task.assigneeSessionId), reviewing: false, key: task.id })
    }
  }
  assignments.sort((a, b) => Number(b.session?.status === 'running') - Number(a.session?.status === 'running'))
  const stopped = assignments.find(({ session }) => session?.status === 'waiting_permission'
    || (session?.status === 'idle' && session.accountFailureHold) || (session && ['error', 'interrupted', 'disconnected', 'closed'].includes(session.status)))
  const changed = detail.tasks.find(task => task.state === 'changes_requested')
  const open = detail.tasks.filter(task => task.state === 'open')
  const ready = open.find(task => task.dependsOn.every(id => tasks.get(id)?.state === 'done'))
  const blocked = open.find(task => task.dependsOn.some(id => tasks.get(id)?.state !== 'done'))
  const next = stopped?.task ?? changed ?? ready ?? blocked ?? assignments.find(row => row.reviewing)?.task
  const paused = detail.case.status === 'paused'
  const heading = paused ? '已暂停' : stopped || changed ? '需要关注' : '下一步'
  const reason = stopped ? workStatus(stopped.session) : changed ? '需修改' : ready ? ready.assigneeSessionId ? '待执行' : '待领取'
    : blocked ? '' : '待复查'
  const waitingFor = next === blocked && blocked ? blocked.dependsOn.filter(id => tasks.get(id)?.state !== 'done') : []
  const hint = !detail.tasks.length ? '还没有任务，可先拆分目标。'
    : completion === 'ready' ? '任务已结束，等待确认结案。'
    : completion === 'missing' ? '至少完成一项主任务后才能结案。'
    : assignments.length ? '等待当前任务提交。' : '等待任务更新。'
  const visible = expanded ? assignments : assignments.slice(0, 3)
  return <div className="cs-current">
    <section>
      <h3>当前分工</h3>
      {!visible.length && <p>暂无执行或复查中的任务</p>}
      {visible.map(({ task, session, reviewing, key }) => <div className="cs-assignment" key={key}>
        {session ? <button type="button" aria-label={`前往会话 ${session.title}`} onClick={() => openSession(session.id)}>
          <CasePerson name={session.title} />
        </button> : <span>会话不可用</span>}
        <button type="button" className="cs-work" title={task.title} onClick={() => openTask(task.id)}>{reviewing && '复查 · '}{task.title}</button>
        <small className={session?.status === 'running' ? 'cs-live' : ''}>{session && workStatus(session)}</small>
      </div>)}
      {assignments.length > 3 && <button type="button" className="cs-expand" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : `查看全部 ${assignments.length} 项分工`}</button>}
    </section>
    <section>
      <h3>{heading}</h3>
      {paused ? <p>恢复后可继续推进任务。</p> : next ? <button type="button" className="cs-next" onClick={() => openTask(next.id)}>
        <span>{reason && reason + ' · '}{next.title}</span><ChevronRight size={14} />
      </button> : <p>{hint}</p>}
      {!paused && waitingFor.length > 0 && <p>{waitingFor.length === 1 && tasks.has(waitingFor[0])
        ? `等待「${tasks.get(waitingFor[0])?.title}」完成` : `还需完成 ${waitingFor.length} 项前置任务`}</p>}
      {!paused && (stopped || changed) && ready && <p>下一步 · {ready.title}</p>}
    </section>
  </div>
}

export function CaseSummary(props: Props) {
  const { detail, ownerName, sessions, queueReason, openSession, compact } = props
  const { case: item, tasks } = detail
  const main = tasks.filter(task => !task.originReviewId && task.state !== 'canceled')
  const total = item.mainTaskCount ?? main.length
  const done = item.mainDoneCount ?? main.filter(task => task.state === 'done').length
  const repairs = item.fixedCount ?? tasks.filter(task => task.originReviewId && task.state === 'done').length
  const owner = item.ownerSessionId && sessions.get(item.ownerSessionId)
  const completed = item.status === 'succeeded'
  return <section className={compact ? 'cs-summary cs-compact' : 'cs-summary'} aria-label="Case 概况">
    <div className="cs-goal">
      {!compact && <h2>{item.objective}</h2>}
      <div className="cs-meta">
        {total > 0 && <span>主任务 <b>{done} / {total}</b>
          <progress className={completed ? 'cs-done' : ''} value={done} max={total} aria-label="主任务进度" />
        </span>}
        {repairs > 0 && <span>已修复问题 <b>{repairs}</b></span>}
        <span className={item.running ? 'cs-live' : ''}>{item.running} 个会话运行中</span>
        {item.queued > 0 && <span>{queueReason && queueReason + '，'}{item.queued} 个排队中</span>}
        {owner ? <button type="button" aria-label={`打开负责人会话 ${owner.title}`} onClick={() => openSession(owner.id)}>
          负责人 <CasePerson name={ownerName || owner.title} /><ArrowUpRight size={14} /></button>
          : <span>负责人 {ownerName || (item.ownerSessionId || item.ownerResidentId ? '不可用' : '待指定')}</span>}
        <time dateTime={item.updatedAt}>{time(item.updatedAt)} 更新</time>
      </div>
    </div>
    {!compact && !completed && item.status !== 'canceled' && <CurrentWork {...props} />}
  </section>
}
