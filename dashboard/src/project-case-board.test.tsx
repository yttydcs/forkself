import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { parseBoardDetail, parseBudget, parseCaseBoard } from './case-board-contract'
import { publishKernelHintBatch } from './kernel-hints'
import { ProjectCaseBoard } from './project-case-board'
import { NewConversationPage } from './new-conversation'
import type { Project, Session } from './types'

const now = '2026-12-15T00:00:00Z'
const project: Project = { id: 'project', name: '协作平台', ownerId: 'owner', myRole: 'owner', createdAt: now, updatedAt: now }
const item = { projectId: project.id, id: 'c1', title: '支持多看板筛选', objective: '切换时保留筛选条件', creatorId: 'owner',
  priority: 'P2', status: 'active', version: 3, maxSessions: 2, running: 2, queued: 1, queueReason: 'CASE_LIMIT',
  taskCount: 1, doneCount: 0, updatedAt: now }
const limit = { maxSessions: 4, maxPerAccount: 2, foregroundReserve: 1, running: 3, queued: 1, defaultMaxSessions: 0, configured: true }
const budget = { project: limit, user: limit }
const detail = parseBoardDetail({
  case: item, sessions: [{ sessionId: 'executor' }],
  tasks: [{ id: 't1', title: '切换测试', assigneeSessionId: 'executor', state: 'in_review', version: 3, currentSubmissionId: 'sub' }],
  submissions: [{ id: 'sub', taskId: 't1', revision: 2, artifactRef: 'abc123', summary: '保存本地筛选状态', submittedBy: 'executor' }],
  reviews: [{ id: 'r1', key: 'code_review', taskId: 't1', submissionId: 'sub', status: 'pending', assignmentRev: 4,
    assignedSessionId: 'reviewer', originalSessionId: 'reviewer' }],
})
const sessions: Session[] = ['executor', 'reviewer'].map(id => ({
  id, title: id === 'executor' ? '筛选助手' : id, projectId: project.id, machineId: 'm', harnessId: 'codex', cwd: '/work', status: 'idle', createdAt: now, updatedAt: now,
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
}))

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => vi.unstubAllGlobals())

function setup(myRole: Project['myRole'] = 'owner', initialBudget = budget) {
  const api = {
    currentUser: { id: myRole },
    getCaseBoard: vi.fn().mockResolvedValue({ cases: [item], budget: initialBudget }),
    getWorkCase: vi.fn().mockResolvedValue(detail),
    manageWorkCase: vi.fn().mockResolvedValue(detail),
    createWorkCase: vi.fn().mockResolvedValue(detail),
    setSessionBudget: vi.fn().mockResolvedValue(budget),
    createWorkTask: vi.fn().mockResolvedValue(detail),
    reassignWorkReview: vi.fn().mockResolvedValue(detail),
  }
  const onOpenProject = vi.fn()
  render(<NewConversationPage machines={[]} sessions={sessions} projects={[{ ...project, myRole }]} projectDetails={{}}
    currentUserId={myRole} draft="未发送草稿" onDraftChange={vi.fn()} initialProjectId={project.id} onLoadProject={vi.fn()}
    inspectCache={{}} onEnsureCatalog={vi.fn()} onStart={vi.fn()} onCreateProject={vi.fn()} onOpenMachines={vi.fn()}
    onOpenProject={onOpenProject} onOpenHarnesses={vi.fn()}
    renderCaseBoard={selected => <ProjectCaseBoard api={api as unknown as PlatformApi} project={selected}
      sessions={sessions} workspaces={[]} onOpenSession={vi.fn()} />} />)
  return { api, onOpenProject }
}

async function openBudget(label: string) {
  const name = label + ' · 会话预算'
  await screen.findByText(item.title)
  fireEvent.click(screen.getByRole('button', { name: '看板设置' }))
  fireEvent.click(await screen.findByRole('menuitem', { name }))
  return within(await screen.findByRole('dialog', { name }))
}

async function pick(label: string, option: string) {
  const trigger = screen.getByRole('combobox', { name: label })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  const list = await screen.findByRole('listbox')
  expect(list.closest('dialog')).toBe(trigger.closest('dialog'))
  fireEvent.click(within(list).getByRole('option', { name: option }))
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
}

async function openCase() {
  fireEvent.click(await screen.findByText(item.title))
  return within(await screen.findByRole('dialog', { name: item.title }))
}

describe('Project home', () => {
  it('keeps the project and board above a separate composer when the board refreshes', async () => {
    const { api, onOpenProject } = setup()
    await screen.findByText(item.title)
    const scroll = screen.getByRole('region', { name: 'Case 看板' }).closest('.cb-scroll')
    const details = screen.getByRole('button', { name: '项目详情' })
    const input = screen.getByLabelText('新对话消息')
    const composer = input.closest('.new-chat-center')
    expect(scroll?.parentElement?.matches('.new-chat-page.cb-home')).toBe(true)
    expect(scroll?.textContent).toContain(project.name)
    expect(scroll?.contains(details)).toBe(true)
    expect(scroll?.nextElementSibling).toBe(composer)
    expect(composer?.contains(screen.getByRole('heading', { name: '开始新对话' }))).toBe(true)
    api.getCaseBoard.mockResolvedValue({ cases: [], budget })
    act(() => publishKernelHintBatch({ hints: [{ kind: 'work_project', id: project.id, seq: 6 }] }))
    await waitFor(() => expect(screen.queryByText(item.title)).toBeNull())
    expect(api.getCaseBoard).toHaveBeenCalledTimes(2)
    expect(scroll?.nextElementSibling).toBe(composer)
    expect(screen.getByLabelText('新对话消息')).toBe(input)
    fireEvent.click(details)
    expect(onOpenProject).toHaveBeenCalledWith(project.id)
  })

  it('shows one actionable card per Case and keeps budget and management details off the board', async () => {
    const { api } = setup()
    await screen.findByText(item.title)
    const second = { ...item, id: 'c2', title: '修复搜索', objective: '支持中文检索', ownerSessionId: 'executor', doneCount: 1 }
    api.getCaseBoard.mockResolvedValue({ cases: [item, second], budget })
    fireEvent.click(screen.getByRole('button', { name: '刷新看板' }))
    await screen.findByText(second.title)
    const board = screen.getByRole('region', { name: 'Case 看板' })
    const cards = within(board).getAllByRole('article')
    expect(cards).toHaveLength(2)
    for (const [entry, owner] of [[item, '待领取'], [second, '筛选助手']] as const) {
      const title = within(board).getByText(entry.title)
      const card = cards.find(candidate => candidate.contains(title))
      expect(card?.classList.contains('cb-card')).toBe(true)
      const button = within(card!).getByRole('button')
      expect(button.contains(title)).toBe(true)
      expect(button.textContent).not.toContain(entry.objective)
      expect(button.textContent).toContain('进行中')
      expect(button.textContent).toContain('常规')
      expect(button.textContent).toContain(`已完成 ${entry.doneCount}/${entry.taskCount}`)
      expect(button.textContent).toContain(owner)
    }
    expect(board.textContent).not.toMatch(/预算|并发|排队|前台预留|分配|暂停|Session/)
  })

  it('does not invite anyone to claim a finished case', async () => {
    const { api } = setup()
    await screen.findByText(item.title)
    const closed = { ...item, status: 'succeeded', running: 0, queued: 0, doneCount: 1 }
    api.getCaseBoard.mockResolvedValue({ cases: [closed, { ...closed, id: 'c2', status: 'canceled', title: '旧方案' }], budget })
    fireEvent.click(screen.getByRole('button', { name: '刷新看板' }))
    await screen.findByText('旧方案')
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.queryByText('待领取')).toBeNull()
  })

  it('shows unrestricted defaults and lets a project opt into a limit', async () => {
    const defaults = { ...limit, configured: false, maxSessions: 0, foregroundReserve: 0, maxPerAccount: 0 }
    const { api } = setup('owner', parseBudget({ user: defaults, project: defaults }))
    const dialog = await openBudget('项目共享')
    expect(dialog.getByText('3 / ∞')).toBeTruthy()
    expect(screen.queryByText('恢复默认预算')).toBeNull()
    fireEvent.click(screen.getByLabelText('不限并发'))
    fireEvent.change(screen.getByLabelText('同时运行的会话上限'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('保存预算'))
    await waitFor(() => expect(api.setSessionBudget).toHaveBeenCalledWith(project.id, { scope: 'project', maxSessions: 8, maxPerAccount: 0, foregroundReserve: 0 }))
  })

  it('restores the default budget independently for a single project', async () => {
    const { api } = setup()
    await openBudget('项目共享')
    expect(screen.getByText(/默认不限并发/)).toBeTruthy()
    fireEvent.click(screen.getByText('恢复默认预算'))
    await waitFor(() => expect(api.setSessionBudget).toHaveBeenCalledWith(project.id, { scope: 'project', reset: true }))
  })

  it('validates the foreground reserve and saves the account cap without changing the chat draft', async () => {
    const { api } = setup()
    await openBudget('我的全局')
    fireEvent.change(screen.getByLabelText('同时运行的会话上限'), { target: { value: '1' } })
    expect((screen.getByText('保存预算') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('前台预留'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('每个账号的并发上限'), { target: { value: '1' } })
    fireEvent.click(screen.getByText('保存预算'))
    await waitFor(() => expect(api.setSessionBudget).toHaveBeenCalledWith(project.id, { scope: 'user', maxSessions: 1, maxPerAccount: 1, foregroundReserve: 0 }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('未发送草稿')
  })

  it.each(['viewer', 'editor'] as const)('prevents %s from managing a different creator’s case or shared budget', async role => {
    setup(role)
    expect(Boolean(screen.queryByText('新建 Case'))).toBe(role === 'editor')
    const dialog = await openBudget('项目共享')
    expect(dialog.getByText('3 / 4')).toBeTruthy()
    expect(dialog.queryByRole('spinbutton')).toBeNull()
    expect(dialog.queryByRole('checkbox')).toBeNull()
    expect(dialog.queryByText('保存预算')).toBeNull()
    expect(dialog.queryByText('恢复默认预算')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: '关闭窗口' }))
    const caseDialog = await openCase()
    fireEvent.click(caseDialog.getByRole('button', { name: '更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '刷新详情' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '优先级与并发' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '暂停' })).toBeNull()
  })

  it.each([['项目共享', 'project'], ['我的全局', 'user']])('removes the %s limit while keeping the account limit', async (label, scope) => {
    const { api } = setup()
    await openBudget(label)
    fireEvent.click(screen.getByLabelText('不限并发'))
    expect((screen.getByLabelText('同时运行的会话上限') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByLabelText('前台预留')).toBeNull()
    fireEvent.click(screen.getByText('保存预算'))
    await waitFor(() => expect(api.setSessionBudget).toHaveBeenCalledWith(project.id, { scope, maxSessions: 0, maxPerAccount: 2, foregroundReserve: 0 }))
  })

  it('allows an unlimited Case and keeps the selected priority', async () => {
    const { api } = setup()
    const unlimited = parseBoardDetail({ case: { ...item, maxSessions: 0 } })
    api.manageWorkCase.mockResolvedValueOnce(unlimited)
    const dialog = await openCase()
    fireEvent.click(dialog.getByRole('button', { name: '更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '优先级与并发' }))
    fireEvent.click(screen.getByLabelText('不限并发'))
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(api.manageWorkCase).toHaveBeenCalledWith(item.id, { action: 'configure', expectedVersion: 3, priority: 'P2', maxSessions: 0 }))
  })

  it('configures priority and concurrency with the observed version and reports stale writes', async () => {
    const { api } = setup()
    api.manageWorkCase.mockRejectedValueOnce(new Error('版本冲突，请刷新'))
    const dialog = await openCase()
    expect(dialog.getByText(/Case 并发已满/)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: '更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '优先级与并发' }))
    await pick('优先级', '紧急')
    fireEvent.change(screen.getByLabelText('同时运行的会话上限'), { target: { value: '3' } })
    fireEvent.click(screen.getByText('保存'))
    expect(await screen.findByText('版本冲突，请刷新')).toBeTruthy()
    expect(api.manageWorkCase).toHaveBeenCalledWith(item.id, { action: 'configure', expectedVersion: 3, priority: 'P0', maxSessions: 3 })
    fireEvent.click(screen.getByText('返回'))
    fireEvent.click(await screen.findByRole('button', { name: '更多操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '暂停' }))
    await waitFor(() => expect(api.manageWorkCase).toHaveBeenLastCalledWith(item.id, { action: 'pause', expectedVersion: 3 }))
  })

  it('keeps optional limits collapsed and preserves changes after folding them again', async () => {
    const { api } = setup()
    fireEvent.click(await screen.findByText('新建 Case'))
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: item.title } })
    fireEvent.change(screen.getByLabelText('目标'), { target: { value: item.objective } })
    await pick('负责人', '筛选助手')
    const summary = screen.getByText('优先级与并发')
    expect(summary.closest('details')?.open).toBe(false)
    fireEvent.click(summary)
    await pick('优先级', '高')
    fireEvent.click(screen.getByRole('checkbox', { name: '不限并发' }))
    fireEvent.click(summary)
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(api.createWorkCase).toHaveBeenCalledWith({
      projectId: project.id, title: item.title, objective: item.objective, priority: 'P1', maxSessions: 0, ownerSessionId: 'executor',
    }))
  })

  it('keeps optional dependencies when switching back to an unassigned task', async () => {
    const { api } = setup()
    await openCase()
    fireEvent.click(await screen.findByRole('button', { name: '新建任务' }))
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '复测' } })
    await pick('执行人', '筛选助手')
    const summary = screen.getByText('复查与依赖')
    expect(summary.closest('details')?.open).toBe(false)
    fireEvent.click(summary)
    fireEvent.click(screen.getByRole('checkbox', { name: '切换测试' }))
    await pick('功能测试', 'reviewer')
    fireEvent.click(summary)
    fireEvent.click(screen.getByText('创建'))
    expect(screen.getByText(/依赖尚未完成/)).toBeTruthy()
    expect(api.createWorkTask).not.toHaveBeenCalled()
    await pick('执行人', '待领取')
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(api.createWorkTask).toHaveBeenCalledWith(item.id, {
      title: '复测', dependsOn: ['t1'], reviewers: [{ key: 'functional_test', sessionId: 'reviewer' }],
    }))
  })

  it('creates without a protocol and prevents self-review on new tasks', async () => {
    const { api } = setup()
    fireEvent.click(await screen.findByText('新建 Case'))
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: item.title } })
    fireEvent.change(screen.getByLabelText('目标'), { target: { value: item.objective } })
    fireEvent.click(screen.getByText('创建'))
    fireEvent.click(await screen.findByText('新建任务'))
    expect(api.createWorkCase).toHaveBeenCalledWith({ projectId: project.id, title: item.title, objective: item.objective, priority: 'P2', maxSessions: 5 })
    fireEvent.change(screen.getByLabelText('标题'), { target: { value: '修复' } })
    await pick('执行人', '筛选助手')
    fireEvent.click(screen.getByText('复查与依赖'))
    await pick('代码审查', '筛选助手')
    fireEvent.click(screen.getByText('创建'))
    expect(api.createWorkTask).not.toHaveBeenCalled()
    expect(screen.getByText('复查人须独立于执行人。')).toBeTruthy()
    await pick('代码审查', 'reviewer')
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => expect(api.createWorkTask).toHaveBeenCalledWith(item.id, {
      title: '修复', assigneeSessionId: 'executor', reviewers: [{ key: 'code_review', sessionId: 'reviewer' }], dependsOn: [],
    }))
  })

  it('keeps one copy of each task and reveals contextual details on demand', async () => {
    setup()
    const board = await openCase()
    expect(board.queryByText(item.objective)).toBeNull()
    expect(board.queryByText('abc123')).toBeNull()
    expect(board.getAllByText('切换测试')).toHaveLength(1)
    expect(board.getByRole('button', { name: '打开复查会话 reviewer' })).toBeTruthy()
    expect(board.queryByRole('button', { name: '打开执行会话 筛选助手' })).toBeNull()
    expect(board.queryByText('暂无任务')).toBeNull()
    fireEvent.click(board.getByRole('button', { name: 'Case 详情' }))
    const info = within(screen.getByRole('dialog', { name: 'Case 详情' }))
    expect(info.getByText(item.objective)).toBeTruthy()
    expect(info.getByText('参与会话')).toBeTruthy()
    fireEvent.click(info.getByRole('button', { name: '关闭窗口' }))
    fireEvent.click(board.getByRole('button', { name: '依赖图' }))
    fireEvent.click(board.getByText('切换测试'))
    const drawer = within(screen.getByRole('dialog', { name: '任务详情' }))
    expect(drawer.getByText('abc123')).toBeTruthy()
    expect(drawer.getByText('改派复查')).toBeTruthy()
    fireEvent.click(drawer.getByRole('button', { name: '关闭窗口' }))
    expect(board.getByRole('button', { name: '依赖图' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('shows the exact submission and binds review reassignment to its assignment revision', async () => {
    const { api } = setup()
    fireEvent.click(await screen.findByText(item.title))
    fireEvent.click(await screen.findByText(/切换测试/))
    const dialog = within(screen.getByRole('dialog', { name: '任务详情' }))
    expect(dialog.getByText('abc123')).toBeTruthy()
    fireEvent.click(dialog.getByText('改派复查'))
    fireEvent.change(screen.getByLabelText('原因'), { target: { value: '重新指派' } })
    fireEvent.click(screen.getByText('保存'))
    expect(api.reassignWorkReview).not.toHaveBeenCalled()
    expect(screen.getByText('请选择一个项目会话。')).toBeTruthy()
    await pick('目标会话', 'reviewer')
    fireEvent.click(screen.getByText('保存'))
    await waitFor(() => expect(api.reassignWorkReview).toHaveBeenCalledWith(item.id, 'r1',
      { assignmentRev: 4, sessionId: 'reviewer', reason: '重新指派' }))
  })
})

describe('Case board contract', () => {
  it('rejects invalid scopes, priorities and counters', () => {
    expect(() => parseCaseBoard({ cases: [item], budget }, 'wrong')).toThrow('其他项目')
    expect(() => parseBoardDetail({ case: { ...item, priority: 'P4' } })).toThrow('优先级')
    expect(() => parseBudget({ ...budget, user: { ...limit, foregroundReserve: 4 } })).toThrow('前台预留')
    expect(() => parseBoardDetail({ case: { ...item, doneCount: 3 } })).toThrow('完成数')
  })

  it('uses the shared API client for authenticated and idempotent commands', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ case: item }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const api = new PlatformApi('https://controller.example', 'token')
    await api.manageWorkCase('a/b', { action: 'resume', expectedVersion: 3 })
    expect(fetch).toHaveBeenCalledWith('https://controller.example/api/v1/work-cases/a%2Fb/manage', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'Idempotency-Key': expect.any(String) }),
    }))
  })
})
