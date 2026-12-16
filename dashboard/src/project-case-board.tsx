import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft, ListChecks, Plus, RefreshCw, SlidersHorizontal, UserRound } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Project, Session, Workspace } from './types'
import type { BoardCase, BoardDetail, BudgetInput, CaseBoardData } from './case-board-contract'
import { boardCaseStatusLabels as statusLabels } from './case-board-contract'
import { SearchInput } from './components/ui/input'
import { BudgetEditor } from './case-budget-editor'
import { CaseTasks } from './case-tasks'
import { WorkCaseDecisions } from './work-case-decisions'
import { canCreateProjectSession, canManageProject } from './composer-helpers'
import { subscribeKernelHints } from './kernel-hints'
import { ActionMenu, Button, Modal, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import { CaseEditor, priorityLabels } from './work-case-detail'
import type { CaseEdit } from './work-case-detail'
import './project-case-board.css'

type Props = {
  api: PlatformApi
  project: Project
  sessions: readonly Session[]
  workspaces: readonly Workspace[]
  onOpenSession: (id: string) => void
  initialCaseId?: string
  onOpenCase?: (item: BoardCase) => void
  standalone?: { caseId: string; actions?: ReactNode; dragHandle?: ReactNode; onProject: () => void }
}

const queueReasons: Record<string, string> = {
  SESSION_BUSY: '会话忙碌', CASE_PAUSED: 'Case 已暂停', CASE_INACTIVE: 'Case 未激活', CASE_LIMIT: 'Case 并发已满',
  USER_LIMIT: '用户并发已满', PROJECT_LIMIT: '项目并发已满', FOREGROUND_RESERVED: '剩余名额已预留给前台', ACCOUNT_LIMIT: '账号并发已满',
}
function finished(item: BoardCase) {
  return item.status === 'succeeded' || item.status === 'canceled'
}

type Scope = BudgetInput['scope']
const scopes = ['project', 'user'] as const
const scopeLabels = { project: '项目共享', user: '我的全局' }

export function ProjectCaseBoard({ api, project, sessions, workspaces, onOpenSession, initialCaseId, onOpenCase, standalone }: Props) {
  const [board, setBoard] = useState<CaseBoardData>()
  const [error, setError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [filter, setFilter] = useState<'all' | 'live' | 'finished'>('all')
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>()
  const [detailId, setDetailId] = useState(standalone?.caseId ?? initialCaseId)
  const [detail, setDetail] = useState<BoardDetail>()
  const [edit, setEdit] = useState<CaseEdit>()
  const [reload, setReload] = useState(0)
  const refresh = useCallback(() => setReload(previous => previous + 1), [])
  const canEdit = canCreateProjectSession(project.myRole)
  const canManage = (item: BoardCase) => canEdit && !finished(item)
    && (canManageProject(project.myRole) || item.creatorId === api.currentUser?.id)
  const projectSessions = sessions.filter(session => session.projectId === project.id)
  const projectWorkspaces = workspaces.filter(item => item.projectId === project.id && item.status === 'ready' && !item.needsRebuild)
  const byId = new Map(projectSessions.map(session => [session.id, session]))
  const lock = useRef(false)
  const standaloneId = standalone?.caseId

  useEffect(() => {
    if (standaloneId) return
    const controller = new AbortController()
    const { signal } = controller
    api.getCaseBoard(project.id, signal).then(data => {
      if (!signal.aborted) { setBoard(data); setError('') }
    }).catch(error => { if (!signal.aborted) setError(errorMessage(error)) })
    return () => controller.abort()
  }, [api, project.id, reload, standaloneId])

  useEffect(() => {
    if (!detailId || edit || saving) return
    const controller = new AbortController()
    const { signal } = controller
    api.getWorkCase(detailId, signal).then(data => {
      if (signal.aborted) return
      if (data.case.id !== detailId || data.case.projectId !== project.id) throw new Error('Case 与当前项目不匹配。')
      setDetail(data)
      setDetailError('')
    }).catch(error => {
      if (!signal.aborted) { setDetail(undefined); setDetailError(errorMessage(error)) }
    })
    return () => controller.abort()
  }, [api, project.id, detailId, reload, edit, saving])

  useEffect(() => {
    const update = () => { if (!document.hidden && !lock.current) refresh() }
    const unsubscribe = subscribeKernelHints(batch => {
      if (batch.reconnect || batch.hints.some(hint =>
        (hint.kind === 'work_case' && (!standaloneId || hint.id === standaloneId)) ||
        (hint.kind === 'work_project' && hint.id === project.id))) update()
    })
    const timer = window.setInterval(update, 20000)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', update)
    }
  }, [refresh, project.id, standaloneId])

  function close() {
    setActionError('')
    if (edit) setEdit(undefined)
    else { setDetailError(''); setDetailId(undefined); setDetail(undefined); setScope(undefined) }
  }
  async function save(request: () => Promise<BoardDetail | CaseBoardData['budget']>) {
    if (lock.current) return
    lock.current = true
    setSaving(true)
    setActionError('')
    try {
      const result = await request()
      if ('case' in result) {
        if (result.case.projectId !== project.id) throw new Error('Case 与当前项目不匹配。')
        if (edit?.kind === 'create' && onOpenCase) {
          onOpenCase(result.case)
        } else if (!standalone || result.case.id === standalone.caseId) {
          setDetailId(result.case.id)
          setDetail(result)
        }
        setBoard(previous => previous && ({ ...previous, cases: [result.case, ...previous.cases.filter(item => item.id !== result.case.id)] }))
        setEdit(undefined)
      } else {
        setBoard(previous => previous && ({ ...previous, budget: result }))
        setScope(undefined)
      }
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      lock.current = false
      setSaving(false)
      refresh()
    }
  }
  function toggle(item: BoardCase) {
    void save(() => api.manageWorkCase(item.id, { action: item.status === 'paused' ? 'resume' : 'pause', expectedVersion: item.version }))
  }
  const query = search.trim().toLowerCase()
  const visible = board?.cases.filter(item => (filter === 'all' || (filter === 'finished') === finished(item))
    && (!query || [item.title, item.objective, item.id].some(text => text.toLowerCase().includes(query))))
    .sort((a, b) => Number(finished(a)) - Number(finished(b)) || a.priority.localeCompare(b.priority))
  const modalOpen = scope || edit || detailId
  const message = actionError && <Notice tone="error">{actionError}</Notice>
  const caseTasks = detail && <CaseTasks key={detail.case.id} detail={detail} sessions={byId} canEdit={canManage(detail.case)}
    showTitle={Boolean(standalone)} refresh={refresh} toggle={toggle}
    openSession={id => { if (!standalone) close(); onOpenSession(id) }} edit={next => { setActionError(''); setEdit(next) }}
    queueReason={detail.case.queueReason && (queueReasons[detail.case.queueReason] ?? '暂时无法启动')}
    decisions={<WorkCaseDecisions api={api} projectId={project.id} caseId={detail.case.id} reload={reload} />} />
  if (standalone) {
    const item = detail?.case
    return <section className="cb-room" aria-label="Case 工作台">
      <header className="cb-room-header">
        {standalone.dragHandle}
        <Button size="sm" variant="quiet" onClick={standalone.onProject} aria-label={`返回 ${project.name} 的 Case 看板`}><ArrowLeft size={14} /><span>{project.name}</span></Button>
        <div className="cb-room-actions">{standalone.actions}</div>
      </header>
      <div className="cb-room-scroll">
        <div className="cb-room-content">
          {!edit && message}
          {detailError && <Notice tone="error">{detailError}</Notice>}
          {!detail || !item
            ? detailError ? <Button onClick={refresh}>重试</Button> : <p role="status">正在加载 Case…</p>
            : <fieldset disabled={saving}>{caseTasks}</fieldset>}
        </div>
      </div>
      {edit && <Modal className="cb-modal" close={close} preventClose={saving} title={editTitles[edit.kind]}>
        <fieldset disabled={saving}>{message}
          <CaseEditor key={edit.kind} edit={edit} api={api} projectId={project.id} sessions={projectSessions} workspaces={projectWorkspaces}
            save={save} close={close} />
        </fieldset>
      </Modal>}
    </section>
  }
  return <section className="cb" aria-label="Case 看板">
    <h3 className="cb-heading">Case 看板</h3>
    <div className="cb-tools">
      <SegmentedControl size="sm" ariaLabel="Case 状态" value={filter} onChange={setFilter} options={[
        { value: 'all', label: '全部' }, { value: 'live', label: '未结束' }, { value: 'finished', label: '已结束' },
      ]} />
      <SearchInput className="cb-search" ariaLabel="搜索 Case" placeholder="搜索 Case" value={search} onChange={setSearch} />
      <Button variant="quiet" size="sm" aria-label="刷新看板" onClick={refresh}><RefreshCw size={14} /></Button>
      {canEdit && <Button size="sm" variant="primary" onClick={() => { setActionError(''); setEdit({ kind: 'create' }) }}><Plus size={14} />新建 Case</Button>}
      <ActionMenu label="看板设置" items={scopes.map(key => ({
        id: key, label: scopeLabels[key] + ' · 会话预算', disabled: !board,
        icon: <SlidersHorizontal size={14} />, onSelect: () => { setActionError(''); setScope(key) },
      }))} />
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {!modalOpen && message}
    {!board && !error && <p role="status">正在加载 Case…</p>}
    {board && visible && (
      <div className="cb-list">
        {!visible.length && <p>{board.cases.length ? '没有匹配的 Case。' : canEdit ? '还没有 Case。新建一个 Case 来跟踪需求和任务。' : '还没有 Case。'}</p>}
        {visible.map(item => <article key={item.id} className="cb-card">
          <button type="button" className="cb-main" aria-haspopup={onOpenCase ? undefined : 'dialog'} onClick={() => {
            setActionError('')
            if (onOpenCase) onOpenCase(item)
            else setDetailId(item.id)
          }}>
            <span className="cb-card-title">
              <strong>{item.title}</strong>
              <span className={'cb-status cb-status-' + item.status}>{statusLabels[item.status]}</span>
            </span>
            <span className="cb-meta">
              <b className={'cb-priority cb-' + item.priority}>{priorityLabels[item.priority]}{(item.priority === 'P1' || item.priority === 'P3') && '优先级'}</b>
              <span><ListChecks size={14} />{item.taskCount ? `已完成 ${item.doneCount}/${item.taskCount}` : '未拆分任务'}</span>
              {(item.ownerSessionId || !finished(item)) && (
                <span><UserRound size={13} /><span>{item.ownerSessionId ? byId.get(item.ownerSessionId)?.title || '已指派' : '待领取'}</span></span>
              )}
            </span>
          </button>
        </article>)}
      </div>
    )}
    {modalOpen && <Modal wide={Boolean(detailId && !edit)} className="cb-modal" close={close} preventClose={saving}
      title={scope ? scopeLabels[scope] + ' · 会话预算' : edit ? editTitles[edit.kind] : detail?.case.title ?? 'Case 详情'}>
      <fieldset disabled={saving}>
        {message}
        {detailError && <Notice tone="error">{detailError}</Notice>}
        {scope && board ? <BudgetEditor scope={scope} budget={board.budget[scope]} editable={scope === 'user' || canManageProject(project.myRole)} save={input => void save(() => api.setSessionBudget(project.id, input))} />
        : edit ? <CaseEditor key={edit.kind} edit={edit} api={api} projectId={project.id} sessions={projectSessions} workspaces={projectWorkspaces}
          save={save} close={close} />
        : caseTasks ? caseTasks
        : <div className="dialog-body">{detailError ? <Button onClick={refresh}>重试</Button> : '正在加载详情…'}</div>}
      </fieldset>
    </Modal>}
  </section>
}

const editTitles = {
  create: '新建 Case', configure: '优先级与并发', assign_owner: '指定负责人', add_session: '加入会话',
  task: '新建任务', assign: '指派任务', reassign: '改派复查', cancelTask: '取消任务', cancel: '取消 Case', finalize: '结案',
}
