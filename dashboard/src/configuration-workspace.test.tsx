import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { ConfigurationWorkspace } from './configuration-workspace'
import { SubscriptionAccounts } from './subscription-accounts'
import type { SubscriptionAccount } from './device-resource-contract'
import type { Configuration, ConfigurationDetail, LibraryLimits } from './resource-contract'
import type { SessionGrants } from './session-grants-contract'
import type { Machine, Project, ResidentAgent, Session } from './types'

vi.mock('./configuration-content-editor', async () => ({ ConfigurationContentEditor: (await import('./configuration-library.test-helpers')).ConfigurationEditorFixture }))
const limits: LibraryLimits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const entry: Configuration = { id: 'review-config', name: '审查约定', kind: 'text', category: 'general', filename: 'review.txt', size: 24, version: 1, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const network = vi.fn(() => Promise.reject(new Error('Unexpected network request in a configuration workspace fixture.')))
beforeEach(() => {
  network.mockClear()
  vi.stubGlobal('fetch', network)
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})
afterEach(() => { cleanup(); expect(network).not.toHaveBeenCalled(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function fixture() {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'fixture-owner', name: 'Owner', email: 'owner@example.test' })
  vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [], limits })
  vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [] })
  const list = vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [entry], limits })
  const detail = vi.spyOn(api, 'configuration').mockResolvedValue({ ...entry, content: 'Original review instructions' })
  const update = vi.spyOn(api, 'updateConfiguration').mockResolvedValue({ ...entry, version: 2 })
  const props = { api, active: true, machines: [], sessions: [], events: {}, onDirtyChange: vi.fn() }
  return { api, list, detail, update, props }
}

async function selectEntry() {
  fireEvent.click(await screen.findByRole('treeitem', { name: '通用配置' }))
  fireEvent.click(await screen.findByRole('treeitem', { name: entry.name }))
}

async function loadEntry() {
  await selectEntry()
  await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Original review instructions'))
}

describe('session permissions', () => {
  const session = { kind: 'session', id: 'ses_1', name: '普通会话', projectId: '' } as const
  const resident = { kind: 'resident', id: 'agt_1', name: '项目分身', projectId: 'p1' } as const
  const memoryLimits = { maxContentBytes: 1024, maxItemsPerScope: 100, maxTotalItems: 100, maxHistoryPerItem: 1, maxTokensPerUser: 1 }
  const library = { scope: 'library', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 } as const
  const agent: ResidentAgent = {
    scope: 'project', projectId: resident.projectId, ownerId: 'fixture-owner', id: resident.id, name: resident.name,
    roleKind: 'specialist', epoch: 1, enabled: true, sortOrder: 2, instructions: '保留原指令',
    createdAt: entry.createdAt, updatedAt: entry.updatedAt, automationScopes: ['automation_config'],
  }
  const inventory: SessionGrants = {
    subjects: [session, resident],
    capabilities: [
      { id: 'automation_config', name: '自动化配置', description: '配置自动化草案', platform: false },
      { id: 'platform.inspect', name: '平台资源清单', description: '读取平台资源', platform: true },
    ], grants: [],
  }
  const machine: Machine = {
    id: 'test-machine', name: '开发机', os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance1',
    capacity: 1, roots: ['/workspace'], harnesses: [], lastSeen: entry.createdAt, online: true, revoked: false,
  }
  const concrete: Session = {
    id: session.id, ownerId: agent.ownerId, title: session.name, machineId: machine.id, harnessId: 'codex', cwd: '/workspace',
    status: 'idle', createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
  }
  const project: Project = { id: resident.projectId, ownerId: agent.ownerId, name: '项目', myRole: 'owner',
    createdAt: entry.createdAt, updatedAt: entry.updatedAt }

  it('uses the existing management confirmation on a concrete session, independent of platform permissions', async () => {
    const { api, props } = fixture()
    const onSetResidentManagement = vi.fn().mockResolvedValue(undefined)
    const management = { machines: [machine], projects: [], sessions: [concrete], onSetResidentManagement }
    vi.spyOn(api, 'sessionGrants').mockResolvedValue(inventory)
    const save = vi.spyOn(api, 'setSessionGrant')
    const view = render(<ConfigurationWorkspace {...props} residentManagement={management} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '允许管理分身…' }))
    expect(screen.getByText(/交接后的新对话都不会继承/)).toBeTruthy()
    expect(onSetResidentManagement).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '允许' }))
    await waitFor(() => expect(onSetResidentManagement).toHaveBeenCalledExactlyOnceWith(concrete.id, true))
    view.rerender(<ConfigurationWorkspace {...props} residentManagement={{ ...management,
      sessions: [{ ...concrete, residentManagement: true, residentManagementRestricted: true }] }} />)
    fireEvent.click(await screen.findByRole('button', { name: '撤销分身管理权限' }))
    fireEvent.click(screen.getByRole('button', { name: '撤销权限' }))
    await waitFor(() => expect(onSetResidentManagement).toHaveBeenLastCalledWith(concrete.id, false))
    expect(save).not.toHaveBeenCalled()
  })

  it('allows revocation only for an owned session that is no longer in the platform grant inventory', async () => {
    const { api, props } = fixture()
    const onSetResidentManagement = vi.fn().mockResolvedValue(undefined)
    const locked = { ...concrete, residentManagement: true, residentManagementRestricted: true }
    const management = { machines: [], projects: [], sessions: [locked, { ...locked, ownerId: 'other', id: 'other' }], onSetResidentManagement }
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [] })
    render(<ConfigurationWorkspace {...props} residentManagement={management} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '撤销分身管理权限' }))
    expect(screen.queryByText('自动化配置')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '撤销权限' }))
    await waitFor(() => expect(onSetResidentManagement).toHaveBeenCalledExactlyOnceWith(concrete.id, false))
  })

  it('only offers management for the current eligible resident session and stops a stale confirmation', async () => {
    const { api, props } = fixture()
    const onSetResidentManagement = vi.fn().mockResolvedValue(undefined)
    const bound = { ...concrete, projectId: project.id, residentAgentId: agent.id, residentEpoch: agent.epoch }
    const eligible = { ...agent, activeSessionId: bound.id, automationScopes: undefined }
    const management = { machines: [machine], projects: [project], sessions: [bound], residentAgents: [eligible], onSetResidentManagement }
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [resident] })
    const view = render(<ConfigurationWorkspace {...props} residentManagement={management} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '允许管理分身…' }))
    expect(screen.getByRole('dialog').textContent).toContain(bound.title)
    view.rerender(<ConfigurationWorkspace {...props} residentManagement={{ ...management,
      residentAgents: [{ ...eligible, activeSessionId: 'another' }] }} />)
    expect(screen.getByText(/绑定或权限已变化/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '允许' }))
    expect(onSetResidentManagement).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    view.rerender(<ConfigurationWorkspace {...props} residentManagement={{ ...management,
      residentAgents: [{ ...eligible, automationScopes: [] }] }} />)
    expect(screen.queryByRole('button', { name: '允许管理分身…' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '允许 1 小时' }))
    expect(screen.getByRole('dialog').textContent).toContain('1 小时授权跟随分身')
    expect(screen.getByRole('dialog').textContent).toContain('在对话中批准 1 小时只对当时的会话生效')
  })

  it('only offers scripts from the selected subject’s project', async () => {
    const { api, props } = fixture()
    const script = { id: 'scripts.run:scr_0123456789abcdef0123456789abcdef:1', projectId: 'p1', name: '运行校验脚本', description: '仅此版本', platform: false }
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({
      ...inventory, subjects: [resident],
      capabilities: [script, { ...script, id: script.id.replace('scr_0', 'scr_a'), name: '其他项目脚本', projectId: 'p2' }],
    })
    render(<ConfigurationWorkspace {...props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    expect(await screen.findByText(script.name)).toBeTruthy()
    expect(screen.queryByText('其他项目脚本')).toBeNull()
  })

  it('confirms a temporary grant to the selected session and refreshes its expiry without exposing platform actions', async () => {
    const { api, props } = fixture()
    const get = vi.spyOn(api, 'sessionGrants').mockResolvedValueOnce(inventory).mockResolvedValue({
      ...inventory, subjects: [resident, session],
      grants: [{ ...session, capability: 'automation_config', source: 'grant', mode: 'hour', expiresAt: new Date(Date.now() + 3600000).toISOString() }],
    })
    const save = vi.spyOn(api, 'setSessionGrant').mockResolvedValue()
    render(<ConfigurationWorkspace {...props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '允许 1 小时' }))
    expect(screen.queryByText('平台资源清单')).toBeNull()
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent).toContain('普通会话')
    fireEvent.click(screen.getByRole('button', { name: '确认授权' }))
    await screen.findByText(/到期$/)
    expect(save).toHaveBeenCalledWith({ kind: 'session', id: session.id, capability: 'automation_config', mode: 'hour' })
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: '允许 1 小时' })).toBeNull()
  })

  it('keeps resident permissions from the original editor and revokes only the separate grant', async () => {
    const { api, props } = fixture()
    const inherited = { ...resident, capability: 'automation_config', mode: 'always', source: 'resident' } as const
    vi.spyOn(api, 'sessionGrants').mockResolvedValueOnce({
      ...inventory, grants: [inherited, { ...inherited, source: 'grant' }],
    }).mockResolvedValue({ ...inventory, grants: [inherited] })
    const save = vi.spyOn(api, 'setSessionGrant').mockResolvedValue()
    render(<ConfigurationWorkspace {...props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: /授权对象/ }))
    fireEvent.click(await screen.findByRole('option', { name: /项目分身/ }))
    expect(screen.getByText('分身预设已授权')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '允许 1 小时' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '撤销授权' }))
    expect(screen.getByRole('dialog').textContent).toContain('分身原有的授权仍然有效')
    fireEvent.click(screen.getByRole('button', { name: '确认撤销' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '撤销授权' })).toBeNull())
    expect(await screen.findByText('分身预设已授权')).toBeTruthy()
    expect(save).toHaveBeenCalledWith({ kind: 'resident', id: resident.id, capability: inherited.capability, mode: 'revoke' })
    expect(screen.queryByRole('button', { name: '永久允许' })).toBeNull()
  })

  it('opens the existing resident permission editor in place and only patches changed grants', async () => {
    const { api, props } = fixture()
    const save = vi.fn().mockResolvedValue(undefined)
    const get = vi.spyOn(api, 'sessionGrants').mockResolvedValueOnce({
      ...inventory, subjects: [resident], grants: [{ ...resident, capability: 'automation_config', mode: 'always', source: 'resident' }],
    }).mockResolvedValue({ ...inventory, subjects: [resident] })
    vi.spyOn(api, 'listResidentAgents').mockResolvedValue({ agents: [agent] })
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({ scopes: [], limits: memoryLimits })
    render(<ConfigurationWorkspace {...props} onSaveResidentPermissions={save} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '管理分身权限' }))
    const form = within(await screen.findByRole('dialog', { name: '分身权限 · 项目分身' }))
    expect(form.queryByLabelText(/^名称/)).toBeNull()
    expect(form.queryByText('挂载远程连接设备')).toBeNull()
    expect(form.queryByRole('checkbox', { name: /允许查询项目/ })).toBeNull()
    expect(form.getByRole('button', { name: '保存权限' }).matches(':disabled')).toBe(true)
    fireEvent.click(form.getByRole('checkbox', { name: '允许起草与预演自动化配置' }))
    fireEvent.click(form.getByRole('button', { name: '保存权限' }))
    await screen.findByRole('button', { name: '永久允许' })
    expect(save).toHaveBeenCalledWith({ automationScopes: null }, agent.id)
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('can change a personal router’s delegation, memory and library permissions in one save', async () => {
    const { api, props } = fixture()
    const save = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [{ ...resident, projectId: '' }] })
    vi.spyOn(api, 'listResidentAgents').mockResolvedValue({ agents: [{
      ...agent, scope: 'personal', projectId: undefined, roleKind: 'router', automationScopes: [],
    }] })
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({ limits: memoryLimits, scopes: [
      { ...library, name: '工作笔记', libraryId: 'lib1', role: 'owner' },
      { ...library, name: '其他人的库', libraryId: 'lib2', role: 'editor' },
    ] })
    render(<ConfigurationWorkspace {...props} onSaveResidentPermissions={save} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '管理分身权限' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /允许查询项目/ }))
    fireEvent.click(screen.getByText('允许分身维护个人空间记忆'))
    fireEvent.click(await screen.findByText('独立记忆库'))
    expect(screen.queryByText('其他人的库')).toBeNull()
    fireEvent.click(screen.getByText('工作笔记'))
    fireEvent.click(screen.getByText('允许写入'))
    fireEvent.click(screen.getByRole('button', { name: '保存权限' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith({
      automationScopes: ['project_delegate'], personalMemoryWrite: true,
      memoryLibraryBindings: [{ libraryId: 'lib1', mode: 'write' }],
    }, agent.id))
  })

  it('leaves an explicit empty automation list untouched when removing a library', async () => {
    const { api, props } = fixture()
    const save = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [resident] })
    vi.spyOn(api, 'listResidentAgents').mockResolvedValue({ agents: [{
      ...agent, automationScopes: [], memoryLibraryBindings: [{ libraryId: 'lib1', mode: 'write' }],
    }] })
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({ limits: memoryLimits, scopes: [
      { ...library, name: '工作笔记', libraryId: 'lib1', role: 'owner' },
    ] })
    render(<ConfigurationWorkspace {...props} onSaveResidentPermissions={save} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '管理分身权限' }))
    fireEvent.click(await screen.findByText('工作笔记'))
    fireEvent.click(screen.getByRole('button', { name: '保存权限' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith({ memoryLibraryBindings: [] }, agent.id))
  })

  it.each([{ restrictedAutomation: true }, { ownerId: 'other' }, { projectId: 'p2' }])('refuses a stale resident target %o', async change => {
    const { api, props } = fixture()
    const save = vi.fn()
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [resident] })
    vi.spyOn(api, 'listResidentAgents').mockResolvedValue({ agents: [{ ...agent, ...change }] })
    render(<ConfigurationWorkspace {...props} onSaveResidentPermissions={save} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    fireEvent.click(await screen.findByRole('button', { name: '管理分身权限' }))
    await screen.findByText('此分身不可编辑，请刷新权限清单。')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('shows read-only session presets, delegation sources and the impact of shortening admin access', async () => {
    const { api, props } = fixture()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ ...api.currentUser!, isSiteAdmin: true })
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({
      ...inventory, capabilities: [...inventory.capabilities, { id: 'platform.admin', name: '平台管理', description: '管理平台', platform: true }],
      grants: [
        { ...session, capability: 'automation_config', mode: 'always', source: 'session' },
        { ...session, capability: 'platform.admin', mode: 'always', source: 'grant', delegatedBy: resident.id },
      ],
    })
    render(<ConfigurationWorkspace {...props} isAdmin />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    const preset = within(await screen.findByRole('group', { name: '自动化配置' }))
    expect(preset.getByText('会话预设已授权 · 只读')).toBeTruthy()
    expect(preset.queryByRole('button')).toBeNull()
    const admin = within(screen.getByRole('group', { name: '平台管理' }))
    expect(screen.getByText('已包含在全部平台权限中')).toBeTruthy()
    expect(screen.getByText(/单独授予的权限仍按各自期限生效/)).toBeTruthy()
    expect(admin.getByText(/转授来源/).textContent).toContain('项目分身 · agt_1')
    fireEvent.click(admin.getByRole('button', { name: '允许 1 小时' }))
    expect(screen.getByRole('dialog').textContent).toContain('包括向其他会话和分身转授权')
    expect(screen.getByRole('dialog').textContent).toContain('由它转授的下级权限也会失效')
  })

  it('identifies platform access for admins and explicitly confirms permanent resident access', async () => {
    const { api, props } = fixture()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ ...api.currentUser!, isSiteAdmin: true })
    vi.spyOn(api, 'sessionGrants').mockResolvedValue({ ...inventory, subjects: [resident] })
    const save = vi.spyOn(api, 'setSessionGrant').mockRejectedValue(new Error('授权未完成'))
    render(<ConfigurationWorkspace {...props} isAdmin />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '会话权限' }))
    const group = within(await screen.findByRole('group', { name: '平台资源清单' }))
    expect(group.getByText('平台级')).toBeTruthy()
    fireEvent.click(group.getByRole('button', { name: '永久允许' }))
    expect(screen.getByRole('dialog').textContent).toContain('分身切换对话后仍有效')
    fireEvent.click(screen.getByRole('button', { name: '确认授权' }))
    await screen.findByText('授权未完成')
    expect(save).toHaveBeenCalledWith({ kind: 'resident', id: resident.id, capability: 'platform.inspect', mode: 'always' })
  })
})

describe('configuration workspace state boundaries', () => {
  it('selects a newly saved configuration in its parent tree and opens its persisted detail', async () => {
    const value = fixture()
    const content = '{"name":"docs","transport":"http","url":"https://docs.example/mcp"}'
    const saved: Configuration = { ...entry, id: 'created-mcp', name: '文档 MCP', kind: 'json', category: 'mcp', filename: 'mcp.json' }
    const create = vi.spyOn(value.api, 'createConfiguration').mockResolvedValue(saved)
    value.detail.mockImplementation(async id => id === saved.id ? { ...saved, content } : { ...entry, content: 'Original review instructions' })
    vi.spyOn(value.api, 'configurationSyncPolicy').mockResolvedValue({ policy: { resourceId: saved.id, autoSync: false, scope: 'all', machineIds: [], harnesses: [], version: 0 }, deployments: [] })
    render(<ConfigurationWorkspace {...value.props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: 'MCP' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '新增MCP' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '新增MCP' }))
    const form = screen.getByRole('form', { name: '新增MCP配置' })
    await waitFor(() => expect(within(form).getByLabelText('配置名称').matches(':disabled')).toBe(false))
    fireEvent.change(within(form).getByLabelText('配置名称'), { target: { value: saved.name } })
    fireEvent.input(within(form).getByLabelText('配置内容'), { target: { textContent: content } })
    fireEvent.click(within(form).getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(screen.getByRole('treeitem', { name: saved.name }).getAttribute('aria-selected')).toBe('true'))
    const detail = screen.getByRole('form', { name: '编辑配置' })
    await waitFor(() => expect(within(detail).getByLabelText('配置内容').textContent).toBe(content))
    expect(within(detail).getByLabelText('配置名称').matches(':disabled')).toBe(false)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: saved.name, category: 'mcp', filename: 'mcp.json', content }))
  }, 15000)

  it('unlocks a category creation form after aborting an unfinished detail read and ignores the late response', async () => {
    const value = fixture(), pending = deferred<ConfigurationDetail>()
    let signal: AbortSignal | undefined
    value.detail.mockImplementation((_id, currentSignal) => { signal = currentSignal; return pending.promise })
    render(<ConfigurationWorkspace {...value.props} />)
    await selectEntry()
    await waitFor(() => expect(value.detail).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('treeitem', { name: 'MCP' }))
    expect(screen.queryByRole('form', { name: '新增MCP配置' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新增MCP' }))
    const form = await screen.findByRole('form', { name: '新增MCP配置' })
    await waitFor(() => expect(within(form).getByLabelText('配置名称').matches(':disabled')).toBe(false))
    expect(signal?.aborted).toBe(true)
    await act(async () => { pending.resolve({ ...entry, content: 'Late private detail' }) })
    expect(within(form).getByLabelText('配置内容').textContent).toBe('')
    expect(within(form).queryByLabelText('配置文件名')).toBeNull()
    expect(within(form).getByText('HTTP MCP JSON')).toBeTruthy()
  })

  it('returns to the category and its usable creation form after a delayed successful deletion', async () => {
    const value = fixture(), removal = deferred<void>()
    const remove = vi.spyOn(value.api, 'deleteConfiguration').mockImplementation(async () => {
      await removal.promise
      value.list.mockResolvedValue({ configurations: [], limits })
    })
    render(<ConfigurationWorkspace {...value.props} />)
    await loadEntry()
    fireEvent.click(screen.getByRole('button', { name: '删除配置' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '删除配置？' })).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.getAllByRole('treeitem').every(item => item.hasAttribute('disabled'))).toBe(true))
    await act(async () => { removal.resolve() })
    await waitFor(() => expect(screen.getByRole('treeitem', { name: '通用配置' }).getAttribute('aria-selected')).toBe('true'))
    expect(screen.queryByRole('treeitem', { name: entry.name })).toBeNull()
    expect(screen.queryByRole('form', { name: /新增通用配置/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新增通用配置' }))
    const form = screen.getByRole('form', { name: /新增通用配置/ })
    expect((within(form).getByLabelText('配置名称') as HTMLInputElement).value).toBe('')
    expect(within(form).getByLabelText('配置名称').matches(':disabled')).toBe(false)
    expect(remove).toHaveBeenCalledWith(entry.id, entry.version)
  })

  it('discards an existing configuration draft through subscriptions and reloads the same selected id with a usable version', async () => {
    const value = fixture()
    render(<ConfigurationWorkspace {...value.props} />)
    await loadEntry()
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Unsaved local edit' } })
    await waitFor(() => expect(value.props.onDirtyChange).toHaveBeenLastCalledWith(true))
    fireEvent.click(screen.getByRole('treeitem', { name: '订阅账号' }))
    const confirmation = screen.getByRole('dialog', { name: '放弃未保存的修改？' })
    expect(screen.getByLabelText('配置内容').textContent).toBe('Unsaved local edit')
    value.detail.mockResolvedValue({ ...entry, version: 2, content: 'Current cloud instructions' })
    value.update.mockResolvedValue({ ...entry, version: 3 })
    fireEvent.click(within(confirmation).getByRole('button', { name: '放弃并切换' }))
    await screen.findByRole('main', { name: '订阅账号' })
    expect(value.detail).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('treeitem', { name: entry.name }))
    await waitFor(() => expect(within(screen.getByRole('main', { name: '配置' })).getByLabelText('配置内容').textContent).toBe('Current cloud instructions'))
    expect(value.detail).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('treeitem', { name: entry.name }).getAttribute('aria-selected')).toBe('true')
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'New edit after returning' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(value.update).toHaveBeenCalledWith(entry.id, expect.objectContaining({ content: 'New edit after returning', expectedVersion: 2 })))
  }, 15000)

  it('locks all tree navigation during a delayed save without opening a discard dialog or switching selection', async () => {
    const value = fixture(), saved = deferred<Configuration>()
    value.update.mockReturnValue(saved.promise)
    render(<ConfigurationWorkspace {...value.props} />)
    await loadEntry()
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Saving these instructions' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => {
      const items = screen.getAllByRole('treeitem')
      expect(items.length).toBeGreaterThan(0)
      expect(items.every(item => item.hasAttribute('disabled'))).toBe(true)
    })
    fireEvent.click(screen.getByRole('treeitem', { name: 'MCP' }))
    fireEvent.click(screen.getByRole('treeitem', { name: '订阅账号' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('treeitem', { name: entry.name }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByLabelText('配置内容').textContent).toBe('Saving these instructions')
    await act(async () => { saved.resolve({ ...entry, version: 2 }) })
    await waitFor(() => expect(screen.getAllByRole('treeitem').every(item => !item.hasAttribute('disabled'))).toBe(true))
  })

  it('does not replay a successful save toast after dismissing and returning to the configuration page', async () => {
    const value = fixture()
    const view = render(<ConfigurationWorkspace {...value.props} />)
    await loadEntry()
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Saved successfully' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    expect((await screen.findByRole('status')).textContent).toContain('已保存到账户云端库')
    fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    expect(screen.queryByRole('status')).toBeNull()
    view.rerender(<ConfigurationWorkspace {...value.props} active={false} />)
    view.rerender(<ConfigurationWorkspace {...value.props} active />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByLabelText('配置内容').textContent).toBe('Saved successfully')
  })

  it('manages subscription accounts in modals with toast feedback, accurate filters, drawer behavior, and tree locking', async () => {
    const value = fixture()
    const sub: SubscriptionAccount = { id: 'sub-1', name: '主力 Codex', provider: 'codex', email: 'sub@example.test', plan: 'Pro', status: 'unverified', version: 2, createdAt: entry.createdAt, updatedAt: entry.updatedAt }
    const createdSub: SubscriptionAccount = { id: 'sub-2', name: '备用 Claude', provider: 'claude', status: 'unverified', version: 1, createdAt: entry.createdAt, updatedAt: entry.updatedAt }
    vi.spyOn(value.api, 'subscriptionAccounts').mockResolvedValue({ entries: [sub], limits })
    vi.spyOn(value.api, 'subscriptionAccount').mockResolvedValue({ ...sub, notes: '团队账号' })
    const createSub = vi.spyOn(value.api, 'createSubscriptionAccount').mockResolvedValue(createdSub)
    const delPending = deferred<void>()
    const delSub = vi.spyOn(value.api, 'deleteSubscriptionAccount').mockRejectedValueOnce(new ApiError('版本冲突，请刷新。', 409, 'RESOURCE_CHANGED')).mockImplementationOnce(() => delPending.promise)

    render(<ConfigurationWorkspace {...value.props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: '订阅账号' }))
    await screen.findByText('主力 Codex')
    expect(screen.queryByText(/未关联登录/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^筛选 Agent/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Claude' }))
    expect(screen.getByText('没有匹配的云端账号。')).toBeTruthy()
    expect(screen.queryByText(/还没有托管的云端账号/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^筛选 Agent/ }))
    fireEvent.click(await screen.findByRole('option', { name: '全部 Agent' }))

    fireEvent.click(screen.getByRole('button', { name: '添加云端账号' }))
    const createDialog = screen.getByRole('dialog', { name: '添加云端账号' })
    fireEvent.change(within(createDialog).getByLabelText(/账号名称/), { target: { value: '备用 Claude' } })
    fireEvent.click(createDialog.querySelector('button[aria-haspopup="listbox"]')!)
    fireEvent.click(await within(createDialog).findByRole('option', { name: 'Claude' }))
    fireEvent.click(within(createDialog).getByRole('button', { name: '关闭窗口' }))
    const discardDialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(discardDialog).getByRole('button', { name: '继续编辑' }))
    fireEvent.click(within(createDialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(createSub).toHaveBeenCalledWith(expect.objectContaining({ name: '备用 Claude', provider: 'claude' }), expect.any(AbortSignal)))
    expect((await screen.findByRole('status')).textContent).toContain('已添加云端账号')
    fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))

    fireEvent.click(screen.getByRole('button', { name: '删除 备用 Claude' }))
    const confirmDelete = screen.getByRole('dialog', { name: '删除云端账号？' })
    fireEvent.click(within(confirmDelete).getByRole('button', { name: '删除' }))
    await within(confirmDelete).findByText('版本冲突，请刷新。')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    fireEvent.click(within(confirmDelete).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.getAllByRole('treeitem').every(item => item.hasAttribute('disabled'))).toBe(true))
    await act(async () => { delPending.resolve() })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除云端账号？' })).toBeNull())
    expect(delSub).toHaveBeenCalledTimes(2)
    expect((await screen.findByRole('status')).textContent).toContain('已删除云端账号')
  })

  it('keeps mobile subscription drawer open when clicking search input and keeps CAS 409 draft across hide/show', async () => {
    const value = fixture()
    const sub: SubscriptionAccount = { id: 'sub-1', name: '主力 Codex', provider: 'codex', email: 'sub@example.test', plan: 'Pro', status: 'unverified', version: 3, createdAt: entry.createdAt, updatedAt: entry.updatedAt }
    vi.spyOn(value.api, 'subscriptionAccounts').mockResolvedValue({ entries: [sub], limits })
    vi.spyOn(value.api, 'subscriptionAccount').mockResolvedValue({ ...sub, notes: '' })
    vi.spyOn(value.api, 'updateSubscriptionAccount').mockRejectedValue(new ApiError('版本已变化。', 409, 'RESOURCE_CHANGED'))
    const onSelect = vi.fn()
    const props = {
      api: value.api,
      active: true,
      navigation: <input aria-label="抽屉内搜索" placeholder="搜索" onClick={() => {}} />,
      onDirtyChange: vi.fn(),
    }
    const view = render(<SubscriptionAccounts {...props} />)
    await screen.findByText('主力 Codex')

    fireEvent.click(screen.getByRole('button', { name: '打开配置分类' }))
    const drawer = screen.getByRole('dialog', { name: '配置分类' })
    fireEvent.click(within(drawer).getByLabelText('抽屉内搜索'))
    expect(screen.getByRole('dialog', { name: '配置分类' })).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭窗口' }))

    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    const editDialog = await screen.findByRole('dialog', { name: '编辑云端账号' })
    await waitFor(() => expect((within(editDialog).getByLabelText(/账号名称/) as HTMLInputElement).value).toBe('主力 Codex'))
    fireEvent.change(within(editDialog).getByLabelText('订阅方案（可选）'), { target: { value: 'Enterprise' } })
    fireEvent.click(within(editDialog).getByRole('button', { name: '保存' }))
    await within(editDialog).findByText('版本已变化。')

    view.rerender(<SubscriptionAccounts {...props} active={false} />)
    view.rerender(<SubscriptionAccounts {...props} active />)
    const reopened = await screen.findByRole('dialog', { name: '编辑云端账号' })
    expect((within(reopened).getByLabelText('订阅方案（可选）') as HTMLInputElement).value).toBe('Enterprise')
    expect(within(reopened).getByText('版本已变化。')).toBeTruthy()
    expect(onSelect).not.toHaveBeenCalled()
  })
})
