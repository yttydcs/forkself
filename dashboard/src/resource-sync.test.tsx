import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { Configuration } from './resource-contract'
import type { SyncAction, SyncOperation, SyncResult } from './resource-sync-contract'
import { ResourceSync } from './resource-sync'
import type { Machine } from './types'
const time = '2026-11-28T00:00:00Z'
const resource: Configuration = { id: 'cloud-skill', name: 'Review skill', filename: 'SKILL.md', kind: 'skill', size: 20, version: 3, createdAt: time, updatedAt: time }
const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }
const machine: Machine = { id: 'mine', ownerId: 'owner', name: 'My device', online: true, revoked: false, resourceSync: true, os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance', capacity: 4, roots: ['/project'], harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }], lastSeen: time }
function op(action: SyncAction, result?: Partial<SyncResult>): SyncOperation { return { id: `op-${action}`, action, machineId: machine.id, harnessId: 'codex', status: 'succeeded', createdAt: time, expiresAt: '2026-11-28T00:10:00Z', result: { action, supported: true, ...result } } }
const target = { id: 'node-target', label: 'Node supported skills', scopes: ['user'] as ('user' | 'workspace')[], kinds: ['skill'] as const, maxBytes: 65536 }
function setup(extra: Partial<Parameters<typeof ResourceSync>[0]> = {}) {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  const targets = vi.spyOn(api, 'resourceSyncTargets').mockResolvedValue(op('targets', { targets: [{ ...target, kinds: ['skill'] }] }))
  const preview = vi.spyOn(api, 'resourceSyncPreview').mockResolvedValue(op('preview', { targetId: target.id, scope: 'user', currentHash: 'absent', contentHash: 'a'.repeat(64), pathLabel: '~/.agents/skills/review/SKILL.md', summary: '创建新 Skill', diff: '新增已确认的 Skill 内容', canApply: true }))
  const apply = vi.spyOn(api, 'resourceSyncApply').mockResolvedValue(op('apply', { backupId: 'opaque-backup', appliedHash: 'a'.repeat(64), pathLabel: '~/.agents/skills/review/SKILL.md' }))
  const rollback = vi.spyOn(api, 'resourceSyncRollback').mockResolvedValue(op('rollback', { rolledBack: true, appliedHash: 'b'.repeat(64) }))
  const props = { api, configuration: resource, machines: [machine, { ...machine, id: 'shared', ownerId: 'other', name: 'Shared device' }, { ...machine, id: 'old', resourceSync: undefined, name: 'Old Node' }], open: true, close: vi.fn(), onPendingChange: vi.fn(), ...extra }
  const view = render(<ResourceSync {...props} />)
  return { ...view, props, targets, preview, apply, rollback }
}
async function select(label: string, option: string) { fireEvent.click(screen.getByRole('button', { name: new RegExp('^' + label) })); fireEvent.click(await screen.findByRole('option', { name: option })) }
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => vi.restoreAllMocks())
describe('explicit device configuration sync', () => {
  it('requires server target preview before apply and passes the exact preview/apply IDs to rollback', async () => {
    const { preview, apply, rollback } = setup()
    fireEvent.click(screen.getByRole('button', { name: /^同步设备/ }))
    expect(screen.queryByRole('option', { name: 'Shared device' })).toBeNull()
    expect(screen.getByRole('option', { name: /^Old Node/ }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: 'My device' }))
    await select('同步 Harness', 'Codex CLI')
    expect(screen.getByRole('button', { name: '确认同步' }).hasAttribute('disabled')).toBe(true)
    await screen.findByRole('button', { name: /^同步位置/ })
    await select('同步位置', target.label)
    fireEvent.click(screen.getByRole('button', { name: '预览变更' }))
    await screen.findByText('创建新 Skill')
    expect(preview).toHaveBeenCalledWith({ resourceId: resource.id, expectedVersion: 3, machineId: 'mine', harnessId: 'codex', targetId: target.id, scope: 'user' }, expect.any(AbortSignal))
    expect(apply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认同步' }))
    await screen.findByText('已同步到设备。')
    expect(apply).toHaveBeenCalledWith('op-preview', expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('button', { name: '恢复备份' }))
    const restoreDialog = screen.getByRole('dialog', { name: '恢复同步前的备份？' })
    expect(rollback).not.toHaveBeenCalled()
    fireEvent.click(within(restoreDialog).getByRole('button', { name: '确认恢复' }))
    await screen.findByText('已恢复同步前的版本。')
    expect(rollback).toHaveBeenCalledWith('op-apply', expect.any(AbortSignal))
  })
  it('cancels a closed dialog poll and resumes the known operation without re-enqueueing a mutation', async () => {
    const view = setup()
    view.targets.mockResolvedValue({ ...op('targets'), status: 'pending', result: undefined })
    let resolve!: (value: SyncOperation) => void
    const signals: AbortSignal[] = []
    const poll = vi.spyOn(view.props.api, 'resourceSyncOperation').mockImplementation((_id, signal) => { signals.push(signal!); return new Promise(done => { resolve = done }) })
    await select('同步设备', 'My device'); await select('同步 Harness', 'Codex CLI')
    await waitFor(() => expect(poll).toHaveBeenCalledTimes(1))
    view.rerender(<ResourceSync {...view.props} open={false} />)
    expect(signals[0].aborted).toBe(true)
    view.rerender(<ResourceSync {...view.props} open />)
    await waitFor(() => expect(poll).toHaveBeenCalledTimes(2))
    await act(async () => { resolve(op('targets', { targets: [{ ...target, kinds: ['skill'] }] })) })
    expect(view.targets).toHaveBeenCalledTimes(1)
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: /^同步位置/ })).toBeTruthy()
  })
  it('restores an older apply receipt through GET after a cloud version change without replaying apply', async () => {
    const view = setup()
    const old = { ...op('apply', { backupId: 'older-backup', appliedHash: 'a'.repeat(64) }), resourceId: resource.id, resourceVersion: 1 }
    const read = vi.spyOn(view.props.api, 'resourceSyncOperation').mockResolvedValue(old)
    const receipt = { operationId: old.id, resourceVersion: 1 }
    const changed = vi.fn()
    view.rerender(<ResourceSync {...view.props} configuration={{ ...resource, version: 4 }} receipt={receipt} onReceiptChange={changed} />)
    await screen.findByText('上次同步 · 云端版本 1')
    expect(read).toHaveBeenCalledWith(old.id, expect.any(AbortSignal))
    expect(view.apply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '恢复备份' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '恢复同步前的备份？' })).getByRole('button', { name: '确认恢复' }))
    await screen.findByText('已恢复同步前的版本。')
    expect(view.rollback).toHaveBeenCalledWith(old.id, expect.any(AbortSignal))
    expect(changed).toHaveBeenCalledWith(null)
  })
  it('keeps toast visible after closing dialog and does not replay a prior success toast when reopening after dismissal', async () => {
    const onSynced = vi.fn()
    const view = setup({ onSynced })
    await select('同步设备', 'My device'); await select('同步 Harness', 'Codex CLI')
    await screen.findByRole('button', { name: /^同步位置/ })
    await select('同步位置', target.label)
    fireEvent.click(screen.getByRole('button', { name: '预览变更' }))
    await screen.findByText('创建新 Skill')
    fireEvent.click(screen.getByRole('button', { name: '确认同步' }))
    await screen.findByText('已同步到设备。')
    expect(onSynced).toHaveBeenCalledTimes(1)
    view.rerender(<ResourceSync {...view.props} open={false} />)
    await screen.findByText('已同步到设备。')
    fireEvent.click(screen.getByRole('button', { name: '关闭通知' }))
    expect(screen.queryByText('已同步到设备。')).toBeNull()
    view.rerender(<ResourceSync {...view.props} open />)
    expect(screen.queryByText('已同步到设备。')).toBeNull()
    expect(view.apply).toHaveBeenCalledTimes(1)
  })
  it('renders unsupported preview warnings once and retries targets after an initial failure on reopen', async () => {
    const view = setup({ open: false, initialSelection: { machineId: machine.id, harnessId: 'codex', targetId: target.id } })
    view.targets.mockRejectedValueOnce(new Error('目标获取失败')).mockResolvedValueOnce(op('targets', { targets: [{ ...target, kinds: ['skill'] }] }))
    view.preview.mockResolvedValueOnce(op('preview', { supported: false, warnings: ['不支持的路径覆盖'] }))
    view.rerender(<ResourceSync {...view.props} open />)
    await screen.findByText('目标获取失败')
    view.rerender(<ResourceSync {...view.props} open={false} />)
    view.rerender(<ResourceSync {...view.props} open />)
    await waitFor(() => expect(view.targets).toHaveBeenCalledTimes(2))
    await screen.findByRole('button', { name: /^同步位置/ })
    fireEvent.click(screen.getByRole('button', { name: '预览变更' }))
    await screen.findByText('不支持的路径覆盖')
    expect(screen.getAllByText('不支持的路径覆盖')).toHaveLength(1)
  })
})
