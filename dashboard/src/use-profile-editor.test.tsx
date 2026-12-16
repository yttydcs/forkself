import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { AccountBoundary } from './api'
import type { DeviceInput, DeviceProfile } from './device-resource-contract'
import { useProfileEditor } from './use-profile-editor'
import type { ProfileAdapter } from './use-profile-editor'

const entry: DeviceProfile = { id: 'ssh', name: 'Saved', type: 'ssh', endpoint: 'ssh://example.test', version: 1, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
function fixture() {
  const api = new PlatformApi()
  let boundary: AccountBoundary = { status: 'ready', message: '' }
  const listeners = new Set<() => void>()
  let identity = 'account-a:1'
  const identityListeners = new Set<() => void>()
  vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => identity)
  vi.spyOn(api, 'subscribeIdentity').mockImplementation(listener => { identityListeners.add(listener); return () => { identityListeners.delete(listener) } })
  vi.spyOn(api, 'accountBoundary', 'get').mockImplementation(() => boundary)
  vi.spyOn(api, 'accountVerified', 'get').mockImplementation(() => boundary.status === 'ready')
  vi.spyOn(api, 'subscribeAccountBoundary').mockImplementation(listener => { listeners.add(listener); return () => { listeners.delete(listener) } })
  const detail = vi.fn(async () => ({ ...entry, notes: '' }))
  const adapter: ProfileAdapter<DeviceProfile, DeviceInput> = {
    empty: { name: '', type: 'ssh', endpoint: '', notes: '' },
    list: vi.fn(async () => ({ entries: [entry] })), detail,
    draft: value => ({ name: value.name, type: value.type, endpoint: value.endpoint, notes: value.notes }),
    save: vi.fn(async () => entry), remove: vi.fn(async () => {}),
  }
  function Editor() { const editor = useProfileEditor(api, adapter, true); return <><button onClick={() => editor.select(entry.id)}>Load</button><input aria-label="Draft" value={editor.draft.name} onChange={event => editor.update({ name: event.target.value })} /><output>{editor.loading ? 'loading' : 'ready'}</output><output>{editor.version ?? 'no version'}</output></> }
  return { Editor, detail, setBoundary: (status: AccountBoundary['status']) => { boundary = { status, message: '' }; for (const listener of listeners) listener() }, setIdentity: (next: string) => { identity = next; for (const listener of identityListeners) listener() } }
}
describe('profile load ownership across account verification', () => {
  it('settles a suspended initial detail and retries it on same-account restore without accepting the old response', async () => {
    const test = fixture(), first = deferred<DeviceProfile & { notes: string }>(), second = deferred<DeviceProfile & { notes: string }>()
    test.detail.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<test.Editor />)
    fireEvent.click(screen.getByRole('button', { name: 'Load' }))
    await waitFor(() => expect(test.detail).toHaveBeenCalledTimes(1))
    act(() => test.setBoundary('checking'))
    await screen.findByText('ready')
    act(() => test.setBoundary('ready'))
    await waitFor(() => expect(test.detail).toHaveBeenCalledTimes(2))
    await act(async () => { second.resolve({ ...entry, name: 'Fresh', notes: '' }); first.resolve({ ...entry, name: 'Stale', notes: '' }) })
    expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('Fresh')
    expect(screen.getByText('ready')).toBeTruthy()
    expect(screen.getByText('1')).toBeTruthy()
  })
  it('retains a loaded dirty draft when the same account is reverified', async () => {
    const test = fixture()
    render(<test.Editor />)
    fireEvent.click(screen.getByRole('button', { name: 'Load' }))
    await screen.findByDisplayValue('Saved')
    fireEvent.change(screen.getByLabelText('Draft'), { target: { value: 'Unsaved local' } })
    act(() => test.setBoundary('checking'))
    act(() => test.setBoundary('ready'))
    await screen.findByText('ready')
    expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('Unsaved local')
    expect(test.detail).toHaveBeenCalledTimes(1)
  })
  it('discards late old-account metadata without querying the old selected ID under the next actor', async () => {
    const test = fixture(), response = deferred<DeviceProfile & { notes: string }>()
    test.detail.mockReturnValue(response.promise)
    render(<test.Editor />)
    fireEvent.click(screen.getByRole('button', { name: 'Load' }))
    await waitFor(() => expect(test.detail).toHaveBeenCalledOnce())
    act(() => test.setIdentity('account-b:2'))
    await act(async () => response.resolve({ ...entry, name: 'Private account A metadata', notes: '' }))
    expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('')
    expect(screen.getByText('no version')).toBeTruthy()
    expect(test.detail).toHaveBeenCalledOnce()
  })
})
