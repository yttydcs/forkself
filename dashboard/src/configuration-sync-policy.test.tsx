import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { ConfigurationSyncState } from './configuration-sync-contract'
import { ConfigurationSyncPolicyPanel } from './configuration-sync-policy'
import type { Configuration } from './resource-contract'
import type { Machine } from './types'

const time = '2026-11-29T00:00:00Z'
const configuration: Configuration = { id: 'config', name: 'Memory', kind: 'json', category: 'mcp', filename: 'mcp.json', size: 50, version: 3, createdAt: time, updatedAt: time }
const machine: Machine = { id: 'mine', ownerId: 'owner', name: 'My device', online: true, revoked: false, resourceSync: true, os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance', capacity: 4, roots: ['/work'], harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false } }], lastSeen: time }
const baseline: ConfigurationSyncState = { policy: { resourceId: 'config', version: 2, autoSync: false, scope: 'all', machineIds: [], harnesses: [] }, deployments: [] }
function setup(initial = baseline, onOpenManualSync?: () => void) {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  let current = initial
  const read = vi.spyOn(api, 'configurationSyncPolicy').mockImplementation(async () => current)
  const save = vi.spyOn(api, 'saveConfigurationSyncPolicy').mockImplementation(async (_id, input) => { current = { ...current, policy: { ...input, resourceId: 'config', version: current.policy.version + 1 } }; return current })
  const props = { api, configuration, machines: [machine, { ...machine, id: 'offline', name: 'Offline device', online: false }, { ...machine, id: 'foreign', name: 'Shared device', ownerId: 'other' }], active: true, onDirtyChange: vi.fn(), ...(onOpenManualSync ? { onOpenManualSync } : {}) }
  const view = render(<ConfigurationSyncPolicyPanel {...props} />)
  return { ...view, props, read, save, setCurrent(value: ConfigurationSyncState) { current = value } }
}
async function selectScope(name: string) { fireEvent.click(screen.getByRole('button', { name: /^自动同步范围/ })); const option = (await screen.findAllByRole('option')).find(value => within(value).queryByText(name, { exact: true })); expect(option).toBeTruthy(); fireEvent.click(option!) }
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
describe('independent MCP and Skill automatic sync controls', () => {
  it('waits for an explicit policy save and describes Harness reload concisely', async () => {
    const { save, props } = setup()
    fireEvent.click(await screen.findByRole('switch', { name: /自动同步此配置/ }))
    expect(save).not.toHaveBeenCalled()
    await waitFor(() => expect(props.onDirtyChange).toHaveBeenCalledWith(true))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await screen.findByText('已保存，将自动同步到所选 Harness。')
    expect(save).toHaveBeenCalledWith('config', { expectedVersion: 2, autoSync: true, scope: 'all', machineIds: [], harnesses: [] }, expect.any(AbortSignal))
    expect(screen.getByText(/需对应 Harness 重新加载生效/)).toBeTruthy()
    expect(screen.queryByRole('option', { name: /项目/ })).toBeNull()
  })
  it('selects only owner machines, including offline targets, without silently enabling sync', async () => {
    const { save } = setup()
    await screen.findByRole('switch')
    await selectScope('指定设备')
    const targets = within(screen.getByRole('group', { name: '自动同步设备' }))
    expect(targets.queryByText('Shared device')).toBeNull()
    fireEvent.click(targets.getByRole('checkbox', { name: 'Offline device（离线）' }))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('config', { expectedVersion: 2, autoSync: false, scope: 'machines', machineIds: ['offline'], harnesses: [] }, expect.any(AbortSignal)))
    await screen.findByText('已关闭自动同步，仍可手动同步。')
  })
  it('allows saving with empty targets when autoSync is off, while enforcing targets when autoSync is on', async () => {
    const { save, container } = setup({ ...baseline, policy: { ...baseline.policy, autoSync: true } })
    fireEvent.click(await screen.findByRole('switch', { name: /自动同步此配置/ }))
    await selectScope('指定设备')
    expect(container.querySelector('.sync-policy-scope.is-inactive')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('config', { expectedVersion: 2, autoSync: false, scope: 'machines', machineIds: [], harnesses: [] }, expect.any(AbortSignal)))
    await screen.findByText('已关闭自动同步，仍可手动同步。')
    fireEvent.click(screen.getByRole('switch', { name: /自动同步此配置/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await screen.findByText('开启自动同步时，请至少选择一个同步目标。')
    expect(save).toHaveBeenCalledTimes(1)
  })
  it('binds a Harness to its machine and labels delivered content as waiting for reload', async () => {
    const view = setup({ ...baseline, deployments: [{ machineId: 'mine', harnessId: 'codex', targetId: 'codex-user-mcp', status: 'synced', syncedVersion: 2, resourceVersion: 3, updatedAt: time, pathLabel: '~/.codex/config.toml', warnings: ['共享 MCP 配置'] }] })
    await screen.findByRole('switch')
    await selectScope('指定设备下的 Harness')
    fireEvent.click(screen.getByRole('checkbox', { name: 'My device · Codex CLI' }))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await waitFor(() => expect(view.save).toHaveBeenCalledWith('config', { expectedVersion: 2, autoSync: false, scope: 'harnesses', machineIds: [], harnesses: [{ machineId: 'mine', harnessId: 'codex' }] }, expect.any(AbortSignal)))
    expect(screen.getByText('已写入 · 待 Harness 重新加载')).toBeTruthy()
    expect(screen.getByText('已同步版本 2 · 待更新至版本 3')).toBeTruthy()
    expect(screen.getByText('共享 MCP 配置')).toBeTruthy()
  })
  it('preserves dirty policy and its CAS version when a refreshed cloud policy changes and confirms discard on reload', async () => {
    const view = setup()
    fireEvent.click(await screen.findByRole('switch'))
    view.setCurrent({ ...baseline, policy: { ...baseline.policy, version: 7, scope: 'machines', machineIds: ['mine'] } })
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} configuration={{ ...configuration, version: 4 }} />)
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('button', { name: '保存同步设置' }).hasAttribute('disabled')).toBe(false))
    view.save.mockRejectedValue(new ApiError('同步设置已被其他窗口修改。', 409, 'RESOURCE_CHANGED'))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await screen.findByText('同步设置已被其他窗口修改。')
    expect(view.save).toHaveBeenCalledWith('config', expect.objectContaining({ expectedVersion: 2, autoSync: true, scope: 'all' }), expect.any(AbortSignal))
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '放弃同步修改并重新读取' }))
    const dialog = screen.getByRole('dialog', { name: '放弃未保存的同步设置？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃并重新读取' }))
    await waitFor(() => expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(false))
    expect(screen.getByRole('checkbox', { name: 'My device' })).toBeTruthy()
  })
  it('cancels a hidden read and resumes without a policy mutation or stale result', async () => {
    const view = setup()
    await screen.findByRole('switch')
    let resolve!: (value: ConfigurationSyncState) => void
    let signal: AbortSignal | undefined
    view.read.mockImplementation((_id, input) => { signal = input; return new Promise(done => { resolve = done }) })
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }))
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(2))
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} active={false} />)
    expect(signal?.aborted).toBe(true)
    await act(async () => resolve({ ...baseline, policy: { ...baseline.policy, autoSync: true } }))
    expect((screen.getByRole('switch') as HTMLInputElement).checked).toBe(false)
    view.read.mockResolvedValue(baseline)
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} active />)
    await waitFor(() => expect(view.read).toHaveBeenCalledTimes(3))
    expect(view.save).not.toHaveBeenCalled()
  })
  it('exposes manual preview sync action on conflict deployments and retains retry capability', async () => {
    const onOpenManualSync = vi.fn()
    const view = setup({ ...baseline, policy: { ...baseline.policy, autoSync: true, error: '请检查同步范围。' }, deployments: [{ machineId: 'mine', harnessId: 'codex', targetId: 'codex-user-mcp', status: 'conflict', error: '已恢复备份，自动同步暂停。', updatedAt: time }] }, onOpenManualSync)
    expect(await screen.findByText('请检查同步范围。')).toBeTruthy()
    expect(screen.getByText('已恢复备份，自动同步暂停。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '手动预览同步' }))
    expect(onOpenManualSync).toHaveBeenCalledWith({ machineId: 'mine', harnessId: 'codex', targetId: 'codex-user-mcp' })
    fireEvent.click(screen.getByRole('button', { name: '保存并重试同步' }))
    await waitFor(() => expect(view.save).toHaveBeenCalledWith('config', expect.objectContaining({ expectedVersion: 2, autoSync: true }), expect.any(AbortSignal)))
  })
  it('requires the configuration content to be saved before changing its sync policy', async () => {
    const view = setup()
    await screen.findByRole('switch')
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} contentDirty />)
    expect(screen.getByText('请先保存或重新载入配置内容，再修改同步设置。')).toBeTruthy()
    expect(screen.getByRole('switch').closest('fieldset')?.disabled).toBe(true)
    expect(view.save).not.toHaveBeenCalled()
  })
  it('only surfaces version mismatch on deployments instead of repeating version labels on up-to-date targets', async () => {
    const deployment = { machineId: 'mine', harnessId: 'codex', status: 'synced' as const, syncedVersion: 6, resourceVersion: 6, updatedAt: time }
    const view = setup({ ...baseline, deployments: [deployment] })
    await screen.findByText('已写入 · 待 Harness 重新加载')
    expect(screen.queryByText(/已同步版本|目标版本/)).toBeNull()
    view.setCurrent({ ...baseline, deployments: [{ ...deployment, resourceVersion: 7 }] })
    fireEvent.click(screen.getByRole('button', { name: '刷新同步状态' }))
    expect(await screen.findByText('已同步版本 6 · 待更新至版本 7')).toBeTruthy()
    expect(view.save).not.toHaveBeenCalled()
  })
  it('does not replay a policy success toast after dismissing and returning to the module', async () => {
    const view = setup()
    fireEvent.click(await screen.findByRole('switch', { name: /自动同步此配置/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存同步设置' }))
    await screen.findByText('已保存，将自动同步到所选 Harness。')
    fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    expect(screen.queryByText('已保存，将自动同步到所选 Harness。')).toBeNull()
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} active={false} />)
    view.rerender(<ConfigurationSyncPolicyPanel {...view.props} active />)
    expect(screen.queryByText('已保存，将自动同步到所选 Harness。')).toBeNull()
    expect(view.save).toHaveBeenCalledTimes(1)
  })

  it('suppresses the redundant generic English unsupported error while preserving specific errors', async () => {
    setup({
      ...baseline,
      deployments: [
        { machineId: 'mine', harnessId: 'codex', status: 'unsupported', error: 'This Agent has no compatible native target for this configuration.', updatedAt: time },
        { machineId: 'offline', harnessId: 'codex', status: 'unsupported', error: '该目标暂不支持 bearer 环境变量。', updatedAt: time },
      ],
    })
    expect((await screen.findAllByText('此 Harness 不支持')).length).toBe(2)
    expect(screen.queryByText('This Agent has no compatible native target for this configuration.')).toBeNull()
    expect(screen.getByText('该目标暂不支持 bearer 环境变量。')).toBeTruthy()
  })
})
