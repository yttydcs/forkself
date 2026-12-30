import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { Machine, Project, ResidentAgent, Session } from './types'
import type { Resource, WorkspaceSidebar } from './workspace-state'
import { groupSessionTree, WorkspaceRail } from './workspace-rail'
import { workspaceFilterKey } from './use-workspace-filters'
import { GlobalTitleTooltipBridge } from './ui'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const api = new PlatformApi('https://controller.example', 'test-owner-token')
const firstMachine: Machine = {
  id: 'machine-a',
  name: '电脑 A',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'instance-a',
  capacity: 2,
  roots: ['C:\\Projects'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
    { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: false, reason: '未安装', capabilities },
  ],
  lastSeen: '2026-11-28T00:00:00Z',
  online: true,
  revoked: false,
}
const secondMachine: Machine = {
  ...firstMachine,
  id: 'machine-b',
  name: '远端服务器 B',
  os: 'linux',
  instanceId: 'instance-b',
  roots: ['/srv/backend'],
  harnesses: [{ id: 'claude-acp', name: 'Claude ACP', protocol: 'acp', available: true, capabilities }],
}
const firstSession: Session = { id: 'session-a', machineId: firstMachine.id, harnessId: 'codex', title: '检查项目', cwd: 'C:\\Projects\\frontend', status: 'idle', capabilities, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
const secondSession: Session = { ...firstSession, id: 'session-b', machineId: secondMachine.id, harnessId: 'claude-acp', cwd: '/srv/backend', title: '等待批准', status: 'waiting_permission' }
const project: Project = { id: 'proj-1', name: '核心平台', ownerId: 'user-1', createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z', myRole: 'owner' }

function props() {
  return {
    api,
    user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' },
    machines: [firstMachine, secondMachine],
    sessions: [firstSession, secondSession],
    projects: [project],
    selected: { kind: 'new' } as Resource,
    error: false,
    onOpen: vi.fn(),
    onPopoutSession: vi.fn(),
    onNewProject: vi.fn(),
    onAcceptInvite: vi.fn(),
    onConnect: vi.fn(),
    onLogout: vi.fn(),
    onCollapse: vi.fn(),
  }
}

function description(element: HTMLElement): string | null | undefined {
  return document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent
}

beforeEach(() => { vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 1 }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('groupSessionTree', () => {
  it('nests delegation depths 1, 2 and 3 even when descendants arrive first', () => {
    const child = { ...firstSession, id: 'child', parentSessionId: firstSession.id, delegationDepth: 1 }
    const grandchild = { ...firstSession, id: 'grandchild', parentSessionId: child.id, delegationDepth: 2 }
    const leaf = { ...firstSession, id: 'leaf', parentSessionId: grandchild.id, delegationDepth: 3 }
    const expected = [{ session: firstSession, children: [
      { session: child, children: [{ session: grandchild, children: [{ session: leaf, children: [] }] }] },
    ] }]

    expect(groupSessionTree([firstSession, child, grandchild, leaf])).toEqual(expected)
    expect(groupSessionTree([leaf, grandchild, child, firstSession])).toEqual(expected)
  })

  it('attaches to the nearest in-group ancestor through cross-group and archived intermediates', () => {
    const parent = { ...firstSession, id: 'parent', parentSessionId: firstSession.id, delegationDepth: 1 }
    const archived = { ...firstSession, id: 'archived', parentSessionId: parent.id, archivedAt: firstSession.updatedAt, delegationDepth: 2 }
    const outside = { ...secondSession, parentSessionId: archived.id, delegationDepth: 3 }
    const leaf = { ...firstSession, id: 'leaf', parentSessionId: outside.id, delegationDepth: 4 }
    const allById = new Map([firstSession, parent, archived, outside, leaf].map(session => [session.id, session]))

    expect(groupSessionTree([leaf, parent, firstSession], allById)).toEqual([
      { session: firstSession, children: [{ session: parent, children: [{ session: leaf, children: [] }] }] },
    ])
  })

  it('keeps cyclic sessions visible as roots in either order, including cycles through another group', () => {
    const first = { ...firstSession, parentSessionId: secondSession.id }
    const outside = { ...secondSession, parentSessionId: 'other' }
    const other = { ...firstSession, id: 'other', parentSessionId: first.id }
    const self = { ...firstSession, id: 'self', parentSessionId: 'self' }
    const child = { ...firstSession, id: 'child', parentSessionId: first.id }
    const allById = new Map([first, outside, other, self, child].map(session => [session.id, session]))
    const expected = [
      { session: first, children: [{ session: child, children: [] }] },
      { session: other, children: [] },
      { session: self, children: [] },
    ]

    expect(groupSessionTree([first, child, other, self], allById)).toEqual(expected)
    expect(groupSessionTree([self, other, child, first], allById)).toEqual([...expected].reverse())
  })
})

const storageKey = workspaceFilterKey(`${api.origin}::user-1`)

describe('workspace filters', () => {
  afterEach(() => { localStorage.removeItem(storageKey) })

  it('restores only saved folds and filters, without writing search-driven expansion or importing old local keys', () => {
    localStorage.setItem(storageKey, JSON.stringify({ projects: false, machines: true, archived: true }))
    const session = { ...firstSession, projectId: project.id }
    const archived = { ...secondSession, archivedAt: secondSession.updatedAt }
    let sidebar: WorkspaceSidebar = { foldedProjects: [project.id], foldedMachines: [firstMachine.id] }
    const onSidebarChange = vi.fn((change: (prev: WorkspaceSidebar) => WorkspaceSidebar) => { sidebar = change(sidebar) })
    const current = props()
    const rail = () => <WorkspaceRail {...current} sidebar={sidebar} onSidebarChange={onSidebarChange} sessions={[session, archived]} />
    const view = render(rail())
    const button = (name: string) => screen.getByRole('button', { name })
    expect(button('展示机器').getAttribute('aria-pressed')).toBe('false')
    expect(button(`展开 ${project.name}`).getAttribute('aria-expanded')).toBe('false')
    fireEvent.change(screen.getByLabelText('搜索工作区'), { target: { value: session.title } })
    expect(button(session.title)).toBeTruthy()
    fireEvent.click(button('清空搜索'))
    expect(screen.queryByText(session.title)).toBeNull()
    expect(onSidebarChange).not.toHaveBeenCalled()
    fireEvent.click(button(`展开 ${project.name}`))
    view.rerender(rail())
    expect(sidebar.foldedProjects).toEqual([])
    expect(button(session.title)).toBeTruthy()
    fireEvent.click(button('展示机器'))
    view.rerender(rail())
    expect(sidebar.filters).toEqual({ projects: true, machines: true, archived: false })
    expect(button(`展开 ${firstMachine.name}`).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button('展示归档'))
    view.rerender(rail())
    fireEvent.click(screen.getByRole('button', { name: /^已归档\s*1$/ }))
    expect(sidebar.archivedExpanded).toBe(true)
    view.unmount()
    render(rail())
    expect(button(archived.title)).toBeTruthy()
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({ projects: false, machines: true, archived: true })
  })

  it('restores an explicit delegation fold without persisting temporary activity expansion', () => {
    const current = props()
    const parent = { ...firstSession, projectId: project.id }
    const child: Session = { ...parent, id: 'child', parentSessionId: parent.id, title: '校验任务', status: 'running' }
    let sidebar: WorkspaceSidebar = {}
    const onSidebarChange = vi.fn((change: (prev: WorkspaceSidebar) => WorkspaceSidebar) => { sidebar = change(sidebar) })
    const rail = (status: Session['status'] = 'running') =>
      <WorkspaceRail {...current} sessions={[parent, { ...child, status }]} sidebar={sidebar} onSidebarChange={onSidebarChange} />
    const view = render(rail())
    expect(screen.getByText(child.title)).toBeTruthy()
    expect(onSidebarChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: `收起 ${parent.title} 的 1 个子会话` }))
    expect(sidebar.collapsedActiveParents).toEqual([[`project-${project.id}:${parent.id}`, '']])
    view.unmount()
    const restored = render(rail())
    expect(screen.queryByText(child.title)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: `展开 ${parent.title} 的 1 个子会话` }))
    restored.rerender(rail('idle'))
    expect(screen.getByText(child.title)).toBeTruthy()
    expect(sidebar.expandedIdleParents).toEqual([`project-${project.id}:${parent.id}`])
    expect(sidebar.collapsedActiveParents).toEqual([])
  })

  it('commits a controlled width once per drag and accepts new values while leaving other rails alone', () => {
    let sidebar: WorkspaceSidebar = { width: 312, foldedProjects: [project.id] }
    const onSidebarChange = vi.fn((change: (prev: WorkspaceSidebar) => WorkspaceSidebar) => { sidebar = change(sidebar) })
    const current = props()
    const rail = () => <WorkspaceRail {...current} sidebar={sidebar} onSidebarChange={onSidebarChange} />
    const view = render(rail())
    const grip = screen.getByRole('separator', { name: '调整工作区导航宽度' })
    const width = () => grip.getAttribute('aria-valuenow')
    expect(width()).toBe('312')
    const pointer = { pointerId: 1, button: 0 }
    fireEvent.pointerDown(grip, { ...pointer, clientX: 100 })
    fireEvent.pointerMove(window, { ...pointer, clientX: 134 })
    expect(width()).toBe('346')
    expect(onSidebarChange).not.toHaveBeenCalled()
    fireEvent.pointerUp(window, pointer)
    expect(sidebar).toEqual({ width: 346, foldedProjects: [project.id] })
    sidebar = { width: 265 }
    view.rerender(rail())
    expect(width()).toBe('265')
    fireEvent.pointerDown(grip, { ...pointer, clientX: 100 })
    fireEvent.pointerMove(window, { ...pointer, clientX: 260 })
    fireEvent.pointerCancel(window, pointer)
    expect(width()).toBe('265')
    expect(onSidebarChange).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(grip, { key: 'ArrowLeft' })
    expect(sidebar.width).toBe(249)
    fireEvent.doubleClick(grip)
    expect(sidebar.width).toBe(280)
  })

  it('keeps the visible rows stationary during activity updates, insertions and removals in a long delegation', () => {
    const current = props()
    const parent = { ...firstSession, projectId: project.id }
    const children: Session[] = Array.from({ length: 60 }, (_, index) => ({
      ...parent, parentSessionId: parent.id, id: `worker-${index}`, title: `采集 ${index}`, status: 'running',
    }))
    const selected = { kind: 'session', sessionId: children[0].id } as const
    const view = render(<WorkspaceRail {...current} selected={selected} sessions={[parent, ...children]} />)
    const viewport = view.container.querySelector<HTMLElement>('.rail-resources')!
    const rows = () => [...viewport.querySelectorAll<HTMLElement>('[data-nav-tree-row]')]
    const original = rows()
    expect(original).toHaveLength(62)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === viewport) return new DOMRect(0, 20, 240, 300)
      const index = rows().indexOf(this)
      return new DOMRect(0, 20 + index * 32 - viewport.scrollTop, 240, 32)
    })
    try {
      viewport.scrollTop = 30 * 32 + 7
      const visible = original[30]
      const next = original[31]
      const nextTop = next.getBoundingClientRect().top
      const updated: Session[] = [...children].reverse().map((child, index) => ({
        ...child, updatedAt: new Date(1799000000000 - index * 1000).toISOString(), status: 'idle',
      }))
      view.rerender(<WorkspaceRail {...current} selected={{ ...selected }} sessions={[...updated, parent]} />)
      expect(rows().every((row, index) => row === original[index])).toBe(true)
      expect(viewport.querySelector('.session-working')).toBeNull()
      expect(viewport.scrollTop).toBe(30 * 32 + 7)

      const added = { ...children[0], id: 'new-child', createdAt: '2026-12-01T00:00:00Z' }
      view.rerender(<WorkspaceRail {...current} selected={selected} sessions={[parent, added, ...updated]} />)
      expect(viewport.scrollTop).toBe(31 * 32 + 7)
      expect(next.getBoundingClientRect().top).toBe(nextTop)
      const remaining = updated.filter(child => child.title !== visible.querySelector('.nav-tree-label')?.textContent)
      view.rerender(<WorkspaceRail {...current} selected={selected} sessions={[parent, ...remaining]} />)
      expect(viewport.contains(visible)).toBe(false)
      expect(next.getBoundingClientRect().top).toBe(nextTop)
      const top = viewport.scrollTop
      view.rerender(<WorkspaceRail {...current} selected={{ kind: 'new', projectId: project.id }} sessions={[parent, added, ...remaining]} />)
      expect(viewport.scrollTop).toBe(top)
    } finally {
      rect.mockRestore()
    }
  })

  it('respects a manual fold during worker updates and reveals a newly selected descendant', () => {
    const current = props()
    const parent = { ...firstSession, projectId: project.id }
    const child: Session = { ...parent, id: 'child', title: '子会话', parentSessionId: parent.id, status: 'opening' }
    const view = render(<WorkspaceRail {...current} sessions={[parent, child]} />)
    fireEvent.click(screen.getByRole('button', { name: `收起 ${parent.title} 的 1 个子会话` }))
    const sessions: Session[] = [parent, { ...child, status: 'running' }]
    view.rerender(<WorkspaceRail {...current} sessions={sessions} />)
    expect(screen.queryByRole('button', { name: child.title })).toBeNull()
    view.rerender(<WorkspaceRail {...current} sessions={sessions} selected={{ kind: 'session', sessionId: child.id }} />)
    expect(screen.getByRole('button', { name: child.title }).getAttribute('aria-current')).toBe('page')
  })

  it('starts with projects only and remembers explicit choices per account', () => {
    const current = props()
    const view = render(<WorkspaceRail {...current} />)
    const filter = (name: string) => screen.getByRole('button', { name })
    expect(filter('展示项目').getAttribute('aria-pressed')).toBe('true')
    expect(filter('展示归档').getAttribute('aria-pressed')).toBe('false')
    expect(filter('展示机器').getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText(firstMachine.name)).toBeNull()
    fireEvent.click(filter('展示机器'))
    fireEvent.click(filter('展示归档'))
    fireEvent.click(filter('展示项目'))
    view.unmount()
    const restored = render(<WorkspaceRail {...current} />)
    expect(filter('展示机器').getAttribute('aria-pressed')).toBe('true')
    expect(filter('展示归档').getAttribute('aria-pressed')).toBe('true')
    expect(filter('展示项目').getAttribute('aria-pressed')).toBe('false')
    restored.rerender(<WorkspaceRail {...current} user={{ ...current.user, id: 'other' }} />)
    expect(filter('展示机器').getAttribute('aria-pressed')).toBe('false')
    expect(filter('展示归档').getAttribute('aria-pressed')).toBe('false')
    expect(filter('展示项目').getAttribute('aria-pressed')).toBe('true')
  })

  it('hides revoked nodes in both layouts while preserving project history and skipping stale machine grouping', () => {
    const current = props()
    const revoked = { ...firstMachine, revoked: true }
    const history = { ...firstSession, projectId: project.id }
    const arriving = { ...secondSession, projectId: project.id }
    const personal = { ...firstSession, id: 'former-personal', title: '历史个人会话' }
    const input = { ...current, machines: [revoked, secondMachine], sessions: [history, arriving, personal] }
    const view = render(<WorkspaceRail {...input} projects={[]} />)
    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    expect(screen.queryByText(firstMachine.name)).toBeNull()
    expect(screen.getByText(personal.title)).toBeTruthy()
    expect(screen.getByText('未同步的项目会话')).toBeTruthy()
    expect(screen.getAllByText(arriving.title)).toHaveLength(1)
    view.rerender(<WorkspaceRail {...input} />)
    expect(screen.queryByText('未同步的项目会话')).toBeNull()
    expect(screen.getByText(history.title)).toBeTruthy()
    expect(screen.getAllByText(arriving.title)).toHaveLength(2)
    expect(screen.queryByText(firstMachine.name)).toBeNull()
    view.rerender(<WorkspaceRail {...input} collapsed />)
    expect(screen.queryByRole('button', { name: firstMachine.name })).toBeNull()
    expect(screen.getByRole('button', { name: secondMachine.name })).toBeTruthy()
  })

  it('keeps desktop and mobile selectors in sync after a malformed saved preference', () => {
    localStorage.setItem(storageKey, '{"machines":"false"}')
    render(<><WorkspaceRail {...props()} /><WorkspaceRail {...props()} /></>)
    const buttons = screen.getAllByRole('button', { name: '展示机器' })
    expect(buttons.map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false'])
    fireEvent.click(buttons[1])
    expect(buttons.map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'true'])
  })
})

describe('workspace resource rail accessibility, permanent search and navigation', () => {
  beforeEach(() => { localStorage.setItem(storageKey, JSON.stringify({ projects: true, machines: true, archived: true })) })
  afterEach(() => { localStorage.removeItem(storageKey) })

  it('renders a permanently visible search input without a separate search-reveal button or primary-section duplicates', () => {
    render(<WorkspaceRail {...props()} />)
    expect(screen.getByLabelText('搜索工作区')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '搜索工作区资源' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: '全局视图' })).toBeNull()
    expect(screen.queryByRole('button', { name: '接入机器' })).toBeNull()
    expect(document.querySelector('.rail-section-heading')).toBeNull()

    expect(screen.queryByRole('button', { name: '机器概览' })).toBeNull()
    expect(screen.queryByRole('button', { name: '账户与连接' })).toBeNull()
    expect(screen.queryByRole('button', { name: '工作目录' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Harness 列表' })).toBeNull()
  })

  it('keeps conversation shortcuts and a machine detail entry without Harness children', () => {
    const current = props()
    render(<WorkspaceRail {...current} />)
    expect(screen.getAllByRole('button', { name: firstSession.title })).toHaveLength(1)
    expect(screen.queryByText('Pi')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull()
    expect(screen.queryByRole('button', { name: `打开 ${firstMachine.name} 机器详情` })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: firstMachine.name }))
    expect(current.onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'machine', machineId: firstMachine.id })
    expect(screen.getByRole('button', { name: firstSession.title })).toBeTruthy()
  })

  it('keeps exact session names while describing their current status', () => {
    render(<WorkspaceRail {...props()} />)
    const idle = screen.getByRole('button', { name: firstSession.title })
    const approval = screen.getByRole('button', { name: secondSession.title })
    expect(description(idle)).toBe('状态：等待消息')
    expect(description(approval)).toBe('状态：等待审批')
    expect(idle.querySelector('.session-activity')).toBeNull()
    expect(approval.querySelector('.session-activity.activity-waiting_permission .session-waiting-dot')).toBeTruthy()
  })

  it('shows ongoing work as a spinner, waiting_permission as an amber dot, and clears on idle', () => {
    const current = props()
    const view = render(<WorkspaceRail {...current} sessions={[{ ...firstSession, status: 'running' }]} />)
    let link = screen.getByRole('button', { name: firstSession.title })
    expect(link.querySelector('.session-working')).toBeTruthy()
    expect(description(link)).toBe('状态：正在运行')
    view.rerender(<WorkspaceRail {...current} sessions={[{ ...firstSession, status: 'waiting_permission' }]} />)
    link = screen.getByRole('button', { name: firstSession.title })
    expect(link.querySelector('.session-working')).toBeNull()
    expect(link.querySelector('.session-activity.activity-waiting_permission .session-waiting-dot')).toBeTruthy()
    expect(link.querySelector('.session-unread-dot')).toBeNull()
    expect(description(link)).toBe('状态：等待审批')
    view.rerender(<WorkspaceRail {...current} sessions={[firstSession]} />)
    expect(screen.getByRole('button', { name: firstSession.title }).querySelector('.session-activity')).toBeNull()
  })

  it('shows distinct error/disconnected dots without making status icons look unread', () => {
    render(<WorkspaceRail {...props()} machines={[]} sessions={[{ ...firstSession, status: 'interrupted' }, { ...secondSession, status: 'error' }, { ...firstSession, id: 'session-c', title: '断开会话', status: 'disconnected' }]} />)
    const interrupted = screen.getByRole('button', { name: firstSession.title })
    const failed = screen.getByRole('button', { name: secondSession.title })
    const disconnected = screen.getByRole('button', { name: '断开会话' })
    expect(interrupted.querySelector('.session-activity')).toBeNull()
    expect(failed.querySelector('.session-activity.activity-error .session-error-dot')).toBeTruthy()
    expect(failed.querySelector('.session-unread-dot')).toBeNull()
    expect(disconnected.querySelector('.session-activity.activity-disconnected .session-error-dot')).toBeTruthy()
    expect(description(failed)).toBe('状态：出错')
    expect(description(disconnected)).toBe('状态：连接中断')
    expect(document.querySelector('.session-working')).toBeNull()
  })

  it('reserves one slot for running work or an unread completed result', () => {
    const current = props()
    const view = render(<WorkspaceRail {...current} sessions={[firstSession]} unreadSessionIds={new Set([firstSession.id])} />)
    let link = screen.getByRole('button', { name: firstSession.title })
    expect(link.querySelectorAll('.session-activity')).toHaveLength(1)
    expect(link.querySelector('.session-unread-dot')).toBeTruthy()
    expect(description(link)).toBe('状态：等待消息 · 有未读结果')
    fireEvent.click(screen.getByRole('button', { name: `${firstSession.title} 打开方式` }))
    expect(link.querySelector('.session-unread-dot')).toBeTruthy()
    view.rerender(<WorkspaceRail {...current} sessions={[{ ...firstSession, status: 'running' }]} unreadSessionIds={new Set([firstSession.id])} />)
    link = screen.getByRole('button', { name: firstSession.title })
    expect(link.querySelectorAll('.session-activity')).toHaveLength(1)
    expect(link.querySelector('.session-working')).toBeTruthy()
    expect(link.querySelector('.session-unread-dot')).toBeNull()
    view.rerender(<WorkspaceRail {...current} sessions={[firstSession]} unreadSessionIds={new Set()} />)
    expect(screen.getByRole('button', { name: firstSession.title }).querySelector('.session-activity')).toBeNull()
  })

  it('matches machine/project/session/Harness/cwd, hides irrelevant groups, reveals folded matches, and restores folds on Escape/clear while preserving IME', async () => {
    render(<WorkspaceRail {...props()} />)
    // Fold secondMachine manually before searching
    fireEvent.click(screen.getByRole('button', { name: `收起 ${secondMachine.name}` }))
    expect(screen.getByRole('button', { name: `展开 ${secondMachine.name}` }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: secondSession.title })).toBeNull()

    const input = screen.getByLabelText('搜索工作区') as HTMLInputElement
    input.focus()

    // Match by Harness display name / cwd inside the previously folded machine
    fireEvent.change(input, { target: { value: 'Claude ACP' } })
    expect(screen.getByRole('button', { name: secondSession.title })).toBeTruthy()
    // Irrelevant project group and firstMachine group are hidden
    expect(screen.queryByRole('button', { name: project.name })).toBeNull()
    expect(screen.queryByText(firstMachine.name)).toBeNull()

    // Escape during IME composition must NOT clear the query
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('Claude ACP')
    fireEvent.compositionEnd(input)

    // Escape outside IME clears query, keeps focus in the permanent input, and restores folded state
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('button', { name: secondSession.title })).toBeNull()
    expect(screen.getByRole('button', { name: firstSession.title })).toBeTruthy()
    expect(screen.getByRole('button', { name: project.name })).toBeTruthy()

    // Match by machine name and clear via X button while keeping input focused
    fireEvent.change(input, { target: { value: '远端服务器 B' } })
    expect(screen.getByRole('button', { name: secondSession.title })).toBeTruthy()
    expect(screen.queryByText(firstMachine.name)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(input.value).toBe('')
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(screen.queryByRole('button', { name: secondSession.title })).toBeNull()
  })

  it('expands a collapsed rail and focuses the permanent search input when clicking the collapsed search button', async () => {
    const current = props()
    const view = render(<WorkspaceRail {...current} collapsed />)
    fireEvent.click(screen.getByRole('button', { name: '展开并搜索工作区' }))
    expect(current.onCollapse).toHaveBeenCalledOnce()
    view.rerender(<WorkspaceRail {...current} collapsed={false} />)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('搜索工作区')))
  })

  it('opens work overview from the full and compact rail only for account users', () => {
    const current = props()
    const overview = { kind: 'work-overview' } as const
    const view = render(<WorkspaceRail {...current} />)
    const link = screen.getByRole('button', { name: '工作总览' })
    expect(link.getAttribute('aria-current')).toBeNull()
    fireEvent.click(link)
    expect(current.onOpen).toHaveBeenCalledExactlyOnceWith(overview)

    view.rerender(<WorkspaceRail {...current} selected={overview} collapsed />)
    const icon = screen.getByRole('button', { name: '工作总览' })
    expect(icon.getAttribute('aria-current')).toBe('page')
    expect(icon.textContent).toBe('')
    fireEvent.click(icon)
    expect(current.onOpen).toHaveBeenCalledTimes(2)
    expect(current.onOpen).toHaveBeenLastCalledWith(overview)

    view.rerender(<WorkspaceRail {...current} isLegacy />)
    expect(screen.queryByRole('button', { name: '工作总览' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建对话' }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'new' })
  })

  it('opens the project home for viewers in both rail layouts and keeps details separate', () => {
    const current = props()
    const projects: Project[] = [{ ...project, myRole: 'viewer' }]
    const home = { kind: 'new', projectId: project.id } as const
    const view = render(<WorkspaceRail {...current} projects={projects} />)
    fireEvent.click(screen.getByRole('button', { name: project.name }))
    expect(current.onOpen).toHaveBeenCalledExactlyOnceWith(home)
    fireEvent.click(screen.getByRole('button', { name: `查看 ${project.name} 详情` }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'project', projectId: project.id })

    view.rerender(<WorkspaceRail {...current} projects={projects} collapsed selected={home} />)
    const icon = screen.getByRole('button', { name: project.name })
    expect(icon.getAttribute('aria-current')).toBe('page')
    fireEvent.click(icon)
    expect(current.onOpen).toHaveBeenLastCalledWith(home)
  })

  it('marks the selected session machine in collapsed navigation without claiming expansion', () => {
    const current = props()
    const view = render(<WorkspaceRail {...current} collapsed selected={{ kind: 'session', sessionId: secondSession.id }} />)
    const first = screen.getByRole('button', { name: firstMachine.name })
    const second = screen.getByRole('button', { name: secondMachine.name })
    expect(first.hasAttribute('aria-expanded')).toBe(false)
    expect(second.hasAttribute('aria-expanded')).toBe(false)
    expect(second.getAttribute('aria-current')).toBe('page')
    expect(second.className).toContain('resource-selected')
    expect(second.getAttribute('title')).toBeNull()
    expect(second.getAttribute('data-tooltip')).toBeNull()
    fireEvent.mouseEnter(second)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(second)
    expect(current.onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'machine', machineId: secondMachine.id })
    view.rerender(<WorkspaceRail {...current} collapsed selected={{ kind: 'machine', machineId: firstMachine.id }} />)
    expect(first.getAttribute('aria-current')).toBe('page')
    expect(second.hasAttribute('aria-current')).toBe(false)
  })

  it.each(['machine', 'machines'] as const)('marks a %s selection and gives the machine twistie its own click target', (kind) => {
    const current = props()
    render(<WorkspaceRail {...current} selected={{ kind, machineId: firstMachine.id }} />)
    const main = screen.getByRole('button', { name: firstMachine.name })
    const twistie = screen.getByRole('button', { name: `收起 ${firstMachine.name}` })
    expect(main.getAttribute('aria-current')).toBe('page')
    expect(main.hasAttribute('aria-expanded')).toBe(false)
    expect(main.tabIndex).toBe(0)
    expect(twistie.tabIndex).toBe(0)
    expect(twistie.closest('.nav-tree-row')).toBe(main.closest('.nav-tree-row'))
    twistie.focus()
    fireEvent.keyDown(twistie, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: firstSession.title }))
    fireEvent.click(twistie)
    expect(twistie.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: firstSession.title })).toBeNull()
    expect(current.onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: `展开 ${firstMachine.name}` }))
    expect(screen.getByRole('button', { name: firstSession.title })).toBeTruthy()
  })

  it('renders the footer and resizer on desktop and omits both in the mobile drawer', () => {
    const { onCollapse, ...drawerProps } = props()
    const view = render(<WorkspaceRail {...drawerProps} />)
    expect(view.container.querySelector('.rail-account')).toBeNull()
    expect(view.container.querySelector('.rail-resizer')).toBeNull()

    view.rerender(<WorkspaceRail {...drawerProps} onCollapse={onCollapse} />)
    const footer = view.container.querySelector<HTMLElement>('.rail-account')!
    expect(within(footer).getByRole('button', { name: '收起工作区导航' })).toBeTruthy()
    expect(view.container.querySelector('.rail-resizer')).toBe(screen.getByRole('separator', { name: '调整工作区导航宽度' }))
  })

  it('resizes by keyboard, restores the saved width on mount, and resets to 280px on double-click', () => {
    const storageKey = 'forkself:rail-width'
    const current = props()
    const renderRail = () => render(<WorkspaceRail {...current} />)
    window.localStorage.removeItem(storageKey)

    try {
      const view = renderRail()
      const separator = screen.getByRole('separator', { name: '调整工作区导航宽度' })
      const rail = screen.getByRole('complementary', { name: '工作区导航' })
      expect(separator.tabIndex).toBe(0)
      expect(separator.getAttribute('aria-orientation')).toBe('vertical')
      expect(separator.getAttribute('aria-valuenow')).toBe('280')

      for (const [key, width] of [['ArrowRight', '296'], ['ArrowLeft', '280'], ['Home', '220'], ['End', '420']]) {
        fireEvent.keyDown(separator, { key })
        expect(separator.getAttribute('aria-valuenow')).toBe(width)
        expect(rail.style.getPropertyValue('--rail-width')).toBe(`${width}px`)
        expect(window.localStorage.getItem(storageKey)).toBe(width)
      }

      view.unmount()
      renderRail()
      const restored = screen.getByRole('separator', { name: '调整工作区导航宽度' })
      expect(restored.getAttribute('aria-valuenow')).toBe('420')
      fireEvent.doubleClick(restored)
      expect(restored.getAttribute('aria-valuenow')).toBe('280')
      expect(window.localStorage.getItem(storageKey)).toBe('280')
    } finally {
      window.localStorage.removeItem(storageKey)
    }
  })

  it('uses friendly harnessLabel in session titles, shows sync error hint, and shows empty search state even with remote devices', () => {
    const remoteApi = new PlatformApi('https://controller.example')
    vi.spyOn(remoteApi, 'currentUser', 'get').mockReturnValue({ id: 'user-1', email: 'owner@example.com', name: 'Owner' })
    const remote = {
      api: remoteApi,
      identity: 'owner:1',
      enabled: true,
      devices: [{ id: 'ssh-1', type: 'ssh' as const, name: 'Prod Box', endpoint: 'ssh://prod.example', version: 1, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }],
      sessions: [],
      loaded: true,
      error: undefined,
      settings: {},
      queries: {},
      setup: null,
      trust: null,
      dirty: false,
      eligible: () => [],
      updateSession: vi.fn(),
      isDeleted: () => false,
      deleteSession: vi.fn(async () => {}),
      endSession: vi.fn(async () => {}),
      readSettings: vi.fn(async () => ({ deviceId: 'ssh-1', version: 1 })),
      saveSettings: vi.fn(async () => {}),
      approveTrust: vi.fn(async () => {}),
      start: vi.fn(async () => { throw new Error('unused') }),
      query: vi.fn(async () => ({ sampledAt: '2026-11-28T00:00:00Z', partial: false })),
      action: vi.fn(async () => ({ id: 'op', deviceId: 'ssh-1', kind: 'scale' as const, status: 'succeeded' as const, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' })),
      refresh: vi.fn(),
      configure: vi.fn(),
      setTrust: vi.fn(),
      markDirty: vi.fn(),
      closeSetup: vi.fn(),
      closeTrust: vi.fn(),
    }
    render(<WorkspaceRail {...props()} error remote={remote} />)
    expect(screen.getByText('工作区同步异常，显示内容可能不是最新。')).toBeTruthy()
    const firstLink = screen.getByRole('button', { name: firstSession.title })
    expect(firstLink.getAttribute('title')).toBeNull()
    expect(firstLink.getAttribute('data-tooltip')).toBeNull()

    const input = screen.getByLabelText('搜索工作区')
    fireEvent.change(input, { target: { value: 'Prod Box' } })
    expect(screen.queryByText('没有匹配的工作区资源')).toBeNull()

    fireEvent.change(input, { target: { value: 'completely-unmatched-query' } })
    expect(screen.getByText('没有匹配的工作区资源')).toBeTruthy()
  })

  it('blocks queued messages from being archived via the rail and hides actions for non-owners', () => {
    const onArchiveSession = vi.fn()
    render(
      <WorkspaceRail {...props()} sessions={[{ ...firstSession, queuedInboxCount: 2 }, secondSession]}
        canControlSession={item => item.id === firstSession.id} onArchiveSession={onArchiveSession} />,
    )
    fireEvent.click(screen.getByRole('button', { name: `${firstSession.title} 打开方式` }))
    const blocked = screen.getByRole('menuitem', { name: '归档对话（有排队消息）' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    fireEvent.click(blocked)
    expect(onArchiveSession).not.toHaveBeenCalled()
    fireEvent.keyDown(blocked, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: `${secondSession.title} 打开方式` }))
    expect(screen.getByRole('menuitem', { name: '在新工作区打开' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /归档/ })).toBeNull()
  })

  it('offers to end and archive idle sessions while keeping direct archive for terminal sessions', () => {
    const onArchiveSession = vi.fn()
    const onUnarchiveSession = vi.fn()
    const archivedSession: Session = { ...firstSession, id: 'session-archived', title: '历史归档会话', archivedAt: '2026-11-30T08:00:00Z' }
    const ended: Session = { ...firstSession, id: 'ended', title: '已中断会话', status: 'interrupted' }
    render(
      <WorkspaceRail
        {...props()}
        sessions={[firstSession, ended, archivedSession]}
        onArchiveSession={onArchiveSession}
        onUnarchiveSession={onUnarchiveSession}
      />,
    )

    // Archived session is hidden from active list and collapsed inside 已归档
    expect(screen.queryByRole('button', { name: archivedSession.title })).toBeNull()
    const archivedToggle = screen.getByRole('button', { name: /已归档/ })
    expect(archivedToggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: `${ended.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '归档对话' }))
    expect(onArchiveSession).toHaveBeenCalledExactlyOnceWith(ended)

    fireEvent.click(screen.getByRole('button', { name: `${firstSession.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '结束并归档' }))
    expect(onArchiveSession).toHaveBeenLastCalledWith(firstSession)

    // Expanding archived section reveals archived item and unarchive action
    fireEvent.click(archivedToggle)
    expect(archivedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: archivedSession.title })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `${archivedSession.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '取消归档' }))
    expect(onUnarchiveSession).toHaveBeenCalledExactlyOnceWith(archivedSession)

    // Collapsing again and searching reveals archived matches automatically
    fireEvent.click(archivedToggle)
    expect(screen.queryByRole('button', { name: archivedSession.title })).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索工作区'), { target: { value: '历史归档' } })
    expect(screen.getByRole('button', { name: archivedSession.title })).toBeTruthy()
  })

  it('exposes permanent delete on archived sessions and clear-all action on the 已归档 group', () => {
    const onDeleteSession = vi.fn()
    const onPurgeArchivedSessions = vi.fn()
    const archivedSession: Session = { ...firstSession, id: 'session-archived', title: '可删归档会话', archivedAt: '2026-11-30T08:00:00Z' }
    render(
      <WorkspaceRail
        {...props()}
        sessions={[firstSession, archivedSession]}
        onDeleteSession={onDeleteSession}
        onPurgeArchivedSessions={onPurgeArchivedSessions}
      />,
    )

    // Active session menu does not expose 永久删除
    fireEvent.click(screen.getByRole('button', { name: `${firstSession.title} 打开方式` }))
    expect(screen.queryByRole('menuitem', { name: '永久删除' })).toBeNull()

    // 已归档 group exposes 清空已归档
    fireEvent.click(screen.getByRole('button', { name: '已归档操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '清空已归档' }))
    expect(onPurgeArchivedSessions).toHaveBeenCalledExactlyOnceWith([archivedSession])

    // Expanding 已归档 reveals 永久删除 on the archived item
    fireEvent.click(screen.getByRole('button', { name: /^已归档\s*1$/ }))
    fireEvent.click(screen.getByRole('button', { name: `${archivedSession.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '永久删除' }))
    expect(onDeleteSession).toHaveBeenCalledExactlyOnceWith(archivedSession)
  })

  it('uses saved all-selected icon filters (项目 / 机器 / 归档) over a unified headerless tree and groups split actions into a submenu', async () => {
    const current = props()
    const projectSession: Session = { ...firstSession, id: 'session-proj', projectId: project.id, title: '项目内实现任务' }
    const personalSession: Session = { ...secondSession, id: 'session-personal', projectId: undefined, title: '个人临时排查' }
    const archivedSession: Session = { ...firstSession, id: 'session-arch', title: '归档旧会话', archivedAt: '2026-11-30T08:00:00Z' }
    const view = render(<WorkspaceRail {...current} sessions={[projectSession, personalSession, archivedSession]} />)

    // Headerless unified tree: no section titles like 项目 or 会话
    expect(view.container.querySelector('.rail-group-header')).toBeNull()
    expect(view.container.querySelector('.resource-section-title')).toBeNull()

    const filterGroup = screen.getByRole('group', { name: '工作区显示筛选' })
    expect(filterGroup).toBeTruthy()
    const projectFilter = screen.getByRole('button', { name: '展示项目' })
    const machineFilter = screen.getByRole('button', { name: '展示机器' })
    const archivedFilter = screen.getByRole('button', { name: '展示归档' })
    expect(projectFilter.getAttribute('aria-pressed')).toBe('true')
    expect(machineFilter.getAttribute('aria-pressed')).toBe('true')
    expect(archivedFilter.getAttribute('aria-pressed')).toBe('true')
    expect(projectFilter.getAttribute('title')).toBeNull()
    expect(projectFilter.getAttribute('data-tooltip')).toBeNull()
    fireEvent.mouseEnter(projectFilter)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseLeave(projectFilter)

    // The same conversation opens from either entry point.
    const projectGroup = within(screen.getByRole('group', { name: `${project.name} 的会话` }))
    const machineGroup = within(screen.getByRole('group', { name: `${firstMachine.name} 的会话` }))
    const projectLink = projectGroup.getByRole('button', { name: projectSession.title })
    const machineLink = machineGroup.getByRole('button', { name: projectSession.title })
    expect(projectLink.getAttribute('aria-describedby')).not.toBe(machineLink.getAttribute('aria-describedby'))
    fireEvent.click(projectLink)
    fireEvent.click(machineLink)
    expect(current.onOpen.mock.calls).toEqual([
      [{ kind: 'session', sessionId: projectSession.id }],
      [{ kind: 'session', sessionId: projectSession.id }],
    ])
    current.onOpen.mockClear()
    expect(screen.getAllByRole('button', { name: personalSession.title })).toHaveLength(1)
    expect(screen.getByRole('button', { name: /已归档/ })).toBeTruthy()

    // Clicking project row defaults to creating a new project chat; detail button opens project overview
    fireEvent.click(screen.getByRole('button', { name: project.name }))
    expect(current.onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'new', projectId: project.id })
    fireEvent.click(screen.getByRole('button', { name: `查看 ${project.name} 详情` }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'project', projectId: project.id })
    expect(screen.getAllByRole('button', { name: projectSession.title })).toHaveLength(2)

    // Folding project group via expander hides its sessions while keeping machine sessions visible
    fireEvent.click(screen.getByRole('button', { name: `收起 ${project.name}` }))
    expect(screen.getByRole('button', { name: projectSession.title })).toBe(machineLink)
    expect(screen.getByRole('button', { name: personalSession.title })).toBeTruthy()
    expect(current.onOpen).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: `展开 ${project.name}` }))
    expect(screen.getAllByRole('button', { name: projectSession.title })).toHaveLength(2)

    // Toggling off 展示归档 hides the 已归档 tree node; toggling back reveals it
    fireEvent.click(archivedFilter)
    expect(archivedFilter.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: /已归档/ })).toBeNull()
    fireEvent.click(archivedFilter)
    expect(screen.getByRole('button', { name: /已归档/ })).toBeTruthy()

    // Hiding projects leaves the machine entry intact.
    fireEvent.click(projectFilter)
    expect(projectFilter.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: project.name })).toBeNull()
    expect(screen.getByRole('button', { name: projectSession.title })).toBe(machineLink)

    // Session menu groups directional splits inside 分屏打开 submenu
    fireEvent.click(screen.getByRole('button', { name: `${personalSession.title} 打开方式` }))
    expect(screen.queryByRole('menuitem', { name: '在右侧打开' })).toBeNull()
    const splitSubTrigger = screen.getByRole('menuitem', { name: '分屏打开' })
    fireEvent.mouseEnter(splitSubTrigger)
    fireEvent.click(await screen.findByRole('menuitem', { name: '在右侧打开' }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'session', sessionId: personalSession.id }, 'right')
  })

  it('keeps the child count before the status slot as a parent becomes idle', () => {
    const current = props()
    const children = Array.from({ length: 12 }, (_, index) => ({
      ...firstSession, id: `child-${index}`, title: `子会话 ${index}`, parentSessionId: firstSession.id,
    }))
    const view = render(<WorkspaceRail {...current} sessions={[{ ...firstSession, status: 'running' }, ...children]} />)
    const parent = screen.getByRole('button', { name: firstSession.title })
    expect(parent.querySelector('.nav-tree-count')?.textContent).toBe('12')
    expect(parent.querySelector('.nav-tree-count + .session-activity .session-working')).toBeTruthy()

    view.rerender(<WorkspaceRail {...current} sessions={[firstSession, ...children]} />)
    expect(parent.querySelector('.nav-tree-count + .session-activity:empty')).toBeTruthy()
  })

  it.each(['running', 'unread', 'selected'] as const)('opens the entire ancestor chain when a grandchild becomes %s', (activity) => {
    const current = props()
    const child = { ...firstSession, id: 'child', title: '一级委派', parentSessionId: firstSession.id, delegationDepth: 1 }
    const grandchild = { ...firstSession, id: 'grandchild', title: '二级委派', parentSessionId: child.id, delegationDepth: 2 }
    const view = render(<WorkspaceRail {...current} sessions={[grandchild, child, firstSession]} />)
    const root = screen.getByRole('button', { name: firstSession.title })
    expect(root.querySelector('.nav-tree-count')?.textContent).toBe('1')
    expect(screen.queryByRole('button', { name: child.title })).toBeNull()
    expect(screen.queryByRole('button', { name: grandchild.title })).toBeNull()

    view.rerender(
      <WorkspaceRail
        {...current}
        sessions={[activity === 'running' ? { ...grandchild, status: 'running' } : grandchild, child, firstSession]}
        unreadSessionIds={activity === 'unread' ? new Set([grandchild.id]) : undefined}
        selected={activity === 'selected' ? { kind: 'session', sessionId: grandchild.id } : current.selected}
      />,
    )

    const children = within(screen.getByRole('group', { name: `${firstSession.title} 的子会话` }))
    expect(children.getByRole('button', { name: child.title }).querySelector('.nav-tree-count')?.textContent).toBe('1')
    const grandchildren = within(children.getByRole('group', { name: `${child.title} 的子会话` }))
    const leaf = grandchildren.getByRole('button', { name: grandchild.title })
    expect(leaf.querySelector('.nav-tree-count')).toBeNull()
    if (activity === 'running') expect(leaf.querySelector('.session-working')).toBeTruthy()
    if (activity === 'unread') expect(leaf.querySelector('.session-unread-dot')).toBeTruthy()
    if (activity === 'selected') expect(leaf.getAttribute('aria-current')).toBe('page')
  })

  it('groups parent-child delegated sessions with collapse/expand, auto-expands busy/unread/selected children, keeps orphans visible, and exposes handoff menu item', () => {
    const onHandoffSession = vi.fn()
    const parentSession: Session = { ...firstSession, id: 'sess-parent', projectId: project.id, title: '主控开发会话', status: 'idle' }
    const idleChild: Session = { ...firstSession, id: 'sess-child-1', projectId: project.id, parentSessionId: parentSession.id, delegationDepth: 1, title: '已完成子任务', status: 'idle' }
    const crossMachineChild: Session = { ...secondSession, id: 'sess-child-2', projectId: project.id, parentSessionId: parentSession.id, delegationDepth: 1, routedCrossMachine: true, title: '跨机验证子任务', status: 'idle' }
    const archivedParent: Session = { ...firstSession, id: 'sess-archived-parent', title: '已归档父会话', archivedAt: '2026-11-30T08:00:00Z' }
    const orphanChild: Session = { ...firstSession, id: 'sess-orphan-child', parentSessionId: archivedParent.id, delegationDepth: 1, title: '独立可见子任务', status: 'idle' }

    const current = props()
    const view = render(
      <WorkspaceRail
        {...current}
        sessions={[parentSession, idleChild, crossMachineChild, archivedParent, orphanChild]}
        onHandoffSession={onHandoffSession}
      />,
    )

    // A remote child remains reachable on its own machine even when its project parent is folded.
    const projectGroup = within(screen.getByRole('group', { name: `${project.name} 的会话` }))
    const local = within(screen.getByRole('group', { name: `${firstMachine.name} 的会话` }))
    const remote = within(screen.getByRole('group', { name: `${secondMachine.name} 的会话` }))
    expect(screen.queryByRole('button', { name: idleChild.title })).toBeNull()
    expect(projectGroup.queryByRole('button', { name: crossMachineChild.title })).toBeNull()
    expect(remote.getByRole('button', { name: crossMachineChild.title })).toBeTruthy()
    expect(local.queryByRole('button', { name: crossMachineChild.title })).toBeNull()
    expect(screen.getByRole('button', { name: orphanChild.title })).toBeTruthy()

    const toggle = screen.getByRole('button', { name: `展开 ${parentSession.title} 的 2 个子会话` })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(projectGroup.getByRole('button', { name: idleChild.title })).toBeTruthy()
    expect(local.queryByRole('button', { name: idleChild.title })).toBeNull()
    expect(projectGroup.getByRole('button', { name: crossMachineChild.title })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `收起 ${parentSession.title} 的 2 个子会话` }))
    expect(screen.queryByRole('button', { name: idleChild.title })).toBeNull()

    // Auto-expands when child becomes running
    view.rerender(
      <WorkspaceRail
        {...current}
        sessions={[parentSession, { ...idleChild, status: 'running' }, crossMachineChild, archivedParent, orphanChild]}
        onHandoffSession={onHandoffSession}
      />,
    )
    expect(screen.getAllByRole('button', { name: idleChild.title })).toHaveLength(2)

    // Auto-expands when child has unread results
    view.rerender(
      <WorkspaceRail
        {...current}
        sessions={[parentSession, idleChild, crossMachineChild, archivedParent, orphanChild]}
        unreadSessionIds={new Set([idleChild.id])}
        onHandoffSession={onHandoffSession}
      />,
    )
    expect(screen.getAllByRole('button', { name: idleChild.title })).toHaveLength(2)

    // Auto-expands when child is selected
    view.rerender(
      <WorkspaceRail
        {...current}
        sessions={[parentSession, idleChild, crossMachineChild, archivedParent, orphanChild]}
        selected={{ kind: 'session', sessionId: idleChild.id }}
        onHandoffSession={onHandoffSession}
      />,
    )
    expect(screen.getAllByRole('button', { name: idleChild.title })).toHaveLength(2)

    // Toggling off 展示项目 scopes sessions per machine: crossMachineChild appears independently on machine-b while machine-a groups idleChild under parentSession
    fireEvent.click(screen.getByRole('button', { name: '展示项目' }))
    expect(screen.getByRole('button', { name: `收起 ${parentSession.title} 的 1 个子会话` })).toBeTruthy()
    expect(screen.getByRole('button', { name: crossMachineChild.title })).toBeTruthy()

    // Handoff action appears in active session menu and invokes onHandoffSession
    fireEvent.click(screen.getByRole('button', { name: `${parentSession.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '交接到新会话…' }))
    expect(onHandoffSession).toHaveBeenCalledExactlyOnceWith(parentSession)

    // Archived session menu does not show handoff action
    fireEvent.click(screen.getByRole('button', { name: /已归档/ }))
    fireEvent.click(screen.getByRole('button', { name: `${archivedParent.title} 打开方式` }))
    expect(screen.queryByRole('menuitem', { name: '交接到新会话…' })).toBeNull()
  })

  it('pins multi-level project resident agents above ordinary sessions, deduplicates activeSessionId, nests child workers beneath the agent, and isolates system guardians to site admins', async () => {
    const routerActiveSession: Session = {
      ...firstSession,
      id: 'sess-router-active',
      projectId: project.id,
      title: '项目总 Router（第 1 代）',
      role: 'superagent',
      residentAgentId: 'agt-router',
      residentEpoch: 1,
    }
    const healerActiveSession: Session = {
      ...firstSession,
      id: 'sess-healer-active',
      projectId: project.id,
      title: '排障自愈专家（第 2 代）',
      role: 'superagent',
      residentAgentId: 'agt-healer',
      residentEpoch: 2,
    }
    const delegatedWorker: Session = {
      ...firstSession,
      id: 'sess-worker-fix',
      projectId: project.id,
      parentSessionId: healerActiveSession.id,
      delegationDepth: 1,
      title: '修复 CI 超时 worker',
      status: 'running',
      worktree: true,
    }
    const ordinaryProjectSession: Session = {
      ...firstSession,
      id: 'sess-ordinary',
      projectId: project.id,
      title: '普通研发对话',
    }

    const agents: ResidentAgent[] = [
      {
        id: 'agt-sys-guard',
        scope: 'system',
        ownerId: 'admin-1',
        name: '平台集群守护',
        roleKind: 'healer',
        enabled: true,
        sortOrder: 0,
        epoch: 1,
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'agt-personal-butler',
        scope: 'personal',
        ownerId: 'user-1',
        name: '个人运维管家',
        roleKind: 'specialist',
        enabled: true,
        sortOrder: 0,
        epoch: 1,
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'agt-router',
        scope: 'project',
        projectId: project.id,
        ownerId: 'user-1',
        name: '项目总 Router',
        roleKind: 'router',
        enabled: true,
        sortOrder: 0,
        epoch: 1,
        activeSessionId: routerActiveSession.id,
        createdAt: '2026-12-07T00:00:00Z',
        updatedAt: '2026-12-07T00:00:00Z',
      },
      {
        id: 'agt-healer',
        scope: 'project',
        projectId: project.id,
        ownerId: 'user-1',
        parentAgentId: 'agt-router',
        name: '排障自愈专家',
        roleKind: 'healer',
        enabled: false,
        sortOrder: 10,
        epoch: 2,
        activeSessionId: healerActiveSession.id,
        createdAt: '2026-12-07T00:01:00Z',
        updatedAt: '2026-12-07T00:01:00Z',
      },
    ]

    const onOpenResidentAgent = vi.fn()
    const onRolloverResidentAgent = vi.fn()
    const onCreateResidentAgent = vi.fn()
    const base = props()

    // 1. Non-admin user MUST NOT see 系统守护 or system-scoped resident agents
    const view = render(
      <WorkspaceRail
        {...base}
        user={{ ...base.user, isSiteAdmin: false }}
        sessions={[routerActiveSession, healerActiveSession, delegatedWorker, ordinaryProjectSession]}
        residentAgents={agents}
        onOpenResidentAgent={onOpenResidentAgent}
        onRolloverResidentAgent={onRolloverResidentAgent}
        onCreateResidentAgent={onCreateResidentAgent}
      />,
    )

    expect(screen.queryByRole('button', { name: '系统守护' })).toBeNull()
    expect(screen.queryByRole('button', { name: '平台集群守护' })).toBeNull()
    expect(screen.getByRole('button', { name: '个人运维管家' })).toBeTruthy()

    // Project pinned resident tree renders above ordinary session; activeSessionId is NOT duplicated
    const routerBtn = screen.getByRole('button', { name: '项目总 Router' })
    const healerBtn = screen.getByRole('button', { name: '排障自愈专家' })
    const projectGroup = within(screen.getByRole('group', { name: `${project.name} 的会话` }))
    const workerBtn = projectGroup.getByRole('button', { name: delegatedWorker.title })
    const ordinaryBtn = projectGroup.getByRole('button', { name: ordinaryProjectSession.title })

    expect(projectGroup.queryByRole('button', { name: routerActiveSession.title })).toBeNull()
    expect(projectGroup.queryByRole('button', { name: healerActiveSession.title })).toBeNull()
    expect(projectGroup.getAllByRole('button', { name: delegatedWorker.title })).toHaveLength(1)
    const machineGroup = within(screen.getByRole('group', { name: `${firstMachine.name} 的会话` }))
    expect(machineGroup.getByRole('button', { name: healerActiveSession.title })).toBeTruthy()
    expect(machineGroup.getByRole('button', { name: delegatedWorker.title })).toBeTruthy()

    // Verify ordering: Router precedes ordinary session; worker is nested under healer
    expect(Boolean(routerBtn.compareDocumentPosition(ordinaryBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    const healerGroup = screen.getByRole('group', { name: '排障自愈专家 的下级分身与子会话' })
    expect(within(healerGroup).getByRole('button', { name: delegatedWorker.title })).toBe(workerBtn)
    expect(healerBtn.textContent).toContain('已暂停')

    // Click resident agent -> invokes onOpenResidentAgent
    fireEvent.click(routerBtn)
    expect(onOpenResidentAgent).toHaveBeenCalledWith(agents[2], undefined)

    // Action menu exposes rollover
    fireEvent.click(screen.getByRole('button', { name: '项目总 Router 操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '开启新对话' }))
    expect(onRolloverResidentAgent).toHaveBeenCalledWith(agents[2])

    // 2. Site admin sees 系统守护 at top with system guardian node
    view.rerender(
      <WorkspaceRail
        {...base}
        user={{ ...base.user, isSiteAdmin: true }}
        sessions={[routerActiveSession, healerActiveSession, delegatedWorker, ordinaryProjectSession]}
        residentAgents={agents}
        onOpenResidentAgent={onOpenResidentAgent}
        onRolloverResidentAgent={onRolloverResidentAgent}
        onCreateResidentAgent={onCreateResidentAgent}
      />,
    )
    expect(screen.getByRole('button', { name: '系统守护' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '平台集群守护' })).toBeTruthy()
  })

  it('distinguishes the project coordinator and specialist by icon without repeated role badges', () => {
    const base: ResidentAgent = {
      id: 'lead', name: '青禾', scope: 'project', projectId: project.id, ownerId: project.ownerId, roleKind: 'router',
      enabled: true, sortOrder: 0, epoch: 1, createdAt: project.createdAt, updatedAt: project.updatedAt,
    }
    const { container } = render(<WorkspaceRail {...props()} residentAgents={[
      { ...base, id: 'other', name: '分发助手', sortOrder: 2 },
      { ...base, id: 'worker', name: '林屿', roleKind: 'specialist', sortOrder: 1 },
      base,
    ]} />)
    const lead = screen.getByRole('button', { name: '青禾' })
    const worker = screen.getByRole('button', { name: '林屿' })
    expect(lead.querySelector('.nav-tree-icon .lucide-network')).toBeTruthy()
    expect(worker.querySelector('.nav-tree-icon .lucide-bot')).toBeTruthy()
    expect(description(lead)).toContain('项目总控 · 状态：待命')
    expect(description(worker)).toContain('领域专家 · 状态：待命')
    expect(container.querySelector('.resident-role-tag')).toBeNull()
    const search = screen.getByLabelText('搜索工作区')
    fireEvent.change(search, { target: { value: '分发助手' } })
    expect(description(screen.getByRole('button', { name: '分发助手' }))).toContain('路由分发')
    fireEvent.change(search, { target: { value: '总控' } })
    expect(screen.getByRole('button', { name: '青禾' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '分发助手' })).toBeNull()
  })

  it('labels held sessions and active roles without showing them as idle', () => {
    const role: ResidentAgent = {
      id: 'helper', scope: 'personal', ownerId: 'user-1', name: '巡检', roleKind: 'specialist',
      enabled: true, sortOrder: 0, epoch: 1, activeSessionId: secondSession.id,
      createdAt: secondSession.createdAt, updatedAt: secondSession.updatedAt,
    }
    render(<WorkspaceRail {...props()} sessions={[
      { ...firstSession, accountFailureHold: true },
      { ...secondSession, status: 'idle', accountFailureHold: true, residentAgentId: role.id, residentEpoch: 1 },
    ]} residentAgents={[role]} />)
    for (const name of [role.name, firstSession.title]) {
      expect(description(screen.getByRole('button', { name }))).toContain('状态：账号受限')
    }
  })

  describe('session-scoped resident management', () => {
    const owned = { ...firstSession, ownerId: 'user-1', projectId: project.id, workspaceId: 'workspace-a' }
    function showMenu(title: string) {
      fireEvent.contextMenu(screen.getAllByRole('button', { name: title })[0].closest('.nav-tree-row')!)
    }

    beforeEach(() => {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
      Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    })

    it('keeps the original parent and limits delegated conversations to self-promotion', async () => {
      const child = { ...owned, status: 'running' as const, title: '核对岗位', id: 'child', parentSessionId: owned.id, delegationDepth: 1 }
      const create = vi.fn()
      const grant = vi.fn().mockResolvedValue(undefined)
      render(<WorkspaceRail {...props()} sessions={[owned, child]} onCreateResidentAgent={create} onSetResidentManagement={grant} />)
      showMenu(child.title)
      fireEvent.click(await screen.findByRole('menuitem', { name: '设为分身' }))
      expect(create).toHaveBeenCalledWith({ scope: 'project', projectId: project.id, bindSession: child })
      showMenu(child.title)
      fireEvent.click(await screen.findByRole('menuitem', { name: '允许管理分身…' }))
      expect(screen.getByText(/子会话只能将自己设为分身/)).toBeTruthy()
      expect(screen.queryByText(/工作区创建/)).toBeNull()
      expect(grant).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '允许' }))
      await waitFor(() => expect(grant).toHaveBeenCalledExactlyOnceWith(child.id, true))
    })

    it('explains the scope, allows cancellation, and reports a rejected grant', async () => {
      const grant = vi.fn().mockRejectedValue(new Error('工作区不可用'))
      render(<WorkspaceRail {...props()} sessions={[owned]} onSetResidentManagement={grant} />)
      showMenu(owned.title)
      fireEvent.click(await screen.findByRole('menuitem', { name: '允许管理分身…' }))
      expect(screen.getByText(/直接派发的同项目/)).toBeTruthy()
      expect(screen.getByText(/已就绪的工作区/)).toBeTruthy()
      expect(screen.getByText(/交接后的新对话都不会继承/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '取消' }))
      expect(grant).not.toHaveBeenCalled()
      showMenu(owned.title)
      fireEvent.click(await screen.findByRole('menuitem', { name: '允许管理分身…' }))
      fireEvent.click(screen.getByRole('button', { name: '允许' }))
      expect(await screen.findByText(/工作区不可用/)).toBeTruthy()
    })

    it('targets the current conversation of an existing role without offering another binding', async () => {
      const role: ResidentAgent = {
        id: 'helper', scope: 'project', projectId: project.id, ownerId: owned.ownerId, name: '日常巡检', roleKind: 'specialist',
        enabled: true, sortOrder: 0, epoch: 1, activeSessionId: owned.id, createdAt: owned.createdAt, updatedAt: owned.updatedAt,
      }
      const current = { ...owned, residentAgentId: role.id, residentEpoch: 1 }
      const grant = vi.fn().mockResolvedValue(undefined)
      render(<WorkspaceRail {...props()} sessions={[current]} residentAgents={[role]}
        onCreateResidentAgent={vi.fn()} onSetResidentManagement={grant} />)
      showMenu(current.title)
      expect(await screen.findByRole('menuitem', { name: '允许管理分身…' })).toBeTruthy()
      showMenu(role.name)
      expect(screen.queryByRole('menuitem', { name: '设为分身' })).toBeNull()
      fireEvent.click(await screen.findByRole('menuitem', { name: '允许管理分身…' }))
      expect(screen.queryByText(/将自己设为分身/)).toBeNull()
      expect(screen.getByText(/已就绪的工作区/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '允许' }))
      await waitFor(() => expect(grant).toHaveBeenCalledExactlyOnceWith(current.id, true))
    })

    it('disables a pending grant if the conversation was already bound in another window', async () => {
      const grant = vi.fn()
      const current = props()
      const view = render(<WorkspaceRail {...current} sessions={[owned]} onSetResidentManagement={grant} />)
      showMenu(owned.title)
      fireEvent.click(await screen.findByRole('menuitem', { name: '允许管理分身…' }))
      view.rerender(<WorkspaceRail {...current} sessions={[{ ...owned, residentAgentId: 'bound' }]} onSetResidentManagement={grant} />)
      expect(screen.getByText(/绑定或权限已变化/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '允许' }))
      expect(grant).not.toHaveBeenCalled()
    })

    it('can revoke from an active resident after restrictions change', async () => {
      const role: ResidentAgent = {
        id: 'helper', scope: 'personal', ownerId: owned.ownerId, name: '日常巡检', roleKind: 'specialist',
        enabled: true, sortOrder: 0, epoch: 1, activeSessionId: owned.id, createdAt: owned.createdAt, updatedAt: owned.updatedAt,
      }
      const current = { ...firstSession, ownerId: owned.ownerId, residentAgentId: role.id, residentEpoch: 1,
        residentManagement: true, residentManagementRestricted: true }
      const grant = vi.fn().mockResolvedValue(undefined)
      render(<WorkspaceRail {...props()} sessions={[current]} residentAgents={[role]} onSetResidentManagement={grant} />)
      showMenu(role.name)
      fireEvent.click(await screen.findByRole('menuitem', { name: '撤销分身管理权限' }))
      expect(screen.getByText(/已有分身和对话都会保留/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '撤销权限' }))
      await waitFor(() => expect(grant).toHaveBeenCalledExactlyOnceWith(current.id, false))
    })

    it.each([
      { projects: [{ ...project, myRole: 'editor' as const }] },
      { machines: [{ ...firstMachine, kind: 'kubernetes_cluster' as const }] },
      { isLegacy: true },
    ])('rejects grants outside managed projects and standalone nodes %j', async (changes) => {
      render(<WorkspaceRail {...props()} {...changes} sessions={[owned]}
        onCreateResidentAgent={vi.fn()} onSetResidentManagement={vi.fn()} />)
      showMenu(owned.title)
      await screen.findByRole('menu')
      expect(screen.queryByRole('menuitem', { name: '设为分身' })).toBeNull()
      expect(screen.queryByRole('menuitem', { name: '允许管理分身…' })).toBeNull()
    })

    it.each([
      { ownerId: 'someone-else' }, { shared: true }, { residentManagementRestricted: true },
      { caseRole: 'legacy' }, { residentScope: 'system' as const }, { status: 'closing' as const },
    ])('hides new bindings and grants for ineligible sessions %j', async (changes) => {
      render(<WorkspaceRail {...props()} sessions={[{ ...owned, ...changes }]}
        onCreateResidentAgent={vi.fn()} onSetResidentManagement={vi.fn()} />)
      showMenu(owned.title)
      await screen.findByRole('menu')
      expect(screen.queryByRole('menuitem', { name: '设为分身' })).toBeNull()
      expect(screen.queryByRole('menuitem', { name: '允许管理分身…' })).toBeNull()
    })
  })

  it('opens the personal timer list without selecting a project and links back to its last run', async () => {
    const current = props()
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    const personalApi = new PlatformApi('https://controller.example', 'test-owner-token')
    const list = vi.spyOn(personalApi, 'projectTimers').mockResolvedValue([{
      id: 'once', projectId: '', targetId: firstSession.id, targetKind: 'session', executionMode: 'wake',
      message: '跟进个人事项', lastSessionId: firstSession.id, status: 'completed',
      at: firstSession.createdAt, createdAt: firstSession.createdAt, updatedAt: firstSession.updatedAt,
    }])
    render(<WorkspaceRail {...current} api={personalApi} onCreateResidentAgent={vi.fn()} />)
    expect(screen.getByRole('button', { name: '我的分身' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '创建分身' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '个人定时任务' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看上次会话' }))
    expect(list).toHaveBeenCalledWith('', expect.anything())
    expect(current.onOpen).toHaveBeenCalledWith({ kind: 'session', sessionId: firstSession.id })
  })

  it('keeps the original conversation when promoting it and never reopens a predecessor as the current role', async () => {
    const current = props()
    const previous: Session = { ...secondSession, residentAgentId: 'assistant', residentEpoch: 1, title: '第一轮' }
    const role: ResidentAgent = {
      id: 'assistant', scope: 'personal', ownerId: current.user.id, name: '我的管家', roleKind: 'router',
      enabled: true, sortOrder: 0, epoch: 2, activeSessionId: 'still-loading',
      createdAt: previous.createdAt, updatedAt: previous.updatedAt,
    }
    const create = vi.fn()
    const open = vi.fn()
    render(<WorkspaceRail {...current} sessions={[firstSession, previous]} residentAgents={[role]}
      onCreateResidentAgent={create} onOpenResidentAgent={open} />)
    fireEvent.contextMenu(screen.getByRole('button', { name: firstSession.title }).closest('.nav-tree-row')!)
    fireEvent.click(await screen.findByRole('menuitem', { name: '设为分身' }))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'personal', bindSession: firstSession }))
    fireEvent.click(screen.getByRole('button', { name: role.name }))
    expect(open).toHaveBeenCalledWith(role, undefined)
    fireEvent.click(screen.getByRole('button', { name: '我的管家 操作' }))
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: '历史对话' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /第一轮/ }))
    expect(current.onOpen).toHaveBeenCalledWith({ kind: 'session', sessionId: previous.id })
  })

  it('aligns resident agents with newer live residentEpoch sessions, nests their child workers, and displays hibernated state', () => {
    const liveEpoch2Session: Session = {
      ...firstSession,
      id: 'sess-router-epoch-2',
      projectId: project.id,
      title: '总路由（后台换代第 2 代）',
      role: 'superagent',
      residentAgentId: 'agt-router-live',
      residentEpoch: 2,
      hibernated: true,
    }
    const workerUnderEpoch2: Session = {
      ...firstSession,
      id: 'sess-worker-epoch-2',
      projectId: project.id,
      parentSessionId: liveEpoch2Session.id,
      delegationDepth: 1,
      title: '第 2 代派生子任务',
      status: 'running',
    }
    const staleAgent: ResidentAgent = {
      id: 'agt-router-live',
      scope: 'project',
      projectId: project.id,
      ownerId: 'user-1',
      name: '项目总 Router',
      roleKind: 'router',
      enabled: true,
      sortOrder: 0,
      epoch: 1,
      activeSessionId: 'sess-old-epoch-1',
      activeSessionStatus: 'idle',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const hibernatedSlotWithoutSession: ResidentAgent = {
      id: 'agt-healer-sleep',
      scope: 'project',
      projectId: project.id,
      ownerId: 'user-1',
      name: '休眠自愈专家',
      roleKind: 'healer',
      enabled: true,
      sortOrder: 10,
      epoch: 1,
      activeSessionStatus: 'hibernated',
      createdAt: '2026-12-07T00:01:00Z',
      updatedAt: '2026-12-07T00:01:00Z',
    }

    const onOpenResidentAgent = vi.fn()
    render(
      <WorkspaceRail
        {...props()}
        sessions={[liveEpoch2Session, workerUnderEpoch2]}
        residentAgents={[staleAgent, hibernatedSlotWithoutSession]}
        selected={{ kind: 'session', sessionId: liveEpoch2Session.id }}
        onOpenResidentAgent={onOpenResidentAgent}
      />,
    )

    // Live epoch-2 session is deduplicated and not repeated in ordinary list
    const projectGroup = within(screen.getByRole('group', { name: `${project.name} 的会话` }))
    expect(projectGroup.queryByRole('button', { name: liveEpoch2Session.title })).toBeNull()
    const routerBtn = screen.getByRole('button', { name: '项目总 Router' })
    expect(routerBtn.getAttribute('aria-current')).toBe('page')
    expect(routerBtn.textContent).toContain('休眠')
    expect(description(routerBtn)).toContain('状态：休眠')

    // Child worker spawned by live epoch-2 session is nested beneath 项目总 Router
    const routerGroup = screen.getByRole('group', { name: '项目总 Router 的下级分身与子会话' })
    expect(within(routerGroup).getByRole('button', { name: workerUnderEpoch2.title })).toBeTruthy()
    expect(projectGroup.getAllByRole('button', { name: workerUnderEpoch2.title })).toHaveLength(1)

    // Clicking opens with aligned activeSessionId & epoch
    fireEvent.click(routerBtn)
    expect(onOpenResidentAgent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'agt-router-live', activeSessionId: liveEpoch2Session.id, epoch: 2 }),
      undefined,
    )

    // Agent whose activeSessionStatus === 'hibernated' also shows 休眠 tag
    const sleepBtn = screen.getByRole('button', { name: '休眠自愈专家' })
    expect(sleepBtn.textContent).toContain('休眠')
  })

  it('never renders hover tooltips or native title attributes anywhere in the sidebar, even with GlobalTitleTooltipBridge mounted', () => {
    const archivedSession: Session = { ...firstSession, id: 'session-arch', title: '归档旧会话', archivedAt: '2026-11-30T08:00:00Z' }
    const agent: ResidentAgent = {
      id: 'agt-personal',
      scope: 'personal',
      ownerId: 'user-1',
      name: '个人助手',
      roleKind: 'specialist',
      enabled: true,
      sortOrder: 0,
      epoch: 1,
      activeSessionId: firstSession.id,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const { container } = render(
      <>
        <GlobalTitleTooltipBridge />
        <WorkspaceRail
          {...props()}
          sessions={[firstSession, secondSession, archivedSession]}
          residentAgents={[agent]}
          onOpenResidentAgent={vi.fn()}
          onCreateResidentAgent={vi.fn()}
          onEditResidentAgent={vi.fn()}
        />
      </>,
    )

    expect(container.querySelector('[title]')).toBeNull()
    expect(container.querySelector('[data-tooltip]')).toBeNull()

    const hoverTargets = [
      screen.getByRole('button', { name: '新建对话' }),
      screen.getByRole('button', { name: '展示项目' }),
      screen.getByRole('button', { name: '展示机器' }),
      screen.getByRole('button', { name: '展示归档' }),
      screen.getByRole('button', { name: '新建项目' }),
      screen.getByRole('button', { name: project.name }),
      screen.getByRole('button', { name: firstMachine.name }),
      screen.getByRole('button', { name: secondSession.title }),
      screen.getByRole('button', { name: '个人助手' }),
      screen.getByRole('button', { name: '个人助手 操作' }),
      screen.getByRole('button', { name: `${secondSession.title} 打开方式` }),
      screen.getByRole('button', { name: '收起工作区导航' }),
    ]

    for (const target of hoverTargets) {
      fireEvent.mouseOver(target)
      fireEvent.mouseEnter(target)
      expect(screen.queryByRole('tooltip')).toBeNull()
      fireEvent.mouseLeave(target)
    }
  })

  it('opens viewport-clamped context menus on right-click for sessions, projects, resident agents, and machines and closes on Esc or outside click', async () => {
    const current = props()
    const onArchiveSession = vi.fn()
    const onUnarchiveSession = vi.fn()
    const onDeleteSession = vi.fn()
    const onOpenResidentAgent = vi.fn()
    const onEditResidentAgent = vi.fn()
    const onRolloverResidentAgent = vi.fn()
    const onToggleResidentAgentEnabled = vi.fn()
    const onDeleteResidentAgent = vi.fn()

    const projectSession: Session = { ...firstSession, id: 'sess-proj', projectId: project.id, title: '项目研发会话', status: 'error' }
    const archivedSession: Session = { ...firstSession, id: 'sess-arch', title: '已归档会话', archivedAt: '2026-11-30T08:00:00Z' }
    const offlineMachine: Machine = { ...secondMachine, id: 'machine-offline', name: '离线服务器 C', online: false }
    const agent: ResidentAgent = {
      id: 'agt-router',
      scope: 'project',
      projectId: project.id,
      ownerId: 'user-1',
      name: '值班 Router',
      roleKind: 'router',
      enabled: true,
      sortOrder: 0,
      epoch: 1,
      activeSessionId: 'sess-agent',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }

    render(
      <WorkspaceRail
        {...current}
        machines={[firstMachine, offlineMachine]}
        sessions={[projectSession, secondSession, archivedSession]}
        residentAgents={[agent]}
        onArchiveSession={onArchiveSession}
        onUnarchiveSession={onUnarchiveSession}
        onDeleteSession={onDeleteSession}
        onOpenResidentAgent={onOpenResidentAgent}
        onEditResidentAgent={onEditResidentAgent}
        onRolloverResidentAgent={onRolloverResidentAgent}
        onToggleResidentAgentEnabled={onToggleResidentAgentEnabled}
        onDeleteResidentAgent={onDeleteResidentAgent}
      />,
    )

    // 1. Active session right-click: split open, popout, archive (preventing native menu)
    const projectGroup = within(screen.getByRole('group', { name: `${project.name} 的会话` }))
    const sessionRow = projectGroup.getByRole('button', { name: projectSession.title }).closest('.nav-tree-row')!
    const ctxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 })
    sessionRow.dispatchEvent(ctxEvent)
    expect(ctxEvent.defaultPrevented).toBe(true)

    const sessionMenu = await screen.findByRole('menu', { name: `${projectSession.title} 操作` })
    expect(within(sessionMenu).getByRole('menuitem', { name: '在独立窗口打开' })).toBeTruthy()
    expect(within(sessionMenu).getByRole('menuitem', { name: '归档对话' })).toBeTruthy()

    // Open submenu -> 在右侧打开
    fireEvent.mouseEnter(within(sessionMenu).getByRole('menuitem', { name: '分屏打开' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '在右侧打开' }))
    expect(current.onOpen).toHaveBeenCalledWith({ kind: 'session', sessionId: projectSession.id }, 'right')
    expect(screen.queryByRole('menu')).toBeNull()

    // Re-open session context menu -> archive
    fireEvent.contextMenu(sessionRow, { clientX: 120, clientY: 160 })
    fireEvent.click(await screen.findByRole('menuitem', { name: '归档对话' }))
    expect(onArchiveSession).toHaveBeenCalledExactlyOnceWith(projectSession)
    expect(screen.queryByRole('menu')).toBeNull()

    // Archived session right-click -> 取消归档 & 永久删除
    fireEvent.click(screen.getByRole('button', { name: /已归档/ }))
    const archivedRow = screen.getByRole('button', { name: archivedSession.title }).closest('.nav-tree-row')!
    fireEvent.contextMenu(archivedRow, { clientX: 120, clientY: 220 })
    expect(await screen.findByRole('menuitem', { name: '取消归档' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: '永久删除' }))
    expect(onDeleteSession).toHaveBeenCalledExactlyOnceWith(archivedSession)

    // 2. Project right-click: 新建 Agent Session, 打开项目概览, 收起/展开项目列表
    const projectRow = screen.getByRole('button', { name: project.name }).closest('.nav-tree-row')!
    fireEvent.contextMenu(projectRow, { clientX: 100, clientY: 80 })
    const projectMenu = await screen.findByRole('menu', { name: `${project.name} 操作` })
    expect(within(projectMenu).getByRole('menuitem', { name: '打开项目概览' })).toBeTruthy()
    expect(within(projectMenu).getByRole('menuitem', { name: '收起项目列表' })).toBeTruthy()
    fireEvent.click(within(projectMenu).getByRole('menuitem', { name: '新建 Agent Session' }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'new', projectId: project.id }, 'tab')

    fireEvent.contextMenu(projectRow, { clientX: 100, clientY: 80 })
    fireEvent.click(await screen.findByRole('menuitem', { name: '收起项目列表' }))
    expect(screen.getByRole('button', { name: projectSession.title })).toBeTruthy()
    fireEvent.contextMenu(projectRow, { clientX: 100, clientY: 80 })
    fireEvent.click(await screen.findByRole('menuitem', { name: '展开项目列表' }))
    expect(screen.getAllByRole('button', { name: projectSession.title })).toHaveLength(2)

    // 3. Resident Agent right-click shares ActionMenu items (open, split, edit, rollover, toggle, delete)
    const agentRow = screen.getByRole('button', { name: agent.name }).closest('.nav-tree-row')!
    fireEvent.contextMenu(agentRow, { clientX: 110, clientY: 140 })
    const agentMenu = await screen.findByRole('menu', { name: `${agent.name} 操作` })
    expect(within(agentMenu).getByRole('menuitem', { name: '打开对话' })).toBeTruthy()
    expect(within(agentMenu).getByRole('menuitem', { name: '配置分身' })).toBeTruthy()
    expect(within(agentMenu).getByRole('menuitem', { name: '开启新对话' })).toBeTruthy()
    expect(within(agentMenu).getByRole('menuitem', { name: '暂停自动唤醒' })).toBeTruthy()
    expect(within(agentMenu).getByRole('menuitem', { name: '移除分身' })).toBeTruthy()
    fireEvent.click(within(agentMenu).getByRole('menuitem', { name: '暂停自动唤醒' }))
    expect(onToggleResidentAgentEnabled).toHaveBeenCalledExactlyOnceWith(agent, false)

    // 4. Machine right-click: 查看机器详情 & 新建 Agent Session (disabled when offline)
    const onlineMachineRow = screen.getByRole('button', { name: firstMachine.name }).closest('.nav-tree-row')!
    fireEvent.contextMenu(onlineMachineRow, { clientX: 90, clientY: 200 })
    fireEvent.click(await screen.findByRole('menuitem', { name: '新建 Agent Session' }))
    expect(current.onOpen).toHaveBeenLastCalledWith({ kind: 'new', machineId: firstMachine.id })

    const offlineMachineRow = screen.getByRole('button', { name: offlineMachine.name }).closest('.nav-tree-row')!
    fireEvent.contextMenu(offlineMachineRow, { clientX: 90, clientY: 260 })
    const offlineNewBtn = (await screen.findByRole('menuitem', { name: '新建 Agent Session' })) as HTMLButtonElement
    expect(offlineNewBtn.disabled).toBe(true)

    // Escape closes context menu
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    // Outside pointerdown closes context menu
    fireEvent.contextMenu(onlineMachineRow, { clientX: 90, clientY: 200 })
    expect(await screen.findByRole('menu', { name: `${firstMachine.name} 操作` })).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
