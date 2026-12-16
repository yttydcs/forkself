import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { DeviceCredentials } from './device-credentials'
import { DeviceWorkspace } from './device-workspace'
import type { Machine } from './types'
import type { Credential, DeviceProfile } from './device-resource-contract'

const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const machine: Machine = { id: 'same-id', ownerId: 'owner', name: '同名设备', description: '专用编译机', metadataVersion: 1, os: 'linux', arch: 'amd64', version: '1', instanceId: 'i', capacity: 3, roots: ['/project'], harnesses: [], lastSeen: 'now', online: true, revoked: false }
const connection: DeviceProfile = { id: 'same-id', name: '同名设备', type: 'ssh', endpoint: 'ssh://example.test:22', version: 1, createdAt: 'now', updatedAt: 'now' }
const credential: Credential = { id: 'cred-1', name: 'Private Key', type: 'ssh_key', hasSecret: true, version: 3, createdAt: 'now', updatedAt: 'now' }

function setup(initialResource = { kind: 'machines' } as Parameters<typeof DeviceWorkspace>[0]['resource']) {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', email: 'owner@example.test', name: 'Owner' })
  const list = vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [connection], limits })
  const detail = vi.spyOn(api, 'deviceResource').mockResolvedValue({ ...connection, notes: '远程资料描述' })
  vi.spyOn(api, 'credentials').mockResolvedValue({ entries: [], limits })
  const onNodeSelect = vi.fn(), onEnroll = vi.fn(), onDirtyChange = vi.fn(), onConnectionsChanged = vi.fn()
  const view = render(
    <DeviceWorkspace
      api={api}
      active
      machines={[machine]}
      resource={initialResource}
      onNodeSelect={onNodeSelect}
      onEnroll={onEnroll}
      onDirtyChange={onDirtyChange}
      onConnectionsChanged={onConnectionsChanged}
    >
      {() => <main>Node overview</main>}
    </DeviceWorkspace>,
  )
  return { api, view, list, detail, onNodeSelect, onEnroll, onDirtyChange, onConnectionsChanged }
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => vi.restoreAllMocks())

describe('flat device navigation and modal forms', () => {
  it('keeps distinct Node and external rows without 未检测 labels, renders concise detail view, and opens edit modal cleanly', async () => {
    const current = setup()
    const nav = screen.getByRole('complementary', { name: '设备导航' })
    await within(nav).findByRole('button', { name: '同名设备 SSH' })
    expect(within(nav).queryByText(/未检测/)).toBeNull()
    expect(within(nav).getAllByRole('button')[0].textContent).toBe('机器概览')
    expect(within(nav).queryByRole('button', { name: 'SSH' })).toBeNull()
    expect(within(nav).queryByRole('button', { name: 'Node 机器' })).toBeNull()
    expect(nav.querySelector('.device-context-children')).toBeNull()
    expect(current.detail).not.toHaveBeenCalled()

    fireEvent.click(within(nav).getByRole('button', { name: '同名设备 Node · 在线' }))
    expect(current.onNodeSelect).toHaveBeenCalledWith({ kind: 'machine', machineId: 'same-id' })

    fireEvent.click(within(nav).getByRole('button', { name: '同名设备 SSH' }))
    await screen.findByText('远程资料描述')
    expect(screen.queryByRole('textbox', { name: '描述' })).toBeNull()
    expect(current.detail).toHaveBeenCalledTimes(1)
    expect(current.onNodeSelect).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: '编辑连接设备' })
    expect((within(dialog).getByLabelText('描述') as HTMLTextAreaElement).value).toBe('远程资料描述')
  })

  it('searches Node descriptions and connection endpoints without a category step', async () => {
    setup()
    const nav = screen.getByRole('complementary', { name: '设备导航' })
    await within(nav).findByRole('button', { name: '同名设备 SSH' })
    fireEvent.change(within(nav).getByLabelText('搜索设备'), { target: { value: '编译机' } })
    expect(within(nav).getByRole('button', { name: '同名设备 Node · 在线' })).toBeTruthy()
    expect(within(nav).queryByRole('button', { name: '同名设备 SSH' })).toBeNull()
    fireEvent.change(within(nav).getByLabelText('搜索设备'), { target: { value: 'example.test' } })
    expect(within(nav).queryByRole('button', { name: '同名设备 Node · 在线' })).toBeNull()
    expect(within(nav).getByRole('button', { name: '同名设备 SSH' })).toBeTruthy()
  })

  it('opens a create modal, clears unrelated type fields, saves with toast & callback, and guards dirty close', async () => {
    const current = setup()
    const create = vi.spyOn(current.api, 'createDeviceResource').mockResolvedValue({ ...connection, id: 'created-1', name: '新集群', type: 'kubernetes', endpoint: 'https://cluster.example.test' })
    vi.spyOn(current.api, 'deviceResource').mockResolvedValue({ ...connection, id: 'created-1', name: '新集群', type: 'kubernetes', endpoint: 'https://cluster.example.test', notes: '保留说明' })

    fireEvent.click(within(screen.getByRole('complementary', { name: '设备导航' })).getByRole('button', { name: '添加设备' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '登记连接设备' }))
    const dialog = await screen.findByRole('dialog', { name: '登记连接设备' })
    await waitFor(() => expect(within(dialog).getByLabelText(/设备名称/).matches(':disabled')).toBe(false))
    fireEvent.change(within(dialog).getByLabelText(/设备名称/), { target: { value: '新集群' } })
    fireEvent.change(within(dialog).getByLabelText(/连接端点/), { target: { value: 'https://cluster.example.test' } })
    fireEvent.change(within(dialog).getByLabelText('用户名（可选）'), { target: { value: 'ssh-user' } })
    fireEvent.change(within(dialog).getByLabelText('描述'), { target: { value: '保留说明' } })

    fireEvent.click(within(dialog).getByRole('button', { name: /^设备类型/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Kubernetes' }))
    expect((within(dialog).getByLabelText(/设备名称/) as HTMLInputElement).value).toBe('新集群')
    expect((within(dialog).getByLabelText(/连接端点/) as HTMLInputElement).value).toBe('https://cluster.example.test')
    expect((within(dialog).getByLabelText('描述') as HTMLTextAreaElement).value).toBe('保留说明')
    expect(within(dialog).queryByLabelText('用户名（可选）')).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(current.onDirtyChange).toHaveBeenCalledWith(true)

    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: '新集群', type: 'kubernetes', endpoint: 'https://cluster.example.test', notes: '保留说明' }), expect.any(AbortSignal)))
    expect(create.mock.calls[0][0]).not.toHaveProperty('username')
    expect(current.onConnectionsChanged).toHaveBeenCalledOnce()
    expect(await screen.findByText('连接设备已登记。')).toBeTruthy()
  })

  it('disables left Node items during mutation, isolates delete error, and keeps resource tracking consistent when discarding external navigation', async () => {
    const current = setup()
    const nav = screen.getByRole('complementary', { name: '设备导航' })
    await within(nav).findByRole('button', { name: '同名设备 SSH' })

    // Test external resource switch discard cancellation doesn't corrupt subsequent navigation
    fireEvent.click(within(nav).getByRole('button', { name: '添加设备' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '登记连接设备' }))
    const createDialog = await screen.findByRole('dialog', { name: '登记连接设备' })
    fireEvent.change(within(createDialog).getByLabelText(/设备名称/), { target: { value: '草稿' } })

    current.view.rerender(
      <DeviceWorkspace api={current.api} active machines={[machine]} resource={{ kind: 'machine', machineId: 'same-id' }} onNodeSelect={current.onNodeSelect} onDirtyChange={current.onDirtyChange}>
        {() => <main>Node overview</main>}
      </DeviceWorkspace>,
    )
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }))
    // Switching back to original resource shouldn't prompt again
    current.view.rerender(
      <DeviceWorkspace api={current.api} active machines={[machine]} resource={{ kind: 'machines' }} onNodeSelect={current.onNodeSelect} onDirtyChange={current.onDirtyChange}>
        {() => <main>Node overview</main>}
      </DeviceWorkspace>,
    )
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).toBeNull()

    // Discard and check delete isolation + busy disable on Node rows
    fireEvent.click(within(createDialog).getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
    fireEvent.click(within(nav).getByRole('button', { name: '同名设备 SSH' }))
    await screen.findByText('远程资料描述')

    let rejectDelete!: (err: Error) => void
    vi.spyOn(current.api, 'deleteDeviceResource').mockImplementationOnce(() => new Promise((_, rej) => { rejectDelete = rej }))
    fireEvent.click(screen.getByRole('button', { name: '删除连接设备' }))
    const deleteDialog = screen.getByRole('dialog', { name: '删除连接设备？' })
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '确认删除' }))
    expect((within(nav).getByRole('button', { name: '机器概览' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(nav).getByRole('button', { name: '同名设备 Node · 在线' }) as HTMLButtonElement).disabled).toBe(true)

    await act(async () => rejectDelete(new ApiError('删除失败，存在关联。', 409)))
    expect(within(deleteDialog).getByText('删除失败，存在关联。')).toBeTruthy()
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByText('删除失败，存在关联。')).toBeNull()
  })

  it('opens credential modal, uses 密钥 copy with confirmation before reveal, and auto-selects newly created credential', async () => {
    const api = new PlatformApi()
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', email: 'owner@example.test', name: 'Owner' })
    vi.spyOn(api, 'credentials').mockResolvedValue({ entries: [credential], limits })
    vi.spyOn(api, 'credential').mockResolvedValue({ ...credential, notes: '' })
    const reveal = vi.spyOn(api, 'revealCredential').mockResolvedValue('saved-native-secret')
    const save = vi.spyOn(api, 'saveCredential').mockResolvedValue({ ...credential, id: 'cred-new', name: 'New Key', version: 1 })
    const onSelect = vi.fn()

    render(<DeviceCredentials api={api} active credentialId={credential.id} onSelect={onSelect} onDirtyChange={vi.fn()} />)
    expect(screen.queryByText(/个人私有/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    const modal = await screen.findByRole('dialog', { name: '编辑连接凭据' })
    await within(modal).findByDisplayValue('Private Key')
    expect(reveal).not.toHaveBeenCalled()

    await waitFor(() => expect(within(modal).getByRole('button', { name: '显示已保存密钥' }).hasAttribute('disabled')).toBe(false))
    fireEvent.click(within(modal).getByRole('button', { name: '显示已保存密钥' }))
    expect(reveal).not.toHaveBeenCalled()
    fireEvent.click(within(modal).getByRole('button', { name: '确认显示' }))
    await within(modal).findByText('saved-native-secret')
    fireEvent.click(within(modal).getByRole('button', { name: '隐藏密钥' }))
    expect(within(modal).queryByText('saved-native-secret')).toBeNull()

    fireEvent.click(within(modal).getByRole('button', { name: /^编辑凭据/ }))
    fireEvent.click(screen.getByRole('option', { name: '新建凭据' }))
    fireEvent.change(within(modal).getByLabelText(/凭据名称/), { target: { value: 'New Key' } })
    fireEvent.change(within(modal).getByLabelText(/密钥内容/), { target: { value: 'secret-value' } })
    fireEvent.click(within(modal).getByRole('button', { name: '保存凭据' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(onSelect).toHaveBeenCalledWith('cred-new')
    expect(await screen.findByText('连接凭据已创建并关联。')).toBeTruthy()
  })
})
