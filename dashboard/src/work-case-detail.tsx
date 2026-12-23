import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import { Checkbox, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea, UIButton } from '@/components/ui'
import type { PlatformApi } from './api'
import { SessionLimit } from './case-budget-editor'
import { priorities } from './case-board-contract'
import type { BoardCase, BoardDetail } from './case-board-contract'
import { terminalStatuses } from './session-state'
import type { ResidentAgent, Session, Workspace } from './types'
import { Notice, time } from './ui'

type Task = BoardDetail['tasks'][number]
type Review = BoardDetail['reviews'][number]
export type CaseEdit =
  | { kind: 'create'; parentId?: string }
  | { kind: 'configure' | 'assign_owner' | 'add_session' | 'cancel' | 'finalize'; item: BoardCase }
  | { kind: 'task'; item: BoardCase; tasks: Task[] }
  | { kind: 'assign' | 'cancelTask'; item: BoardCase; task: Task }
  | { kind: 'reassign'; item: BoardCase; review: Review }

const defaultCaseSessions = 5
export const reviewLabels: Record<string, string> = { code_review: '代码审查', functional_test: '功能测试' }
export const priorityLabels = { P0: '紧急', P1: '高', P2: '常规', P3: '低' }
const priorityOptions = priorities.map(value => ({ value, label: priorityLabels[value] }))
const emptyChoice = '__none__'

function EditorSelect({ name, label, options, empty, initial, autoFocus }: {
  name: string
  label: string
  options: { value: string; label: string }[]
  empty?: string
  initial?: string
  autoFocus?: boolean
}) {
  const id = useId()
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  return <div className="cb-field">
    <label htmlFor={id}>{label}</label>
    <Select name={name} defaultValue={initial ?? (empty ? emptyChoice : '')}>
      <SelectTrigger ref={setTrigger} id={id} className="w-full" data-modal-autofocus={autoFocus || undefined}
        aria-required={!empty} disabled={!options.length}>
        <SelectValue placeholder={options.length ? '选择会话' : '暂无可选会话'} />
      </SelectTrigger>
      <SelectContent className="cb-editor-options" container={trigger?.closest('dialog')}>
        {empty && <SelectItem value={emptyChoice}>{empty}</SelectItem>}
        {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>
}

export function CaseEditor({ api, projectId, sessions, residents = [], workspaces, edit, save, close }: {
  api: PlatformApi
  projectId: string
  residents?: readonly ResidentAgent[]
  sessions: Session[]
  workspaces: Workspace[]
  edit: CaseEdit
  save: (request: () => Promise<BoardDetail>) => void
  close: () => void
}) {
  const [error, setError] = useState('')
  const config = edit.kind === 'configure' ? edit.item : undefined
  const [unlimited, setUnlimited] = useState(config?.maxSessions === 0)
  const [max, setMax] = useState(String(config?.maxSessions || defaultCaseSessions))
  const restricted = new Set(residents.filter(r => r.automationScopes && !r.automationScopes.includes('sessions'))
    .map(r => r.activeSessionId))
  const available = sessions.filter(item => !restricted.has(item.id) && !item.archivedAt && !item.shared && !terminalStatuses.has(item.status) && item.status !== 'closing')
  const availableIds = new Set(available.map(s => s.id))
  const owners = residents.filter(r => r.scope === 'project' && r.projectId === projectId && r.enabled &&
    r.activeSessionId && availableIds.has(r.activeSessionId))
    .map(r => ({ value: 'role:' + r.id, label: '分身 · ' + r.name }))
  const titleCounts = new Map<string, number>()
  for (const item of available) titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1)
  const duplicates = new Map<string, number>()
  const sessionOptions = available.map(item => {
    const name = titleCounts.get(item.title) === 1 ? item.title : `${item.title} · ${time(item.createdAt)}`
    const count = (duplicates.get(name) ?? 0) + 1
    duplicates.set(name, count)
    return { value: item.id, label: count === 1 ? name : `${name}（${count}）` }
  })
  const sessionField = (name: string, label: string, empty?: string) =>
    <EditorSelect name={name} label={label} empty={empty} options={
      name === 'sessionId' && (edit.kind === 'create' || edit.kind === 'assign_owner') ? [...owners, ...sessionOptions] : sessionOptions
    } autoFocus={!empty} />
  const needsSession = ['assign_owner', 'add_session', 'assign', 'reassign'].includes(edit.kind)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const form = new FormData(event.currentTarget)
    const field = (key: string) => String(form.get(key) ?? '').trim()
    const selection = (key: string) => form.get(key) === emptyChoice ? '' : field(key)
    const sessionId = selection('sessionId')
    const ownerResidentId = sessionId.startsWith('role:') ? sessionId.slice(5) : undefined
    const reason = field('reason')
    const title = field('title')
    const objective = field('objective')
    const priority = priorities.find(value => value === field('priority'))
    if (form.has('title') && !title) return setError('请填写标题。')
    if (needsSession && !sessionId) return setError('请选择一个项目会话。')
    if (form.has('reason') && !reason) return setError('请填写原因。')
    if (edit.kind === 'create' || edit.kind === 'configure') {
      if (!priority) return setError('请选择优先级。')
      const maxSessions = unlimited ? 0 : Number(max)
      if (edit.kind === 'configure') return save(() => api.manageWorkCase(edit.item.id, {
        action: 'configure', expectedVersion: edit.item.version, priority, maxSessions,
      }))
      if (!objective) return setError('请填写目标。')
      return save(() => api.createWorkCase({ projectId, title, objective, priority, maxSessions,
        parentCaseId: 'parentId' in edit ? edit.parentId : undefined, ...(ownerResidentId ? { ownerResidentId } : { ownerSessionId: sessionId || undefined }), workspaceId: selection('workspaceId') || undefined }))
    }
    const { item } = edit
    const action = edit.kind
    switch (edit.kind) {
      case 'task': {
        const dependsOn = form.getAll('dependsOn').map(String)
        if (sessionId && edit.tasks.some(task => dependsOn.includes(task.id) && task.state !== 'done')) return setError('依赖尚未完成，请先将执行人设为待领取。')
        const reviewers = Object.keys(reviewLabels).filter(selection).map(key => ({ key, sessionId: selection(key) }))
        if (reviewers.some(person => person.sessionId === sessionId)) return setError('复查人须独立于执行人。')
        return save(() => api.createWorkTask(item.id, { title, acceptance: field('acceptance') || undefined,
          assigneeSessionId: sessionId || undefined, reviewers, dependsOn }))
      }
      case 'assign':
        return save(() => api.manageWorkTask(item.id, edit.task.id, { action: 'assign', expectedVersion: edit.task.version, sessionId }))
      case 'cancelTask':
        return save(() => api.manageWorkTask(item.id, edit.task.id, { action: 'cancel', expectedVersion: edit.task.version, reason }))
      case 'reassign':
        return save(() => api.reassignWorkReview(item.id, edit.review.id, { assignmentRev: edit.review.assignmentRev, sessionId, reason }))
      default:
        if (action === 'assign_owner' && ownerResidentId) return save(() => api.manageWorkCase(item.id, { action, expectedVersion: item.version, ownerResidentId }))
        if (action === 'assign_owner' || action === 'add_session') return save(() => api.manageWorkCase(item.id, { action, expectedVersion: item.version, sessionId }))
        if (action === 'cancel' || action === 'finalize') return save(() => api.manageWorkCase(item.id, { action, expectedVersion: item.version, reason: reason || undefined }))
    }
  }
  const canceling = edit.kind === 'cancelTask' || edit.kind === 'cancel'
  const dependencies = edit.kind === 'task' ? edit.tasks.filter(task => task.state !== 'canceled' && !task.originReviewId) : []
  const allocation = <>
    <EditorSelect label="优先级" name="priority" initial={config?.priority ?? 'P2'} options={priorityOptions} autoFocus={Boolean(config)} />
    <SessionLimit max={max} setMax={setMax} unlimited={unlimited} setUnlimited={setUnlimited} ceiling={128} />
    <p className="cb-hint">{unlimited ? '仍受项目、个人和账号预算限制。' : `每个 Case 默认最多同时运行 ${defaultCaseSessions} 个会话。`}</p>
  </>
  return <form className="cb-editor" onSubmit={submit}>
    {'item' in edit && <p className="cb-hint">{edit.item.title}{'task' in edit && ' · ' + edit.task.title}</p>}
    {(edit.kind === 'create' || edit.kind === 'task') && <label>标题<Input name="title" maxLength={256} required data-modal-autofocus /></label>}
    {edit.kind === 'create' && <>
      <label>目标<Textarea name="objective" rows={3} required placeholder="完成什么，如何验收？" /></label>
      {sessionField('sessionId', '负责人', '待领取')}
      {workspaces.length > 0 && <EditorSelect name="workspaceId" label="工作区" empty="暂不指定"
        options={workspaces.map(item => ({ value: item.id, label: `${item.name} · ${item.path}` }))} />}
      <details>
        <summary>优先级与并发</summary>
        <div className="cb-editor-more">{allocation}</div>
      </details>
    </>}
    {config && allocation}
    {edit.kind === 'task' && <>
      <label>验收要求<Textarea name="acceptance" rows={2} /></label>
      {sessionField('sessionId', '执行人', '待领取')}
      <details>
        <summary>复查与依赖</summary>
        <div className="cb-editor-more">
          {sessionField('code_review', reviewLabels.code_review, '不指定')}
          {sessionField('functional_test', reviewLabels.functional_test, '不指定')}
          {dependencies.length > 0 && <fieldset className="cb-dependency-checks">
            <legend>依赖任务</legend>
            {dependencies.map(task => <label key={task.id} className="cb-check">
              <Checkbox name="dependsOn" value={task.id} />{task.title}
            </label>)}
          </fieldset>}
        </div>
      </details>
    </>}
    {needsSession && sessionField('sessionId', '目标会话')}
    {owners.length > 0 && (edit.kind === 'create' || edit.kind === 'assign_owner') &&
      <p className="cb-hint">选择分身后，它会在新对话中继续负责。选择具体会话则固定由该会话负责。复查人单独指定。</p>}
    {(canceling || edit.kind === 'reassign') && <label>原因<Textarea required name="reason" rows={2} /></label>}
    {edit.kind === 'finalize' && <p>请确认目标已达成，验收要求已满足。此操作不会自动合并代码。</p>}
    {error && <Notice tone="error">{error}</Notice>}
    <div className="form-actions">
      <UIButton variant="ghost" onClick={close}>返回</UIButton>
      <UIButton type="submit" variant={canceling ? 'destructive' : 'default'} disabled={needsSession && !available.length}>
        {canceling ? '确认取消' : edit.kind === 'finalize' ? '确认完成' : edit.kind === 'create' || edit.kind === 'task' ? '创建' : '保存'}
      </UIButton>
    </div>
  </form>
}
