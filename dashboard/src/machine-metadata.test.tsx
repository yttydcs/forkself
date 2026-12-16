import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, parseMachine, PlatformApi } from './api'
import { MachineMetadataDialog } from './machine-metadata'
import type { Machine } from './types'
import { retainMachineMetadata } from './use-platform'

const machine: Machine = { id: 'm', ownerId: 'owner', name: '电脑', description: '原描述', metadataVersion: 2, version: 'binary-9', os: 'linux', arch: 'amd64', instanceId: 'i', capacity: 3, roots: ['/project'], harnesses: [], lastSeen: '2026-11-29T00:00:00Z', online: false, revoked: true }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
function setup() {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  const props = { api, machine, active: true, onSaved: vi.fn(), close: vi.fn(), onDirtyChange: vi.fn() }
  return { ...props, props }
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('machine description ownership and revision', () => {
  it('retains edits through heartbeats and a CAS conflict, explicitly confirms replacement, and saves offline with the metadata version', async () => {
    const { props, api, close } = setup()
    const save = vi.spyOn(api, 'updateMachineMetadata').mockRejectedValueOnce(new ApiError('描述已被更新。', 409, 'RESOURCE_CHANGED')).mockResolvedValue({ ...machine, description: '新编辑', metadataVersion: 4 })
    const reload = vi.spyOn(api, 'machines').mockResolvedValue([{ ...machine, description: '另一窗口修改', metadataVersion: 3 }])
    const view = render(<MachineMetadataDialog {...props} />)
    fireEvent.change(screen.getByLabelText('电脑的描述'), { target: { value: '本页未保存稿' } })
    view.rerender(<MachineMetadataDialog {...props} machine={{ ...machine, lastSeen: 'later', description: '另一窗口修改', metadataVersion: 3 }} />)
    expect((screen.getByLabelText('电脑的描述') as HTMLTextAreaElement).value).toBe('本页未保存稿')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('描述已被更新。')
    expect(save).toHaveBeenLastCalledWith('m', { description: '本页未保存稿', expectedVersion: 2 }, expect.any(AbortSignal))
    expect(close).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '载入最新描述' }))
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(reload).not.toHaveBeenCalled()
    expect((screen.getByLabelText('电脑的描述') as HTMLTextAreaElement).value).toBe('本页未保存稿')
    fireEvent.click(screen.getByRole('button', { name: '载入最新描述' }))
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }))
    await screen.findByDisplayValue('另一窗口修改')
    fireEvent.change(screen.getByLabelText('电脑的描述'), { target: { value: '新编辑' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(save).toHaveBeenLastCalledWith('m', { description: '新编辑', expectedVersion: 3 }, expect.any(AbortSignal))
    expect(screen.getByText('机器描述已更新。')).toBeTruthy()
  })

  it('does not reinterpret an A draft as a B machine or accept its late save after the binding changes', async () => {
    const { props, api, onSaved, close } = setup()
    let resolve!: (machine: Machine) => void
    const save = vi.spyOn(api, 'updateMachineMetadata').mockReturnValue(new Promise(done => { resolve = done }))
    const view = render(<MachineMetadataDialog {...props} />)
    fireEvent.change(screen.getByLabelText('电脑的描述'), { target: { value: 'A的稿' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    view.rerender(<MachineMetadataDialog {...props} machine={{ ...machine, id: 'b', name: 'B电脑' }} />)
    await act(async () => resolve({ ...machine, description: 'A的稿', metadataVersion: 3 }))
    expect(onSaved).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '机器描述' })).toBeNull()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0]).toBe('m')
  })

  it('never renders another owner description editor or legacy credential editor and closes cleanly', () => {
    const { props, api } = setup()
    const first = render(<MachineMetadataDialog {...props} machine={{ ...machine, ownerId: 'another-user' }} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(props.close).toHaveBeenCalledTimes(1)
    first.unmount()

    const legacyClose = vi.fn()
    vi.spyOn(api, 'hasLegacyCredential', 'get').mockReturnValue(true)
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue(undefined)
    render(<MachineMetadataDialog {...props} machine={{ ...machine, ownerId: undefined }} close={legacyClose} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(legacyClose).toHaveBeenCalledTimes(1)
  })

  it('keeps only newer private metadata while taking fresh liveness from heartbeat responses', () => {
    const stale = { ...machine, description: '旧描述', metadataVersion: 1, online: true, revoked: false, lastSeen: 'fresh-heartbeat' }
    expect(retainMachineMetadata([machine], [stale])[0]).toMatchObject({ description: '原描述', metadataVersion: 2, online: true, revoked: false, lastSeen: 'fresh-heartbeat' })
    expect(retainMachineMetadata([machine], [{ ...stale, ownerId: 'new-owner', description: undefined, metadataVersion: undefined }])[0].description).toBeUndefined()
  })
})

describe('machine metadata API', () => {
  it('keeps a stable retry key and sends actor CSRF and CAS independently of the binary version', async () => {
    let count = 0
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/me')) return json({ user: { id: 'owner', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'synthetic' })
      if (++count === 1) throw new TypeError('lost response')
      return json({ machine: { ...machine, metadataVersion: 3, description: '' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test')
    await api.me()
    const input = { description: '', expectedVersion: 2 }
    await expect(api.updateMachineMetadata('m', input)).rejects.toThrow('无法连接')
    await api.updateMachineMetadata('m', input)
    const writes = (fetcher.mock.calls as unknown as [string, RequestInit][]).filter(([url]) => url.endsWith('/machines/m/metadata'))
    expect(writes).toHaveLength(2)
    expect(JSON.parse(String(writes[0][1].body))).toEqual(input)
    expect(writes[0][1].headers).toMatchObject({ 'X-CSRF-Token': 'synthetic', 'X-AIBuilder-Request': '1' })
    expect((writes[0][1].headers as Record<string, string>)['Idempotency-Key']).toBe((writes[1][1].headers as Record<string, string>)['Idempotency-Key'])
  })

  it('accepts legacy empty metadata/noop version zero and rejects malformed metadata', async () => {
    const legacy = { ...machine }
    delete legacy.description
    delete legacy.metadataVersion
    vi.stubGlobal('fetch', vi.fn(async () => json({ machine: legacy })))
    const api = new PlatformApi('https://controller.example.test', 'synthetic-legacy')
    expect((await api.updateMachineMetadata('m', { description: '', expectedVersion: 0 })).metadataVersion).toBeUndefined()
    expect(parseMachine(legacy).description).toBeUndefined()
    for (const data of [{ description: null }, { description: 'x'.repeat(1025) }, { metadataVersion: -1 }, { metadataVersion: 1.5 }]) expect(() => parseMachine({ ...legacy, ...data })).toThrow(ApiError)
    await expect(api.updateMachineMetadata('m', { expectedVersion: -1 })).rejects.toThrow('资料版本无效')
  })
})
