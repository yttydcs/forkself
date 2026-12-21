import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Project, ResidentAgent, Session, Workspace } from './types'
import type { BoardCase, BoardDetail, BudgetInput, CaseBoardData } from './case-board-contract'
import { ProjectCaseMetrics } from './project-case-metrics'
import { allCases, CaseFilterMetric, filterCases, scopeLabels } from './project-case-filter'
import { ProjectCaseRail, isFinished } from './project-case-rail'
import { ProjectCaseActivity } from './project-case-activity'
import { BudgetEditor } from './case-budget-editor'
import { CaseTasks } from './case-tasks'
import { WorkCaseDecisions } from './work-case-decisions'
import { canCreateProjectSession, canManageProject } from './composer-helpers'
import { subscribeKernelHints } from './kernel-hints'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import { CaseEditor } from './work-case-detail'
import type { CaseEdit } from './work-case-detail'
import './project-case-board.css'
import './project-case-home.css'

type Props = {
  api: PlatformApi
  project: Project
  sessions: readonly Session[]
  residents?: readonly ResidentAgent[]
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

type Scope = BudgetInput['scope']

export function ProjectCaseBoard({ api, project, sessions, residents = [], workspaces, onOpenSession, initialCaseId, onOpenCase, standalone }: Props) {
  const [board, setBoard] = useState<CaseBoardData>()
  const [filter, setFilter] = useState(allCases)
  const [error, setError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [saving, setSaving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [scope, setScope] = useState<Scope>()
  const [detailId, setDetailId] = useState(standalone?.caseId ?? initialCaseId)
  const [detail, setDetail] = useState<BoardDetail>()
  const [edit, setEdit] = useState<CaseEdit>()
  const [reload, setReload] = useState(0)
  const refresh = useCallback(() => setReload(previous => previous + 1), [])
  const canEdit = canCreateProjectSession(project.myRole)
  const canManage = (item: BoardCase) => canEdit && !isFinished(item)
    && (canManageProject(project.myRole) || item.creatorId === api.currentUser?.id)
  const residentNames = new Map(residents.filter(r => r.projectId === project.id).map(r => [r.id, r.name]))
  const projectSessions = sessions.filter(session => session.projectId === project.id)
  const projectWorkspaces = workspaces.filter(item => item.projectId === project.id && item.status === 'ready' && !item.needsRebuild)
  const byId = new Map(projectSessions.map(session => [session.id, session]))
  const lock = useRef(false)
  const standaloneId = standalone?.caseId

  useEffect(() => {
    if (standaloneId) return
    const controller = new AbortController()
    const { signal } = controller
    api.getCaseBoard(project.id, signal, { includeRecent: true }).then(data => {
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
  function openCase(item: BoardCase) {
    setActionError('')
    if (onOpenCase) onOpenCase(item)
    else setDetailId(item.id)
  }
  const modalOpen = scope || edit || detailId
  const message = actionError && <Notice tone="error">{actionError}</Notice>
  const caseTasks = detail && <CaseTasks key={detail.case.id} detail={detail} sessions={byId} canEdit={canManage(detail.case)}
    ownerName={detail.case.ownerResidentId ? residentNames.get(detail.case.ownerResidentId) : undefined}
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
          <CaseEditor key={edit.kind} edit={edit} api={api} projectId={project.id} sessions={projectSessions} residents={residents} workspaces={projectWorkspaces}
            save={save} close={close} />
        </fieldset>
      </Modal>}
    </section>
  }
  const visible = filterCases(board?.cases ?? [], filter)
    .sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)) || a.priority.localeCompare(b.priority))
  return <section className="cb" aria-label="Case 看板">
    <ProjectCaseMetrics api={api} project={project} cases={board?.cases} sessions={byId} residents={residentNames} onOpenSession={onOpenSession}>
      <CaseFilterMetric cases={board?.cases} filter={filter} matches={visible.length} onFilter={setFilter} onRefresh={refresh}
        onCreate={canEdit ? () => { setActionError(''); setEdit({ kind: 'create' }) } : undefined}
        onBudget={key => { setActionError(''); setScope(key) }} />
    </ProjectCaseMetrics>
    {error && <Notice tone="error">{error}</Notice>}
    {!modalOpen && message}
    <ProjectCaseRail board={board} visible={visible} filter={filter} sessions={byId} residents={residentNames} openCase={openCase} modal={!onOpenCase} />
    {!board && !error && <p role="status">正在加载 Case…</p>}
    {board && <ProjectCaseActivity cases={board.cases} recent={board.recent} sessions={byId} residents={residentNames} openCase={openCase} />}
    {modalOpen && <Modal wide={Boolean(detailId && !edit)} className="cb-modal" close={close} preventClose={saving}
      title={scope ? scopeLabels[scope] + ' · 会话预算' : edit ? editTitles[edit.kind] : detail?.case.title ?? 'Case 详情'}>
      <fieldset disabled={saving}>
        {message}
        {detailError && <Notice tone="error">{detailError}</Notice>}
        {scope && board ? <BudgetEditor scope={scope} budget={board.budget[scope]} editable={scope === 'user' || canManageProject(project.myRole)} save={input => void save(() => api.setSessionBudget(project.id, input))} />
        : edit ? <CaseEditor key={edit.kind} edit={edit} api={api} projectId={project.id} sessions={projectSessions} residents={residents} workspaces={projectWorkspaces}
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
