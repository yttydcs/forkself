import { StrictMode, useState } from 'react'
import { act, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { MemoryItemDetail, MemoryItemSummary, MemoryLimits, MemoryListInput, MemoryScopeInfo, MemorySearchHit } from './memory-contract'
import { InformationWorkspace, MemoryWorkspace } from './memory-workspace'
import { SaveMemoryDialog } from './conversation'
import type { Asset, LibraryLimits } from './resource-contract'
import type { Project, Session, SessionEvent } from './types'

vi.mock('./content-editor', () => ({ ContentEditor: ({ value, onChange, disabled, readOnly, onSave, resourceKey, format, 'aria-label': label, 'aria-labelledby': labelledBy }: { value: string; onChange: (value: string) => void; disabled?: boolean; readOnly?: boolean; onSave?: () => void; resourceKey?: string; format: string; 'aria-label'?: string; 'aria-labelledby'?: string }) => {
  const [preview, setPreview] = useState(false)
  return <div data-editor-resource={resourceKey} data-editor-format={format}><div role="textbox" aria-label={label} aria-labelledby={labelledBy} aria-readonly={readOnly || disabled} contentEditable={!readOnly && !disabled} suppressContentEditableWarning onInput={event => { if (!readOnly && !disabled) onChange(event.currentTarget.textContent ?? '') }} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!readOnly && !disabled) onSave?.() } }}>{value}</div><button type="button" disabled={disabled} onClick={() => setPreview(current => !current)}>预览 Markdown</button>{preview ? <div role="region" aria-label="Markdown 预览">{value}</div> : null}</div>
} }))

const initialAsyncTimeout = getConfig().asyncUtilTimeout
const limits: MemoryLimits = { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 }
const assetLimits: LibraryLimits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const scopes: MemoryScopeInfo[] = [
  { scope: 'global', name: '个人空间记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 3, archivedCount: 1 },
  { scope: 'project', projectId: 'project_1', name: '测试项目', role: 'editor', canWrite: true, canDelete: false, activeCount: 1, archivedCount: 0 },
  { scope: 'project', projectId: 'project_2', name: '只读项目', role: 'viewer', canWrite: false, canDelete: false, activeCount: 1, archivedCount: 0 },
]
const projectsFixture: Project[] = [
  { id: 'project_1', name: '测试项目', ownerId: 'user_other', createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z', myRole: 'editor' },
  { id: 'project_2', name: '只读项目', ownerId: 'user_other', createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z', myRole: 'viewer' },
  { id: 'project_3', name: '管理项目', ownerId: 'user_other', createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z', myRole: 'admin' },
]
const base = {
  ownerId: 'user_1',
  tags: ['deploy', 'runbook'],
  pinned: true,
  size: 64,
  version: 2,
  historyCount: 1,
  createdBy: 'user_1',
  updatedBy: 'user_1',
  createdAt: '2026-11-28T00:00:00Z',
  updatedAt: '2026-11-28T01:00:00Z',
}
const globalItem: MemoryItemSummary = { ...base, id: 'mem_global', scope: 'global', status: 'active', title: '部署约定', summary: '需要部署时先读取本条' }
const projectItem: MemoryItemSummary = { ...base, id: 'mem_project', scope: 'project', projectId: 'project_1', status: 'active', title: '项目约定', summary: '项目内排障经验', tags: ['project'], pinned: false }
const viewerItem: MemoryItemSummary = { ...base, id: 'mem_viewer', scope: 'project', projectId: 'project_2', status: 'active', title: '只读约定', summary: '只读成员可见的约定', historyCount: 0 }
const archivedItem: MemoryItemSummary = { ...base, id: 'mem_archived', scope: 'global', status: 'archived', title: '归档条目', summary: '已归档的记忆', historyCount: 0 }
const detailOf = (item: MemoryItemSummary, content = `# ${item.title}\n正文内容`): MemoryItemDetail => ({ ...item, content })

function api() {
  const value = new PlatformApi('https://controller.example')
  vi.spyOn(value, 'currentUser', 'get').mockReturnValue({ id: 'user_1', name: 'Owner', email: 'owner@example.test' })
  return value
}

function stubWorkspace(value: PlatformApi) {
  vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
  const items = vi.spyOn(value, 'memoryItems').mockImplementation(async (input = {}) => {
    if (input.status === 'archived') return { items: [archivedItem], total: 1, hasMore: false }
    if (input.scope === 'project' && input.projectId === 'project_1') return { items: [projectItem], total: 1, hasMore: false }
    if (input.scope === 'project' && input.projectId === 'project_2') return { items: [viewerItem], total: 1, hasMore: false }
    return { items: [globalItem], total: 1, hasMore: false }
  })
  const detail = vi.spyOn(value, 'memoryItem').mockImplementation(async (id) => {
    const item = [globalItem, projectItem, viewerItem, archivedItem].find((entry) => entry.id === id) ?? globalItem
    return { item: detailOf(item) }
  })
  const search = vi.spyOn(value, 'memorySearch').mockResolvedValue({ hits: [], totalMatched: 0, truncated: false })
  const history = vi.spyOn(value, 'memoryHistory').mockResolvedValue({ revisions: [] })
  const assets = vi.spyOn(value, 'assets').mockResolvedValue({ assets: [], limits: assetLimits })
  vi.spyOn(value, 'listMessageRoutes').mockResolvedValue({ routes: [] })
  vi.spyOn(value, 'getMessageTopology').mockResolvedValue({ routes: [], legacyEdges: [] })
  vi.spyOn(value, 'eventSources').mockResolvedValue({ sources: [] })
  vi.spyOn(value, 'channels').mockResolvedValue({ channels: [] })
  vi.spyOn(value, 'scripts').mockResolvedValue({ scripts: [] })
  vi.spyOn(value, 'listMessageRuns').mockResolvedValue({ runs: [] })
  vi.spyOn(value, 'listMessageInteractions').mockResolvedValue({ openCount: 0, interactions: [] })
  return { items, detail, search, history, assets }
}

function renderWorkspace(value: PlatformApi, props: Partial<Parameters<typeof MemoryWorkspace>[0]> = {}) {
  return render(<MemoryWorkspace api={value} active onDirtyChange={vi.fn()} {...props} />)
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function nav() { return within(screen.getByRole('complementary', { name: '信息导航' })) }

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  configure({ asyncUtilTimeout: 5000 })
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { configure({ asyncUtilTimeout: initialAsyncTimeout }); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('information workspace (memory, tables, messages, files)', () => {
  it('renders 4 top-level tree groups (记忆 / 数据表格 / 消息 / 文件), removes 待审草稿 and 接入与令牌, and exposes 4 collapsed rail icons', async () => {
    const value = api()
    stubWorkspace(value)
    render(<InformationWorkspace api={value} active projects={projectsFixture} />)
    await screen.findByRole('button', { name: /部署约定/ })

    const rail = nav()
    expect(rail.getByRole('button', { name: '记忆' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '数据表格' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '消息' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '文件' })).toBeTruthy()

    // Drafts and tokens are completely removed from 信息 -> 记忆
    expect(rail.queryByRole('button', { name: /待审草稿/ })).toBeNull()
    expect(rail.queryByRole('button', { name: /接入与令牌/ })).toBeNull()

    // Sub-items for Data Tables, Messages, and Files are present
    expect(rail.getByRole('button', { name: '个人表格' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '项目表格' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '待处理' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '路由' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '事件源' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '收发渠道' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '批量运行' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '个人文件' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '项目文件 · 测试项目' })).toBeTruthy()

    // Switch to placeholder views cleanly
    fireEvent.click(rail.getByRole('button', { name: '项目表格' }))
    expect(screen.getByRole('heading', { level: 1, name: '项目表格' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '项目数据表格' })).toBeTruthy()

    fireEvent.click(rail.getByRole('button', { name: '收发渠道' }))
    expect(screen.getByRole('heading', { level: 1, name: '收发渠道' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '新建收发渠道' })).toBeTruthy()

    // Collapse the rail -> 4 section icons + search icon with Tooltip
    fireEvent.click(rail.getByRole('button', { name: '收起信息导航' }))
    expect(rail.getByRole('button', { name: '展开并搜索信息' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '记忆' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '数据表格' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '消息' })).toBeTruthy()
    expect(rail.getByRole('button', { name: '文件' })).toBeTruthy()
  }, 20000)

  it('keeps scope titles and memory actions without redundant global or project header descriptions', async () => {
    const value = api()
    stubWorkspace(value)
    renderWorkspace(value)
    await screen.findByRole('button', { name: /部署约定/ })
    const header = document.querySelector('.memory-toolbar') as HTMLElement
    expect(within(header).getByRole('heading', { name: '个人空间记忆' })).toBeTruthy()
    expect(within(header).getByRole('button', { name: '刷新记忆' })).toBeTruthy()
    expect(within(header).getByRole('button', { name: '新建记忆' })).toBeTruthy()
    expect(header.querySelector('.memory-heading p')).toBeNull()
    fireEvent.click(nav().getByRole('button', { name: /测试项目/ }))
    await screen.findByRole('button', { name: /项目约定/ })
    expect(within(header).getByRole('heading', { name: '测试项目' })).toBeTruthy()
    expect(header.querySelector('.memory-heading p')).toBeNull()
    expect(within(header).getByRole('button', { name: '新建记忆' })).toBeTruthy()
  }, 20000)

  it('switches scopes and renders the catalog with summary, tags and pin without noisy version pills', async () => {
    const value = api()
    const { items } = stubWorkspace(value)
    renderWorkspace(value)
    const row = await screen.findByRole('button', { name: /部署约定/ })
    expect(row.textContent).toContain('需要部署时先读取本条')
    expect(row.textContent).toContain('deploy')
    expect(row.textContent).not.toContain('v2')
    expect(within(row).getByLabelText('置顶')).toBeTruthy()
    expect(nav().getByRole('button', { name: /个人空间记忆/ })).toBeTruthy()

    fireEvent.click(nav().getByRole('button', { name: /测试项目/ }))
    await screen.findByRole('button', { name: /项目约定/ })
    expect(items).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', projectId: 'project_1', status: 'active' }), expect.anything())
    expect(screen.queryByRole('button', { name: /部署约定/ })).toBeNull()
  }, 20000)

  it('limits project search to project memory and linked libraries, then restores the list when cleared', async () => {
    const value = api()
    const { search } = stubWorkspace(value)
    const hit: MemorySearchHit = { item: projectItem, score: 4.25, snippet: '…部署前先读取本条…', matchedBy: ['bm25', 'title'] }
    search.mockResolvedValue({ hits: [hit], totalMatched: 1, truncated: false })
    renderWorkspace(value)
    await screen.findByRole('button', { name: /部署约定/ })

    fireEvent.click(nav().getByRole('button', { name: /测试项目/ }))
    await screen.findByRole('button', { name: /项目约定/ })

    const input = screen.getByLabelText('搜索记忆')
    fireEvent.change(input, { target: { value: '部' } })
    fireEvent.change(input, { target: { value: '部署' } })
    expect(search).not.toHaveBeenCalled()
    await screen.findByText('…部署前先读取本条…')
    expect(search).toHaveBeenCalledTimes(1)
    expect(screen.getByText('命中：全文 / 标题')).toBeTruthy()
    const hitRow = screen.getByRole('button', { name: /项目约定/ })
    expect(within(hitRow).getByText('测试项目')).toBeTruthy()
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: '部署', projectId: 'project_1', status: 'active', includeGlobal: false, limit: 20 }), expect.anything())

    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    await waitFor(() => expect(screen.queryByText('…部署前先读取本条…')).toBeNull())
    expect(await screen.findByRole('button', { name: /项目约定/ })).toBeTruthy()
  }, 20000)

  it('creates a memory via the modal dialog from archived view and shows a toast', async () => {
    const value = api()
    const { items } = stubWorkspace(value)
    const created: MemoryItemDetail = { ...detailOf(globalItem, '# 约定\n先读后写'), id: 'mem_new', title: '新的约定', summary: '需要时读取', tags: ['deploy', '运维'], version: 1, historyCount: 0 }
    const create = vi.spyOn(value, 'createMemoryItem').mockResolvedValue({ item: created })
    renderWorkspace(value)
    await nav().findByRole('button', { name: /个人空间记忆/ })

    fireEvent.click(nav().getByRole('button', { name: '已归档' }))
    await screen.findByRole('button', { name: /归档条目/ })
    fireEvent.click(screen.getAllByRole('button', { name: '新建记忆' })[0])

    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    expect(within(dialog).getByRole('button', { name: /目标分区/ }).textContent).toContain('个人空间记忆')
    fireEvent.change(within(dialog).getByLabelText('记忆标题'), { target: { value: '新的约定' } })
    fireEvent.change(within(dialog).getByLabelText('简介'), { target: { value: '需要时读取' } })
    fireEvent.change(within(dialog).getByLabelText('记忆标签'), { target: { value: 'Deploy, 运维' } })
    fireEvent.input(within(dialog).getByLabelText('记忆正文'), { target: { textContent: '# 约定\n先读后写' } })

    items.mockResolvedValue({ items: [globalItem, created], total: 2, hasMore: false })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建记忆' }))

    await screen.findByText('记忆已创建。')
    expect(screen.queryByRole('dialog', { name: '新建记忆' })).toBeNull()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'global', title: '新的约定', summary: '需要时读取', tags: ['deploy', '运维'], content: '# 约定\n先读后写', status: 'active', pinned: false }))
    expect((screen.getByLabelText('记忆标题') as HTMLInputElement).value).toBe('新的约定')
  }, 20000)

  it('guards dirty drafts inside CreateMemoryDialog and keeps createError isolated from main page', async () => {
    const value = api()
    stubWorkspace(value)
    const create = vi.spyOn(value, 'createMemoryItem').mockRejectedValue(new ApiError('保存失败：配额已满', 400, 'QUOTA_EXCEEDED'))
    renderWorkspace(value)
    await nav().findByRole('button', { name: /个人空间记忆/ })
    fireEvent.click(screen.getAllByRole('button', { name: '新建记忆' })[0])
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })

    fireEvent.change(within(dialog).getByLabelText('记忆标题'), { target: { value: '新建失败测试' } })
    fireEvent.change(within(dialog).getByLabelText('简介'), { target: { value: '测试独立报错' } })
    fireEvent.input(within(dialog).getByLabelText('记忆正文'), { target: { textContent: '# 正文' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建记忆' }))

    await within(dialog).findByText('保存失败：配额已满')
    expect(create).toHaveBeenCalledTimes(1)

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    const discard = await screen.findByRole('dialog', { name: '放弃未保存的记忆草稿？' })
    fireEvent.click(within(discard).getByRole('button', { name: '放弃草稿' }))

    expect(screen.queryByRole('dialog', { name: '新建记忆' })).toBeNull()
    expect(screen.queryByText('保存失败：配额已满')).toBeNull()
  }, 20000)

  it('keeps the conflict banner across typing after CAS 409 and reloads explicitly via DiscardConfirmDialog', async () => {
    const value = api()
    stubWorkspace(value)
    const update = vi.spyOn(value, 'updateMemoryItem').mockRejectedValue(new ApiError('记忆已变化', 409, 'MEMORY_CHANGED'))
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')
    fireEvent.change(screen.getByLabelText('记忆标题'), { target: { value: '本地修改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText(/记忆已在别处更新/)
    expect(update).toHaveBeenCalledWith('mem_global', expect.objectContaining({ expectedVersion: 2, title: '本地修改' }))

    fireEvent.change(screen.getByLabelText('记忆标题'), { target: { value: '本地继续修改' } })
    expect(screen.getByText(/记忆已在别处更新/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '载入最新版本' })).toBeTruthy()

    vi.mocked(value.memoryItem).mockResolvedValueOnce({ item: { ...detailOf(globalItem), version: 3, title: '云端新标题' } })
    fireEvent.click(screen.getByRole('button', { name: '载入最新版本' }))
    const confirm = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃修改并载入' }))
    await screen.findByDisplayValue('云端新标题')
    expect(vi.mocked(value.memoryItem)).toHaveBeenCalledTimes(2)
  }, 20000)

  it('requires ConfirmDialog for permanent deletion and keeps errors inside the dialog', async () => {
    const value = api()
    stubWorkspace(value)
    const remove = vi.spyOn(value, 'deleteMemoryItem')
      .mockRejectedValueOnce(new ApiError('删除被拒绝', 500, 'DELETE_FAILED'))
      .mockResolvedValueOnce({ ok: true, archived: false })
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')

    fireEvent.click(screen.getByRole('button', { name: '永久删除记忆' }))
    const dialog = await screen.findByRole('dialog', { name: '永久删除记忆？' })
    expect(dialog.textContent).toContain('永久删除后无法恢复，且历史版本将一并移除。')
    expect(remove).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: '永久删除' }))
    await within(dialog).findByText('删除被拒绝')
    expect(screen.queryByRole('dialog', { name: '永久删除记忆？' })).not.toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: '永久删除' }))
    await screen.findByText('已永久删除。')
    expect(remove).toHaveBeenCalledWith('mem_global', { expectedVersion: 2, permanent: true })
    expect(screen.queryByDisplayValue('部署约定')).toBeNull()
  }, 20000)

  it('restores a previous revision via ConfirmDialog without stacked modals and preserves dirty on failure', async () => {
    const value = api()
    const { history } = stubWorkspace(value)
    history.mockResolvedValue({ revisions: [{ version: 1, title: '旧标题', summary: '旧简介', tags: [], content: '旧正文', size: 9, updatedBy: 'user_1', savedAt: '2026-11-27T00:00:00Z' }] })
    const restore = vi.spyOn(value, 'restoreMemoryItem')
      .mockRejectedValueOnce(new ApiError('历史恢复失败', 500, 'RESTORE_FAILED'))
      .mockResolvedValueOnce({ item: { ...detailOf(globalItem), version: 3, title: '旧标题', content: '旧正文' } })
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')
    fireEvent.change(screen.getByLabelText('记忆标题'), { target: { value: '未保存本地标题' } })

    fireEvent.click(screen.getByRole('button', { name: '历史' }))
    const historyDialog = await screen.findByRole('dialog', { name: /历史版本/ })
    await within(historyDialog).findByText('版本 1')
    fireEvent.click(within(historyDialog).getByRole('button', { name: '恢复此版本' }))

    expect(screen.queryByRole('dialog', { name: /历史版本/ })).toBeNull()
    const confirm = await screen.findByRole('dialog', { name: '恢复到版本 1？' })
    expect(confirm.textContent).toContain('覆盖当前尚未保存的修改')
    expect(restore).not.toHaveBeenCalled()

    fireEvent.click(within(confirm).getByRole('button', { name: '恢复此版本' }))
    await within(confirm).findByText('历史恢复失败')
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    const reopenedHistory = await screen.findByRole('dialog', { name: /历史版本/ })
    expect((screen.getByLabelText('记忆标题') as HTMLInputElement).value).toBe('未保存本地标题')
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(within(reopenedHistory).getByRole('button', { name: '恢复此版本' }))
    const retryConfirm = await screen.findByRole('dialog', { name: '恢复到版本 1？' })
    fireEvent.click(within(retryConfirm).getByRole('button', { name: '恢复此版本' }))
    await screen.findByText('已恢复到版本 1。')
    expect(restore).toHaveBeenCalledWith('mem_global', { expectedVersion: 2, targetVersion: 1 })
    expect(screen.queryByRole('dialog', { name: /历史版本/ })).toBeNull()
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
  }, 20000)

  it('keeps viewer project memories read-only while allowing modal creation into writable scopes', async () => {
    const value = api()
    stubWorkspace(value)
    const update = vi.spyOn(value, 'updateMemoryItem')
    renderWorkspace(value)
    fireEvent.click(await nav().findByRole('button', { name: /只读项目/ }))
    fireEvent.click(await screen.findByRole('button', { name: /只读约定/ }))
    await screen.findByDisplayValue('只读约定')
    expect((screen.getByLabelText('记忆标题').closest('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    expect(screen.getByRole('textbox', { name: '记忆正文' }).closest('fieldset')).toBeNull()
    expect(screen.getByRole('textbox', { name: '记忆正文' }).getAttribute('aria-readonly')).toBe('true')
    expect(screen.getByRole('button', { name: '预览 Markdown' }).hasAttribute('disabled')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '预览 Markdown' }))
    expect(screen.getByRole('region', { name: 'Markdown 预览' }).textContent).toContain('# 只读约定')
    fireEvent.keyDown(screen.getByRole('textbox', { name: '记忆正文' }), { key: 's', ctrlKey: true })
    expect(update).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull()
    expect(screen.queryByRole('button', { name: '永久删除记忆' })).toBeNull()
    expect(screen.getByText('你在此分区为只读成员，只能查看与检索记忆。')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    const targetTrigger = within(dialog).getByRole('button', { name: /目标分区/ })
    expect(targetTrigger.textContent).toContain('个人空间记忆')
    fireEvent.click(targetTrigger)
    const listbox = screen.getByRole('listbox', { name: '目标分区' })
    expect(within(listbox).queryByRole('option', { name: '只读项目' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  }, 20000)

  it('keeps archived Markdown preview available without misreporting read-only membership and disables history restore', async () => {
    const value = api()
    const { history } = stubWorkspace(value)
    history.mockResolvedValue({ revisions: [{ version: 1, title: '旧归档标题', summary: '旧简介', tags: [], content: '旧正文', size: 9, updatedBy: 'user_1', savedAt: '2026-11-27T00:00:00Z' }] })
    const update = vi.spyOn(value, 'updateMemoryItem')
    renderWorkspace(value)
    fireEvent.click(await nav().findByRole('button', { name: '已归档' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('button', { name: /归档条目/ }))
    await screen.findByDisplayValue('归档条目')
    const editor = screen.getByRole('textbox', { name: '记忆正文' })
    expect(editor.getAttribute('aria-readonly')).toBe('true')
    expect(editor.closest('fieldset')).toBeNull()
    expect(screen.getByText('已归档记忆仅可查看，可恢复或永久删除。')).toBeTruthy()
    expect(screen.queryByText(/你在此分区为只读成员/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '预览 Markdown' }))
    expect(screen.getByRole('region', { name: 'Markdown 预览' }).textContent).toContain('# 归档条目')
    fireEvent.input(editor, { target: { textContent: 'Blocked edit' } })
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    expect(update).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
    expect(screen.getByRole('button', { name: '恢复生效' }).hasAttribute('disabled')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '历史' }))
    const historyDialog = await screen.findByRole('dialog', { name: /历史版本/ })
    const restoreBtn = await within(historyDialog).findByRole('button', { name: '恢复此版本' }) as HTMLButtonElement
    expect(restoreBtn.disabled).toBe(true)
  }, 20000)

  it('saves Markdown edits with the loaded CAS version through Ctrl-S and blocks a second save while pending', async () => {
    const value = api()
    stubWorkspace(value)
    const pending = deferred<{ item: MemoryItemDetail }>()
    const update = vi.spyOn(value, 'updateMemoryItem').mockReturnValue(pending.promise)
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }, { timeout: 5000 }))
    await screen.findByDisplayValue('部署约定')
    const editor = screen.getByRole('textbox', { name: '记忆正文' })
    const resource = editor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')
    fireEvent.input(editor, { target: { textContent: '# 更新\n**保留约定**' } })
    expect(editor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')).toBe(resource)
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    await waitFor(() => expect(update).toHaveBeenCalledWith(globalItem.id, expect.objectContaining({ expectedVersion: 2, content: '# 更新\n**保留约定**', status: 'active' })))
    expect(editor.getAttribute('contenteditable')).toBe('false')
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    expect(update).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve({ item: { ...detailOf(globalItem, '# 更新\n**保留约定**'), version: 3 } }) })
    await screen.findByText('已保存版本 3。')
    expect(editor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')).toBe(resource)
  }, 20000)

  it('preserves the Markdown draft and resource identity while hidden, and changes that identity for other items and create modal', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const second: MemoryItemSummary = { ...globalItem, id: 'mem_second', title: '另一条记忆' }
    items.mockImplementation(async input => input?.scope === 'project' ? { items: [projectItem], total: 1, hasMore: false } : { items: [globalItem, second], total: 2, hasMore: false })
    detail.mockImplementation(async id => ({ item: detailOf(id === second.id ? second : globalItem) }))
    const view = renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }, { timeout: 5000 }))
    await screen.findByDisplayValue('部署约定')
    const editor = screen.getByRole('textbox', { name: '记忆正文' })
    const resource = () => screen.getByRole('textbox', { name: '记忆正文' }).closest('[data-editor-resource]')?.getAttribute('data-editor-resource')
    const firstKey = resource()
    expect(firstKey).toContain(value.identityKey)
    expect(firstKey).toContain(globalItem.id)
    fireEvent.input(editor, { target: { textContent: '# 未保存的全局正文' } })
    view.rerender(<MemoryWorkspace api={value} active={false} />)
    view.rerender(<MemoryWorkspace api={value} active />)
    expect(screen.getByRole('textbox', { name: '记忆正文' })).toBe(editor)
    expect(editor.textContent).toBe('# 未保存的全局正文')
    expect(resource()).toBe(firstKey)
    fireEvent.click(screen.getByRole('button', { name: /另一条记忆/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并切换' }))
    await screen.findByDisplayValue('另一条记忆')
    expect(resource()).not.toBe(firstKey)
    expect(resource()).toContain(second.id)

    fireEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    const createEditor = within(dialog).getByRole('textbox', { name: '记忆正文' })
    const createKey = createEditor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')
    expect(createKey).toContain(':memory:create:')
    expect(createKey).not.toBe(firstKey)
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  }, 20000)

  it('creates Markdown project memory through the modal shortcut guard without changing its scope', async () => {
    const value = api()
    const { detail } = stubWorkspace(value)
    const created = { ...detailOf(projectItem, '# 项目结论'), id: 'mem_created_project', title: '项目 Markdown', summary: '排障时读取', version: 1 }
    const create = vi.spyOn(value, 'createMemoryItem').mockResolvedValue({ item: created })
    detail.mockImplementation(async id => ({ item: id === created.id ? created : detailOf(projectItem) }))
    renderWorkspace(value)
    fireEvent.click(await nav().findByRole('button', { name: /测试项目/ }, { timeout: 5000 }))
    await screen.findByRole('button', { name: /项目约定/ })
    fireEvent.click(screen.getAllByRole('button', { name: '新建记忆' })[0])
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    fireEvent.change(within(dialog).getByLabelText('记忆标题'), { target: { value: created.title } })
    fireEvent.change(within(dialog).getByLabelText('简介'), { target: { value: created.summary } })
    fireEvent.input(within(dialog).getByRole('textbox', { name: '记忆正文' }), { target: { textContent: '# 项目结论' } })
    fireEvent.keyDown(within(dialog).getByRole('textbox', { name: '记忆正文' }), { key: 's', ctrlKey: true })
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', projectId: 'project_1', content: '# 项目结论', status: 'active' })))
  }, 20000)

  it('keeps the existing content byte limit when saving from the Markdown editor', async () => {
    const value = api()
    stubWorkspace(value)
    vi.mocked(value.memoryScopes).mockResolvedValue({ scopes, limits: { ...limits, maxContentBytes: 8 } })
    const update = vi.spyOn(value, 'updateMemoryItem')
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }, { timeout: 5000 }))
    await screen.findByDisplayValue('部署约定')
    fireEvent.input(screen.getByRole('textbox', { name: '记忆正文' }), { target: { textContent: '# 超过原有长度限制的正文' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: '记忆正文' }), { key: 's', ctrlKey: true })
    await screen.findByText('正文不能超过 8 字节。')
    expect(update).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: '记忆正文' }).textContent).toBe('# 超过原有长度限制的正文')
  }, 20000)

  it('manages personal and project files inside 信息 with upload, copy File ID, rename, delete and role permissions', async () => {
    const value = api()
    const { assets } = stubWorkspace(value)
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const personalFile: Asset = {
      id: 'asset_personal_1',
      name: 'diagram.svg',
      size: 420,
      mediaType: 'image/svg+xml',
      previewable: false,
      ownerId: 'user_1',
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      version: 1,
    }
    const editorOwnFile: Asset = {
      id: 'asset_proj_own',
      name: 'my-spec.txt',
      size: 120,
      mediaType: 'text/plain',
      previewable: false,
      projectId: 'project_1',
      ownerId: 'user_1',
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      version: 1,
    }
    const editorOtherFile: Asset = {
      id: 'asset_proj_other',
      name: 'teammate.txt',
      size: 200,
      mediaType: 'text/plain',
      previewable: false,
      projectId: 'project_1',
      ownerId: 'user_other',
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      version: 1,
    }
    const viewerFile: Asset = {
      id: 'asset_viewer_1',
      name: 'readonly-doc.pdf',
      size: 2048,
      mediaType: 'application/pdf',
      previewable: false,
      projectId: 'project_2',
      ownerId: 'user_other',
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      version: 1,
    }
    const adminFile: Asset = {
      id: 'asset_admin_other',
      name: 'release-notes.md',
      size: 512,
      mediaType: 'text/markdown',
      previewable: false,
      projectId: 'project_3',
      ownerId: 'user_other',
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
      version: 2,
    }

    assets.mockImplementation(async (projectIdOrSignal?: string | AbortSignal) => {
      const pid = typeof projectIdOrSignal === 'string' ? projectIdOrSignal : undefined
      if (pid === 'project_1') return { assets: [editorOwnFile, editorOtherFile], limits: assetLimits }
      if (pid === 'project_2') return { assets: [viewerFile], limits: assetLimits }
      if (pid === 'project_3') return { assets: [adminFile], limits: assetLimits }
      return { assets: [personalFile], limits: assetLimits }
    })
    const uploadSpy = vi.spyOn(value, 'uploadAsset').mockResolvedValue({
      ...editorOwnFile,
      id: 'asset_uploaded',
      name: 'upload.txt',
    })
    const renameSpy = vi.spyOn(value, 'renameAsset').mockResolvedValue({
      ...personalFile,
      name: 'renamed.svg',
      version: 2,
    })
    const deleteSpy = vi.spyOn(value, 'deleteAsset').mockResolvedValue(undefined)
    const contentSpy = vi.spyOn(value, 'assetContent')

    renderWorkspace(value, { projects: projectsFixture })
    await nav().findByRole('button', { name: '个人文件' })

    // 1. Personal files: view non-previewable SVG safely, copy File ID, rename, delete
    fireEvent.click(nav().getByRole('button', { name: '个人文件' }))
    await screen.findByRole('heading', { level: 1, name: '个人文件' })
    expect(assets).toHaveBeenCalledWith(undefined, expect.any(AbortSignal))
    fireEvent.click(await screen.findByRole('button', { name: /diagram\.svg/ }))
    await screen.findByText('此文件请下载查看。')
    expect(contentSpy).not.toHaveBeenCalled()
    expect(screen.getByText('asset_personal_1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '复制文件 ID' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('asset_personal_1'))

    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    const renameDialog = screen.getByRole('dialog', { name: '重命名文件' })
    fireEvent.change(within(renameDialog).getByLabelText(/文件名称/), { target: { value: 'renamed.svg' } })
    fireEvent.click(within(renameDialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(renameSpy).toHaveBeenCalledWith('asset_personal_1', 'renamed.svg', 1))

    // 2. Editor project: can upload with projectId, can mutate own file, CANNOT mutate teammate's file
    fireEvent.click(nav().getByRole('button', { name: '项目文件 · 测试项目' }))
    await screen.findByRole('heading', { level: 1, name: '项目文件 · 测试项目' })
    expect(assets).toHaveBeenCalledWith('project_1', expect.any(AbortSignal))

    const uploadFile = new File(['hello'], 'upload.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('上传文件'), { target: { files: [uploadFile] } })
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledWith(expect.objectContaining({ name: 'upload.txt', projectId: 'project_1' })))

    fireEvent.click(screen.getByRole('button', { name: /my-spec\.txt/ }))
    expect(screen.getByRole('button', { name: '重命名' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '删除文件' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /teammate\.txt/ }))
    expect(screen.getByRole('button', { name: '下载' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重命名' })).toBeNull()
    expect(screen.queryByRole('button', { name: '删除文件' })).toBeNull()

    // 3. Viewer project: can view & download, CANNOT upload/rename/delete
    fireEvent.click(nav().getByRole('button', { name: '项目文件 · 只读项目' }))
    await screen.findByRole('heading', { level: 1, name: '项目文件 · 只读项目' })
    expect(screen.queryByRole('button', { name: '上传文件' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: /readonly-doc\.pdf/ }))
    expect(screen.getByRole('button', { name: '下载' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重命名' })).toBeNull()
    expect(screen.queryByRole('button', { name: '删除文件' })).toBeNull()

    // 4. Admin project: CAN rename/delete another member's file
    fireEvent.click(nav().getByRole('button', { name: '项目文件 · 管理项目' }))
    fireEvent.click(await screen.findByRole('button', { name: /release-notes\.md/ }))
    expect(screen.getByRole('button', { name: '重命名' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除文件' }))
    const deleteDialog = screen.getByRole('dialog', { name: '删除文件？' })
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('asset_admin_other', 2))
  }, 20000)

  it('drops the previous detail as soon as another row is selected and never restores it on failure', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const second: MemoryItemSummary = { ...globalItem, id: 'mem_global_2', title: '第二条约定', summary: '第二条', tags: ['ops'], pinned: false }
    items.mockResolvedValue({ items: [globalItem, second], total: 2, hasMore: false })
    const pending = deferred<{ item: MemoryItemDetail }>()
    detail.mockImplementation(async (id) => id === 'mem_global_2' ? pending.promise : { item: detailOf(globalItem) })
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')

    fireEvent.click(screen.getByRole('button', { name: /第二条约定/ }))
    expect(screen.queryByDisplayValue('部署约定')).toBeNull()
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull()

    pending.reject(new ApiError('读取失败', 500, 'INTERNAL'))
    await screen.findByText('读取失败')
    expect(screen.queryByDisplayValue('部署约定')).toBeNull()
    expect(screen.queryByDisplayValue('第二条约定')).toBeNull()
  }, 20000)

  it('preserves dirty background edits when creating a new memory via the modal', async () => {
    const value = api()
    stubWorkspace(value)
    const create = vi.spyOn(value, 'createMemoryItem').mockImplementation(async (input) => ({
      item: { ...detailOf(globalItem), id: 'mem_created_bg', title: input.title, summary: input.summary, content: input.content, tags: input.tags ?? [] },
    }))
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')
    fireEvent.change(screen.getByLabelText('记忆标题'), { target: { value: '背景未保存改动' } })

    fireEvent.click(screen.getByRole('button', { name: '新建记忆' }))
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    fireEvent.change(within(dialog).getByLabelText('记忆标题'), { target: { value: '全新约定' } })
    fireEvent.change(within(dialog).getByLabelText('简介'), { target: { value: '需要时读取' } })
    fireEvent.input(within(dialog).getByLabelText('记忆正文'), { target: { textContent: '# 新' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建记忆' }))

    await screen.findByText('记忆已创建。')
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ title: '全新约定' }))
    expect((screen.getByLabelText('记忆标题') as HTMLInputElement).value).toBe('背景未保存改动')
  }, 20000)

  it('confirms discarding before switching to another row', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const second: MemoryItemSummary = { ...globalItem, id: 'mem_global_2', title: '第二条约定', summary: '第二条', tags: ['ops'], pinned: false }
    items.mockResolvedValue({ items: [globalItem, second], total: 2, hasMore: false })
    detail.mockImplementation(async (id) => ({ item: detailOf(id === 'mem_global_2' ? second : globalItem) }))
    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /部署约定/ }))
    await screen.findByDisplayValue('部署约定')
    fireEvent.change(screen.getByLabelText('记忆标题'), { target: { value: '未保存的改动' } })

    fireEvent.click(screen.getByRole('button', { name: /第二条约定/ }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    expect(screen.queryByDisplayValue('第二条约定')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改并切换' }))
    await screen.findByDisplayValue('第二条约定')
    expect(screen.queryByDisplayValue('未保存的改动')).toBeNull()
  }, 20000)

  it('paginates the list with load-more and de-duplicates appended rows', async () => {
    const value = api()
    const { items } = stubWorkspace(value)
    const second: MemoryItemSummary = { ...globalItem, id: 'mem_global_2', title: '第二条约定', summary: '分页条目', tags: ['ops'], pinned: false }
    items.mockImplementation(async (input = {}) => (input.offset ?? 0) === 0
      ? { items: [globalItem], total: 2, hasMore: true }
      : { items: [globalItem, second], total: 2, hasMore: false })
    renderWorkspace(value)
    await screen.findByRole('button', { name: /部署约定/ })
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    await screen.findByRole('button', { name: /第二条约定/ })
    expect(items).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'global', status: 'active', offset: 1, limit: 50 }), expect.any(AbortSignal))
    expect(screen.getAllByRole('button', { name: /部署约定/ })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull()
  }, 20000)

  it('aborts and ignores a stale load-more response after switching scope or starting a search', async () => {
    const value = api()
    const { items, search } = stubWorkspace(value)
    const staleGlobal: MemoryItemSummary = { ...globalItem, id: 'mem_global_stale', title: '过期全局条目', summary: '不应串入新视图', pinned: false }
    const pendingScopePage = deferred<{ items: MemoryItemSummary[]; total: number; hasMore: boolean }>()
    const signals: AbortSignal[] = []
    items.mockImplementation((input = {}, signal) => {
      if (signal) signals.push(signal)
      if (input.scope === 'global' && (input.offset ?? 0) === 0) {
        return Promise.resolve({ items: [globalItem], total: 2, hasMore: true })
      }
      if (input.scope === 'global' && (input.offset ?? 0) > 0) {
        return pendingScopePage.promise
      }
      if (input.scope === 'project' && input.projectId === 'project_1') {
        return Promise.resolve({ items: [projectItem], total: 1, hasMore: false })
      }
      return Promise.resolve({ items: [], total: 0, hasMore: false })
    })
    renderWorkspace(value)
    await screen.findByRole('button', { name: /部署约定/ })

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    const firstLoadMoreSignal = signals.at(-1)
    expect(firstLoadMoreSignal?.aborted).toBe(false)
    fireEvent.click(nav().getByRole('button', { name: /测试项目/ }))
    await screen.findByRole('button', { name: /项目约定/ })
    expect(firstLoadMoreSignal?.aborted).toBe(true)

    pendingScopePage.resolve({ items: [staleGlobal], total: 99, hasMore: true })
    await waitFor(() => expect(screen.queryByRole('button', { name: /过期全局条目/ })).toBeNull())
    expect(screen.getByRole('button', { name: /项目约定/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull()

    const pendingSearchPage = deferred<{ items: MemoryItemSummary[]; total: number; hasMore: boolean }>()
    items.mockImplementation((input = {}, signal) => {
      if (signal) signals.push(signal)
      if (input.scope === 'global' && (input.offset ?? 0) === 0) {
        return Promise.resolve({ items: [globalItem], total: 2, hasMore: true })
      }
      return pendingSearchPage.promise
    })
    const searchHit: MemorySearchHit = { item: projectItem, score: 5.0, snippet: '命中项目排障', matchedBy: ['bm25'] }
    search.mockResolvedValue({ hits: [searchHit], totalMatched: 1, truncated: false })

    fireEvent.click(nav().getByRole('button', { name: /个人空间记忆/ }))
    await screen.findByRole('button', { name: /部署约定/ })
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    const secondLoadMoreSignal = signals.at(-1)
    expect(secondLoadMoreSignal?.aborted).toBe(false)

    fireEvent.change(screen.getByLabelText('搜索记忆'), { target: { value: '排障' } })
    await screen.findByText('命中项目排障')
    expect(secondLoadMoreSignal?.aborted).toBe(true)

    pendingSearchPage.resolve({ items: [staleGlobal], total: 99, hasMore: true })
    await waitFor(() => expect(screen.queryByRole('button', { name: /过期全局条目/ })).toBeNull())
    expect(screen.getByText('命中项目排障')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull()
  }, 20000)

  it('keeps the tag filter mounted and stable across filtering and empty lists', async () => {
    const value = api()
    const { items } = stubWorkspace(value)
    const opsItem: MemoryItemSummary = { ...globalItem, id: 'mem_ops', title: '运维手册', summary: '运维条目', tags: ['ops'], pinned: false }
    items.mockImplementation(async (input = {}) => {
      const list = [globalItem, opsItem].filter((item) => !input.tag || item.tags.includes(input.tag))
      return { items: list, total: list.length, hasMore: false }
    })
    renderWorkspace(value)
    expect(screen.getByRole('button', { name: /标签筛选/ })).toBeTruthy()
    await screen.findByRole('button', { name: /运维手册/ })
    expect(screen.getByRole('button', { name: /标签筛选/ }).textContent).toContain('全部标签')
    fireEvent.click(screen.getByRole('button', { name: /标签筛选/ }))
    let listbox = screen.getByRole('listbox', { name: '标签筛选' })
    expect(within(listbox).getByRole('option', { name: '全部标签' })).toBeTruthy()
    fireEvent.click(within(listbox).getByRole('option', { name: 'ops' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /部署约定/ })).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /标签筛选/ }))
    listbox = screen.getByRole('listbox', { name: '标签筛选' })
    fireEvent.click(within(listbox).getByRole('option', { name: '全部标签' }))
    await screen.findByRole('button', { name: /部署约定/ })
    expect(screen.getByRole('button', { name: /标签筛选/ }).textContent).toContain('全部标签')
    const lastInput = vi.mocked(items).mock.calls.at(-1)?.[0] as MemoryListInput
    expect(lastInput.tag).toBeUndefined()
  }, 20000)

  it('stays usable under React StrictMode for modal memory creation', async () => {
    const value = api()
    const { items } = stubWorkspace(value)
    vi.spyOn(value, 'createMemoryItem').mockImplementation(async (input) => ({ item: { ...detailOf(globalItem), id: 'mem_strict', title: input.title, summary: input.summary, content: input.content, tags: input.tags ?? [] } }))
    items.mockResolvedValue({ items: [], total: 0, hasMore: false })
    render(<StrictMode><MemoryWorkspace api={value} active onDirtyChange={vi.fn()} /></StrictMode>)

    fireEvent.click(await nav().findByRole('button', { name: /个人空间记忆/ }))
    fireEvent.click((await screen.findAllByRole('button', { name: '新建记忆' }))[0])
    const createDialog = await screen.findByRole('dialog', { name: '新建记忆' })
    fireEvent.change(within(createDialog).getByLabelText('记忆标题'), { target: { value: 'StrictMode 记忆' } })
    fireEvent.change(within(createDialog).getByLabelText('简介'), { target: { value: '验证 busy 状态能恢复' } })
    fireEvent.input(within(createDialog).getByLabelText('记忆正文'), { target: { textContent: '# 正文' } })
    fireEvent.click(within(createDialog).getByRole('button', { name: '创建记忆' }))
    await screen.findByText('记忆已创建。')
    const save = screen.getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.textContent).toBe('保存')
    expect(save.disabled).toBe(true)
  }, 20000)
})

const session: Session = {
  id: 'session_1', ownerId: 'user_1', projectId: 'project_1', machineId: 'machine_1', harnessId: 'codex', cwd: 'C:\\Projects', title: '部署复盘', status: 'idle',
  nativeSessionId: 'native_1', capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }, createdAt: '2026-11-27T00:00:00Z', updatedAt: '2026-11-27T00:00:00Z',
}
const events: SessionEvent[] = [
  { eventId: 'e1', sessionId: session.id, sequence: 1, type: 'user_message', text: '怎么优化部署', createdAt: '2026-11-27T00:00:00Z' },
  { eventId: 'e2', sessionId: session.id, sequence: 2, type: 'assistant_delta', text: '结论：复用连接池。', createdAt: '2026-11-27T00:00:00Z' },
]

describe('conversation save-as-memory dialog', () => {
  it('defaults a project session to the writable project and saves with the source session', async () => {
    const value = api()
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
    const create = vi.spyOn(value, 'createMemoryItem').mockResolvedValue({ item: detailOf(globalItem) })
    const close = vi.fn()
    render(<SaveMemoryDialog api={value} session={session} projectRole="owner" events={events} close={close} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('测试项目'))
    expect((screen.getByRole('textbox', { name: '标题' }) as HTMLInputElement).value).toBe('部署复盘')
    fireEvent.click(screen.getByRole('button', { name: /填入已加载的最近回复/ }))
    expect(screen.getByRole('textbox', { name: /正文/ }).textContent).toBe('结论：复用连接池。')
    fireEvent.change(screen.getByRole('textbox', { name: '简介' }), { target: { value: '部署优化时读取' } })
    fireEvent.change(screen.getByRole('textbox', { name: '标签' }), { target: { value: '部署, deploy' } })
    fireEvent.click(screen.getByRole('button', { name: '保存为记忆' }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', projectId: 'project_1', title: '部署复盘', summary: '部署优化时读取', tags: ['部署', 'deploy'], content: '结论：复用连接池。', status: 'active', sourceSessionId: 'session_1' }))
    expect(close).toHaveBeenCalled()
  }, 20000)

  it('offers global memory only for a viewer project session', async () => {
    const value = api()
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes: scopes.map((entry) => entry.projectId === 'project_1' ? { ...entry, canWrite: false, canDelete: false } : entry), limits })
    const create = vi.spyOn(value, 'createMemoryItem').mockResolvedValue({ item: detailOf(globalItem) })
    render(<SaveMemoryDialog api={value} session={session} projectRole="viewer" events={[]} close={vi.fn()} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('个人空间记忆'))
    expect(screen.getByRole('button', { name: /目标分区/ }).textContent).not.toContain('测试项目')
    expect(screen.getByText(/只读成员/)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: '简介' }), { target: { value: '只读会话的结论' } })
    fireEvent.input(screen.getByRole('textbox', { name: /正文/ }), { target: { textContent: '来自只读会话的观察。' } })
    fireEvent.click(screen.getByRole('button', { name: '保存为记忆' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'global', sourceSessionId: 'session_1' })))
  }, 20000)

  it('reports unsaved draft input and confirms before closing the dialog', async () => {
    const value = api()
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
    const close = vi.fn()
    const dirty = vi.fn()
    render(<SaveMemoryDialog api={value} session={session} projectRole="owner" events={events} close={close} onDirtyChange={dirty} />)
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))

    fireEvent.input(screen.getByRole('textbox', { name: /正文/ }), { target: { textContent: '结论：复用连接池。' } })
    const editor = screen.getByRole('textbox', { name: /正文/ })
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true))

    fireEvent(screen.getByRole('dialog', { name: '存为记忆' }), new Event('cancel'))
    const guard = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(within(guard).getByRole('button', { name: '继续编辑' }))
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).toBeNull()
    expect(screen.getByRole('textbox', { name: /正文/ }).textContent).toBe('结论：复用连接池。')
    expect(screen.getByRole('textbox', { name: /正文/ })).toBe(editor)

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const second = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(second).getByRole('button', { name: '放弃修改' }))
    expect(close).toHaveBeenCalledTimes(1)
  }, 20000)

  it('closes without confirmation when nothing was entered', async () => {
    const value = api()
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
    const close = vi.fn()
    render(<SaveMemoryDialog api={value} session={session} projectRole="owner" events={events} close={close} />)
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    expect(close).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).toBeNull()
  }, 20000)

  it('saves capture Markdown with Ctrl-S once, blocks closing while pending, and keeps the selected target scope', async () => {
    const value = api()
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
    const pending = deferred<{ item: MemoryItemDetail }>()
    const create = vi.spyOn(value, 'createMemoryItem').mockReturnValue(pending.promise)
    const close = vi.fn()
    render(<SaveMemoryDialog api={value} session={session} projectRole="owner" events={[]} close={close} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('测试项目'))
    fireEvent.change(screen.getByRole('textbox', { name: '简介' }), { target: { value: '会话结论' } })
    const editor = screen.getByRole('textbox', { name: /正文/ })
    const resource = editor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')
    fireEvent.input(editor, { target: { textContent: '# 会话正文' } })
    expect(editor.closest('[data-editor-resource]')?.getAttribute('data-editor-resource')).toBe(resource)
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', projectId: 'project_1', content: '# 会话正文', sourceSessionId: session.id })))
    expect(editor.getAttribute('contenteditable')).toBe('false')
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    fireEvent(screen.getByRole('dialog', { name: '存为记忆' }), new Event('cancel'))
    expect(create).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    await act(async () => { pending.resolve({ item: detailOf(projectItem, '# 会话正文') }) })
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  }, 20000)

  it('does not close a new account capture when an old unmounted capture save finishes late', async () => {
    const value = api()
    vi.spyOn(value, 'identityKey', 'get').mockReturnValue('user_1:0')
    vi.spyOn(value, 'memoryScopes').mockResolvedValue({ scopes, limits })
    const pending = deferred<{ item: MemoryItemDetail }>()
    vi.spyOn(value, 'createMemoryItem').mockReturnValue(pending.promise)
    const closeOld = vi.fn(), closeNew = vi.fn(), savedOld = vi.fn()
    const view = render(<SaveMemoryDialog key={value.identityKey} api={value} session={session} projectRole="owner" events={[]} close={closeOld} onSaved={savedOld} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('测试项目'))
    fireEvent.change(screen.getByRole('textbox', { name: '简介' }), { target: { value: '旧账号草稿' } })
    fireEvent.input(screen.getByRole('textbox', { name: /正文/ }), { target: { textContent: '# 旧账号正文' } })
    const oldResource = screen.getByRole('textbox', { name: /正文/ }).closest('[data-editor-resource]')?.getAttribute('data-editor-resource')
    fireEvent.click(screen.getByRole('button', { name: '保存为记忆' }))
    const nextApi = api()
    vi.spyOn(nextApi, 'currentUser', 'get').mockReturnValue({ id: 'user_2', name: 'Other', email: 'other@example.test' })
    vi.spyOn(nextApi, 'identityKey', 'get').mockReturnValue('user_2:0')
    vi.spyOn(nextApi, 'memoryScopes').mockResolvedValue({ scopes, limits })
    view.rerender(<SaveMemoryDialog key={nextApi.identityKey} api={nextApi} session={session} projectRole="owner" events={[]} close={closeNew} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('测试项目'))
    expect(screen.getByRole('textbox', { name: /正文/ }).textContent).toBe('')
    expect(screen.getByRole('textbox', { name: /正文/ }).closest('[data-editor-resource]')?.getAttribute('data-editor-resource')).not.toBe(oldResource)
    await act(async () => { pending.resolve({ item: detailOf(globalItem) }) })
    expect(closeOld).not.toHaveBeenCalled()
    expect(closeNew).not.toHaveBeenCalled()
    expect(savedOld).not.toHaveBeenCalled()
  }, 20000)

  it('creates and deletes independent memory libraries and responds to focusTarget jumps', async () => {
    const value = api()
    const createdLibrary = {
      id: 'lib_arch',
      ownerId: 'user_1',
      name: '架构规范库',
      description: '微服务约定',
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
    }
    const libScope = {
      scope: 'library' as const,
      libraryId: 'lib_arch',
      name: '架构规范库',
      description: '微服务约定',
      role: 'owner' as const,
      canWrite: true,
      canDelete: true,
      activeCount: 0,
      archivedCount: 0,
    }
    let currentScopes = [...scopes]
    vi.spyOn(value, 'memoryScopes').mockImplementation(async () => ({ scopes: currentScopes, limits }))
    const itemsSpy = vi.spyOn(value, 'memoryItems').mockResolvedValue({ items: [], total: 0, hasMore: false })
    const createLibSpy = vi.spyOn(value, 'createMemoryLibrary').mockImplementation(async () => {
      currentScopes = [...scopes, libScope]
      return { library: createdLibrary, scope: libScope }
    })
    const deleteLibSpy = vi.spyOn(value, 'deleteMemoryLibrary').mockImplementation(async () => {
      currentScopes = [...scopes]
    })

    const view = render(<MemoryWorkspace api={value} active={true} />)
    await screen.findByRole('button', { name: /个人空间记忆/ })

    fireEvent.click(screen.getByRole('button', { name: '新建记忆库' }))
    const dialog = screen.getByRole('dialog', { name: '新建记忆库' })
    fireEvent.change(within(dialog).getByLabelText(/^记忆库名称/), { target: { value: '架构规范库' } })
    fireEvent.change(within(dialog).getByLabelText(/^说明/), { target: { value: '微服务约定' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建记忆库' }))

    await waitFor(() => expect(createLibSpy).toHaveBeenCalledWith({ name: '架构规范库', description: '微服务约定' }))
    await waitFor(() => expect(itemsSpy).toHaveBeenCalledWith(expect.objectContaining({ scope: 'library', libraryId: 'lib_arch', status: 'active' }), expect.any(AbortSignal)))
    expect(screen.getByRole('heading', { level: 1, name: '架构规范库' })).toBeTruthy()

    view.rerender(<MemoryWorkspace api={value} active={true} focusTarget={{ nonce: 1, scope: 'project', projectId: 'project_1' }} />)
    await waitFor(() => expect(itemsSpy).toHaveBeenCalledWith(expect.objectContaining({ scope: 'project', projectId: 'project_1', status: 'active' }), expect.any(AbortSignal)))
    expect(screen.getByRole('heading', { level: 1, name: '测试项目' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '删除记忆库 架构规范库' }))
    const delDialog = screen.getByRole('dialog', { name: '删除记忆库？' })
    fireEvent.click(within(delDialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(deleteLibSpy).toHaveBeenCalledWith('lib_arch'))
  }, 20000)

  it('renders parent-child tree with expand/collapse, creates a child document with parentId and aliases, and reparents in editor', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const rootDoc: MemoryItemSummary = { ...globalItem, id: 'mem_root', title: '架构总览', summary: '根文档', childCount: 1 }
    const childDoc: MemoryItemSummary = { ...globalItem, id: 'mem_child', parentId: 'mem_root', title: '存储设计', summary: '子文档说明', pinned: false, aliases: ['storage', '卷'] }
    items.mockResolvedValue({ items: [rootDoc, childDoc], total: 2, hasMore: false })
    detail.mockImplementation(async (id) => {
      if (id === 'mem_child') {
        return {
          item: {
            ...detailOf(childDoc, '# 存储设计\n正文'),
            ancestors: [{ id: 'mem_root', scope: 'global', title: '架构总览', summary: '根文档' }],
          },
        }
      }
      return {
        item: {
          ...detailOf(rootDoc, '# 架构总览\n根正文'),
          children: [{ id: 'mem_child', scope: 'global', parentId: 'mem_root', title: '存储设计', summary: '子文档说明' }],
        },
      }
    })
    const createSpy = vi.spyOn(value, 'createMemoryItem').mockImplementation(async (input) => ({
      item: {
        ...detailOf(childDoc, input.content),
        id: 'mem_new_child',
        parentId: input.parentId,
        title: input.title,
        summary: input.summary,
        aliases: input.aliases,
        version: 1,
      },
    }))
    const updateSpy = vi.spyOn(value, 'updateMemoryItem').mockImplementation(async (id, input) => ({
      item: {
        ...detailOf(childDoc, input.content),
        id,
        parentId: input.parentId || undefined,
        title: input.title,
        summary: input.summary,
        aliases: input.aliases,
        version: 3,
      },
    }))

    renderWorkspace(value)
    const childBtn = await screen.findByRole('button', { name: /存储设计/ })
    expect(childBtn.closest('[data-depth]')?.getAttribute('data-depth')).toBe('1')

    // Collapse then expand the root node
    fireEvent.click(screen.getByRole('button', { name: '收起子文档' }))
    expect(screen.queryByRole('button', { name: /存储设计/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开子文档' }))
    expect(screen.getByRole('button', { name: /存储设计/ })).toBeTruthy()

    // Click child node -> opens with breadcrumb
    fireEvent.click(screen.getByRole('button', { name: /存储设计/ }))
    await screen.findByDisplayValue('存储设计')
    const breadcrumb = screen.getByRole('navigation', { name: '文档路径' })
    expect(within(breadcrumb).getByRole('button', { name: '架构总览' })).toBeTruthy()

    // Reparent child to root and update aliases
    const parentTrigger = screen.getByRole('button', { name: /所属父文档/ })
    expect(parentTrigger.textContent).toContain('架构总览')
    fireEvent.click(parentTrigger)
    const parentListbox = screen.getByRole('listbox', { name: '所属父文档' })
    fireEvent.click(within(parentListbox).getByRole('option', { name: '无（根文档）' }))
    fireEvent.change(screen.getByLabelText('检索别名'), { target: { value: 'k3s, 持久卷' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith(
        'mem_child',
        expect.objectContaining({ parentId: '', aliases: ['k3s', '持久卷'] }),
      ),
    )

    // Create child document directly under root via inline '+' button
    const addChildButtons = screen.getAllByRole('button', { name: '新建子文档' })
    fireEvent.click(addChildButtons[0])
    const dialog = await screen.findByRole('dialog', { name: '新建记忆' })
    expect(within(dialog).getByRole('button', { name: /所属父文档/ }).textContent).toContain('架构总览')
    fireEvent.change(within(dialog).getByLabelText('记忆标题'), { target: { value: '网络策略' } })
    fireEvent.change(within(dialog).getByLabelText('简介'), { target: { value: '网络隔离说明' } })
    fireEvent.change(within(dialog).getByLabelText('检索别名'), { target: { value: 'cilium, netpol' } })
    fireEvent.input(within(dialog).getByLabelText('记忆正文'), { target: { textContent: '# 网络策略\n详情' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建记忆' }))
    await screen.findByText('记忆已创建。')
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        parentId: 'mem_root',
        title: '网络策略',
        aliases: ['cilium', 'netpol'],
      }),
    )
  }, 20000)

  it('switches to preview mode, resolves current, legacy and [[wikilink]] links, renders outline/links/backlinks, and inserts references', async () => {
    const value = api()
    const { items, detail, search } = stubWorkspace(value)
    const onOpenResource = vi.fn()
    const hubDoc: MemoryItemSummary = { ...globalItem, id: 'mem_hub', title: '研发手册', summary: '总索引', linkCount: 2, backlinkCount: 1 }
    const targetDoc: MemoryItemSummary = { ...globalItem, id: 'mem_target', parentId: 'mem_hub', title: '发布流程', summary: '上线步骤', pinned: false }
    items.mockResolvedValue({ items: [hubDoc, targetDoc], total: 2, hasMore: false })
    detail.mockImplementation(async (id) => {
      if (id === 'mem_target') {
        return {
          item: {
            ...detailOf(targetDoc, '# 发布流程\n步骤详情'),
            ancestors: [{ id: 'mem_hub', scope: 'global', title: '研发手册' }],
          },
        }
      }
      return {
        item: {
          ...detailOf(
            hubDoc,
            '## 索引\n查看 [[发布流程]]、直接链接 [上线清单](aib://table/tbl_deploy) 和 [云盘文件](forkself://drive_file/vol_1:/guide.pdf)。',
          ),
          headings: [{ level: 2, text: '索引', slug: 'index', line: 1 }],
          children: [{ id: 'mem_target', scope: 'global', parentId: 'mem_hub', title: '发布流程', summary: '上线步骤' }],
          links: [
            { kind: 'memory', targetId: 'mem_target', label: '发布流程', resolved: true, title: '发布流程' },
            { kind: 'table', targetId: 'tbl_deploy', label: '上线清单', resolved: true, title: '上线清单' },
          ],
          backlinks: [{ id: 'mem_target', scope: 'global', title: '发布流程', summary: '反向来源' }],
        },
      }
    })

    renderWorkspace(value, { onOpenResource })
    fireEvent.click(await screen.findByRole('button', { name: /研发手册/ }))
    await screen.findByDisplayValue('研发手册')

    // Relation strip renders headings, outgoing links and backlinks
    const relations = screen.getByRole('complementary', { name: '文档关联与大纲' })
    expect(within(relations).getByText('章节大纲')).toBeTruthy()
    expect(within(relations).getByText('索引')).toBeTruthy()
    expect(within(relations).getByText('引用了')).toBeTruthy()
    expect(within(relations).getByText('被引用')).toBeTruthy()

    // Insert reference popover appends forkself://memory link to content
    fireEvent.click(screen.getByRole('button', { name: '插入引用' }))
    const refPopover = screen.getByRole('region', { name: '插入平台资源引用' })
    fireEvent.click(within(refPopover).getByRole('button', { name: '发布流程' }))
    expect(screen.getByRole('textbox', { name: '记忆正文' }).textContent).toContain('[发布流程](forkself://memory/mem_target)')

    // Discard dirty edit via preview? Switch to preview mode directly to inspect live preview links
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    const previewArticle = screen.getByRole('article', { name: '记忆阅读预览' })

    // Clicking aib://table/... and forkself://drive_file/... invokes onOpenResource
    fireEvent.click(within(previewArticle).getByRole('button', { name: '上线清单' }))
    expect(onOpenResource).toHaveBeenCalledWith(
      expect.objectContaining({ resourceKind: 'table', resourceId: 'tbl_deploy', title: '上线清单' }),
    )
    fireEvent.click(within(previewArticle).getByRole('button', { name: '云盘文件' }))
    expect(onOpenResource).toHaveBeenCalledWith(
      expect.objectContaining({ resourceKind: 'drive_file', resourceId: 'vol_1:/guide.pdf', title: '云盘文件' }),
    )

    // Clicking resolved [[发布流程]] wikilink triggers dirty guard then switches to mem_target
    const wikilinkButtons = within(previewArticle).getAllByRole('button', { name: '发布流程' })
    fireEvent.click(wikilinkButtons[0])
    const discard = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(discard).getByRole('button', { name: '放弃修改并切换' }))
    await waitFor(() => expect(detail).toHaveBeenCalledWith('mem_target', expect.any(AbortSignal)))
    expect(within(screen.getByRole('navigation', { name: '文档路径' })).getByRole('button', { name: '研发手册' })).toBeTruthy()
    // Redundant leading "# 发布流程" H1 matching document title is stripped in preview mode
    const targetPreview = screen.getByRole('article', { name: '记忆阅读预览' })
    expect(within(targetPreview).queryByRole('heading', { level: 1, name: '发布流程' })).toBeNull()
    expect(within(targetPreview).getByText('步骤详情')).toBeTruthy()

    // Search mode shows alias match badge and deduplicates bidirectional related hits into a single 双向 row
    search.mockResolvedValue({
      hits: [{ item: targetDoc, score: 6.2, snippet: '…发布步骤…', matchedBy: ['alias'] }],
      related: [
        { item: hubDoc, relation: 'outgoing', viaIds: ['mem_target'] },
        { item: hubDoc, relation: 'incoming', viaIds: ['mem_target'] },
      ],
      totalMatched: 1,
      truncated: false,
    })
    fireEvent.change(screen.getByLabelText('搜索记忆'), { target: { value: '上线' } })
    await screen.findByText('命中：别名')
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: '上线', expandLinks: 1 }), expect.any(AbortSignal))
    expect(screen.getByText('关联文档')).toBeTruthy()
    expect(screen.getAllByText('双向')).toHaveLength(1)
  }, 20000)

  it('preserves multiword aliases on unrelated edits, omits untouched aliases on save, and enforces server alias limits (16 / 60)', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const multiAliasDoc: MemoryItemSummary = {
      ...globalItem,
      id: 'mem_multi_alias',
      title: '发布检查',
      summary: '上线前核对项',
      aliases: ['release checklist', '上线 检查'],
    }
    items.mockResolvedValue({ items: [multiAliasDoc], total: 1, hasMore: false })
    detail.mockResolvedValue({ item: detailOf(multiAliasDoc, '# 发布检查\n初始正文') })
    const updateSpy = vi.spyOn(value, 'updateMemoryItem').mockImplementation(async (id, input) => ({
      item: {
        ...detailOf(multiAliasDoc, input.content),
        id,
        aliases: input.aliases ?? multiAliasDoc.aliases,
        version: input.expectedVersion + 1,
      },
    }))

    renderWorkspace(value)
    fireEvent.click(await screen.findByRole('button', { name: /发布检查/ }))
    await screen.findByDisplayValue('发布检查')
    expect((screen.getByLabelText('检索别名') as HTMLInputElement).value).toBe('release checklist, 上线 检查')

    // Unrelated body edit: aliases must be omitted from update payload so multiword aliases are never corrupted
    fireEvent.input(screen.getByRole('textbox', { name: '记忆正文' }), { target: { textContent: '# 发布检查\n补充正文' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存版本 3。')
    const firstPayload = updateSpy.mock.calls[0]?.[1]
    expect(firstPayload).toBeDefined()
    expect('aliases' in (firstPayload ?? {})).toBe(false)

    // Updating aliases splits only on commas / Chinese commas, preserving internal spaces
    fireEvent.change(screen.getByLabelText('检索别名'), {
      target: { value: 'release checklist, prod deploy，值班 手册, postmortem notes' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('已保存版本 4。')
    expect(updateSpy).toHaveBeenLastCalledWith(
      'mem_multi_alias',
      expect.objectContaining({
        aliases: ['release checklist', 'prod deploy', '值班 手册', 'postmortem notes'],
      }),
    )

    // Enforce max 16 aliases and max 60 chars per alias
    fireEvent.change(screen.getByLabelText('检索别名'), {
      target: { value: Array.from({ length: 17 }, (_, i) => `alias ${i}`).join(', ') },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('检索别名最多 16 个。')

    fireEvent.change(screen.getByLabelText('检索别名'), {
      target: { value: 'a'.repeat(61) },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText(/不能超过 60 个字符/)
  }, 20000)

  it('routes non-memory platform links as clickable chips even when resolved is false, clears stale rows on scope switch, and loads unloaded tree children on expand', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const onOpenResource = vi.fn()
    const parentNode: MemoryItemSummary = { ...globalItem, id: 'mem_parent_paged', title: '分页父文档', summary: '有未加载子文档', childCount: 1 }
    const childNode: MemoryItemSummary = { ...globalItem, id: 'mem_child_paged', parentId: 'mem_parent_paged', title: '延迟加载子文档', summary: '第二页子文档', pinned: false }
    const pendingProject = deferred<{ items: MemoryItemSummary[]; total: number; hasMore: boolean }>()

    items.mockImplementation((input = {}) => {
      if (input.scope === 'project' && input.projectId === 'project_1') {
        return pendingProject.promise
      }
      if ((input.offset ?? 0) === 0) {
        return Promise.resolve({ items: [parentNode], total: 2, hasMore: true })
      }
      return Promise.resolve({ items: [childNode], total: 2, hasMore: false })
    })
    detail.mockResolvedValue({
      item: {
        ...detailOf(parentNode, '# 分页父文档\n正文'),
        links: [
          { kind: 'table', targetId: 'tbl_99', label: '排班表', resolved: false, title: '排班表' },
          { kind: 'drive_file', targetId: 'vol_1:/spec.pdf', label: '规范文档', resolved: false },
          { kind: 'memory', targetId: '', label: '不存在的记忆', resolved: false },
        ],
      },
    })

    renderWorkspace(value, { onOpenResource })
    await screen.findByRole('button', { name: /分页父文档/ })

    // Incomplete page tree: parent with childCount > 0 and hasMoreItems shows expander that triggers loadMore()
    const expandBtn = screen.getByRole('button', { name: '展开子文档' })
    fireEvent.click(expandBtn)
    await screen.findByRole('button', { name: /延迟加载子文档/ })

    // Open parent -> check outgoing links panel
    fireEvent.click(screen.getByRole('button', { name: /分页父文档/ }))
    await screen.findByDisplayValue('分页父文档')
    const relations = screen.getByRole('complementary', { name: '文档关联与大纲' })
    const tableChip = within(relations).getByRole('button', { name: /排班表/ })
    const driveChip = within(relations).getByRole('button', { name: /规范文档/ })
    expect(within(relations).getByText('未解析')).toBeTruthy()
    fireEvent.click(tableChip)
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ resourceKind: 'table', resourceId: 'tbl_99', title: '排班表' }))
    fireEvent.click(driveChip)
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ resourceKind: 'drive_file', resourceId: 'vol_1:/spec.pdf', title: '规范文档' }))

    // Switching scopes immediately clears stale rows while next scope request is loading or after error
    fireEvent.click(nav().getByRole('button', { name: /测试项目/ }))
    expect(screen.queryByRole('button', { name: /分页父文档/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /延迟加载子文档/ })).toBeNull()
    pendingProject.reject(new ApiError('项目记忆加载失败', 500, 'INTERNAL'))
    await screen.findByText('项目记忆加载失败')
    expect(screen.queryByRole('button', { name: /分页父文档/ })).toBeNull()
  }, 20000)

  it('omits numeric counts from KB directory/tree/relations, defers unloaded-parent children cleanly, and scrolls TOC accurately for formatted and duplicate headings', async () => {
    const value = api()
    const { items, detail } = stubWorkspace(value)
    const docWithToc: MemoryItemSummary = { ...globalItem, id: 'mem_toc', title: '部署手册', summary: '目录测试', childCount: 3 }
    const deferredChild: MemoryItemSummary = { ...globalItem, id: 'mem_deferred_c', parentId: 'mem_later_parent', title: '分页子文档', summary: '父文档在下一页', pinned: false }
    const laterParent: MemoryItemSummary = { ...globalItem, id: 'mem_later_parent', title: '下一页父文档', summary: '第二页加载的父文档', pinned: false }

    items.mockImplementation(async (input = {}) => {
      if ((input.offset ?? 0) === 0) {
        return { items: [docWithToc, deferredChild], total: 3, hasMore: true }
      }
      return { items: [laterParent], total: 3, hasMore: false }
    })
    detail.mockResolvedValue({
      item: {
        ...detailOf(
          docWithToc,
          '# 部署手册\n\n# \n\n# 步骤\n总述\n\n## **Deploy**\n第一段\n\n## 步骤\n步骤一\n\n## 步骤\n步骤二',
        ),
        headings: [
          { level: 1, text: '部署手册', slug: 'title', line: 1 },
          { level: 1, text: '步骤', slug: 'steps-h1', line: 5 },
          { level: 2, text: '**Deploy**', slug: 'deploy', line: 8 },
          { level: 2, text: '步骤', slug: 'steps-1', line: 11 },
          { level: 2, text: '步骤', slug: 'steps-2', line: 14 },
        ],
        links: [{ kind: 'table', targetId: 'tbl_1', label: '清单', resolved: true, title: '清单' }],
        backlinks: [{ id: 'mem_later_parent', title: '下一页父文档' }],
      },
    })

    renderWorkspace(value)
    await screen.findByRole('button', { name: /部署手册/ })

    // Directory header, tree rows, and left nav rail have no decorative numeric counts
    const dirPane = document.querySelector('.memory-list') as HTMLElement
    expect(dirPane.querySelector('.memory-tree-count')).toBeNull()
    expect(within(dirPane).queryByText(/\d+\s*篇/)).toBeNull()
    const navRail = screen.getByRole('complementary', { name: '信息导航' })
    expect(navRail.querySelector('.nav-tree-count')).toBeNull()

    // Unloaded-parent child is grouped under deferred load-more hint rather than promoted to root
    const loadParentBtn = screen.getByRole('button', { name: '加载更多以显示所属父文档' })
    expect(screen.getByRole('button', { name: /分页子文档/ }).closest('[data-depth]')?.getAttribute('data-depth')).toBe('1')
    fireEvent.click(loadParentBtn)
    await screen.findByRole('button', { name: /下一页父文档/ })
    expect(screen.queryByRole('button', { name: '加载更多以显示所属父文档' })).toBeNull()

    // Open doc -> relation headers have no numeric counts
    fireEvent.click(screen.getByRole('button', { name: /部署手册/ }))
    await screen.findByDisplayValue('部署手册')
    const relations = screen.getByRole('complementary', { name: '文档关联与大纲' })
    expect(relations.querySelector('.memory-relation-count')).toBeNull()

    // Switch to preview and verify TOC scrolls accurately even with an empty "# ", an H1 "步骤", formatted "**Deploy**", and two H2 "步骤" headings
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    const previewBody = document.querySelector('.memory-preview-body') as HTMLElement
    const h1s = Array.from(previewBody.querySelectorAll('h1')).filter((el) => Boolean(el.textContent?.trim()))
    const h2s = Array.from(previewBody.querySelectorAll('h2')).filter((el) => Boolean(el.textContent?.trim()))
    expect(h1s).toHaveLength(1)
    expect(h2s).toHaveLength(3)
    const h1Spy = vi.fn()
    h1s[0].scrollIntoView = h1Spy
    const h2Spies = h2s.map((el) => {
      const spy = vi.fn()
      el.scrollIntoView = spy
      return spy
    })

    const tocRail = screen.getByRole('navigation', { name: '章节大纲' })
    const tocButtons = within(tocRail).getAllByRole('button')
    expect(tocButtons).toHaveLength(4)
    fireEvent.click(tocButtons[1]) // ## **Deploy**
    expect(h2Spies[0]).toHaveBeenCalledTimes(1)
    fireEvent.click(tocButtons[2]) // first ## 步骤 (must NOT jump to # 步骤 or second ## 步骤)
    expect(h1Spy).not.toHaveBeenCalled()
    expect(h2Spies[1]).toHaveBeenCalledTimes(1)
    expect(h2Spies[2]).not.toHaveBeenCalled()
    fireEvent.click(tocButtons[3]) // second ## 步骤
    expect(h2Spies[2]).toHaveBeenCalledTimes(1)

    // Also test fallback occurrence counting when draft has an extra rendered heading (renderedHeadings.length !== previewHeadings.length)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.input(screen.getByRole('textbox', { name: '记忆正文' }), {
      target: { textContent: '# 部署手册\n\n# \n\n# 步骤\n总述\n\n## **Deploy**\n第一段\n\n## 新增小节\n补充\n\n## 步骤\n步骤一\n\n## 步骤\n步骤二' },
    })
    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    const fallbackBody = document.querySelector('.memory-preview-body') as HTMLElement
    const fallbackH2s = Array.from(fallbackBody.querySelectorAll('h2')).filter((el) => Boolean(el.textContent?.trim()))
    expect(fallbackH2s).toHaveLength(4) // **Deploy**, 新增小节, 步骤1, 步骤2
    const fallbackSpies = fallbackH2s.map((el) => {
      const spy = vi.fn()
      el.scrollIntoView = spy
      return spy
    })
    const fallbackTocButtons = within(screen.getByRole('navigation', { name: '章节大纲' })).getAllByRole('button')
    fireEvent.click(fallbackTocButtons[2]) // first ## 步骤 -> must scroll to fallbackH2s[2], NOT # 步骤 or fallbackH2s[3]
    expect(fallbackSpies[2]).toHaveBeenCalledTimes(1)
    expect(fallbackSpies[3]).not.toHaveBeenCalled()
    fireEvent.click(fallbackTocButtons[3]) // second ## 步骤 -> must scroll to fallbackH2s[3]
    expect(fallbackSpies[3]).toHaveBeenCalledTimes(1)
  }, 20000)
})
