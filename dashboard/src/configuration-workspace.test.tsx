import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { ConfigurationWorkspace } from './configuration-workspace'
import { SubscriptionAccounts } from './subscription-accounts'
import type { SubscriptionAccount } from './device-resource-contract'
import type { Configuration, ConfigurationDetail, LibraryLimits } from './resource-contract'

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
