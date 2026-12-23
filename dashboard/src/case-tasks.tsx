import { useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowUpRight, Pause, Play, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { boardCaseStatusLabels, isFinished } from './case-board-contract'
import type { BoardCase, BoardDetail } from './case-board-contract'
import type { Session } from './types'
import { ActionMenu, Button, Modal, Notice, time } from './ui'
import type { ActionMenuItem } from './ui'
import { reviewLabels, priorityLabels as priorities } from './work-case-detail'
import type { CaseEdit } from './work-case-detail'
import { taskStates, WorkCaseMap } from './work-case-map'
import { CaseSummary } from './case-summary'
import { CaseDelivery, CaseTimeline } from './case-delivery'
import './case-tasks.css'

type Task = BoardDetail['tasks'][number]
type Props = {
  detail: BoardDetail
  sessions: Map<string, Session>
  canEdit: boolean
  edit: (value: CaseEdit) => void
  openSession: (id: string) => void
  refresh: () => void
  toggle: (item: BoardCase) => void
  showTitle: boolean
  ownerName?: string
  queueReason?: string
  decisions: ReactNode
}
type DetailProps = Pick<Props, 'detail' | 'sessions' | 'canEdit' | 'edit' | 'openSession'>
const reviewStates = { pending: '待复查', approved: '通过', changes_requested: '需修改', superseded: '已更新' }
const sessionLabels: Record<string, string> = { idle: '空闲', running: '工作中', closed: '已关闭', error: '失败', opening: '启动中', closing: '关闭中', waiting_permission: '等待授权', interrupted: '已中断', disconnected: '已断开' }

function CaseInfo({ detail, sessions, canEdit, edit, openSession }: DetailProps) {
  const { case: item, tasks, reviews } = detail
  const pending = new Set(reviews.filter(review => review.status === 'pending').map(review => review.assignedSessionId))
  const people = new Set(item.ownerSessionId ? [item.ownerSessionId] : [])
  for (const id of [...detail.sessions, ...pending]) people.add(id)
  for (const task of tasks) if (task.assigneeSessionId) people.add(task.assigneeSessionId)
  return <>
    <section><h3>目标</h3><p>{item.objective}</p></section>
    <section>
      <div className="cb-line"><h3>参与会话</h3>
        {canEdit && <>
          <Button size="sm" variant="quiet" onClick={() => edit({ kind: 'assign_owner', item })}>指定负责人</Button>
          <Button size="sm" onClick={() => edit({ kind: 'add_session', item })}>加入会话</Button>
        </>}
      </div>
      {!people.size && <p>还没有会话参与。</p>}
      {[...people].map(id => {
        const session = sessions.get(id)
        return <button type="button" className="cb-person" key={id} disabled={!session} onClick={() => openSession(id)}>
          <span>{session?.title || '会话不可用'}{id === item.ownerSessionId && '（负责人）'}</span>
          <small>{session?.accountFailureHold && session.status === 'idle' ? '账号受限' : pending.has(id) ? '待复查' : session?.hibernated ? '休眠' : session && (sessionLabels[session.status] ?? '状态未知')}</small>
          {session && <ArrowUpRight size={14} />}
        </button>
      })}
    </section>
    <section>
      <h3>优先级与并发</h3>
      <p>优先级{priorities[item.priority]}，{item.maxSessions ? `最多同时运行 ${item.maxSessions} 个会话` : '不限并发'}。</p>
      <p>{item.running} 个会话运行中{item.queued ? `，${item.queued} 个排队中` : ''}</p>
    </section>
    <small>更新于 {time(item.updatedAt)}</small>
  </>
}

function TaskInfo({ task, detail, sessions, canEdit, edit, openSession, openTask, submissionId }: DetailProps & {
  task: Task
  openTask: (id: string, submissionId?: string) => void
  submissionId?: string
}) {
  const { case: item, tasks, submissions, reviews } = detail
  const sessionName = (id: string) => sessions.get(id)?.title || '会话不可用'
  const titles = new Map(tasks.map(entry => [entry.id, entry.title]))
  const taskName = (id: string) => titles.get(id) ?? '任务不可用'
  const owner = task.assigneeSessionId && sessions.get(task.assigneeSessionId)
  const origin = reviews.find(review => review.id === task.originReviewId)
  const repairs = origin ? submissions.filter(sub => sub.taskId === origin.taskId && sub.resolves.includes(task.id)) : []
  const history = submissions.filter(sub => sub.taskId === task.id).sort((a, b) =>
    Number(b.id === submissionId) - Number(a.id === submissionId) || b.revision - a.revision)
  const bySubmission = new Map<string, typeof reviews>()
  for (const review of reviews) {
    if (review.taskId !== task.id) continue
    const list = bySubmission.get(review.submissionId) ?? []
    list.push(review)
    bySubmission.set(review.submissionId, list)
  }
  const canWork = canEdit && item.status !== 'paused'
  return <>
    <section>
      <h3>{task.title}</h3>
      <div className="cb-line"><span>{taskStates[task.state]}</span>
        {owner ? <Button size="sm" variant="quiet" className="cb-link" onClick={() => openSession(owner.id)}>
          {owner.title}<ArrowUpRight size={14} /></Button> : <small>{task.assigneeSessionId ? '会话不可用' : '待指派'}</small>}
      </div>
    </section>
    {task.acceptance && <section><h3>验收要求</h3><p>{task.acceptance}</p></section>}
    {task.dependsOn.length > 0 && <section><h3>前置任务</h3><p>{task.dependsOn.map(taskName).join('、')}</p></section>}
    {task.originReviewId && <section className="cs-sources">
      <h3>修复来源</h3>
      {origin && titles.has(origin.taskId) ? <>
        <button type="button" onClick={() => openTask(origin.taskId, origin.submissionId)}>
          来自「{taskName(origin.taskId)}」的{reviewLabels[origin.key] ?? '复查'} <ArrowUpRight size={14} />
        </button>
        {origin.summary && <p>{origin.summary}</p>}
        {repairs.map(sub => <button type="button" key={sub.id} onClick={() => openTask(sub.taskId, sub.id)}>
          查看处理此问题的第 {sub.revision} 轮提交 <ArrowUpRight size={14} />
        </button>)}
      </> : <p>原复查记录不可用</p>}
    </section>}
    {task.reviewers.length > 0 && <section><h3>复查安排</h3>
      {task.reviewers.map(person => <p key={person.key}>{reviewLabels[person.key] ?? '复查'} · {sessionName(person.sessionId)}</p>)}
    </section>}
    {submissionId && !history.some(sub => sub.id === submissionId) && <Notice>所选提交记录不可用。</Notice>}
    {history.map(sub => <section key={sub.id} className={submissionId === sub.id ? 'cs-selection' : undefined}>
      <h3>{task.currentSubmissionId === sub.id ? '当前提交' : '历史提交'} · 第 {sub.revision} 轮</h3>
      <small>{sessionName(sub.submittedBy)}{sub.createdAt && ` · ${time(sub.createdAt)}`}</small>
      <p>{sub.summary}</p>
      <p><code>{sub.artifactRef}</code></p>
      {sub.resolves.length > 0 && <div className="cs-sources"><p>已处理</p>
        {sub.resolves.map(id => <button type="button" key={id} disabled={!titles.has(id)} onClick={() => openTask(id)}>
          {taskName(id)} <ArrowUpRight size={14} /></button>)}
      </div>}
      {bySubmission.get(sub.id)?.map(review => <div className="cb-review" key={review.id}>
        <p><b>{reviewLabels[review.key] ?? '复查'} · {reviewStates[review.status]}</b> · {sessionName(review.assignedSessionId)}
          {review.originalSessionId !== review.assignedSessionId && '（原复查人 ' + sessionName(review.originalSessionId) + '）'}</p>
        {review.summary && <p>{review.summary}</p>}
        {review.updatedAt && <small>{time(review.updatedAt)} 更新</small>}
        {canWork && review.status === 'pending' && <Button size="sm" onClick={() => edit({ kind: 'reassign', item, review })}>改派复查</Button>}
      </div>)}
    </section>)}
    {canWork && !['done', 'canceled'].includes(task.state) && <div className="cb-line">
      <Button size="sm" variant="quiet" onClick={() => edit({ kind: 'cancelTask', item, task })}>取消任务</Button>
      <Button size="sm" onClick={() => edit({ kind: 'assign', item, task })}>指派任务</Button>
    </div>}
  </>
}

export function CaseTasks({ detail, sessions, canEdit, edit, openSession, refresh, toggle, showTitle, ownerName, queueReason, decisions }: Props) {
  const { case: item, tasks } = detail
  const [panel, setPanel] = useState<{ kind: 'info' } | { kind: 'task'; id: string; submissionId?: string }>()
  const task = panel?.kind === 'task' ? tasks.find(t => t.id === panel.id) : undefined
  const canWork = canEdit && item.status !== 'paused'
  const finished = isFinished(item)
  const initialView = finished ? 'timeline' : 'board'
  // A repair can remain done even after its parent is canceled. It cannot be the sole result.
  const completion = tasks.some(task => task.state !== 'done' && task.state !== 'canceled') ? 'pending'
    : tasks.some(task => task.state === 'done' && !task.originReviewId) ? 'ready' : 'missing'
  const openTask = (id: string, submissionId?: string) => setPanel({ kind: 'task', id, submissionId })
  const openInfo = () => setPanel({ kind: 'info' })
  const create = () => edit({ kind: 'task', item, tasks })
  const actions: ActionMenuItem[] = [
    { id: 'refresh', label: '刷新详情', icon: <RefreshCw size={14} />, onSelect: refresh },
  ]
  if (canEdit) actions.push(
    { id: 'configure', label: '优先级与并发', icon: <SlidersHorizontal size={14} />, onSelect: () => edit({ kind: 'configure', item }) },
    { id: 'create', label: '新建子 Case', icon: <Plus size={14} />, onSelect: () => edit({ kind: 'create', parentId: item.id }) },
    ...(!showTitle ? [{ id: 'toggle', label: item.status === 'paused' ? '恢复' : '暂停', dividerBefore: true, onSelect: () => toggle(item) }] : []),
    { id: 'finalize', label: '完成 Case', dividerBefore: showTitle, disabled: !canWork || completion !== 'ready', onSelect: () => edit({ kind: 'finalize', item }) },
    { id: 'cancel', label: '取消 Case', danger: true, onSelect: () => edit({ kind: 'cancel', item }) },
  )
  const props: DetailProps = { detail, sessions, canEdit, edit: next => { setPanel(undefined); edit(next) },
    openSession: id => { setPanel(undefined); openSession(id) } }
  return <div className="cb-detail">
    <header className="cs-header">
      <div className="cb-headline">
        {showTitle && <h1>{item.title}</h1>}
        <span className={'cb-status cb-status-' + item.status}>{boardCaseStatusLabels[item.status]}</span>
        <div className="cs-actions">
          <Button variant="quiet" size="sm" aria-label="Case 详情" onClick={openInfo}>详情</Button>
          {showTitle && canEdit && <Button size="sm" onClick={() => toggle(item)}>
            {item.status === 'paused' ? <><Play size={14} />恢复 Case</> : <><Pause size={14} />暂停 Case</>}
          </Button>}
          {showTitle && canWork && <Button variant="primary" size="sm" onClick={create}><Plus size={14} />新建任务</Button>}
          <ActionMenu label="更多操作" items={actions} />
        </div>
      </div>
      <CaseSummary detail={detail} completion={completion} sessions={sessions} ownerName={ownerName} openSession={openSession} openTask={openTask}
        queueReason={queueReason} compact={!showTitle && !finished} />
    </header>
    {item.status === 'succeeded' && <CaseDelivery detail={detail} sessions={sessions} openTask={openTask} />}
    <WorkCaseMap key={initialView} initialView={initialView} detail={detail} sessions={sessions} onOpenSession={openSession}
      onOpenTask={openTask} decisions={decisions} onCreate={!showTitle && canWork ? create : undefined}
      timeline={<CaseTimeline detail={detail} sessions={sessions} ownerName={ownerName} openTask={openTask} openInfo={openInfo} />} />
    {panel && <Modal key={task?.id} className="cb-drawer" title={panel.kind === 'info' ? 'Case 详情' : '任务详情'} dismissOnBackdrop close={() => setPanel(undefined)}>
      <div className="dialog-body cb-inspect">
        {panel.kind === 'info' ? <CaseInfo {...props} /> : task ? <TaskInfo {...props} task={task}
          openTask={openTask} submissionId={panel.submissionId} /> : <Notice>该任务已不在看板上，请关闭后刷新。</Notice>}
      </div>
    </Modal>}
  </div>
}
