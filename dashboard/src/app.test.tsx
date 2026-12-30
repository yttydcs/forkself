import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './app'
import { workspaceFilterKey } from './use-workspace-filters'
import { createWorkspaceState, focusPane, openResource, renameWorkspaceTab } from './workspace-state'
import type { LayoutSnapshot } from './workspace-layout'
import { publishKernelHintBatch } from './kernel-hints'
import { ApiError, ConversationStartError, PlatformApi } from './api'
import { pendingPermissions, transcript } from './conversation'
import type { InspectResult, Machine, Project, Session, SessionEvent } from './types'
import { mergeEvents } from './use-platform'
import { SessionReadTracker } from './session-unread'
import type { ContentEditorProps } from './content-editor'

// App tests cover draft ownership; real editor behavior is covered separately.
vi.mock('./content-editor', () => ({ ContentEditor: ({ value, onChange, disabled, readOnly, onSave, id, 'aria-label': label, 'aria-labelledby': labelledBy }: ContentEditorProps) => <div id={id} role="textbox" aria-label={label} aria-labelledby={labelledBy} aria-readonly={disabled || readOnly || false} contentEditable={!disabled && !readOnly} suppressContentEditableWarning onInput={event => { if (!disabled && !readOnly) onChange(event.currentTarget.textContent ?? '') }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!disabled && !readOnly) onSave?.() } }}>{value}</div> }))

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const machine: Machine = {
  id: 'machine-1',
  ownerId: 'user-1',
  name: '开发电脑',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'i',
  capacity: 2,
  roots: ['C:\\Projects'],
  harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
  lastSeen: '2026-11-27T12:00:00Z',
  online: true,
  revoked: false,
}
const session: Session = {
  id: 'session-1',
  ownerId: 'user-1',
  machineId: machine.id,
  harnessId: 'codex',
  title: '修复登录',
  cwd: 'C:\\Projects',
  status: 'idle',
  nativeSessionId: 'native-session-1',
  capabilities,
  createdAt: '2026-11-27T12:00:00Z',
  updatedAt: '2026-11-27T12:00:00Z',
}
const project: Project = {
  id: 'project-1',
  name: '测试项目',
  ownerId: 'user-1',
  createdAt: '2026-11-27T12:00:00Z',
  updatedAt: '2026-11-27T12:00:00Z',
  myRole: 'owner',
}
function event(sequence: number, type: string, text?: string, data?: Record<string, unknown>): SessionEvent {
  return { eventId: `event-${sequence}`, sessionId: session.id, sequence, type, text, data, createdAt: '2026-11-27T12:00:00Z' }
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const railKey = workspaceFilterKey(`${window.location.origin}::user-1`)

beforeEach(() => {
  localStorage.setItem(railKey, JSON.stringify({ projects: true, machines: true, archived: false }))
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { localStorage.removeItem(railKey); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function setup(options: {
  layout?: LayoutSnapshot
  authenticated?: boolean
  setupRequired?: boolean
  currentSession?: Session
  currentMachine?: Machine
  machines?: Machine[]
  sessions?: Session[]
  projects?: Project[]
  events?: SessionEvent[]
  sendFails?: boolean
  inspectFails?: boolean
} = {}) {
  let authed = options.authenticated ?? true
  const currentSession = options.currentSession ?? session
  const currentMachine = options.currentMachine ?? machine
  const events = options.events ?? []
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/workspace-layout')) {
      if (init?.method === 'POST') return response({ revision: JSON.parse(String(init.body)).revision + 1 })
      return response(options.layout ?? { revision: 0, layout: null })
    }
    if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: options.setupRequired ?? false, registration: 'invitation', loginMethods: ['password'] })
    if (url.pathname.endsWith('/auth/me')) return authed ? response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' }) : response({ error: { code: 'UNAUTHORIZED', message: '未登录' } }, 401)
    if (url.pathname.endsWith('/auth/login')) { authed = true; return response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-2' }) }
    if (url.pathname.endsWith('/auth/logout')) { authed = false; return response({ ok: true }) }
    if (url.pathname.endsWith('/auth/sessions')) return response({ sessions: [{ id: 'browser_1', current: true, deviceName: 'Chrome · Windows', rememberMe: true, createdAt: project.createdAt, lastActiveAt: project.updatedAt, expiresAt: '2027-01-01T00:00:00Z' }] })
    if (url.pathname.endsWith('/projects')) return response({ projects: options.projects ?? [project] })
    if (url.pathname.endsWith(`/projects/${project.id}`)) return response({ project, members: [], locations: [
      { id: 'first-binding', projectId: project.id, machineId: machine.id, cwd: machine.roots[0], createdAt: project.createdAt },
      { id: 'second-binding', projectId: project.id, machineId: machine.id, cwd: 'C:\\Projects\\second', name: '第二目录', createdAt: project.createdAt },
    ] })
    if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/machines')) return response({ machines: options.machines ?? [currentMachine] })
    if (url.pathname.endsWith('/memory/scopes')) return response({ scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 1, archivedCount: 0 }], limits: { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 } })
    if (url.pathname.endsWith('/memory/items')) return response({ items: [], total: 0, hasMore: false })
    if (url.pathname.endsWith('/account/tokens')) return response({ tokens: [], limits: { maxTokensPerUser: 32 } })
    if (url.pathname.endsWith('/assets')) return response({ assets: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/preview-sessions')) return response({ previewSessions: [] })
    if (url.pathname.endsWith('/sessions') && init?.method === 'POST') return response({ ...session, id: 'session-new', ...JSON.parse(String(init.body)), status: 'idle' })
    if (url.pathname.match(/\/sessions\/[^/]+$/) && (!init?.method || init.method === 'GET')) {
      const id = decodeURIComponent(url.pathname.split('/').pop()!)
      return response({ ...currentSession, id, status: 'idle' })
    }
    if (url.pathname.endsWith('/sessions')) return response({ sessions: options.sessions ?? [currentSession] })
    if (url.pathname.endsWith('/enrollment-tokens')) return response({ enrollmentToken: 'single-use-test-token', expiresAt: '2026-11-27T12:15:00Z' })
    if (url.pathname.endsWith('/events')) {
      const after = Number(url.searchParams.get('after') ?? '0')
      return response({ events: events.filter((item) => item.sequence > after), nextSequence: events.at(-1)?.sequence ?? after })
    }
    if (url.pathname.endsWith('/inspect')) {
      if (options.inspectFails) return response({ error: { code: 'UNSUPPORTED_INSPECT', message: '不支持查询' } }, 422)
      return response({
        operation: {
          id: 'op-1',
          machineId: currentMachine.id,
          harnessId: 'codex',
          kind: 'catalog',
          status: 'succeeded',
          createdAt: '2026-11-28T00:00:00Z',
          expiresAt: '2026-11-28T00:01:00Z',
          result: { kind: 'catalog', capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false } },
        },
      })
    }
    if (url.pathname.endsWith('/messages') && options.sendFails) return response({ error: { code: 'BUSY', message: 'Harness 正在运行，请稍后发送' } }, 409)
    return response({ commandId: 'command-1' })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<App />)
  return fetcher
}

async function waitForWorkspace() {
  await waitFor(() => expect(screen.getAllByText('开发电脑').length).toBeGreaterThan(0), { timeout: 5000 })
}

describe('live conversation-first workspace', () => {
  const sidebar = { filters: { projects: true, machines: true, archived: false } }

  it.each(['viewer', 'editor'] as const)('keeps visitor notes readable for a session owner with project role %s', async myRole => {
    const file = { assetId: 'asset_1', name: '设计.png', mediaType: 'image/png', size: 100, previewable: true }
    const note = { id: 'arn_1', text: '这里要突出', author: '访客', resolved: false, canEdit: false, createdAt: session.createdAt }
    vi.spyOn(PlatformApi.prototype, 'getSessionAttachment').mockResolvedValue(file)
    vi.spyOn(PlatformApi.prototype, 'getAttachmentReview').mockResolvedValue({ file, notes: [note], invites: [] })
    const layout = openResource(createWorkspaceState(), { kind: 'attachment', sessionId: session.id, assetId: file.assetId })
    setup({
      layout: { revision: 9, layout: { ...layout, sidebar } },
      currentSession: { ...session, projectId: project.id },
      projects: [{ ...project, ownerId: 'project-owner', myRole }],
    })
    fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }, { timeout: 5000 }))
    expect(screen.getByText(note.text)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '编辑标注' })).toBeNull()
    for (const name of ['开启标注模式', '标注整份文件', '分享预览', '引用到会话', '解决', '删除标注']) {
      expect(!!screen.queryByRole('button', { name }), name).toBe(myRole === 'editor')
    }
  })

  it('opens a website only on demand in a session split and syncs opaque IDs without its address', async () => {
    const initial = openResource(createWorkspaceState(), { kind: 'session', sessionId: session.id })
    const address = 'https://site.example.test/private?token=private-value#section'
    const fetcher = setup({
      layout: { revision: 9, layout: { ...initial, sidebar } },
      events: [event(1, 'assistant_message', '[查看报告](' + address + ')')],
    })
    const button = await screen.findByRole('button', { name: '在工作台预览并标注网页' })
    expect(screen.queryByTitle('网页实时预览')).toBeNull()
    fireEvent.click(button)
    const frame = await screen.findByTitle('网页实时预览')
    expect(frame.getAttribute('src')).toBe(address)
    expect(screen.getByRole('link', { name: '查看报告' }).getAttribute('href')).toBe(address)
    await waitFor(() => {
      const writes = fetcher.mock.calls.filter(([url, init]) => url.endsWith('/workspace-layout') && init?.method === 'POST')
        .map(([, init]) => String(init?.body))
      const split = writes.find(body => body.includes('"kind":"website"'))
      expect(split).toBeDefined()
      expect(writes.join('')).not.toContain('private-value')
      expect(JSON.parse(split!).tabs[0].root.second.resource).toEqual({
        kind: 'website', sessionId: session.id, pageId: expect.stringMatching(/^[0-9a-f]{32}$/),
      })
    })
    expect(screen.getByTitle('网页实时预览')).toBe(frame)
    fireEvent.click(screen.getByRole('button', { name: '输入网址预览并标注网页' }))
    expect(await screen.findByLabelText('入口网址')).toBeTruthy()
    expect(screen.getAllByTitle('网页实时预览')).toEqual([frame])
  })

  it('keeps the login form hidden after a failed startup probe and reconnects on network recovery', async () => {
    vi.spyOn(PlatformApi.prototype, 'me').mockRejectedValueOnce(new ApiError('服务不可达', 502, 'BAD_GATEWAY'))
    setup()
    await screen.findByRole('main', { name: '正在重新连接' })
    expect(screen.queryByRole('button', { name: '登录' })).toBeNull()
    expect(screen.getByRole('button', { name: '重新检查服务' })).toBeTruthy()
    fireEvent(window, new Event('online'))
    await waitForWorkspace()
    expect(screen.queryByRole('main', { name: '正在重新连接' })).toBeNull()
  })

  it('keeps private edits hidden during a failed check and restores them when the same account returns', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const fetcher = setup()
    await waitForWorkspace()
    const draft = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '断线前的草稿' } })
    const original = fetcher.getMockImplementation()!
    let offline = true
    fetcher.mockImplementation((input, init) => offline && input.endsWith('/auth/me')
      ? Promise.resolve(response({}, 502)) : original(input, init))
    fireEvent.focus(window)
    await screen.findByRole('main', { name: '确认当前登录' })
    expect(document.querySelector('.account-scope-content')?.hasAttribute('hidden')).toBe(true)
    offline = false
    await waitFor(() => expect(screen.queryByRole('main', { name: '确认当前登录' })).toBeNull(), { timeout: 4000 })
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('断线前的草稿')
  })

  it('migrates scoped local preferences only when the account layout has no sidebar', async () => {
    const fetcher = setup({ layout: { revision: 6, layout: createWorkspaceState() } })
    const writes = () => fetcher.mock.calls.filter(([url, init]) => url.endsWith('/workspace-layout') && init?.method === 'POST')
    await waitForWorkspace()
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/workspace-layout?sidebar=1'))).toBe(true)
    expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ revision: 6, sidebar: { ...sidebar, width: 280 } })
  })

  it.each(['', '独立标签'])('renames the session in the sidebar and respects the tab alias "%s"', async (alias) => {
    const initial = openResource(createWorkspaceState(), { kind: 'session', sessionId: session.id })
    const layout = alias ? renameWorkspaceTab(initial, initial.tabs[0].id, alias) : initial
    const fetcher = setup({ layout: { revision: 9, layout: { ...layout, sidebar } } })
    const fallback = fetcher.getMockImplementation()!
    const title = '登录回归测试'
    const route = `/sessions/${session.id}/rename`
    fetcher.mockImplementation((input, init) => input.endsWith(route)
      ? Promise.resolve(response({ ...session, title })) : fallback(input, init))
    fireEvent.doubleClick(await screen.findByRole('heading', { name: session.title }))
    const editor = screen.getByRole('textbox', { name: '会话标题' })
    fireEvent.change(editor, { target: { value: title } })
    fireEvent.keyDown(editor, { key: 'Enter' })
    await screen.findByRole('heading', { name: title })
    expect(screen.getByRole('button', { name: title })).toBeTruthy()
    expect(screen.getByRole('tab', { name: alias || title })).toBeTruthy()
    const writes = fetcher.mock.calls.filter(([url]) => url.endsWith(route))
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ title })
  })

  it('opens a sidebar session in a fresh tab without changing the locked split or its focus', async () => {
    const other = { ...session, id: 'other', title: '对照会话' }
    const first = openResource(createWorkspaceState(), { kind: 'session', sessionId: session.id })
    const split = openResource(first, { kind: 'session', sessionId: other.id }, 'right')
    const layout = renameWorkspaceTab(split, split.activeTabId, '双屏')
    const fetcher = setup({ sessions: [session, other], layout: { revision: 9, layout: { ...layout, sidebar } } })
    const original = await screen.findByRole('tab', { name: '双屏' })
    const rail = within(screen.getByRole('complementary', { name: '工作区导航' }))
    const tabs = within(screen.getByRole('tablist', { name: '工作区标签' }))
    const lock = tabs.getByRole('button', { name: /锁定工作区标签/ })
    fireEvent.click(lock)
    fireEvent.click(rail.getByRole('button', { name: other.title }))
    expect(tabs.getAllByRole('tab')).toHaveLength(1)
    fireEvent.click(rail.getByRole('button', { name: session.title }))
    expect(tabs.getAllByRole('tab')[0]).toBe(original)
    expect(tabs.getByRole('tab', { selected: true }).textContent).toBe(session.title)
    expect(tabs.getAllByRole('button', { pressed: true })).toEqual([lock])
    const writes = () => fetcher.mock.calls.filter(([url, init]) => url.endsWith('/workspace-layout') && init?.method === 'POST')
      .flatMap(([, init]) => JSON.parse(String(init?.body)).tabs ?? [])
    await waitFor(() => expect(writes()).toContainEqual({ ...layout.tabs[0], locked: true }))
    fireEvent.click(original)
    fireEvent.click(lock)
    fireEvent.click(rail.getByRole('button', { name: session.title }))
    expect(tabs.getAllByRole('tab')).toHaveLength(2)
    expect(tabs.getByRole('tab', { selected: true })).toBe(original)
  })

  it('opens a sidebar project in a new tab even when its home is in a locked split', async () => {
    const other = { ...session, id: 'other', title: '对照会话' }
    const home = openResource(createWorkspaceState(), { kind: 'new', projectId: project.id })
    const split = openResource(home, { kind: 'session', sessionId: session.id }, 'right')
    const three = openResource(split, { kind: 'session', sessionId: other.id }, 'bottom')
    const layout = renameWorkspaceTab(three, three.activeTabId, '三屏')
    const fetcher = setup({ sessions: [session, other], layout: { revision: 9, layout: { ...layout, sidebar } } })
    const original = await screen.findByRole('tab', { name: '三屏' })
    const rail = within(screen.getByRole('complementary', { name: '工作区导航' }))
    const tabs = within(screen.getByRole('tablist', { name: '工作区标签' }))
    fireEvent.click(tabs.getByRole('button', { name: /锁定工作区标签/ }))
    fireEvent.click(rail.getByRole('button', { name: project.name }))
    expect(tabs.getAllByRole('tab')).toHaveLength(2)
    expect(tabs.getByRole('tab', { selected: true })).not.toBe(original)
    await waitFor(() => {
      const write = fetcher.mock.calls.filter(([url, init]) => url.endsWith('/workspace-layout') && init?.method === 'POST').at(-1)
      expect(JSON.parse(String(write?.[1]?.body ?? '{}')).tabs).toEqual([
        { ...layout.tabs[0], locked: true },
        expect.objectContaining({ root: expect.objectContaining({ resource: { kind: 'new', projectId: project.id } }) }),
      ])
    })
    fireEvent.click(original)
    fireEvent.click(tabs.getByRole('button', { pressed: true }))
    fireEvent.click(rail.getByRole('button', { name: project.name }))
    expect(tabs.getByRole('tab', { selected: true })).toBe(original)
    expect(tabs.getAllByRole('tab')).toHaveLength(2)
  })

  it('keeps the other tabs available when a restored shared split has expired', async () => {
    const shared: Session = {
      ...session, id: 'shared', title: '共享会话', ownerId: 'other-user', shared: true,
      sharedAccess: { shareId: 'shared-1', permission: 'read', contentMode: 'live' },
    }
    const first = openResource(createWorkspaceState(), { kind: 'session', sessionId: session.id })
    const second = openResource(first, { kind: 'session', sessionId: shared.id }, 'tab')
    const split = openResource(second, { kind: 'attachment', sessionId: shared.id, assetId: 'expired-image' }, 'right')
    const fetcher = setup({ sessions: [session, shared], layout: { revision: 9, layout: { ...split, sidebar } } })
    const fallback = fetcher.getMockImplementation()!
    fetcher.mockImplementation((input, init) => input.endsWith('/open-share')
      ? Promise.resolve(response({ error: { code: 'SHARE_EXPIRED', message: 'expired' } }, 410))
      : fallback(input, init))
    await screen.findByText(/无法打开共享会话：此分享已达最大阅读次数/, {}, { timeout: 5000 })
    expect(fetcher.mock.calls.some(([url]) => url.includes('/attachments/expired-image'))).toBe(false)
    const tabs = within(screen.getByRole('tablist', { name: '工作区标签' }))
    expect(tabs.getAllByRole('tab')).toHaveLength(2)
    const own = tabs.getByRole('tab', { name: session.title })
    fireEvent.click(own)
    await waitFor(() => expect(own.getAttribute('aria-selected')).toBe('true'))
  })

  it('restores focus to the saved split without the last mounted composer publishing a new focus', async () => {
    const single = createWorkspaceState()
    const split = openResource(single, { kind: 'new' }, 'right')
    const layout = focusPane(split, single.tabs[0].focusedPaneId!)
    const fetcher = setup({ layout: { revision: 1, layout: { ...layout, sidebar } } })
    await waitForWorkspace()
    await waitFor(() => expect(screen.getAllByLabelText('新对话消息')).toHaveLength(2))
    expect(document.activeElement).toBe(screen.getAllByLabelText('新对话消息')[0])
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)) })
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/workspace-layout') && init?.method === 'POST')).toBe(false)
  })

  it('restores the account workspace, reconciles its own hints and sends only a local focus change', async () => {
    const initial = openResource({ ...createWorkspaceState(), sidebar }, { kind: 'session', sessionId: session.id }, 'tab')
    const options = { layout: { revision: 7, layout: initial } }
    const fetcher = setup(options)
    const requests = () => fetcher.mock.calls.filter(([url]) => url.includes('/workspace-layout'))
    const writes = () => requests().filter(([, init]) => init?.method === 'POST')
    await waitForWorkspace()
    const tabs = within(screen.getByRole('tablist', { name: '工作区标签' }))
    await waitFor(() => expect(tabs.getByRole('tab', { name: session.title }).getAttribute('aria-selected')).toBe('true'))
    const count = requests().length
    options.layout = { revision: 8, layout: openResource(initial, { kind: 'new' }, 'tab') }
    act(() => publishKernelHintBatch({ hints: [{ kind: 'workspace_layout', id: 'another-user', seq: 8 }] }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    expect(requests()).toHaveLength(count)
    act(() => publishKernelHintBatch({ hints: [{ kind: 'workspace_layout', id: 'user-1', seq: 8 }] }))
    await waitFor(() => expect(tabs.getAllByRole('tab')).toHaveLength(3))
    expect(requests().at(-1)?.[0]).toContain('/workspace-layout?since=7')
    expect(tabs.getByRole('tab', { name: session.title }).getAttribute('aria-selected')).toBe('true')
    expect(writes()).toHaveLength(0)
    fireEvent.click(tabs.getAllByRole('tab')[0])
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ revision: 8, activeTabId: initial.tabs[0].id })
  })

  it('reconciles a new session project once and leaves only the project visible on first use', async () => {
    localStorage.removeItem(railKey)
    const fetcher = setup({ projects: [], sessions: [{ ...session, projectId: project.id }] })
    const original = fetcher.getMockImplementation()!
    let requests = 0
    fetcher.mockImplementation((url, init) => url.endsWith('/projects')
      ? Promise.resolve(response({ projects: ++requests > 1 ? [project] : [] }))
      : original(url, init))
    expect(await screen.findByRole('button', { name: project.name }, { timeout: 5000 })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: session.title })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '展示机器' }).getAttribute('aria-pressed')).toBe('false')
    expect(requests).toBe(2)
  })

  it('discovers a project from a work hint and ignores a stale response after refocus', async () => {
    const fetcher = setup({ projects: [], sessions: [] })
    await waitForWorkspace()
    const slow = deferred<Response>()
    const original = fetcher.getMockImplementation()!
    let requests = 0
    fetcher.mockImplementation((url, init) => url.endsWith('/projects')
      ? ++requests === 1 ? slow.promise : Promise.resolve(response({ projects: [project] }))
      : original(url, init))
    act(() => publishKernelHintBatch({ hints: [{ kind: 'work_project', id: project.id, seq: 1 }] }))
    await waitFor(() => expect(requests).toBe(1))
    fireEvent.focus(window)
    fireEvent(document, new Event('visibilitychange'))
    expect(await screen.findByRole('button', { name: project.name })).toBeTruthy()
    await act(async () => { slow.resolve(response({ projects: [] })) })
    expect(screen.getByRole('button', { name: project.name })).toBeTruthy()
    expect(requests).toBe(2)
  })

  it('quietly checks a foreground burst without hiding the workspace or closing its dirty-edit dialog', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const background = vi.spyOn(PlatformApi.prototype, 'checkAccountInBackground')
    const fetcher = setup()
    await waitForWorkspace()
    const draft = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '切回窗口仍保留的草稿' } })
    const primary = within(document.querySelector('.primary-navigation') as HTMLElement)
    fireEvent.click(primary.getByRole('button', { name: '账户' }))
    await screen.findByText('还没有创建访问令牌。')
    fireEvent.click(within(document.querySelector('#section-account .module-main') as HTMLElement).getByRole('button', { name: '高级连接设置' }))
    const dialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' }) as HTMLDialogElement
    const scope = document.querySelector('.account-scope-content') as HTMLElement
    const closeDialog = vi.spyOn(HTMLDialogElement.prototype, 'close')
    const probe = deferred<Response>()
    const original = fetcher.getMockImplementation()!
    fetcher.mockImplementation((input, init) => input.endsWith('/auth/me') ? probe.promise.then((res) => res.clone()) : original(input, init))
    fireEvent.focus(window)
    fireEvent(window, new Event('pageshow'))
    fireEvent(document, new Event('visibilitychange'))
    expect(background).toHaveBeenCalledTimes(3)
    expect(scope.hidden).toBe(false)
    expect(dialog.open).toBe(true)
    expect(screen.queryByRole('main', { name: '确认当前登录' })).toBeNull()
    await act(async () => { probe.resolve(response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'rotated' })) })
    expect(scope.hidden).toBe(false)
    expect(dialog.open).toBe(true)
    expect(closeDialog).not.toHaveBeenCalled()
    expect(draft.value).toBe('切回窗口仍保留的草稿')
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }))
    fireEvent.click(primary.getByRole('button', { name: '工作区' }))
    expect(screen.getByLabelText('新对话消息')).toBe(draft)
    expect(fetcher.mock.calls.some(([url, init]) => init?.method === 'POST' && /\/(?:messages|sessions|auth\/login|auth\/logout)$/.test(url))).toBe(false)
  })
  it('keeps an existing conversation native setting through reparent and sends the original opaque value', async () => {
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machine, _harness, input) => ({ kind: input.kind, capabilities: { models: true, modelSelection: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false }, models: [{ id: 'pro', name: 'Pro', configOptions: [{ id: 'vendor-thought', name: '思考模式', type: 'select', currentValue: 'vendor-default', options: [{ value: 'vendor-default', name: '默认' }, { value: 'opaque-depth-7', name: '深入' }] }] }] }))
    const fetcher = setup({ currentMachine: { ...machine, sessionConfig: true } })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: session.title }))
    fireEvent.click(await screen.findByRole('button', { name: /^模型 / }))
    fireEvent.click(screen.getByRole('button', { name: '选择模型 Pro' }))
    fireEvent.click(screen.getByRole('button', { name: /模型 Pro · 默认/ }))
    const thoughtGroup = within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('group', { name: '思考模式' })
    fireEvent.change(within(thoughtGroup).getByRole('slider', { name: '思考模式' }), { target: { value: '1' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '选择模型' }), { key: 'Escape' })
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '移动后发送' } })
    fireEvent.click(screen.getByRole('button', { name: '新建工作区' }))
    fireEvent.click(screen.getByRole('tab', { name: session.title }))
    fireEvent.click(screen.getByRole('button', { name: `${session.title} 面板布局` }))
    fireEvent.click(screen.getByRole('menuitem', { name: `将 ${session.title} 并入相邻标签右侧分屏` }))
    const current = within(document.querySelector('.workspace-surface:not([hidden]) .session-content') as HTMLElement)
    expect(current.getByRole('button', { name: /模型 Pro · 深入/ }).textContent).toContain('深入')
    expect((current.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('移动后发送')
    fireEvent.click(current.getByRole('button', { name: '发送消息' }))
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith('/messages'))).toBe(true))
    const sent = fetcher.mock.calls.find(([url]) => url.endsWith('/messages'))
    expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ text: '移动后发送', modelId: 'pro', configOptions: { 'vendor-thought': 'opaque-depth-7' } })
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/close') || url.endsWith('/sessions') && init?.method === 'POST')).toBe(false)
  }, 20_000)

  it('shows a pending startup failure at its moved pane without losing the draft or retrying automatically', async () => {
    const pending = deferred<Session>()
    const start = vi.spyOn(PlatformApi.prototype, 'startConversation').mockReturnValue(pending.promise)
    setup()
    await waitForWorkspace()
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '建立失败时保留' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    fireEvent.click(screen.getByRole('button', { name: session.title }))
    fireEvent.click(screen.getAllByRole('tab')[0])
    fireEvent.click(screen.getByRole('button', { name: '新对话 面板布局' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '将 新对话 并入相邻标签右侧分屏' }))
    await act(async () => pending.reject(new ApiError('启动请求被拒绝，请重试。', 422, 'SYNTHETIC_START_REJECTED')))
    await screen.findByText('启动请求被拒绝，请重试。')
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('建立失败时保留')
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)
    expect(start).toHaveBeenCalledOnce()
  }, 20_000)
  it('keeps the refreshed device catalog when an older workspace request completes late', async () => {
    const older = deferred<InspectResult>()
    const inspectCapabilities = { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true }
    let catalogCalls = 0
    const inspect = vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: inspectCapabilities }
      catalogCalls += 1
      if (catalogCalls === 1) return older.promise
      if (catalogCalls >= 3 && input.forceRefresh) return { kind: 'catalog', capabilities: inspectCapabilities, catalog: { state: 'ready' }, models: [{ id: 'fresh-model', name: '最新原生模型', isDefault: true, configOptions: [] }] }
      return { kind: 'catalog', capabilities: inspectCapabilities, catalog: { state: 'unloaded' }, models: [] }
    })
    setup({ currentMachine: { ...machine, sessionConfig: true } })
    await waitForWorkspace()
    await waitFor(() => expect(catalogCalls).toBe(1))
    expect(inspect).toHaveBeenCalledWith(machine.id, 'codex', expect.objectContaining({ kind: 'catalog', refreshPolicy: 'auto' }), expect.anything())
    const draft = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '刷新后保留的草稿' } })
    const primary = within(screen.getByRole('navigation', { name: '主导航' }))
    fireEvent.click(primary.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看 开发电脑 详情' }, { timeout: 5000 }))
    expect(within(screen.getByRole('complementary', { name: '设备导航' })).getByRole('button', { name: '开发电脑 Node · 在线' }).getAttribute('aria-current')).toBe('page')
    expect(await screen.findByRole('tabpanel', { name: '详情' }, { timeout: 5000 })).toBeTruthy()
    expect(catalogCalls).toBe(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Harness' }))
    expect(screen.getByRole('button', { name: 'Codex CLI 能力与历史' }).getAttribute('aria-expanded')).toBe('true')
    const refresh = await screen.findByRole('button', { name: '刷新模型与设置' })
    await waitFor(() => expect((refresh as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(refresh)
    await waitFor(() => expect(catalogCalls).toBe(3))
    await screen.findByRole('button', { name: /模型 最新原生模型/ })
    fireEvent.click(primary.getByRole('button', { name: '工作区' }))
    expect(screen.getByLabelText('新对话消息')).toBe(draft)
    expect(draft.value).toBe('刷新后保留的草稿')
    await screen.findByRole('button', { name: /模型 最新原生模型/ })
    await act(async () => older.resolve({ kind: 'catalog', capabilities: inspectCapabilities, catalog: { state: 'unloaded' }, models: [] }))
    expect(screen.getByRole('button', { name: /模型 最新原生模型/ })).toBeTruthy()
    expect(draft.value).toBe('刷新后保留的草稿')
  }, 15_000)
  it('protects an unsent draft from logout and browser unload until explicitly discarded', async () => {
    const fetcher = setup()
    await waitForWorkspace()
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '不能无声丢失的草稿' } })
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '账户' }))
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改并退出？' })).toBeTruthy()
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/auth/logout'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '工作区' }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('不能无声丢失的草稿')
  }, 15_000)
  it('guards an unsaved save-as-memory draft with the shared unsaved-work protection', async () => {
    setup()
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    fireEvent.click(await screen.findByRole('button', { name: /存为记忆/ }))
    const dialog = await screen.findByRole('dialog', { name: '存为记忆' })
    const body = within(dialog).getByRole('textbox', { name: '正文' })
    await waitFor(() => expect(body.getAttribute('contenteditable')).toBe('true'), { timeout: 5000 })
    fireEvent.input(body, { target: { textContent: '要保存的结论' } })

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const guard = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(guard).getByRole('button', { name: '放弃修改' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '存为记忆' })).toBeNull())
    const after = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  }, 15_000)

  it('retains a save-as-memory draft when switching a standalone conversation to the full workspace', async () => {
    const originalHref = window.location.href
    try {
      window.history.replaceState(null, '', '/?popout=session&session=session-1&launch=memory-draft')
      setup()
      await screen.findByRole('heading', { name: session.title })
      fireEvent.click(screen.getByRole('button', { name: '存为记忆' }))
      const dialog = await screen.findByRole('dialog', { name: '存为记忆' })
      const content = within(dialog).getByRole('textbox', { name: '正文' })
      await waitFor(() => expect(content.getAttribute('contenteditable')).toBe('true'), { timeout: 5000 })
      fireEvent.input(content, { target: { textContent: '独立视图中整理的结论' } })

      fireEvent.click(screen.getByRole('button', { name: '切换为完整工作台' }))
      expect(screen.getByRole('navigation', { name: '主导航' })).toBeTruthy()
      expect(screen.getByRole('dialog', { name: '存为记忆' })).toBe(dialog)
      expect(content.textContent).toBe('独立视图中整理的结论')
      const unload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      expect(unload.defaultPrevented).toBe(true)

      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
      const guard = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
      fireEvent.click(within(guard).getByRole('button', { name: '放弃修改' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '存为记忆' })).toBeNull())
      const after = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(after)
      expect(after.defaultPrevented).toBe(false)
    } finally {
      window.history.replaceState(null, '', originalHref)
    }
  }, 15_000)

  it.each([false, true])('keeps new results unread behind the save-as-memory dialog (standalone=%s)', async (standalone) => {
    const originalHref = window.location.href
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      if (standalone) window.history.replaceState(null, '', '/?popout=session&session=session-1&launch=memory-read')
      vi.spyOn(document, 'hasFocus').mockReturnValue(true)
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      const markRead = vi.spyOn(SessionReadTracker.prototype, 'markRead')
      const currentSession = { ...session, lastResultSequence: 0 }
      const events: SessionEvent[] = []
      setup({ currentSession, events })
      if (!standalone) {
        await waitForWorkspace()
        fireEvent.click(screen.getByRole('button', { name: session.title }))
      }
      fireEvent.click(await screen.findByRole('button', { name: '存为记忆' }))
      const dialog = await screen.findByRole('dialog', { name: '存为记忆' })
      const scroll = document.querySelector('.conversation-scroll')!
      Object.defineProperties(scroll, {
        scrollHeight: { configurable: true, value: 500 },
        clientHeight: { configurable: true, value: 500 },
        scrollTop: { configurable: true, writable: true, value: 0 },
        getClientRects: { configurable: true, value: () => [{ height: 500 }] },
      })
      markRead.mockClear()
      currentSession.lastResultSequence = 5
      events.push(event(5, 'assistant_message', '回复在记忆草稿后到达'))
      await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
      expect(screen.getByText('回复在记忆草稿后到达')).toBeTruthy()
      expect(markRead).not.toHaveBeenCalled()

      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
      await waitFor(() => expect(markRead).toHaveBeenLastCalledWith(session.id, 5))
    } finally {
      vi.useRealTimers()
      window.history.replaceState(null, '', originalHref)
    }
  }, 15_000)

  it('keeps the original workspace DOM and draft across primary sections', async () => {
    setup()
    await waitForWorkspace()
    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    const surface = document.querySelector('.workspace-surface')
    fireEvent.change(input, { target: { value: '跨模块保留的草稿' } })
    const primary = within(screen.getByRole('navigation', { name: '主导航' }))
    expect(primary.queryByRole('button', { name: '资产' })).toBeNull()
    for (const name of ['脚本', '信息', '设备', '账户']) fireEvent.click(primary.getByRole('button', { name }))
    expect(screen.queryByRole('button', { name: '机器概览' })).toBeNull()
    expect(await within(document.querySelector('#section-account') as HTMLElement).findByRole('heading', { name: '访问令牌', level: 2 }, { timeout: 5000 })).toBeTruthy()
    fireEvent.click(primary.getByRole('button', { name: '脚本' }))
    expect(await screen.findByText('把常用的巡检、构建或定时任务写成脚本，随时一键运行或按计划自动执行。', {}, { timeout: 5000 })).toBeTruthy()
    fireEvent.click(primary.getByRole('button', { name: '信息' }))
    const information = within(document.querySelector('#section-information') as HTMLElement)
    const nav = await information.findByRole('complementary', { name: '信息导航' }, { timeout: 15_000 })
    await within(nav).findByRole('button', { name: /全局记忆/ }, { timeout: 5000 })
    expect(screen.getByRole('heading', { name: '信息', level: 2 })).toBeTruthy()
    fireEvent.click(primary.getByRole('button', { name: '工作区' }))
    expect(screen.getByLabelText('新对话消息')).toBe(input)
    expect(document.querySelector('.workspace-surface')).toBe(surface)
    expect(input.value).toBe('跨模块保留的草稿')
  }, 30_000)

  it('loads workspace device metadata while mounting the private device editor only on first visit and retaining its draft', async () => {
    const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
    const devices = vi.spyOn(PlatformApi.prototype, 'deviceResources').mockResolvedValue({ entries: [], limits })
    const credentials = vi.spyOn(PlatformApi.prototype, 'credentials').mockResolvedValue({ entries: [], limits })
    const fetcher = setup()
    await waitForWorkspace()
    expect(document.querySelector('.profile-device-navigation')).toBeNull()
    expect(screen.queryByLabelText('设备名称')).toBeNull()
    await waitFor(() => expect(devices).toHaveBeenCalledOnce())
    expect(credentials).not.toHaveBeenCalled()

    const primary = within(document.querySelector('.primary-navigation') as HTMLElement)
    fireEvent.click(primary.getByRole('button', { name: '设备' }))
    const deviceSection = document.getElementById('section-devices')!
    fireEvent.click(within(deviceSection.querySelector('.device-navigation-top') as HTMLElement).getByRole('button', { name: '添加设备' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '登记连接设备' }))
    await waitFor(() => expect(devices).toHaveBeenCalledTimes(2))
    const createDialog = await screen.findByRole('dialog', { name: '登记连接设备' })
    const name = within(createDialog).getByLabelText('设备名称') as HTMLInputElement
    const endpoint = within(createDialog).getByLabelText('连接端点') as HTMLInputElement
    await waitFor(() => expect(name.matches(':disabled')).toBe(false))
    fireEvent.change(name, { target: { value: 'Unsent connection profile' } })
    fireEvent.change(endpoint, { target: { value: 'ssh://example.test:22' } })
    fireEvent.click(primary.getByRole('button', { name: '账户' }))
    fireEvent.click(primary.getByRole('button', { name: '设备' }))
    const reopened = await screen.findByRole('dialog', { name: '登记连接设备' })
    expect((within(reopened).getByLabelText('设备名称') as HTMLInputElement).value).toBe('Unsent connection profile')
    expect((within(reopened).getByLabelText('连接端点') as HTMLInputElement).value).toBe('ssh://example.test:22')
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/close') || url.endsWith('/messages') || url.endsWith('/sessions') && init?.method === 'POST')).toBe(false)
  }, 15_000)

  it('opens device conversations in a new workspace without replacing an existing draft', async () => {
    const fetcher = setup()
    await waitForWorkspace()
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '原工作区草稿' } })
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设备' }))
    fireEvent.click(screen.getByRole('button', { name: '在工作台新建会话' }))
    const tabs = screen.getAllByRole('tab', { name: '新对话' })
    expect(tabs).toHaveLength(2)
    fireEvent.click(tabs[0])
    expect((screen.getAllByLabelText('新对话消息')[0] as HTMLTextAreaElement).value).toBe('原工作区草稿')
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/sessions') && init?.method === 'POST')).toBe(false)
  })

  it('renders Devices as a single view with contextual left navigation, mobile header trigger, and no duplicate sidebar headings or device tabs/splits', async () => {
    setup()
    await waitForWorkspace()
    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    const originalSurface = document.querySelector('.workspace-surface')
    fireEvent.change(input, { target: { value: '设备查看期间保留的草稿' } })
    const primary = within(screen.getByRole('navigation', { name: '主导航' }))
    fireEvent.click(primary.getByRole('button', { name: '设备' }))

    const deviceSection = document.querySelector('#section-devices') as HTMLElement
    const deviceNav = within(deviceSection).getByRole('complementary', { name: '设备导航' })
    expect(deviceNav.querySelector('h2')).toBeNull()
    expect(deviceSection.querySelector('.device-tabs')).toBeNull()
    expect(within(deviceSection).queryByRole('tablist', { name: '机器视图' })).toBeNull()
    expect(within(deviceSection).getByRole('button', { name: '打开设备导航' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: `${machine.name} 更多操作` }))
    const moreMenu = screen.getByRole('menu', { name: `${machine.name} 更多操作` })
    expect(within(moreMenu).queryByRole('menuitem', { name: '在右侧打开' })).toBeNull()
    expect(within(moreMenu).queryByRole('menuitem', { name: '在新工作区打开' })).toBeNull()
    fireEvent.click(within(moreMenu).getByRole('menuitem', { name: '查看工作目录' }))

    expect(within(deviceNav).queryByRole('button', { name: '工作目录' })).toBeNull()
    expect((await within(deviceSection).findByRole('tab', { name: '工作目录' }, { timeout: 5000 })).getAttribute('aria-selected')).toBe('true')
    expect(within(deviceSection).getByRole('tabpanel', { name: '工作目录' })).toBeTruthy()
    expect(within(deviceSection).getByRole('tablist', { name: '机器视图' })).toBeTruthy()
    expect(within(deviceSection).getAllByRole('tabpanel')).toHaveLength(1)
    expect(within(deviceSection).getByRole('button', { name: '打开设备导航' })).toBeTruthy()

    fireEvent.click(primary.getByRole('button', { name: '信息' }))
    const infoNav = await screen.findByRole('complementary', { name: '信息导航' }, { timeout: 5000 })
    expect(within(infoNav).getByRole('heading', { name: '信息', level: 2 })).toBeTruthy()
    expect(document.querySelector('#section-information .module-toolbar')).toBeTruthy()
    fireEvent.click(primary.getByRole('button', { name: '账户' }))
    expect(screen.queryByRole('complementary', { name: '账户导航' })).toBeNull()
    expect(document.querySelector('#section-account .module-toolbar')).toBeNull()
    expect(await within(screen.getByRole('region', { name: '登录设备' })).findByText('当前设备')).toBeTruthy()

    fireEvent.click(primary.getByRole('button', { name: '工作区' }))
    expect(screen.getByLabelText('新对话消息')).toBe(input)
    expect(input.value).toBe('设备查看期间保留的草稿')
    expect(document.querySelector('.workspace-surface')).toBe(originalSurface)
  })

  it('preserves a session second project binding through machine breadcrumb, left contextual navigation and new compose', async () => {
    const scopedSession = { ...session, projectId: project.id, cwd: 'C:\\Projects\\second' }
    const fetcher = setup({ currentSession: scopedSession, sessions: [scopedSession], events: [] })
    await waitForWorkspace()
    const machineSessions = within(screen.getByRole('group', { name: `${machine.name} 的会话` }))
    fireEvent.click(machineSessions.getByRole('button', { name: session.title }))
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '会话详情' })).getByRole('button', { name: machine.name }))
    expect(await screen.findByRole('tabpanel', { name: '详情' }, { timeout: 5000 })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Harness' }))
    expect(screen.getByRole('button', { name: /^资源范围/ }).textContent).toContain(project.name)
    await waitFor(() => expect(fetcher.mock.calls.some(([raw, init]) => raw.endsWith('/inspect') && JSON.parse(String(init?.body)).cwd === scopedSession.cwd && JSON.parse(String(init?.body)).projectId === project.id)).toBe(true))
    fireEvent.click(screen.getByRole('tab', { name: '工作目录' }))
    fireEvent.click(within(document.querySelector('.machine-page-actions') as HTMLElement).getByRole('button', { name: '新建对话' }))
    expect(screen.getByRole('button', { name: /^工作区 / }).textContent).toContain('第二目录')
    expect(screen.getByRole('button', { name: /^Harness/ }).textContent).toContain('Codex')
    expect(screen.getByRole('button', { name: /^对话范围/ }).textContent).toContain(project.name)
    expect(fetcher.mock.calls.some(([raw, init]) => raw.endsWith('/sessions') && init?.method === 'POST')).toBe(false)
  }, 15_000)

  it('keeps an unsent first prompt recoverable in a new workspace without reopening or sending automatically', async () => {
    const failed = { ...session, id: 'failed-start', title: '初始化失败的对话', status: 'error' as const, nativeSessionId: undefined, error: 'ACP initialization context deadline exceeded', modelId: 'remembered-model' }
    const start = vi.spyOn(PlatformApi.prototype, 'startConversation').mockImplementation(async (_input, _message, options) => {
      options?.onCreated?.({ ...failed, status: 'opening', error: undefined })
      throw new ConversationStartError(failed.error, failed, new ApiError(failed.error, 409))
    })
    const fetcher = setup({ events: [] })
    await waitForWorkspace()
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '尚未发送的首条草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await screen.findByLabelText('未发送的消息')
    expect(screen.getAllByRole('region', { name: 'Harness 初始化超时' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('尚未发送的首条草稿')
    expect(screen.getByRole('tablist', { name: '工作区标签' }).querySelectorAll('[role="tab"]')).toHaveLength(2)
    expect(screen.getByRole('button', { name: failed.title })).toBeTruthy()
    expect(start).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/messages'))).toBe(false)
  }, 15_000)

  it('boots with same-origin auth, lands on new conversation page, and clears old state on logout', async () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem')
    const fetcher = setup({ authenticated: false })

    await screen.findByRole('heading', { name: 'ForkSelf · 分身' })
    expect(screen.queryByText('修复登录')).toBeNull()
    expect(screen.getByRole('button', { name: '高级连接设置' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '高级连接设置' }))
    const connectDialog = screen.getByRole('dialog', { name: '高级连接设置' })
    expect(within(connectDialog).getByLabelText('Controller 地址')).toBeTruthy()
    fireEvent.click(within(connectDialog).getByRole('button', { name: '取消' }))

    fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'owner@example.com' } })
    fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'secret-password' } })
    fireEvent.click(screen.getByRole('button', { name: '登录工作台' }))

    await waitForWorkspace()
    expect(screen.getByRole('heading', { name: '开始新对话' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '修复登录' })).toBeTruthy()
    expect(storage).not.toHaveBeenCalled()
    expect(fetcher.mock.calls.every((call) => !call[0].includes('secret-password'))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '前一个账户的草稿' } })
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '账户' }))
    fireEvent.click(screen.getByRole('button', { name: '退出登录' }))
    if (screen.queryByRole('button', { name: '丢弃并退出' })) fireEvent.click(screen.getByRole('button', { name: '丢弃并退出' }))

    await screen.findByRole('button', { name: '登录工作台' })
    expect(screen.queryByText('修复登录')).toBeNull()
    expect(screen.queryByDisplayValue('前一个账户的草稿')).toBeNull()
  }, 15_000)

  it('starts a new conversation directly from the home composer and recovers failed initial sends into the session draft', async () => {
    const fetcher = setup({ sendFails: true })
    await waitForWorkspace()

    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '检查项目状态与错误' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))

    await waitFor(() => expect(fetcher.mock.calls.some((call) => call[0].endsWith('/sessions') && call[1]?.method === 'POST')).toBe(true))
    await screen.findByText('Harness 正在运行，请稍后发送')
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('检查项目状态与错误')
  })

  it('preserves draft B on the same pane if late message completion arrives after returning to new conversation, and does not hijack pane when navigating away before open resolves', async () => {
    const openGate = deferred<Response>()
    const sendGate = deferred<Response>()
    let createdCount = 0
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return response({ projects: [project] })
      if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/machines')) return response({ machines: [machine] })
      if (url.pathname.endsWith('/sessions') && init?.method === 'POST') {
        createdCount += 1
        if (createdCount === 1) return openGate.promise
        return response({ ...session, id: `session-new-${createdCount}`, title: '会话 B', status: 'idle' })
      }
      if (url.pathname.endsWith('/sessions')) return response({ sessions: [session] })
      if (url.pathname.endsWith('/events')) return response({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/messages')) return sendGate.promise
      if (url.pathname.endsWith('/inspect')) {
        return response({
          operation: {
            id: 'op-1', machineId: machine.id, harnessId: 'codex', kind: 'catalog', status: 'succeeded',
            createdAt: '2026-11-28T00:00:00Z', expiresAt: '2026-11-28T00:01:00Z',
            result: { kind: 'catalog', capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false } },
          },
        })
      }
      return response({ commandId: 'command-1' })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<App />)
    await waitForWorkspace()

    // Case 1: Navigate to 机器概览 before POST /sessions resolves -> must NOT hijack page back to session!
    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '草稿 A' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '设备' }))
    expect(await screen.findByRole('heading', { name: '机器概览' }, { timeout: 5000 })).toBeTruthy()

    await act(async () => {
      openGate.resolve(response({ ...session, id: 'session-late-a', title: '会话 A', status: 'idle' }))
    })
    expect(screen.getByRole('heading', { name: '机器概览' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '会话 A', hidden: true })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '工作区' }))

    // Case 2: Open new conversation on same pane and type 草稿 B while A's initial /messages is still pending -> late send resolve must NOT clear 草稿 B!
    fireEvent.click(screen.getByRole('button', { name: '新建对话' }))
    const nextInput = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(nextInput, { target: { value: '草稿 B' } })
    expect(nextInput.value).toBe('草稿 B')

    await act(async () => {
      sendGate.resolve(response({ commandId: 'cmd-late-a' }))
    })
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('草稿 B')
  })

  it('preserves user edits made in the composer while initial session creation is still in flight', async () => {
    const openGate = deferred<Response>()
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return response({ projects: [] })
      if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/machines')) return response({ machines: [machine] })
      if (url.pathname.endsWith('/sessions') && init?.method === 'POST') return openGate.promise
      if (url.pathname.endsWith('/sessions')) return response({ sessions: [] })
      if (url.pathname.endsWith('/events')) return response({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/messages')) return response({ commandId: 'command-1' })
      if (url.pathname.endsWith('/inspect')) return response({ error: { code: 'UNSUPPORTED_INSPECT', message: 'unsupported' } }, 422)
      return response({ commandId: 'command-1' })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<App />)
    await waitForWorkspace()

    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '第一版提示' } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    fireEvent.change(input, { target: { value: '等待期间继续补充的新草稿' } })

    await act(async () => {
      openGate.resolve(response({ ...session, id: 'session-edited', title: '第一版提示', status: 'idle' }))
    })
    await waitFor(() => expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('等待期间继续补充的新草稿'))
  })

  it('surfaces project sync failures with retry, defaults unknown project sessions to read-only, and prunes removed project details', async () => {
    let authed = true
    let failProjects = true
    let projectList: Project[] = [{ ...project, myRole: 'editor' }]
    const projectSession: Session = { ...session, id: 'proj-sess', projectId: project.id, title: '项目协作对话', status: 'idle' }
    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) {
        return authed
          ? response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
          : response({ error: { code: 'UNAUTHORIZED', message: '未登录' } }, 401)
      }
      if (url.pathname.endsWith('/auth/logout')) {
        authed = false
        return response({ ok: true })
      }
      if (url.pathname.endsWith('/projects')) {
        if (failProjects) return response({ error: { code: 'DB_ERROR', message: '项目服务暂不可用' } }, 500)
        return response({ projects: projectList })
      }
      if (url.pathname.endsWith(`/projects/${project.id}`)) {
        return response({ project: projectList[0], members: [], locations: [] })
      }
      if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/machines')) return response({ machines: [machine] })
      if (url.pathname.endsWith('/sessions')) return response({ sessions: [projectSession] })
      if (url.pathname.endsWith('/events')) return response({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/inspect')) return response({ error: { code: 'UNSUPPORTED_INSPECT', message: 'unsupported' } }, 422)
      return response({ commandId: 'command-1' })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<App />)
    await waitForWorkspace()

    const rail = document.querySelector('.desktop-rail .workspace-rail') as HTMLElement
    const workspace = document.getElementById('workspace-content')!
    const syncNotice = (await within(workspace).findByText(/项目同步失败：项目服务暂不可用/)).closest('[role="alert"]') as HTMLElement
    fireEvent.click(within(rail).getByRole('button', { name: '项目协作对话' }))
    expect((within(workspace).getByLabelText('会话消息') as HTMLTextAreaElement).disabled).toBe(true)

    failProjects = false
    fireEvent.click(within(syncNotice).getByRole('button', { name: '重试加载项目' }))
    await waitFor(() => expect((within(workspace).getByLabelText('会话消息') as HTMLTextAreaElement).disabled).toBe(false))

    fireEvent.click(within(rail).getByRole('button', { name: `查看 ${project.name} 详情` }))
    await within(workspace).findByRole('tablist', { name: '项目视图' })
    expect(within(workspace).getByRole('region', { name: '代码仓库' })).toBeTruthy()

    projectList = []
    fireEvent.click(within(document.querySelector('.primary-navigation') as HTMLElement).getByRole('button', { name: '账户' }))
    fireEvent.click(within(document.querySelector('#section-account .module-main') as HTMLElement).getByRole('button', { name: '退出登录' }))
    const logoutDialog = screen.getByRole('dialog', { name: /退出登录|放弃未保存的修改并退出/ })
    fireEvent.click(within(logoutDialog).getByRole('button', { name: /退出登录|丢弃并退出/ }))
    await screen.findByText('登录工作台')
    await screen.findByRole('button', { name: '登录工作台' })
  })

  it('attempts failed catalog inspect only once per context and does not retry infinitely on 422', async () => {
    const fetcher = setup({ inspectFails: true })
    await waitForWorkspace()
    await waitFor(() => expect(fetcher.mock.calls.filter((call) => call[0].endsWith('/inspect'))).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(fetcher.mock.calls.filter((call) => call[0].endsWith('/inspect'))).toHaveLength(1)
  })

  it('preserves typed messages in active conversations when authoritative send fails', async () => {
    setup({ sendFails: true })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '请修复这个问题' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await screen.findByText('Harness 正在运行，请稍后发送')
    expect(input.value).toBe('请修复这个问题')
  })

  it('presents grouped live diagnostics once and tucks repeat count inside details', async () => {
    const raw = JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.", code: 'model_not_found', subreason: 'model_not_accessible_catalog' } })
    setup({ currentSession: { ...session, error: `Codex: ${raw}` }, events: [event(1, 'user_message', '你好'), event(2, 'error', raw), event(3, 'error', `Codex: ${raw}`), event(4, 'error', `Codex: ${raw}`)] })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    await screen.findByRole('region', { name: '当前模型不可用' })
    const card = screen.getByRole('region', { name: '当前模型不可用' })
    expect(card.querySelector('.diagnostic-heading')?.textContent).not.toContain('3')
    expect(card.querySelector('.diagnostic-details')?.textContent).toContain('已合并 3 条重复诊断记录')
    expect(card.querySelector('.diagnostic-details pre')?.textContent).toContain('model_not_accessible_catalog')
    expect(document.querySelector('.session-content > .page-error')).toBeNull()
  })

  it.each(['idle', 'interrupted'] as const)('prevents sending from an offline %s session while keeping native ID copy in details popover', async (status) => {
    setup({ currentMachine: { ...machine, online: false }, currentSession: { ...session, status } })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '继续原生会话' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    expect(within(screen.getByRole('dialog', { name: '会话详情' })).getByRole('button', { name: '复制原生会话 ID' })).toBeTruthy()
  })

  it('sends exact native permission options and renders safe inspectable request details', async () => {
    const details = { command: 'echo <img src=x onerror=alert(1)>', cwd: 'C:\\Projects' }
    const fetcher = setup({
      currentSession: { ...session, status: 'waiting_permission' },
      events: [event(1, 'permission_request', undefined, { requestId: 'request-1', title: '允许读取目录？', options: [{ id: 'allow-once', name: '允许一次', kind: 'allow_once' }, { id: 'reject', name: '拒绝', kind: 'reject_once' }], details })],
    })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    const allow = await screen.findByRole('button', { name: '允许一次' })
    expect(document.querySelector('details pre')?.textContent).toContain(details.command)
    expect(document.querySelector('details img')).toBeNull()
    fireEvent.click(allow)
    await waitFor(() => expect((allow as HTMLButtonElement).disabled).toBe(true))
    const call = fetcher.mock.calls.find((call) => call[0].endsWith('/permissions'))
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ requestId: 'request-1', optionId: 'allow-once' })
  })

  it('generates Node enrollment configuration from the global machine overview without rail clutter', async () => {
    setup()
    await waitForWorkspace()
    fireEvent.click(within(document.querySelector('.primary-navigation') as HTMLElement).getByRole('button', { name: '设备' }))
    const devices = within(document.getElementById('section-devices')!)
    fireEvent.click(within(document.querySelector('#section-devices .device-navigation-top') as HTMLElement).getByRole('button', { name: '添加设备' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '接入 Node 机器' }))
    const enrollment = within(screen.getByRole('dialog', { name: '接入一台机器' }))
    fireEvent.change(enrollment.getByLabelText('机器名称'), { target: { value: '新的工作站' } })
    fireEvent.click(enrollment.getByRole('button', { name: '生成接入令牌' }))
    await enrollment.findByDisplayValue('single-use-test-token')
    expect(document.querySelector('.enrollment-guide pre')?.textContent).toContain('"allowInsecureHTTP": false')

    fireEvent.click(enrollment.getByRole('button', { name: '完成' }))
    fireEvent.click(devices.getByRole('button', { name: '查看 开发电脑 详情' }))
    fireEvent.click(devices.getByRole('button', { name: '机器管理' }))
    const settings = within(screen.getByRole('dialog', { name: '开发电脑' }))
    fireEvent.click(settings.getByRole('button', { name: '撤销机器访问' }))
    const revokeConfirm = within(screen.getByRole('dialog', { name: '撤销机器「开发电脑」？' }))
    expect(revokeConfirm.getByText('撤销后凭据将立即失效，Node 无法继续连接当前工作台。')).toBeTruthy()
  })

  it('keeps collapsible rail, multi-tab/split shared drafts, and separates layout close from native close', async () => {
    const fetcher = setup()
    await waitForWorkspace()
    const rail = screen.getByRole('complementary', { name: '工作区导航' })
    expect(document.body.textContent).not.toMatch(/Quick Build|构建运行|Playbook|需求规划|证据验收/)
    fireEvent.click(screen.getByRole('button', { name: '收起工作区导航' }))
    expect(rail.className).toContain('rail-collapsed')
    fireEvent.click(screen.getByRole('button', { name: '展开工作区导航' }))
    expect(rail.className).not.toContain('rail-collapsed')

    fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '保留这份草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '在 修复登录 右侧拆分' }))
    const inputs = screen.getAllByLabelText('会话消息') as HTMLTextAreaElement[]
    expect(inputs).toHaveLength(2)
    expect(inputs.every((input) => input.value === '保留这份草稿')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '新建工作区' }))
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    fireEvent.click(screen.getByRole('tab', { name: /修复登录/ }))
    expect((screen.getAllByLabelText('会话消息')[0] as HTMLTextAreaElement).value).toBe('保留这份草稿')
    fireEvent.click(screen.getByRole('button', { name: '关闭工作区 2' }))
    expect(screen.queryByLabelText('会话消息')).toBeNull()
    expect(fetcher.mock.calls.some((call) => call[0].endsWith('/close'))).toBe(false)
  }, 15_000)

  it('opens the accessible mobile drawer and closes it after choosing a resource', async () => {
    setup()
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: '打开工作区导航' }))
    const drawer = screen.getByRole('dialog', { name: '工作区导航' })
    expect(drawer.className).toContain('workspace-drawer')
    fireEvent.click(within(drawer).getByRole('button', { name: '修复登录' }))
    expect(screen.queryByRole('dialog', { name: '工作区导航' })).toBeNull()
    expect(screen.getByLabelText('会话消息')).toBeTruthy()
  })

  it('docks rail sessions onto split drop zones, focuses existing views without overwriting dirty new drafts, and rejects forged drag payloads', async () => {
    const fetcher = setup()
    await waitForWorkspace()

    // Dirty new conversation is protected when clicking a session in the rail: opens in Tab 2, and clicking again focuses Tab 2
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '未发送的重要草稿' } })
    const rail = screen.getByRole('complementary', { name: '工作区导航' })
    const railSessionBtn = within(rail).getByRole('button', { name: '修复登录' })
    fireEvent.click(railSessionBtn)
    expect(screen.getByRole('tablist', { name: '工作区标签' }).querySelectorAll('[role="tab"]')).toHaveLength(2)
    fireEvent.click(railSessionBtn)
    expect(screen.getByRole('tablist', { name: '工作区标签' }).querySelectorAll('[role="tab"]')).toHaveLength(2)

    // Drag session from rail onto right split drop zone of active pane
    const store = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, val: string) => { store.set(type, val) },
      getData: (type: string) => store.get(type) ?? '',
      get types() { return [...store.keys()] },
      files: [],
      effectAllowed: 'all',
      dropEffect: 'none',
    }
    fireEvent.dragStart(railSessionBtn, { dataTransfer })
    const rightZone = screen.getByLabelText('在 修复登录 右侧分屏放置')
    fireEvent.dragOver(rightZone, { dataTransfer })
    fireEvent.drop(rightZone, { dataTransfer })
    fireEvent.dragEnd(railSessionBtn, { dataTransfer })

    await waitFor(() => expect(document.querySelectorAll('#panel-' + screen.getAllByRole('tab')[1].id.slice(4) + ' .workspace-pane')).toHaveLength(2))
    expect(fetcher.mock.calls.some(([url, init]) => url.endsWith('/sessions') && init?.method === 'POST')).toBe(false)
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/close'))).toBe(false)

    // Forged foreign-account drag payload is explicitly rejected without mutating layout
    const forgedStore = new Map<string, string>([
      ['application/x-forkself-workspace-drag+json', JSON.stringify({
        version: 1,
        instanceId: 'forged-instance',
        accountScope: 'https://evil.example::other-user',
        source: { kind: 'rail-session', sessionId: 'session-1' },
      })],
    ])
    const forgedDT = {
      setData: () => {},
      getData: (type: string) => forgedStore.get(type) ?? '',
      types: ['application/x-forkself-workspace-drag+json'],
      files: [],
      effectAllowed: 'copy',
      dropEffect: 'copy',
    }
    const paneEl = document.querySelectorAll('.workspace-pane')[1] as HTMLElement
    fireEvent.drop(paneEl, { dataTransfer: forgedDT })
    expect(screen.getByText('无法拖入其他账户的工作区视图。')).toBeTruthy()
  }, 15_000)

  it('preserves non-default machine, cwd, Harness, model, thinking option and draft across pane/tab moves, and prevents duplicate POST or tab hijack while pending', async () => {
    const secondMachine: Machine = {
      ...machine,
      id: 'machine-2',
      name: '第二台机器',
      os: 'linux',
      instanceId: 'i-2',
      sessionConfig: true,
      roots: ['/srv/default', '/srv/second-root'],
      harnesses: [
        { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
        { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: true, capabilities },
      ],
    }
    const openGate = deferred<Response>()
    let postSessionCount = 0
    let capturedPostBody: Record<string, unknown> | null = null
    let capturedMessageBody: Record<string, unknown> | null = null
    const thinkOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'standard',
      options: [
        { value: 'standard', name: '标准' },
        { value: 'deep', name: '深入推理' },
      ],
    }
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return response({ projects: [project] })
      if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
    if (url.pathname.endsWith('/machines')) return response({ machines: [machine, secondMachine] })
      if (url.pathname.endsWith('/sessions') && init?.method === 'POST') {
        postSessionCount += 1
        capturedPostBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return openGate.promise
      }
      if (url.pathname.endsWith('/sessions')) return response({ sessions: [session] })
      if (url.pathname.endsWith('/events')) return response({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/messages') && init?.method === 'POST') {
        capturedMessageBody = JSON.parse(String(init.body)) as Record<string, unknown>
        return response({ commandId: 'cmd-1' })
      }
      if (url.pathname.endsWith('/inspect')) {
        return response({
          operation: {
            id: 'op-cat',
            machineId: secondMachine.id,
            harnessId: 'pi',
            kind: 'catalog',
            status: 'succeeded',
            createdAt: '2026-11-28T00:00:00Z',
            expiresAt: '2026-11-28T00:01:00Z',
            result: {
              kind: 'catalog',
              capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
              catalog: { state: 'ready', modelId: 'model-pro' },
              models: [
                { id: 'model-default', name: 'Default Model', isDefault: true },
                { id: 'model-pro', name: 'Model Pro', configOptions: [thinkOption] },
              ],
            },
          },
        })
      }
      return response({ commandId: 'command-1' })
    })
    vi.stubGlobal('fetch', fetcher)
    render(<App />)
    await waitForWorkspace()

    // Select non-default machine, directory, Harness, model, thinking option, and draft text
    const workspace = screen.getByRole('main', { name: '工作区' })
    const tabs = within(workspace).getByRole('tablist', { name: '工作区标签' })
    // Pane moves remount this editor; always query the currently visible surface.
    const surface = () => within(workspace.querySelector('.workspace-surface:not([hidden])') as HTMLElement)
    const compose = () => within(workspace.querySelector('.workspace-surface:not([hidden]) .new-chat-page') as HTMLElement)
    const listbox = () => within(screen.getByRole('listbox'))
    const menu = () => within(screen.getByRole('menu'))
    fireEvent.click(compose().getByRole('button', { name: /^执行机器/ }))
    fireEvent.click(listbox().getByRole('option', { name: /第二台机器/ }))
    fireEvent.click(compose().getByRole('button', { name: /^工作区 / }))
    fireEvent.click(listbox().getByRole('option', { name: /second-root/ }))
    fireEvent.click(compose().getByRole('button', { name: /^Harness/ }))
    fireEvent.click(listbox().getByRole('option', { name: /^Pi/ }))

    await compose().findByRole('button', { name: /^模型/ })
    fireEvent.click(compose().getByRole('button', { name: /^模型/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model Pro' }))
    fireEvent.click(compose().getByRole('button', { name: /模型 Model Pro · 标准/ }))
    const thinkingGroup = within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('group', { name: '思考强度' })
    fireEvent.change(within(thinkingGroup).getByRole('slider', { name: '思考强度' }), { target: { value: '1' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '选择模型' }), { key: 'Escape' })
    fireEvent.change(compose().getByLabelText('新对话消息'), { target: { value: '移动后仍完整保留的新对话' } })

    // Open session in a second tab, return to Tab 1, combine Tab 1 into Tab 2 split (unmounts & remounts!), then detach back to tab (unmounts & remounts again!)
    const rail = screen.getByRole('complementary', { name: '工作区导航' })
    fireEvent.click(within(rail).getByRole('button', { name: '修复登录' }))
    fireEvent.click(within(tabs).getAllByRole('tab')[0])
    fireEvent.click(surface().getByRole('button', { name: '新对话 面板布局' }))
    fireEvent.click(menu().getByRole('menuitem', { name: '将 新对话 并入相邻标签右侧分屏' }))
    expect(document.querySelectorAll('.workspace-pane-split')).toHaveLength(2)

    fireEvent.click(surface().getByRole('button', { name: '新对话 面板布局' }))
    fireEvent.click(menu().getByRole('menuitem', { name: '将 新对话 移为独立标签' }))
    expect(tabs.querySelectorAll('[role="tab"]')).toHaveLength(2)

    // Verify all non-default selections and draft survived both React remounts
    expect(compose().getByRole('button', { name: /^执行机器/ }).textContent).toContain('第二台机器')
    expect(compose().getByRole('button', { name: /^工作区 / }).textContent).toContain('second-root')
    expect(compose().getByRole('button', { name: /^Harness/ }).textContent).toContain('Pi')
    expect(compose().getByRole('button', { name: /^模型/ }).textContent).toContain('Model Pro')
    expect(compose().getByRole('button', { name: /^模型/ }).textContent).toContain('深入推理')
    expect((compose().getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('移动后仍完整保留的新对话')

    // Start conversation (POST /sessions stays pending), re-merge pane across tabs and try clicking start again -> no duplicate POST, no tab hijack on resolve
    fireEvent.click(compose().getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(postSessionCount).toBe(1))
    fireEvent.click(surface().getByRole('button', { name: '新对话 面板布局' }))
    fireEvent.click(menu().getByRole('menuitem', { name: '将 新对话 并入相邻标签右侧分屏' }))
    expect((compose().getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(compose().getByRole('button', { name: '开始对话' }))
    expect(postSessionCount).toBe(1)

    // Open a clean third tab and keep user focus there when pending session resolves: must NOT hijack active tab!
    fireEvent.click(within(workspace).getByRole('button', { name: '新建工作区' }))
    const activeThirdTab = within(tabs).getAllByRole('tab')[1]
    expect(activeThirdTab.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      openGate.resolve(response({
        ...session,
        id: 'session-moved-created',
        machineId: secondMachine.id,
        harnessId: 'pi',
        cwd: '/srv/second-root',
        modelId: 'model-pro',
        title: '移动后仍完整保留的新对话',
        status: 'idle',
      }))
    })
    await waitFor(() => expect(capturedMessageBody).not.toBeNull())
    expect(capturedPostBody).toMatchObject({
      machineId: 'machine-2',
      harnessId: 'pi',
      cwd: '/srv/second-root',
      modelId: 'model-pro',
      configOptions: { thought_level: 'deep' },
    })
    expect(capturedMessageBody).toMatchObject({
      text: '移动后仍完整保留的新对话',
      modelId: 'model-pro',
      configOptions: { thought_level: 'deep' },
    })
    expect(activeThirdTab.getAttribute('aria-selected')).toBe('true')
  }, 15_000)

  it('protects unreachable unsent new drafts on tab close while keeping session drafts unconfirmed and cleaning ghost dirty flags', async () => {
    setup()
    await waitForWorkspace()

    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '需要确认保护的新对话草稿' } })
    const rail = screen.getByRole('complementary', { name: '工作区导航' })
    fireEvent.click(within(rail).getByRole('button', { name: '修复登录' }))
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '可恢复的会话草稿' } })

    // Closing session tab does not show confirmation modal and preserves sessionDraft on reopen
    fireEvent.click(screen.getByRole('button', { name: '关闭工作区 2' }))
    expect(screen.queryByRole('dialog', { name: '放弃未发送的新对话草稿？' })).toBeNull()
    fireEvent.click(within(rail).getByRole('button', { name: '修复登录' }))
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('可恢复的会话草稿')
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '关闭工作区 2' }))

    // Closing dirty new-conversation tab prompts; cancelling keeps exact layout and draft
    fireEvent.click(screen.getByRole('button', { name: '关闭工作区 1' }))
    const dialog = screen.getByRole('dialog', { name: '放弃未发送的新对话草稿？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '保留草稿' }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('需要确认保护的新对话草稿')

    // Confirming discard cleans up ghost newDrafts so beforeunload is no longer prevented
    fireEvent.click(screen.getByRole('button', { name: '关闭工作区 1' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未发送的新对话草稿？' })).getByRole('button', { name: '丢弃草稿并关闭' }))
    expect((screen.getByLabelText('新对话消息') as HTMLTextAreaElement).value).toBe('')
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(false)
  }, 15_000)

  it('opens independent session views synchronously with noopener, reports unconfirmed launches honestly, and rejects unknown popout session IDs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      const fetcher = setup()
      await waitForWorkspace()

      fireEvent.click(screen.getByRole('button', { name: '修复登录' }))
      fireEvent.click(screen.getByRole('button', { name: '修复登录 面板布局' }))
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '在独立窗口打开 修复登录' }))
      expect(openSpy).toHaveBeenCalledOnce()
      const [openedUrl, target, features] = openSpy.mock.calls[0]
      expect(String(openedUrl)).toMatch(/\?popout=session&session=session-1&launch=[a-f0-9]{32}$/)
      expect(String(openedUrl)).not.toContain('native-session-1')
      expect(String(openedUrl)).not.toContain('修复登录')
      expect(target).toBe('_blank')
      expect(String(features)).toContain('noopener')
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(fetcher.mock.calls.some(([url]) => url.endsWith('/close'))).toBe(false)

      await act(async () => { vi.advanceTimersByTime(2300) })
      expect(screen.getByText(/未确认新浏览器视图是否已打开/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: '在当前页新建标签打开' }))
      const tabs = within(screen.getByRole('tablist', { name: '工作区标签' }))
      expect(tabs.getAllByRole('tab', { name: '修复登录' })).toHaveLength(2)
      expect(tabs.getByRole('tab', { name: '新对话' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }

    // Booting popout mode with an unknown/unauthorized session ID shows explicit rejection instead of falling back
    const originalHref = window.location.href
    try {
      window.history.replaceState(null, '', '/?popout=session&session=foreign-or-missing&launch=abc123')
      const unknownView = render(<App />)
      await within(unknownView.container).findByText('无法打开此会话视图：目标会话不存在或当前账户无权访问。')
      expect(within(unknownView.container).queryByText('修复登录')).toBeNull()
      unknownView.unmount()

      // Booting popout mode with an authorized session renders standalone view and returns to full workspace cleanly
      window.history.replaceState(null, '', '/?popout=session&session=session-1&launch=abc456')
      const authorizedView = render(<App />)
      await within(authorizedView.container).findByRole('heading', { name: '修复登录' })
      expect(within(authorizedView.container).getByText('独立会话视图')).toBeTruthy()
      fireEvent.click(within(authorizedView.container).getByRole('button', { name: '切换为完整工作台' }))
      expect(window.location.search).toBe('?view=session&session=session-1')
      expect(within(authorizedView.container).getByRole('navigation', { name: '主导航' })).toBeTruthy()
      authorizedView.unmount()
      const restoredView = render(<App />)
      await within(restoredView.container).findByRole('heading', { name: session.title })
      expect(within(restoredView.container).getByRole('tablist', { name: '工作区标签' }).querySelectorAll('[role=tab]')).toHaveLength(1)
      expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/sessions') && init?.method === 'POST' || String(url).endsWith('/close'))).toBe(false)
      restoredView.unmount()
    } finally {
      window.history.replaceState(null, '', originalHref)
    }
  }, 15_000)

  it('auto-fetches catalog with refreshPolicy: auto and merges per-model configOptions when switching ACP models', async () => {
    const inspectCapabilities = { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true }
    const inspect = vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: inspectCapabilities }
      if (input.modelId === 'model-b') {
        return {
          kind: 'catalog',
          capabilities: inspectCapabilities,
          catalog: { state: 'ready', modelId: 'model-b' },
          configOptions: [
            {
              id: 'reasoning_effort',
              name: '推理强度',
              category: 'thought_level',
              type: 'select',
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
          models: [
            { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
            { id: 'model-b', name: 'Model B' },
          ],
        }
      }
      return {
        kind: 'catalog',
        capabilities: inspectCapabilities,
        catalog: { state: 'ready', modelId: 'model-a' },
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
          { id: 'model-b', name: 'Model B' },
        ],
      }
    })

    setup({ currentMachine: { ...machine, sessionConfig: true } })
    await waitForWorkspace()
    await screen.findByRole('button', { name: /模型 Model A/ })
    expect(inspect).toHaveBeenCalledWith(
      machine.id,
      'codex',
      expect.objectContaining({ kind: 'catalog', refreshPolicy: 'auto' }),
      expect.anything(),
    )

    fireEvent.click(screen.getByRole('button', { name: /模型 Model A/ }))
    const modelDialog = screen.getByRole('dialog', { name: '选择模型' })
    fireEvent.click(within(modelDialog).getByRole('button', { name: /Model B/ }))

    await waitFor(() => expect(inspect).toHaveBeenCalledWith(
      machine.id,
      'codex',
      expect.objectContaining({ kind: 'catalog', modelId: 'model-b', refreshPolicy: 'auto' }),
      expect.anything(),
    ))
    await screen.findByRole('button', { name: '模型 Model B · Medium' })
  }, 15_000)

  it('discards stale per-model catalog response after a newer base catalog refresh removes that model', async () => {
    const inspectCapabilities = { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true }
    const staleModelFetch = deferred<InspectResult>()
    let baseCount = 0
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: inspectCapabilities }
      if (input.modelId === 'model-removed') {
        return staleModelFetch.promise
      }
      baseCount += 1
      if (baseCount === 1) {
        return {
          kind: 'catalog',
          capabilities: inspectCapabilities,
          catalog: { state: 'ready', modelId: 'model-a' },
          models: [
            { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
            { id: 'model-removed', name: 'Removed Model' },
          ],
        }
      }
      return {
        kind: 'catalog',
        capabilities: inspectCapabilities,
        catalog: { state: 'ready', modelId: 'model-a' },
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
        ],
      }
    })

    setup({ currentMachine: { ...machine, sessionConfig: true } })
    await waitForWorkspace()
    await screen.findByRole('button', { name: /模型 Model A/ })

    // Select model-removed -> starts in-flight model-specific request
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: /Removed Model/ }))
    await screen.findByText('正在读取模型设置…')

    // Trigger a newer base catalog refresh via Devices -> Machine -> Harness (removes model-removed)
    const primary = within(screen.getByRole('navigation', { name: '主导航' }))
    fireEvent.click(primary.getByRole('button', { name: '设备' }))
    fireEvent.click(screen.getByRole('button', { name: '查看 开发电脑 详情' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Harness' }))
    const refreshBtn = await screen.findByRole('button', { name: '刷新模型与设置' })
    await waitFor(() => expect((refreshBtn as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(refreshBtn)
    await waitFor(() => expect(baseCount).toBeGreaterThanOrEqual(2))

    // Late stale model response arrives -> MUST be discarded and never re-insert Removed Model
    await act(async () => {
      staleModelFetch.resolve({
        kind: 'catalog',
        capabilities: inspectCapabilities,
        catalog: { state: 'ready', modelId: 'model-removed' },
        configOptions: [{ id: 'effort', name: '强度', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] }],
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
          { id: 'model-removed', name: 'Removed Model' },
        ],
      })
      await Promise.resolve()
    })

    fireEvent.click(primary.getByRole('button', { name: '工作区' }))
    fireEvent.click(screen.getByRole('button', { name: /^模型 / }))
    const modelDialog = screen.getByRole('dialog', { name: '选择模型' })
    expect(within(modelDialog).queryByRole('button', { name: /Removed Model/ })).toBeNull()
  }, 15_000)

  it('aborts attachment upload if account identity changes while Base64 encoding is in flight', async () => {
    const createAssetSpy = vi.spyOn(PlatformApi.prototype, 'createAsset')
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:acct-switch-1')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const origFileReader = globalThis.FileReader
    let triggerEncodeComplete!: () => void

    class DeferredFileReader {
      result: string | ArrayBuffer | null = null
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      readAsDataURL() {
        triggerEncodeComplete = () => {
          this.result = 'data:image/png;base64,aGVsbG8='
          this.onload?.()
        }
      }
    }
    vi.stubGlobal('FileReader', DeferredFileReader)

    try {
      const api = new PlatformApi()
      const fetcher = vi.fn(async (input: string) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/auth/status')) return response({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
        if (url.pathname.endsWith('/auth/me')) return response({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
        if (url.pathname.endsWith('/auth/logout')) return response({ ok: true })
        if (url.pathname.endsWith('/projects')) return response({ projects: [project] })
        if (url.pathname.endsWith('/machines')) return response({ machines: [machine] })
        if (url.pathname.endsWith('/sessions')) return response({ sessions: [session] })
        if (url.pathname.endsWith('/device-resources')) return response({ devices: [], limits: { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 } })
        return response({ ok: true })
      })
      vi.stubGlobal('fetch', fetcher)
      render(<App initialApi={api} />)
      await waitForWorkspace()

      const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
      const file = new File(['hello'], 'secret.png', { type: 'image/png' })
      fireEvent.paste(input, { clipboardData: { files: [file] } })
      await waitFor(() => expect(triggerEncodeComplete).toBeTypeOf('function'))

      // Account logs out / identity changes before Base64 encoding finishes
      await act(async () => {
        await api.logout()
      })
      await act(async () => {
        triggerEncodeComplete()
        await Promise.resolve()
      })

      expect(createAssetSpy).not.toHaveBeenCalled()
    } finally {
      vi.stubGlobal('FileReader', origFileReader)
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('archives an empty idle session from the sidebar in one guarded request and offers undo', async () => {
    const currentSession: Session = { ...session, projectId: project.id, hibernated: true }
    const fetcher = setup({ currentSession })
    const original = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      if (url.endsWith('/archive')) {
        currentSession.status = 'closed'
        currentSession.archivedAt = session.updatedAt
        return response(currentSession)
      }
      if (url.endsWith('/unarchive')) {
        delete currentSession.archivedAt
        return response(currentSession)
      }
      return original(url, init)
    })
    await waitForWorkspace()
    const group = within(screen.getByRole('group', { name: `${machine.name} 的会话` }))
    fireEvent.click(group.getByRole('button', { name: `${session.title} 打开方式` }))
    fireEvent.click(screen.getByRole('menuitem', { name: '结束并归档' }))
    const undo = await screen.findByRole('button', { name: '撤销' })
    const requests = fetcher.mock.calls.filter(([url]) => url.endsWith('/archive') || url.endsWith('/close'))
    expect(requests).toHaveLength(1)
    expect(requests[0][0]).toContain(`/sessions/${session.id}/archive`)
    expect(JSON.parse(String(requests[0][1]?.body))).toEqual({ closeIfIdle: true })
    fireEvent.click(undo)
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.endsWith(`/sessions/${session.id}/unarchive`))).toBe(true))
  })

  const pastedImage = {
    id: 'asset_image', name: 'diagram.png', mediaType: 'image/png', size: 5, previewable: true,
    createdAt: session.createdAt, updatedAt: session.updatedAt, version: 1,
  }

  async function pasteImage(existing: boolean, projectId?: string) {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:diagram')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const fetcher = setup({ currentSession: { ...session, projectId } })
    await waitForWorkspace()
    if (existing) {
      const machineSessions = within(screen.getByRole('group', { name: `${machine.name} 的会话` }))
      fireEvent.click(machineSessions.getByRole('button', { name: session.title }))
    } else if (projectId) {
      fireEvent.click(screen.getByRole('button', { name: project.name }))
    }
    const input = await screen.findByRole('textbox', { name: existing ? '会话消息' : '新对话消息' })
    const file = new File(['hello'], pastedImage.name, { type: pastedImage.mediaType })
    fireEvent.paste(input, { clipboardData: { files: [file] } })
    const send = screen.getByRole('button', { name: existing ? '发送消息' : '开始对话' }) as HTMLButtonElement
    const messages = () => fetcher.mock.calls.filter(([url]) => url.endsWith('/messages'))
    return { send, messages, fetcher, input }
  }

  it.each([
    { existing: false, projectId: project.id },
    { existing: true, projectId: project.id },
    { existing: false, projectId: undefined },
  ])('scopes a pasted image at upload only (existing=$existing, project=$projectId)', async ({ existing, projectId }) => {
    const upload = vi.spyOn(PlatformApi.prototype, 'createAsset').mockResolvedValue({ ...pastedImage, projectId })
    const { send, messages } = await pasteImage(existing, projectId)
    await waitFor(() => expect(upload).toHaveBeenCalledOnce())
    const request = upload.mock.calls[0][0]
    if (projectId) expect(request.projectId).toBe(projectId)
    else expect(request).not.toHaveProperty('projectId')
    await waitFor(() => expect(send.disabled).toBe(false))
    fireEvent.click(send)
    await waitFor(() => expect(messages()).toHaveLength(1))
    const payload = JSON.parse(String(messages()[0][1]?.body))
    expect(payload.attachments).toStrictEqual([{
      assetId: pastedImage.id, name: pastedImage.name, mediaType: pastedImage.mediaType, size: pastedImage.size, previewable: true,
    }])
  })

  it('blocks a pasted image returned under another project and retries the same file before sending', async () => {
    const upload = vi.spyOn(PlatformApi.prototype, 'createAsset')
      .mockResolvedValueOnce({ ...pastedImage, id: 'asset_wrong', projectId: 'project-other' })
      .mockResolvedValue({ ...pastedImage, projectId: project.id })
    const { send, messages } = await pasteImage(true, project.id)
    const retry = await screen.findByRole('button', { name: '重试上传 diagram.png' })
    expect(screen.getByAltText(pastedImage.name)).toBeTruthy()
    expect(send.disabled).toBe(true)
    fireEvent.click(send)
    expect(messages()).toHaveLength(0)
    fireEvent.click(retry)
    await waitFor(() => expect(send.disabled).toBe(false))
    expect(upload.mock.calls[1][0]).toMatchObject({ projectId: project.id, contentBase64: 'aGVsbG8=' })
    fireEvent.click(send)
    await waitFor(() => expect(messages()).toHaveLength(1))
    expect(JSON.parse(String(messages()[0][1]?.body)).attachments[0].assetId).toBe(pastedImage.id)
  })

  it('keeps the project draft and retries in the created session after the first message gets a resource 404', async () => {
    const upload = vi.spyOn(PlatformApi.prototype, 'createAsset').mockResolvedValue({ ...pastedImage, projectId: project.id })
    const { send, messages, fetcher, input } = await pasteImage(false, project.id)
    const original = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      if (url.endsWith('/messages') && messages().length === 1) {
        return response({ error: { code: 'NOT_FOUND', message: 'The requested resource does not exist.' } }, 404)
      }
      return original(url, init)
    })
    fireEvent.change(input, { target: { value: '请看附件' } })
    await waitFor(() => expect(send.disabled).toBe(false))
    fireEvent.click(send)

    await screen.findByText(/消息未发送。请检查附件/)
    expect(screen.queryByText(/检查.*Harness/)).toBeNull()
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).value).toBe('请看附件')
    expect((screen.getByAltText(pastedImage.name) as HTMLImageElement).src).toBe('blob:diagram')
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:diagram')
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await waitFor(() => expect(messages()).toHaveLength(2))
    expect(messages()[1][0]).toBe(messages()[0][0])
    expect(JSON.parse(String(messages()[0][1]?.body)).attachments).toStrictEqual(JSON.parse(String(messages()[1][1]?.body)).attachments)
    expect(JSON.parse(String(messages()[1][1]?.body)).attachments[0].assetId).toBe(pastedImage.id)
    expect(upload).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.queryByText(/消息未发送。请检查附件/)).toBeNull())
  })

  it('preserves attachment draft and preview URL when first-message submission fails with ConversationStartError', async () => {
    const createdSession: Session = { ...session, id: 'session-att-fail', title: '附件：shot.png', status: 'idle' }
    const asset = {
      id: 'asset_fail_retry',
      name: 'shot.png',
      mediaType: 'image/png',
      size: 6,
      previewable: true,
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
      version: 1,
    }
    const upload = deferred<typeof asset>()
    const createAsset = vi.spyOn(PlatformApi.prototype, 'createAsset').mockReturnValue(upload.promise)
    vi.spyOn(PlatformApi.prototype, 'startConversation').mockImplementation(async (_input, _message, options) => {
      options?.onCreated?.(createdSession)
      throw new ConversationStartError('首条消息未能提交，草稿已保留。', createdSession, new ApiError('timeout', 408, 'SESSION_OPEN_TIMEOUT'))
    })
    const sendMessageSpy = vi.spyOn(PlatformApi.prototype, 'sendMessage').mockResolvedValue({ commandId: 'cmd_retry_ok' })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:keep-on-fail')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    try {
      setup({ sessions: [createdSession] })
      await waitForWorkspace()

      const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
      const file = new File(['binary'], 'shot.png', { type: 'image/png' })
      fireEvent.paste(input, { clipboardData: { files: [file] } })
      await waitFor(() => expect(createAsset).toHaveBeenCalled(), { timeout: 5000 })
      await act(async () => { upload.resolve(asset) })

      const startBtn = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
      expect(startBtn.disabled).toBe(false)
      fireEvent.click(startBtn)

      // After failure, pane transitions to Conversation with attachment & preview URL still intact!
      await screen.findByText('首条消息未能提交，草稿已保留。')
      const restoredImg = await screen.findByAltText('shot.png') as HTMLImageElement
      expect(restoredImg.src).toBe('blob:keep-on-fail')
      expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:keep-on-fail')

      // Pure-attachment retry directly from the recovered Conversation composer succeeds and then revokes
      const retrySendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
      expect(retrySendBtn.disabled).toBe(false)
      fireEvent.click(retrySendBtn)
      await waitFor(() => expect(sendMessageSpy).toHaveBeenCalledWith(
        'session-att-fail',
        expect.objectContaining({
          text: '',
          attachments: [expect.objectContaining({ assetId: 'asset_fail_retry', name: 'shot.png' })],
        }),
      ))
      await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:keep-on-fail'))
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('gives split-duplicated new-conversation attachment drafts independent blob URLs so removing one side keeps the sibling intact', async () => {
    vi.spyOn(PlatformApi.prototype, 'createAsset').mockResolvedValue({
      id: 'asset_split_1',
      name: 'diagram.png',
      mediaType: 'image/png',
      size: 6,
      previewable: true,
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
      version: 1,
    })
    let urlCounter = 0
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:split-preview-${++urlCounter}`)
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    try {
      setup()
      await waitForWorkspace()

      const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
      const file = new File(['pixels'], 'diagram.png', { type: 'image/png' })
      fireEvent.paste(input, { clipboardData: { files: [file] } })
      await screen.findByAltText('diagram.png')

      // Split the new conversation pane horizontally
      fireEvent.click(screen.getByRole('button', { name: '在 新对话 右侧拆分' }))

      await waitFor(() => expect(screen.getAllByAltText('diagram.png')).toHaveLength(2))
      const imgs = screen.getAllByAltText('diagram.png') as HTMLImageElement[]
      expect(imgs[0].src).toBe('blob:split-preview-1')
      expect(imgs[1].src).toBe('blob:split-preview-2')

      // Remove attachment on the first pane -> revokes ONLY blob:split-preview-1, leaving blob:split-preview-2 alive
      const removeButtons = screen.getAllByRole('button', { name: '移除附件 diagram.png' })
      fireEvent.click(removeButtons[0])
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:split-preview-1')
      expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:split-preview-2')
      expect(screen.getAllByAltText('diagram.png')).toHaveLength(1)
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('replays pending @ file query immediately when initial workspaceFiles response completes with truncated: true', async () => {
    const initialLoad = deferred<{ cwd: string; files: Array<{ path: string; isDir: boolean }>; truncated: boolean }>()
    const workspaceFilesSpy = vi.spyOn(PlatformApi.prototype, 'workspaceFiles').mockImplementation(async (_machineId, input) => {
      if (!input?.query) {
        return initialLoad.promise
      }
      return {
        cwd: 'C:\\Projects',
        files: [{ path: 'src/deep/target-widget.tsx', isDir: false }],
        truncated: false,
      }
    })

    setup()
    await waitForWorkspace()

    const input = screen.getByLabelText('新对话消息') as HTMLTextAreaElement
    // User types @deep/target BEFORE initial workspaceFiles resolves
    fireEvent.change(input, { target: { value: '检查 @deep/target', selectionStart: 15 } })
    await waitFor(() => expect(workspaceFilesSpy).toHaveBeenCalledTimes(1))
    expect(workspaceFilesSpy).toHaveBeenCalledWith('machine-1', { cwd: 'C:\\Projects', limit: 1500 }, expect.any(AbortSignal))

    // Initial index resolves with truncated: true -> App immediately dispatches supplementary query for 'deep/target'
    await act(async () => {
      initialLoad.resolve({
        cwd: 'C:\\Projects',
        files: [{ path: 'README.md', isDir: false }],
        truncated: true,
      })
      await Promise.resolve()
    })

    await waitFor(() => expect(workspaceFilesSpy).toHaveBeenCalledWith(
      'machine-1',
      { cwd: 'C:\\Projects', query: 'deep/target', limit: 100 },
      expect.any(AbortSignal),
    ))
    await screen.findByRole('option', { name: /src\/deep\/target-widget\.tsx/ })
  })

  it('opens a native branch without sending a synthetic first message when BranchSessionModal prompt is left blank', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const fetcher = setup({
      currentMachine: { ...machine, nativeFork: true },
      currentSession: { ...session, capabilities: { ...capabilities, fork: true, forkAt: true }, status: 'idle', autoApprove: false },
      events: [
        event(1, 'user_message', '先看方案'),
        event(2, 'assistant_message', '完整回复', { forkAnchor: 'native-turn-2' }),
      ],
    })
    await waitForWorkspace()
    fireEvent.click(screen.getByRole('button', { name: session.title }))

    const branchBtn = await screen.findByRole('button', { name: '从此处创建分支' })
    fireEvent.click(branchBtn)
    const dialog = screen.getByRole('dialog', { name: '从本条回复创建分支' })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建分支会话' }))

    await waitFor(() => {
      const postSession = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/sessions') && init?.method === 'POST')
      expect(postSession).toBeTruthy()
      expect(JSON.parse(String(postSession?.[1]?.body))).toMatchObject({
        machineId: machine.id,
        harnessId: 'codex',
        autoApprove: false,
        handoffFromSessionId: session.id,
        handoffUpToSequence: 2,
        handoffMode: 'branch',
      })
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '从本条回复创建分支' })).toBeNull())
    expect(fetcher.mock.calls.some(([url, init]) => String(url).endsWith('/messages') && init?.method === 'POST')).toBe(false)
    await screen.findByRole('heading', { name: `${session.title} · 分支` })
  }, 15_000)
})

describe('event replay', () => {
  it('deduplicates overlapping replay pages and keeps event ordering', () => {
    const first = event(1, 'assistant_delta', '你好')
    const second = event(2, 'assistant_delta', '世界')
    expect(mergeEvents([second], [first, second]).map((item) => item.sequence)).toEqual([1, 2])
    expect(transcript([first, second])[0].text).toBe('你好世界')
  })

  it('removes resolved and terminal permission requests', () => {
    const request = event(1, 'permission_request', undefined, { requestId: 'p', title: '审批', options: [{ id: 'yes', name: '同意' }] })
    expect(pendingPermissions([request])).toHaveLength(1)
    expect(pendingPermissions([request, event(2, 'permission_resolved', undefined, { requestId: 'p' })])).toEqual([])
    expect(pendingPermissions([request, event(2, 'status', undefined, { status: 'closed' })])).toEqual([])
  })
})
