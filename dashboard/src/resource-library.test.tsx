import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { InformationFilesPanel } from './information-files-panel'
import { LibraryWorkspace } from './resource-library'
import type { Configuration, ConfigurationDetail, LibraryLimits } from './resource-contract'

vi.mock('./configuration-content-editor', async () => ({ ConfigurationContentEditor: (await import('./configuration-library.test-helpers')).ConfigurationEditorFixture }))
vi.mock('./resource-sync', () => ({
  ResourceSync: ({ open, close, onPendingChange }: { open: boolean; close: () => void; onPendingChange: (pending: boolean) => void }) => {
    return open ? <div role="dialog" aria-label="同步弹窗"><button onClick={() => onPendingChange(true)}>标为同步中</button><button onClick={close}>关闭同步弹窗</button></div> : null
  },
}))
const limits: LibraryLimits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const first: Configuration = { id: 'first', name: 'First skill', kind: 'skill', filename: 'SKILL.md', size: 8, version: 1, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
const second: Configuration = { ...first, id: 'second', name: 'Second skill' }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
function api() { const value = new PlatformApi(); vi.spyOn(value, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' }); return value }
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => vi.restoreAllMocks())
describe('account resource library', () => {
  it('discards stale detail responses and keeps the editor draft while its module is hidden', async () => {
    const value = api(), one = deferred<ConfigurationDetail>(), two = deferred<ConfigurationDetail>()
    vi.spyOn(value, 'configurations').mockResolvedValue({ configurations: [first, second], limits })
    const detail = vi.spyOn(value, 'configuration').mockImplementation(id => id === 'first' ? one.promise : two.promise)
    const props = { api: value, kind: 'configuration' as const, active: true, machines: [], sessions: [], events: {} }
    const view = render(<LibraryWorkspace {...props} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: first.name }))
    fireEvent.click(screen.getByRole('treeitem', { name: second.name }))
    await act(async () => { two.resolve({ ...second, content: 'Second content' }) })
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Second content'))
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Edited second content' } })
    await act(async () => { one.resolve({ ...first, content: 'Stale first content' }) })
    view.rerender(<LibraryWorkspace {...props} active={false} />)
    view.rerender(<LibraryWorkspace {...props} active />)
    expect(screen.getByLabelText('配置内容').textContent).toBe('Edited second content')
    expect(detail).toHaveBeenCalledTimes(2)
  })
  it('auto-reloads clean editor on cloud version change and confirms discard before reloading a dirty 409 conflict', async () => {
    const value = api()
    vi.spyOn(value, 'configurations')
      .mockResolvedValueOnce({ configurations: [first], limits })
      .mockResolvedValueOnce({ configurations: [{ ...first, version: 2 }], limits })
      .mockResolvedValue({ configurations: [{ ...first, version: 3 }], limits })
    vi.spyOn(value, 'configuration')
      .mockResolvedValueOnce({ ...first, content: 'Original' })
      .mockResolvedValueOnce({ ...first, version: 2, content: 'Cloud v2' })
      .mockResolvedValue({ ...first, version: 3, content: 'Remote edit' })
    const update = vi.spyOn(value, 'updateConfiguration').mockRejectedValue(new ApiError('服务器版本已变化，请重新载入。', 409, 'RESOURCE_CHANGED'))
    render(<LibraryWorkspace api={value} kind="configuration" active machines={[]} sessions={[]} events={{}} />)
    fireEvent.click(await screen.findByRole('treeitem', { name: first.name }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Original'))
    fireEvent.click(screen.getByRole('button', { name: '刷新配置' }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Cloud v2'))
    await screen.findByText('已更新为最新版本。')

    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Local edit' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText('服务器版本已变化，请重新载入。')
    expect(update).toHaveBeenCalledWith(first.id, expect.objectContaining({ expectedVersion: 2, content: 'Local edit' }))
    expect(screen.getByLabelText('配置内容').textContent).toBe('Local edit')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    const dialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' })
    expect(within(dialog).getByRole('button', { name: '放弃并重新载入' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃并重新载入' }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Remote edit'))
  })
  it('validates JSON without creating a resource or losing invalid text', async () => {
    const value = api()
    vi.spyOn(value, 'configurations').mockResolvedValue({ configurations: [], limits })
    const create = vi.spyOn(value, 'createConfiguration')
    render(<LibraryWorkspace api={value} kind="configuration" active machines={[]} sessions={[]} events={{}} />)
    fireEvent.click(screen.getByRole('treeitem', { name: '通用配置' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '新增通用配置' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '新增通用配置' }))
    fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: 'JSON setting' } })
    fireEvent.click(screen.getByRole('button', { name: /^配置类型/ }))
    fireEvent.click(screen.getByRole('option', { name: 'JSON' }))
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: '{invalid' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await screen.findByText('JSON 格式无效，请修正后保存。')
    expect(create).not.toHaveBeenCalled()
    expect(screen.getByLabelText('配置内容').textContent).toBe('{invalid')
  })
  it('keeps an existing text MCP editable in its actual format', async () => {
    const value = api()
    const legacy: Configuration = { ...first, id: 'legacy-mcp', name: 'Legacy MCP', category: 'mcp', kind: 'text', filename: 'mcp.txt' }
    vi.spyOn(value, 'configurations').mockResolvedValue({ configurations: [legacy], limits })
    vi.spyOn(value, 'configuration').mockResolvedValue({ ...legacy, content: 'Existing server notes' })
    vi.spyOn(value, 'configurationSyncPolicy').mockResolvedValue({ policy: { resourceId: legacy.id, version: 0, autoSync: false, scope: 'all', machineIds: [], harnesses: [] }, deployments: [] })
    const update = vi.spyOn(value, 'updateConfiguration').mockResolvedValue({ ...legacy, version: 2 })
    render(<LibraryWorkspace api={value} kind="configuration" active machines={[]} sessions={[]} events={{}} />)
    fireEvent.click(screen.getByRole('treeitem', { name: 'MCP' }))
    fireEvent.click(await screen.findByRole('treeitem', { name: legacy.name }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Existing server notes'))
    expect(screen.getByRole('button', { name: /^配置类型/ }).textContent).toContain('文本')
    expect(screen.queryByText('HTTP MCP JSON')).toBeNull()
    fireEvent.input(screen.getByLabelText('配置内容'), { target: { textContent: 'Updated server notes' } })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(legacy.id, expect.objectContaining({ category: 'mcp', kind: 'text', filename: 'mcp.txt', content: 'Updated server notes', expectedVersion: 1 })))
  })
  it.each(['files', 'assets'])('opens validated images in the %s viewer and releases the preview URL on close', async (panel) => {
    const value = api()
    const asset = { id: 'chart', name: 'chart.png', mediaType: 'image/png', previewable: true, size: 10, version: 1, createdAt: first.createdAt, updatedAt: first.updatedAt }
    vi.spyOn(value, 'assets').mockResolvedValue({ assets: [asset], limits })
    const content = vi.spyOn(value, 'assetContent').mockResolvedValue(new Blob(['chart'], { type: asset.mediaType }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chart')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const view = render(panel === 'files'
      ? <InformationFilesPanel api={value} active />
      : <LibraryWorkspace api={value} kind="assets" active machines={[]} sessions={[]} events={{}} />)
    fireEvent.click(await screen.findByRole('button', { name: /chart\.png/ }))
    expect((await screen.findByRole('img', { name: asset.name })).getAttribute('src')).toBe('blob:chart')
    expect(screen.getByRole('group', { name: '图片工具' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '下载' })).toBeTruthy()
    expect(content).toHaveBeenCalledWith(asset.id, true, expect.any(AbortSignal))
    view.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:chart')
  })

  it('does not inline SVG/HTML assets and exposes deletion failures inside the confirmation dialog', async () => {
    const value = api()
    const asset = { id: 'svg', name: 'diagram.svg', mediaType: 'image/svg+xml', previewable: false, size: 10, version: 3, createdAt: first.createdAt, updatedAt: first.updatedAt }
    vi.spyOn(value, 'assets').mockResolvedValue({ assets: [asset], limits })
    const content = vi.spyOn(value, 'assetContent')
    const remove = vi.spyOn(value, 'deleteAsset').mockRejectedValue(new ApiError('资源已经改变。', 409, 'RESOURCE_CHANGED'))
    render(<LibraryWorkspace api={value} kind="assets" active machines={[]} sessions={[]} events={{}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'diagram.svg' }))
    await screen.findByText('此文件请下载查看。')
    expect(content).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).toBeNull()
    expect(document.querySelector('.asset-image-preview')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '删除资产' }))
    const deleteDialog = screen.getByRole('dialog', { name: '删除资产？' })
    expect(deleteDialog.textContent).not.toContain('已同步到设备的副本不会被修改')
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除' }))
    await within(deleteDialog).findByText('资源已经改变。')
    expect(screen.getAllByText('资源已经改变。')).toHaveLength(1)
    expect(remove).toHaveBeenCalledWith('svg', 3)
    expect(screen.getByRole('button', { name: 'diagram.svg' })).toBeTruthy()
  })

  it('shows accurate detail loading status, format/time columns, built-in badge, and unified single sync entry per configuration', async () => {
    const value = api(), pending = deferred<ConfigurationDetail>()
    const builtinFirst: Configuration = { ...first, integrationKey: 'ai-builder-memory-skill' }
    vi.spyOn(value, 'configurations').mockResolvedValue({ configurations: [builtinFirst, second], limits })
    vi.spyOn(value, 'configuration').mockImplementation(id => id === builtinFirst.id ? pending.promise : Promise.resolve({ ...second, content: 'Second' }))
    vi.spyOn(value, 'configurationSyncPolicy').mockImplementation(async id => ({ policy: { resourceId: id, version: 0, autoSync: false, scope: 'all', machineIds: [], harnesses: [] }, deployments: [] }))
    render(<LibraryWorkspace api={value} kind="configuration" active machines={[]} sessions={[]} events={{}} />)
    const main = screen.getByRole('main', { name: '配置' })
    await within(main).findByText('First skill')
    expect(within(main).getByText('平台内置')).toBeTruthy()
    expect(within(main).queryByText('v1')).toBeNull()
    expect(within(main).getAllByText('Markdown').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('treeitem', { name: builtinFirst.name }))
    expect(screen.queryByText('已保存到个人配置库')).toBeNull()
    await act(async () => { pending.resolve({ ...builtinFirst, content: 'First' }) })
    await screen.findByText('已保存到个人配置库')

    expect(screen.queryByRole('button', { name: '同步设备' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '同步设备' }))
    fireEvent.click(screen.getByRole('button', { name: '手动同步' }))
    fireEvent.click(screen.getByRole('button', { name: '标为同步中' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭同步弹窗' }))
    expect(screen.getByRole('button', { name: '查看同步任务' })).toBeTruthy()

    fireEvent.click(screen.getByRole('treeitem', { name: second.name }))
    await waitFor(() => expect(screen.getByLabelText('配置内容').textContent).toBe('Second'))
    fireEvent.click(screen.getByRole('tab', { name: '同步设备' }))
    const syncOther = screen.getByRole('button', { name: '手动同步' })
    expect(syncOther.hasAttribute('disabled')).toBe(false)
  })

  it('renames assets with toast, uses layered discard in archive modal, and allows clearing failed upload attempt', async () => {
    const value = api(), dirty = vi.fn()
    const asset = { id: 'doc', name: 'notes.txt', mediaType: 'text/plain', previewable: false, size: 10, version: 1, createdAt: first.createdAt, updatedAt: first.updatedAt }
    vi.spyOn(value, 'assets').mockResolvedValue({ assets: [asset], limits })
    vi.spyOn(value, 'renameAsset').mockRejectedValueOnce(new Error('重命名冲突')).mockResolvedValue({ ...asset, name: 'renamed.txt', version: 2 })
    vi.spyOn(value, 'createAsset').mockRejectedValue(new Error('上传超时'))
    render(<LibraryWorkspace api={value} kind="assets" active machines={[]} sessions={[]} events={{}} onDirtyChange={dirty} />)

    fireEvent.click(await screen.findByRole('button', { name: 'notes.txt' }))
    fireEvent.click(screen.getByRole('button', { name: '重命名' }))
    const renameDialog = screen.getByRole('dialog', { name: '重命名资产' })
    fireEvent.change(within(renameDialog).getByLabelText(/资产名称/), { target: { value: 'renamed.txt' } })
    fireEvent.click(within(renameDialog).getByRole('button', { name: '保存' }))
    await within(renameDialog).findByText('重命名冲突')
    expect(screen.getAllByText('重命名冲突')).toHaveLength(1)
    fireEvent.click(within(renameDialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重命名资产' })).toBeNull())
    expect((await screen.findByRole('status')).textContent).toContain('已重命名资产')

    fireEvent.click(screen.getByRole('button', { name: '保存文本产物' }))
    const archiveDialog = screen.getByRole('dialog', { name: '保存文本产物' })
    fireEvent.change(within(archiveDialog).getByLabelText(/产物名称/), { target: { value: 'report.md' } })
    fireEvent.change(within(archiveDialog).getByLabelText(/产物内容/), { target: { value: 'Summary body' } })
    fireEvent.click(within(archiveDialog).getByRole('button', { name: '保存到资产' }))
    await within(archiveDialog).findByText('上传超时')
    fireEvent.click(within(archiveDialog).getByRole('button', { name: '取消' }))
    const confirmDiscard = screen.getByRole('dialog', { name: '放弃未保存的产物？' })
    fireEvent.click(within(confirmDiscard).getByRole('button', { name: '继续编辑' }))
    expect((within(archiveDialog).getByLabelText(/产物内容/) as HTMLTextAreaElement).value).toBe('Summary body')
    fireEvent.click(within(archiveDialog).getByRole('button', { name: '取消' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的产物？' })).getByRole('button', { name: '放弃草稿' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    const file = new File(['hello'], 'test.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('上传资产文件'), { target: { files: [file] } })
    await screen.findByText('上传超时')
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true))
    fireEvent.click(screen.getByRole('button', { name: '清除待重试记录' }))
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
  })
})
