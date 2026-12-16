import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { AccountBoundary } from './api'
import type { Machine, MachineSettingsOperation } from './types'
import { MachineResourcesDetails } from './machine-resources'
import { MachineSettingsDialog } from './machine-settings'
import { DeviceWorkspace } from './device-workspace'

const machine: Machine = { id: 'm', ownerId: 'owner', name: '电脑', os: 'linux', arch: 'amd64', version: 'binary-9', instanceId: 'instance', capacity: 3, settingsVersion: 1, machineSettings: true, roots: ['/project'], harnesses: [], lastSeen: new Date().toISOString(), online: true, revoked: false }
const pending = (): MachineSettingsOperation => ({ id: 'operation', machineId: 'm', instanceId: 'instance', status: 'pending', requestedCapacity: 4, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() })
const success = (base = pending()): MachineSettingsOperation => ({ ...base, status: 'succeeded', result: { capacity: 4, settingsVersion: 2 } })
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
function setup() {
  const api = new PlatformApi(), actor = { id: 'owner', key: 'owner:1' }
  let boundary: AccountBoundary = { status: 'ready', message: '' }
  vi.spyOn(api, 'currentUser', 'get').mockImplementation(() => ({ id: actor.id, name: 'Owner', email: 'owner@example.test' }))
  vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => actor.key)
  vi.spyOn(api, 'accountBoundary', 'get').mockImplementation(() => boundary)
  const onRefresh = vi.fn(async (): Promise<Machine[] | undefined> => [{ ...machine, capacity: 4, settingsVersion: 2 }]), close = vi.fn(), onDirtyChange = vi.fn()
  const props = { api, machine, active: true, onRefresh, close, onDirtyChange }
  return { api, actor, props, onRefresh, close, onDirtyChange, boundary: (next: AccountBoundary) => { boundary = next } }
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const enter = (value = '4') => fireEvent.change(screen.getByLabelText('电脑的并发上限'), { target: { value } })
const input = () => screen.getByLabelText('电脑的并发上限') as HTMLInputElement
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('passive machine resources', () => {
  it('shows real zero available memory and CPU facts without routine sampling text or a realtime claim', () => {
    render(<MachineResourcesDetails machine={{ ...machine, resources: { cpuModel: 'Synthetic CPU', logicalCpuCount: 16, totalMemoryBytes: 16 * 1024 ** 3, availableMemoryBytes: 0, sampledAt: new Date().toISOString() } }} currentUserId="owner" onEditCapacity={vi.fn()} />)
    expect(screen.getByText('Synthetic CPU')).toBeTruthy(); expect(screen.getByText('16 逻辑核')).toBeTruthy(); expect(screen.getByText('0 B 可用')).toBeTruthy()
    expect(screen.queryByText(/快照|过期|实时|刚刚/)).toBeNull()
    expect(button('编辑会话并发上限').disabled).toBe(false)
  })
  it('avoids gluing 未上报 onto logical core counts when cpuModel is absent', () => {
    render(<MachineResourcesDetails machine={{ ...machine, resources: { logicalCpuCount: 16, totalMemoryBytes: 8 * 1024 ** 3, availableMemoryBytes: 4 * 1024 ** 3, sampledAt: new Date().toISOString() } }} currentUserId="owner" />)
    expect(screen.getByText('16 逻辑核')).toBeTruthy()
    expect(screen.queryByText(/未上报/)).toBeNull()
  })
  it('keeps old-Node unknown values distinct from zero and provides an actionable upgrade state', () => {
    render(<MachineResourcesDetails machine={{ ...machine, resources: undefined, machineSettings: undefined }} currentUserId="owner" onEditCapacity={vi.fn()} />)
    expect(screen.getAllByText('未上报')).toHaveLength(2)
    expect(screen.getByText('升级 Node 后可调整并发上限。')).toBeTruthy()
    expect(button('编辑会话并发上限').disabled).toBe(true)
  })
  it('marks offline, stale, or skewed samples honestly, refreshes periodically, and never offers another owner an editor', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z'))
    const view = render(<MachineResourcesDetails machine={{ ...machine, online: false, resources: { sampledAt: '2020-01-01T00:00:00Z' } }} currentUserId="another-owner" onEditCapacity={vi.fn()} />)
    expect(screen.getByText('离线快照')).toBeTruthy(); expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(/2020/)).toBeNull()
    view.rerender(<MachineResourcesDetails machine={{ ...machine, resources: { sampledAt: '2020-01-01T00:00:00Z' } }} currentUserId="owner" onEditCapacity={vi.fn()} />)
    expect(screen.getByText('数据已过期')).toBeTruthy()
    view.rerender(<MachineResourcesDetails machine={{ ...machine, resources: { sampledAt: '2099-01-01T00:00:00Z' } }} currentUserId="owner" onEditCapacity={vi.fn()} />)
    expect(screen.getByText('时间待校准')).toBeTruthy()
    expect(screen.queryByText(/2099/)).toBeNull()

    view.rerender(<MachineResourcesDetails machine={{ ...machine, resources: { sampledAt: '2026-11-30T00:00:00Z' } }} currentUserId="owner" onEditCapacity={vi.fn()} />)
    expect(screen.queryByText('数据已过期')).toBeNull()
    act(() => { vi.advanceTimersByTime(80_000) })
    expect(screen.getByText('数据已过期')).toBeTruthy()
    vi.useRealTimers()
  })
})

describe('capacity changes wait for the Node and preserve the bound draft', () => {
  it('does not publish pending capacity, closes only after ACK plus a matching machine refresh, and never cancels sessions', async () => {
    const { api, props, onRefresh, close, onDirtyChange } = setup(), op = pending()
    const later = deferred<MachineSettingsOperation>()
    const save = vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(op)
    vi.spyOn(api, 'machineSettingsOperation').mockReturnValue(later.promise)
    const nativeCancel = vi.spyOn(api, 'cancelInspection')
    render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findAllByText(/等待设备确认/)).not.toHaveLength(0)
    expect(onRefresh).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: '关闭窗口' }))
    expect(screen.getByRole('dialog', { name: '会话并发上限' })).toBeTruthy()
    await act(async () => later.resolve(success(op)))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledWith('m', { capacity: 4, expectedVersion: 1, expectedInstanceId: 'instance' }, expect.any(AbortSignal))
    expect(onRefresh).toHaveBeenCalledOnce(); expect(nativeCancel).not.toHaveBeenCalled()
    expect(screen.getByText('会话并发上限已更新。')).toBeTruthy()
  })
  it('preserves a hidden same-account pending request and ignores its aborted response before resuming its own poll', async () => {
    const { api, props, close, onRefresh, boundary } = setup(), op = pending(), old = deferred<MachineSettingsOperation>()
    vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(op)
    const poll = vi.spyOn(api, 'machineSettingsOperation').mockReturnValueOnce(old.promise).mockResolvedValue(success(op))
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' })); expect(await screen.findAllByText(/等待设备确认/)).not.toHaveLength(0)
    boundary({ status: 'checking', message: '' }); view.rerender(<MachineSettingsDialog {...props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => old.resolve(success(op)))
    expect(onRefresh).not.toHaveBeenCalled()
    boundary({ status: 'ready', message: '' }); view.rerender(<MachineSettingsDialog {...props} />)
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(poll).toHaveBeenCalledTimes(2); expect(poll.mock.calls.every(([id]) => id === op.id)).toBe(true)
  })
  it('retries an uncertain POST using the original attempt body instead of creating an edited request', async () => {
    const { api, props, close } = setup()
    const save = vi.spyOn(api, 'updateMachineSettings').mockRejectedValueOnce(new ApiError('lost response')).mockResolvedValueOnce(success())
    render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' })); await screen.findByText(/未收到明确结果/)
    expect(input().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重试提交' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledTimes(2); expect(save.mock.calls[1][1]).toBe(save.mock.calls[0][1])
  })
  it('keeps a conflicting input, explicitly reads the new version, and only reapplies after another user save', async () => {
    const { api, props, onRefresh, close } = setup()
    const save = vi.spyOn(api, 'updateMachineSettings').mockRejectedValueOnce(new ApiError('settings changed', 409, 'SETTINGS_CHANGED')).mockResolvedValueOnce({ ...success(), result: { capacity: 4, settingsVersion: 3 } })
    onRefresh.mockResolvedValueOnce([{ ...machine, capacity: 5, settingsVersion: 2 }]).mockResolvedValueOnce([{ ...machine, capacity: 4, settingsVersion: 3 }])
    render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' })); await screen.findByText('settings changed')
    expect(input().value).toBe('4'); expect(button('保存').disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '载入最新设置' })); await screen.findByText(/当前上限为 5/)
    expect(save).toHaveBeenCalledOnce(); expect(input().value).toBe('4')
    fireEvent.click(screen.getByRole('button', { name: '保存' })); await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(save.mock.calls[1][1]).toMatchObject({ capacity: 4, expectedVersion: 2, expectedInstanceId: 'instance' })
  })
  it('ignores an old-actor completion, calls close, and never reinterprets the old draft as the next owner', async () => {
    const { api, actor, props, onRefresh, close } = setup(), old = deferred<MachineSettingsOperation>()
    vi.spyOn(api, 'updateMachineSettings').mockReturnValue(old.promise)
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    actor.id = 'new-owner'; actor.key = 'new-owner:2'; view.rerender(<MachineSettingsDialog {...props} />)
    await act(async () => old.resolve(success()))
    expect(screen.queryByRole('dialog')).toBeNull(); expect(onRefresh).not.toHaveBeenCalled(); expect(close).toHaveBeenCalled()
  })
  it('retains the value after a Node restart and rejects the previous instance acknowledgement', async () => {
    const { api, props, close, onRefresh } = setup(), old = deferred<MachineSettingsOperation>()
    vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(pending())
    vi.spyOn(api, 'machineSettingsOperation').mockReturnValue(old.promise)
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' })); expect(await screen.findAllByText(/等待设备确认/)).not.toHaveLength(0)
    view.rerender(<MachineSettingsDialog {...props} machine={{ ...machine, instanceId: 'replacement' }} />)
    await act(async () => old.resolve(success()))
    expect(onRefresh).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(input().value).toBe('4')
    expect(button('载入最新设置').disabled).toBe(false)
    expect(button('保存').disabled).toBe(true)
  })
  it('does not call a matching ACK confirmed when the refreshed machine now reports another capacity', async () => {
    const { api, props, onRefresh, close } = setup()
    vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(success())
    onRefresh.mockResolvedValue([{ ...machine, capacity: 7, settingsVersion: 3 }])
    render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText(/机器设置已被更新/)
    expect(close).not.toHaveBeenCalled(); expect(input().value).toBe('4')
  })
  it('does not mistake its own acknowledged heartbeat for an external conflict while confirmation is pending', async () => {
    const { api, props, onRefresh, close } = setup(), refreshed = deferred<Machine[]>()
    vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(success())
    onRefresh.mockReturnValue(refreshed.promise)
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(button('保存')); await screen.findByText(/设备已确认，正在刷新/)
    view.rerender(<MachineSettingsDialog {...props} machine={{ ...machine, capacity: 4, settingsVersion: 2 }} />)
    expect(screen.queryByText(/机器状态已变化/)).toBeNull()
    await act(async () => refreshed.resolve([{ ...machine, capacity: 4, settingsVersion: 2 }]))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
  })
  it('treats an elapsed pending deadline as unconfirmed rather than a rollback or cancellation', async () => {
    const { api, props, close } = setup(), op = { ...pending(), createdAt: new Date(Date.now() - 120_000).toISOString(), expiresAt: new Date(Date.now() - 60_000).toISOString() }
    vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(op); vi.spyOn(api, 'machineSettingsOperation').mockResolvedValue(op)
    const cancel = vi.spyOn(api, 'cancelInspection')
    render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' })); await screen.findByText(/已超时请刷新/)
    expect(close).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '关闭' })); await screen.findByText('关闭只会停止本页等待，不会取消已提交的请求。')
    expect(button('停止等待并关闭')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' })); expect(input().value).toBe('4')
  })
  it('resumes an aborted uncertain submission with its existing value after the view is shown again', async () => {
    const { api, props } = setup(), old = deferred<MachineSettingsOperation>()
    const save = vi.spyOn(api, 'updateMachineSettings').mockReturnValue(old.promise)
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(screen.getByRole('button', { name: '保存' }))
    view.rerender(<MachineSettingsDialog {...props} active={false} />)
    await act(async () => old.resolve(success()))
    view.rerender(<MachineSettingsDialog {...props} />)
    expect(await screen.findByRole('button', { name: '重试提交' })).toBeTruthy()
    expect(input().value).toBe('4'); expect(save).toHaveBeenCalledOnce()
  })
  it('can resume reading its known request while the Node is offline without resubmitting the setting', async () => {
    const { api, props, close } = setup(), op = pending()
    const save = vi.spyOn(api, 'updateMachineSettings').mockResolvedValue(op)
    const poll = vi.spyOn(api, 'machineSettingsOperation').mockRejectedValueOnce(new ApiError('network unavailable')).mockResolvedValue(success(op))
    const view = render(<MachineSettingsDialog {...props} />)
    enter(); fireEvent.click(button('保存')); await screen.findByText(/查询状态失败/)
    view.rerender(<MachineSettingsDialog {...props} machine={{ ...machine, online: false }} />)
    expect(button('继续查看请求').disabled).toBe(false)
    fireEvent.click(button('继续查看请求')); await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledOnce(); expect(poll).toHaveBeenCalledTimes(2)
  })
  it('integrates device dirty state and keeps the bound machine draft through a module hide', async () => {
    const { api } = setup(), dirty = vi.fn(), refresh = vi.fn(async () => [machine])
    const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
    vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [], limits })
    vi.spyOn(api, 'credentials').mockResolvedValue({ entries: [], limits })
    function View({ active }: { active: boolean }) { return <DeviceWorkspace api={api} active={active} machines={[machine]} resource={{ kind: 'machine', machineId: 'm' }} onNodeSelect={vi.fn()} onRefreshMachines={refresh} onDirtyChange={dirty}>{(_nav, _active, context) => <button onClick={() => context.editCapacity?.(machine)}>编辑并发</button>}</DeviceWorkspace> }
    const view = render(<View active />)
    fireEvent.click(screen.getByRole('button', { name: '编辑并发' })); enter('5')
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true))
    view.rerender(<View active={false} />); expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(<View active />); expect(input().value).toBe('5')
  })
})
