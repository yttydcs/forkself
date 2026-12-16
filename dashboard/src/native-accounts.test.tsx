import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { NativeAccountsPanel } from './native-accounts'
import type { Harness, InspectResult, Machine, Operation } from './types'

const capabilities = { prompt: true, interrupt: true, resume: true, permissions: true, steer: false, inspect: true }
const harness: Harness = { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }
const machine: Machine = { id: 'node-a', ownerId: 'owner', name: '电脑 A', os: 'windows', arch: 'amd64', version: '1', instanceId: 'instance-a', capacity: 2, roots: ['C:\\work'], harnesses: [harness], lastSeen: '', online: true, revoked: false }
const result = (email = 'native@example.test'): InspectResult => ({ kind: 'account', capabilities: { account: true, models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false }, harnessKey: 'codex-app-server:codex', account: { status: 'authenticated', authType: 'chatgpt', email, plan: 'team', quotaStatus: 'available', quotas: [{ id: 'primary', usedPercent: 25, windowMinutes: 321, resetsAt: '2026-11-29T12:00:00Z' }], checkedAt: '2026-11-29T10:00:00Z' } })
function operation(id = 'own-op', machineId = machine.id): Operation { return { id, machineId, harnessId: harness.id, kind: 'account', status: 'pending', createdAt: '', expiresAt: '' } }
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
function setupApi() {
  const identities = new Set<() => void>(), boundaries = new Set<() => void>()
  let identity = 'owner:0', userId = 'owner', verified = true
  let boundary: PlatformApi['accountBoundary'] = { status: 'ready', message: '' }
  const mock = {
    get identityKey() { return identity }, get currentUser() { return { id: userId, email: `${userId}@example.test`, name: userId } },
    get accountVerified() { return verified }, get accountBoundary() { return boundary }, hasLegacyCredential: false,
    subscribeIdentity: (listener: () => void) => { identities.add(listener); return () => { identities.delete(listener) } },
    subscribeAccountBoundary: (listener: () => void) => { boundaries.add(listener); return () => { boundaries.delete(listener) } },
    inspectAndWait: vi.fn<PlatformApi['inspectAndWait']>().mockResolvedValue(result()),
    cancelInspection: vi.fn<PlatformApi['cancelInspection']>().mockResolvedValue(true),
  }
  return { api: mock as unknown as PlatformApi, mock,
    changeIdentity: (next: string) => { identity = `${next}:1`; userId = next; for (const listener of identities) listener() },
    changeBoundary: (ready: boolean) => { verified = ready; boundary = { status: ready ? 'ready' : 'checking', message: '' }; for (const listener of boundaries) listener() },
  }
}
function refresh(container = document.body, name = '电脑 A · Codex CLI') { fireEvent.click(within(container).getByRole('button', { name: `刷新原生账号 ${name}` })) }
function mount(api: PlatformApi, machines: Machine[] = [machine]) { return render(<NativeAccountsPanel api={api} machines={machines} active />) }

beforeEach(() => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('manual public native accounts', () => {
  it('never reads on mount, excludes shared machines and folds unsupported Harness rows', () => {
    const { api, mock } = setupApi()
    const other: Harness = { ...harness, id: 'gemini', name: 'Gemini', protocol: 'acp' }
    const view = mount(api, [{ ...machine, harnesses: [harness, other] }, { ...machine, id: 'shared', ownerId: 'another', name: '项目共享电脑' }])
    expect(mock.inspectAndWait).not.toHaveBeenCalled()
    expect(view.container.querySelectorAll('.native-account-row')).toHaveLength(1)
    expect(screen.getByRole('status').textContent).toBe('尚未读取')
    expect(screen.queryByText('项目共享电脑')).toBeNull()
    expect(view.container.querySelector<HTMLDetailsElement>('.native-account-other')?.open).toBe(false)
    expect(screen.queryByRole('button', { name: /Gemini/ })).toBeNull()
  })

  it('sends only account/cwd and shows precise remaining quota, real window lengths, source and timestamps', async () => {
    const { api, mock } = setupApi()
    const data = result()
    data.account!.quotas = [{ ...data.account!.quotas[0], usedPercent: 0 }, { ...data.account!.quotas[0], id: 'secondary', name: 'Long window', usedPercent: 100, windowMinutes: 10080 }, { ...data.account!.quotas[0], id: 'hourly', usedPercent: 50, windowMinutes: 300 }]
    mock.inspectAndWait.mockResolvedValue(data)
    const view = mount(api)
    refresh()
    await screen.findByText('native@example.test')
    expect(mock.inspectAndWait).toHaveBeenCalledExactlyOnceWith(machine.id, 'codex', { kind: 'account', cwd: 'C:\\work' }, expect.objectContaining({ signal: expect.any(AbortSignal), onCreated: expect.any(Function) }))
    expect(screen.getAllByRole('meter').map(node => node.getAttribute('aria-valuenow'))).toEqual(['100', '0', '50'])
    expect(view.container.textContent).toContain('321 分钟窗口')
    expect(view.container.textContent).toContain('7 天窗口')
    expect(view.container.textContent).toContain('5 小时窗口')
    expect(view.container.textContent).not.toContain('10080 分钟')
    expect(view.container.querySelector('.native-account-login')?.textContent).not.toContain('chatgpt')
    expect(view.container.querySelector('.native-account-source')?.textContent).toContain('Codex CLI')
    expect(view.container.querySelector('.native-account-source')?.textContent).not.toContain('codex-app-server:codex')
    expect(view.container.querySelector('time')?.dateTime).toBe('2026-11-29T12:00:00Z')
  })

  it('keeps matching emails separate per machine and shows independent partial failure', async () => {
    const { api, mock } = setupApi()
    const partial = result()
    partial.account = { ...partial.account!, quotaStatus: 'unavailable', quotas: [] }
    partial.warnings = ['Public quota endpoint is unavailable.']
    mock.inspectAndWait.mockResolvedValueOnce(result()).mockResolvedValueOnce(partial)
    const view = mount(api, [machine, { ...machine, id: 'node-b', name: '电脑 B' }])
    refresh(); refresh(document.body, '电脑 B · Codex CLI')
    await waitFor(() => expect(screen.getAllByText('native@example.test')).toHaveLength(2))
    expect(screen.getAllByRole('meter')).toHaveLength(1)
    expect(screen.getByText('额度暂不可用')).toBeTruthy()
    expect(view.container.querySelectorAll('.native-account-row')).toHaveLength(2)
  })

  it('retains last good data as explicitly stale after a refresh fails or the machine goes offline', async () => {
    const { api, mock } = setupApi()
    const view = mount(api)
    refresh(); await screen.findByText('native@example.test')
    mock.inspectAndWait.mockRejectedValueOnce(new Error('old Node rejected account kind'))
    refresh()
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('读取失败：old Node rejected account kind'))
    expect(screen.getByText('上次结果 · 待刷新')).toBeTruthy()
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toContain('上次结果')
    view.rerender(<NativeAccountsPanel api={api} machines={[{ ...machine, online: false }]} active />)
    expect(screen.getByRole('button', { name: /刷新原生账号/ })).toHaveProperty('disabled', true)
    expect(screen.getByText('离线')).toBeTruthy()
    expect(mock.inspectAndWait).toHaveBeenCalledTimes(2)
  })

  it('shows unsupported, signed-out and API-key states without invented quota bars', async () => {
    const { api, mock } = setupApi()
    mock.inspectAndWait.mockResolvedValueOnce({ kind: 'account', capabilities: { ...result().capabilities, account: false }, warnings: ['Upgrade Node to expose public account metadata.'] })
    const view = mount(api)
    refresh(); await screen.findByText('未检测到可用的原生账号信息。')
    expect(screen.queryByRole('meter')).toBeNull()
    const signedOut = result()
    signedOut.account = { status: 'signed_out', quotaStatus: 'not_applicable', quotas: [], checkedAt: '2026-11-29T10:00:00Z' }
    mock.inspectAndWait.mockResolvedValueOnce(signedOut)
    refresh(); await waitFor(() => expect(view.container.querySelector('.native-account-login')?.textContent).toBe('未登录'))
    const apiKey = result()
    apiKey.account = { ...apiKey.account!, authType: 'apiKey', quotaStatus: 'not_applicable', quotas: [] }
    mock.inspectAndWait.mockResolvedValueOnce(apiKey)
    refresh(); await screen.findByText('认证方式：API Key')
    expect(screen.queryByRole('meter')).toBeNull()
  })

  it('rejects null metadata instead of showing false success', async () => {
    const { api, mock } = setupApi()
    mock.inspectAndWait.mockResolvedValue({ ...result(), account: null } as unknown as InspectResult)
    mount(api); refresh()
    await screen.findByRole('alert')
    expect(screen.queryByRole('meter')).toBeNull()
    expect(screen.queryByText('已登录')).toBeNull()
  })

  it('does not reuse cached identity for a replacement API or a machine removed from account ownership', async () => {
    const first = setupApi(), second = setupApi()
    const view = mount(first.api); refresh(); await screen.findByText('native@example.test')
    view.rerender(<NativeAccountsPanel api={first.api} machines={[{ ...machine, ownerId: 'another' }]} active />)
    expect(screen.queryByText('native@example.test')).toBeNull()
    view.rerender(<NativeAccountsPanel api={first.api} machines={[machine]} active />)
    expect(screen.queryByText('native@example.test')).toBeNull()
    refresh(); await screen.findByText('native@example.test')
    view.rerender(<NativeAccountsPanel api={second.api} machines={[machine]} active />)
    expect(screen.queryByText('native@example.test')).toBeNull()
    expect(second.mock.inspectAndWait).not.toHaveBeenCalled()
  })
})

describe('native account operation ownership and cancellation', () => {
  it('cancels only its own admitted operation and ignores late data after user cancellation', async () => {
    const { api, mock } = setupApi(), pending = deferred<InspectResult>()
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation()); return pending.promise })
    mount(api); refresh()
    const signal = mock.inspectAndWait.mock.calls[0][3]?.signal
    fireEvent.click(screen.getByRole('button', { name: /停止读取/ }))
    await waitFor(() => expect(mock.cancelInspection).toHaveBeenCalledExactlyOnceWith('own-op'))
    expect(signal?.aborted).toBe(true)
    await act(async () => pending.resolve(result('late@example.test')))
    expect(screen.queryByText('late@example.test')).toBeNull()
    expect(screen.getByText('已取消读取。')).toBeTruthy()
  })

  it('aborts hidden work, cancels a late admitted own operation and does not automatically restart', async () => {
    const { api, mock } = setupApi(), pending = deferred<InspectResult>()
    mock.inspectAndWait.mockReturnValueOnce(pending.promise)
    const view = mount(api); refresh()
    const options = mock.inspectAndWait.mock.calls[0][3]
    view.rerender(<NativeAccountsPanel api={api} machines={[machine]} active={false} />)
    expect(options?.signal?.aborted).toBe(true)
    act(() => options?.onCreated?.(operation('late-own')))
    await waitFor(() => expect(mock.cancelInspection).toHaveBeenCalledExactlyOnceWith('late-own'))
    view.rerender(<NativeAccountsPanel api={api} machines={[machine]} active />)
    expect(mock.inspectAndWait).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve(result()))
    expect(screen.queryByText('native@example.test')).toBeNull()
  })

  it('never cancels an operation from a mismatched response tuple', async () => {
    const { api, mock } = setupApi()
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation('foreign-op', 'other-machine')); return result() })
    mount(api); refresh(); await screen.findByRole('alert')
    expect(mock.cancelInspection).not.toHaveBeenCalled()
  })

  it('clears private identity immediately and suppresses stale data and cancellation after an account switch', async () => {
    const { api, mock, changeIdentity } = setupApi(), pending = deferred<InspectResult>()
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation()); return pending.promise })
    mount(api); refresh()
    const options = mock.inspectAndWait.mock.calls[0][3]
    act(() => changeIdentity('new-owner'))
    expect(options?.signal?.aborted).toBe(true)
    expect(mock.cancelInspection).not.toHaveBeenCalled()
    await act(async () => pending.resolve(result('previous-owner@example.test')))
    expect(screen.queryByText('previous-owner@example.test')).toBeNull()
    expect(screen.queryByRole('article', { name: /电脑 A/ })).toBeNull()
  })

  it('suspends private metadata on a cross-window cookie boundary without aborting on browser tab switch', async () => {
    const { api, mock, changeBoundary } = setupApi(), pending = deferred<InspectResult>()
    const view = mount(api); refresh(); await screen.findByText('native@example.test')
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation()); return pending.promise })
    refresh()
    act(() => changeBoundary(false))
    expect(screen.queryByText('native@example.test')).toBeNull()
    expect(mock.inspectAndWait.mock.calls[1][3]?.signal?.aborted).toBe(true)
    expect(mock.cancelInspection).not.toHaveBeenCalled()
    act(() => changeBoundary(true))
    expect(screen.getByText('上次结果 · 待刷新')).toBeTruthy()
    const next = deferred<InspectResult>()
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation('second-own')); return next.promise })
    refresh()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(mock.inspectAndWait.mock.calls[2][3]?.signal?.aborted).toBe(false)
    expect(mock.cancelInspection).not.toHaveBeenCalled()
    await act(async () => { pending.resolve(result('old@example.test')); next.resolve(result('tab@example.test')) })
    expect(view.container.textContent).toContain('tab@example.test')
  })

  it('refreshes all unblocked public rows when clicking 刷新全部', async () => {
    const { api, mock } = setupApi()
    mock.inspectAndWait
      .mockResolvedValueOnce(result('first@example.test'))
      .mockResolvedValueOnce(result('second@example.test'))
    mount(api, [machine, { ...machine, id: 'node-b', name: '电脑 B' }, { ...machine, id: 'node-offline', name: '电脑 C', online: false }])
    fireEvent.click(screen.getByRole('button', { name: '刷新全部' }))
    await screen.findByText('first@example.test')
    await screen.findByText('second@example.test')
    expect(mock.inspectAndWait).toHaveBeenCalledTimes(2)
  })

  it('keeps two panels independent and only cancels the unmounted panel’s job', async () => {
    const { api, mock } = setupApi(), first = deferred<InspectResult>(), second = deferred<InspectResult>()
    mock.inspectAndWait.mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation('panel-one')); return first.promise })
      .mockImplementationOnce(async (_machine, _harness, _input, options) => { options?.onCreated?.(operation('panel-two')); return second.promise })
    const one = mount(api), two = mount(api)
    refresh(one.container); refresh(two.container)
    one.unmount()
    await waitFor(() => expect(mock.cancelInspection).toHaveBeenCalledExactlyOnceWith('panel-one'))
    await act(async () => second.resolve(result('second@example.test')))
    expect(within(two.container).getByText('second@example.test')).toBeTruthy()
    await act(async () => first.resolve(result('first@example.test')))
    expect(screen.queryByText('first@example.test')).toBeNull()
  })
})
