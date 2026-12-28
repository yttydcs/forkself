import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './app'
import { ApiError, PlatformApi } from './api'
import { NewConversationPage } from './new-conversation'
import { catalogCacheKey, mergeModelCatalogResult, useCatalogCache } from './use-catalog-cache'
import type { InspectInput, InspectResult, Machine, Operation } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const geminiMachine: Machine = {
  id: 'machine-gemini',
  ownerId: 'user-1',
  name: '开发电脑',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'inst-1',
  capacity: 2,
  roots: ['C:\\Projects'],
  harnesses: [
    { id: 'gemini', name: 'Gemini CLI', protocol: 'acp', available: true, capabilities },
  ],
  lastSeen: '2026-11-28T00:00:00Z',
  online: true,
  revoked: false,
  sessionConfig: true,
}

const readyCatalog: InspectResult = {
  kind: 'catalog',
  harnessKey: 'acp:gemini',
  capabilities: { models: true, modelSelection: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false },
  catalog: { state: 'ready', modelId: 'gemini-2.5-pro', fetchedAt: '2026-11-28T00:00:00Z' },
  models: [
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', isDefault: true, configOptions: [] },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
  ],
}

const flashSettings: InspectResult = {
  ...readyCatalog,
  catalog: { state: 'ready', modelId: 'gemini-2.5-flash' },
  configOptions: [{ id: 'effort', name: '推理强度', type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] }],
}

async function selectFlashModel() {
  fireEvent.click(await screen.findByRole('button', { name: /模型 .*Gemini 2\.5 Pro/ }, { timeout: 5000 }))
  const dialog = screen.getByRole('dialog', { name: '选择模型' })
  fireEvent.click(within(dialog).getByRole('button', { name: '选择模型 Gemini 2.5 Flash' }))
  await screen.findByText('正在读取模型设置…', {}, { timeout: 5000 })
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

function setupApp(machinesRef: { current: Machine[] } = { current: [geminiMachine] }) {
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
    if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' }, csrfToken: 'csrf-1' })
    if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
    if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
    if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
    if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
    return jsonResponse({ ok: true })
  })
  vi.stubGlobal('fetch', fetcher)
  render(<App />)
  return { fetcher }
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ready ACP command catalogs without model selection', () => {
  const params = { machineId: geminiMachine.id, harnessId: 'fast-agent', cwd: geminiMachine.roots[0] }
  const key = catalogCacheKey(params.machineId, params.harnessId, params.cwd)
  const machine: Machine = {
    ...geminiMachine,
    harnesses: [{ ...geminiMachine.harnesses[0], id: params.harnessId, name: 'Fast Agent', pluginVersion: '1.0' }],
  }
  const commands: InspectResult = {
    kind: 'catalog',
    capabilities: { ...readyCatalog.capabilities, commands: true, models: false, modelSelection: false },
    catalog: { state: 'ready', activity: 'idle' },
    models: [],
    tokens: [{ id: 'compact', kind: 'command', prefix: '/', name: 'compact', insertText: '/compact' }],
  }

  async function startConcurrentRefresh() {
    const api = new PlatformApi()
    vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
    const detail = deferred<InspectResult>()
    const refresh = deferred<InspectResult>()
    vi.spyOn(api, 'inspectAndWait')
      .mockResolvedValueOnce(readyCatalog)
      .mockReturnValueOnce(detail.promise)
      .mockReturnValueOnce(refresh.promise)
    const options = {
      api, authPhase: 'authenticated', machinesRef: { current: [machine] },
      identityAbortRef: { current: new AbortController() }, sessionsRef: { current: [] },
    }
    const { result } = renderHook(() => useCatalogCache(options))
    await act(async () => {
      await result.current.runInspect(params.machineId, params.harnessId, { kind: 'catalog', cwd: params.cwd })
    })
    act(() => { result.current.ensureCatalog({ ...params, modelId: 'gemini-2.5-flash' }) })
    expect(result.current.catalogCache[key].modelStates?.['gemini-2.5-flash'].loading).toBe(true)
    return { api, detail, refresh, result }
  }

  it.each(['success', 'failure'])('drops stale model settings and ignores a late %s from the same revision', async outcome => {
    const { result, detail, refresh } = await startConcurrentRefresh()
    act(() => { result.current.ensureCatalog(params) })
    await act(async () => { refresh.resolve(commands) })
    expect(result.current.catalogCache[key].result).toEqual(commands)
    await act(async () => {
      if (outcome === 'success') detail.resolve(flashSettings)
      else detail.reject(new Error('stale model is gone'))
    })
    expect(result.current.catalogCache[key].result).toEqual(commands)
    expect(result.current.catalogCache[key].modelStates).toBeUndefined()
    expect(result.current.catalogCache[key].loading).toBe(false)
  })

  it.each(['auto', 'manual'])('accepts a command-only %s detail reply and does not reuse an invalidated flight after model discovery resumes', async route => {
    const { api, result, detail, refresh } = await startConcurrentRefresh()
    await act(async () => {
      const modelId = 'gemini-2.5-pro'
      if (route === 'auto') result.current.ensureCatalog({ ...params, modelId })
      else void result.current.runInspect(params.machineId, params.harnessId, { kind: 'catalog', cwd: params.cwd, modelId })
      refresh.resolve(commands)
    })
    expect(result.current.catalogCache[key].result).toEqual(commands)
    expect(result.current.catalogCache[key].modelStates).toBeUndefined()
    vi.mocked(api.inspectAndWait).mockResolvedValueOnce(readyCatalog)
    await act(async () => { result.current.ensureCatalog(params) })
    const restored = result.current.catalogCache[key].result
    expect(restored?.models).toEqual(readyCatalog.models)
    expect(restored?.tokens).toEqual(commands.tokens)
    await act(async () => { detail.resolve(flashSettings) })
    expect(result.current.catalogCache[key].result).toEqual(restored)
  })

  it('treats a command-only reply to a model request as authoritative and retains the default-model escape hatch', async () => {
    const merged = mergeModelCatalogResult(flashSettings, commands, 'gemini-2.5-flash')
    expect(merged).toEqual(commands)
    expect(mergeModelCatalogResult(merged, flashSettings, 'gemini-2.5-flash')).toEqual(commands)
    const onStart = vi.fn().mockResolvedValue(true)
    function Page() {
      const [draft, setDraft] = useState('')
      return <NewConversationPage machines={[machine]} sessions={[]} projects={[]} projectDetails={{}}
        initialModelId="gemini-2.5-flash" currentUserId={machine.ownerId} draft={draft} onDraftChange={setDraft}
        inspectCache={{ [key]: { result: merged, loading: false } }} onLoadProject={vi.fn()} onEnsureCatalog={vi.fn()}
        onStart={onStart} onCreateProject={vi.fn()} onOpenProject={vi.fn()} onOpenMachines={vi.fn()} onOpenHarnesses={vi.fn()} />
    }
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: '使用默认模型' }))
    expect(screen.queryByRole('button', { name: /模型 .*Gemini/ })).toBeNull()
    const input = screen.getByLabelText('新对话消息')
    input.focus()
    fireEvent.change(input, { target: { value: '/com', selectionStart: 4 } })
    fireEvent.click(screen.getByRole('option', { name: /\/compact/ }))
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce())
    expect(onStart.mock.calls[0][0]).not.toHaveProperty('modelId')
    expect(onStart.mock.calls[0][1]).toEqual({ text: '/compact' })
  })
})

describe('shared catalogCache concurrency and abort ownership', () => {
  it('releases model settings loading after a concurrent base refresh supersedes the model inspect', async () => {
    const model = deferred<InspectResult>()
    const refresh = deferred<InspectResult>()
    let refreshInput: InspectInput | undefined
    let baseCalls = 0
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: readyCatalog.capabilities }
      if (input.modelId) return model.promise
      baseCalls += 1
      if (baseCalls >= 2) {
        refreshInput = input
        return refresh.promise
      }
      return readyCatalog
    })

    setupApp()
    await selectFlashModel()

    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }, { timeout: 5000 }))
    await waitFor(() => expect(refreshInput).toMatchObject({ kind: 'catalog', cwd: geminiMachine.roots[0] }), { timeout: 5000 })

    await act(async () => { model.resolve(flashSettings) })
    expect(screen.getByText('正在读取模型设置…')).toBeTruthy()
    await act(async () => { refresh.resolve(readyCatalog) })

    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    expect(screen.queryByText('正在读取模型设置…')).toBeNull()
    expect(screen.getByText('此模型的原生设置尚未读取。')).toBeTruthy()
  }, 20_000)

  it('releases loading when the stale model inspect still owns the cache entry', async () => {
    const model = deferred<InspectResult>()
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => input.modelId ? model.promise : readyCatalog)
    const machines = { current: [geminiMachine] }
    setupApp(machines)
    await selectFlashModel()

    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    machines.current = [{ ...geminiMachine, instanceId: 'replacement-instance', name: '重新连接的电脑' }]
    await screen.findByRole('button', { name: '重新连接的电脑' }, { timeout: 5000 })
    expect(screen.getByText('正在读取模型设置…')).toBeTruthy()

    await act(async () => { model.resolve(flashSettings) })
    expect(screen.queryByText('正在读取模型设置…')).toBeNull()
    expect(screen.getByText('此模型的原生设置尚未读取。')).toBeTruthy()
  }, 20_000)

  it('completes loading with real models when slow ensure A settles after same-key device inspect B is cancelled by leaving devices', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          deviceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return deviceB.promise
      }
      return readyCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })
    expect(catalogCallCount).toBe(1)

    // Open Devices -> Machine (triggers same-key HarnessesView catalog inspect B)
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    // Leave HarnessesView by clicking back to machines overview -> aborts B
    fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回机器概览' })).toBeNull(), { timeout: 5000 })

    // Now slow ensure A completes
    await act(async () => {
      ensureA.resolve(readyCatalog)
      await Promise.resolve()
    })

    // Return to Workspace -> loading must have terminated and real models must be visible without extra auto-retry
    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await waitFor(() => expect(screen.queryByText('正在读取模型目录…')).toBeNull(), { timeout: 5000 })
    expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro')
    expect(catalogCallCount).toBe(2)
  }, 20_000)

  it('terminates loading with an explicit error when slow ensure A fails after same-key device inspect B is cancelled, and allows explicit refresh afterwards', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          deviceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return deviceB.promise
      }
      return readyCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))

    await act(async () => {
      ensureA.reject(new ApiError('Gemini CLI 登录态已过期', 422, 'INSPECT_FAILED'))
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await screen.findByText(/模型目录读取失败：Gemini CLI 登录态已过期/, {}, { timeout: 5000 })
    expect(screen.queryByText('正在读取模型目录…')).toBeNull()
    expect(screen.queryByRole('button', { name: /^模型 / })).toBeNull()
    expect(catalogCallCount).toBe(2)

    // Explicit in-place refresh via "重新读取" must still work
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(catalogCallCount).toBe(3), { timeout: 5000 })
    await waitFor(() => expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro'), { timeout: 5000 })
  }, 20_000)

  it('preserves last-good catalog and stops loading when an explicit forceRefresh B is cancelled after ensure A has already settled', async () => {
    const forceB = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 3 && input.forceRefresh) {
        const pendingOp: Operation = {
          id: 'op-gemini-force',
          machineId: geminiMachine.id,
          harnessId: 'gemini',
          kind: 'catalog',
          status: 'pending',
          createdAt: '2026-11-28T00:00:00Z',
          expiresAt: '2026-11-28T00:05:00Z',
        }
        options?.onCreated?.(pendingOp)
        options?.signal?.addEventListener('abort', () => {
          forceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return forceB.promise
      }
      return readyCatalog
    })
    const cancelSpy = vi.spyOn(PlatformApi.prototype, 'cancelInspection').mockResolvedValue(true)

    setupApp()
    await waitFor(() => expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro'), { timeout: 5000 })

    // Go to Devices -> Machine -> trigger explicit forceRefresh -> cancel it
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    const refreshBtn = await screen.findByRole('button', { name: '刷新模型与设置' }, { timeout: 5000 })
    await waitFor(() => expect((refreshBtn as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 })
    fireEvent.click(refreshBtn)
    const cancelBtn = await screen.findByRole('button', { name: '取消读取' }, { timeout: 5000 })
    fireEvent.click(cancelBtn)
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith('op-gemini-force'), { timeout: 5000 })

    // Return to Workspace -> loading must be false and last-good model preserved
    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    expect(screen.queryByText('正在读取模型目录…')).toBeNull()
    expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro')
    expect(catalogCallCount).toBe(3)
  }, 20_000)

  it('releases loading cleanly when ensure A settles before device inspect B aborts, and does not let an older abort clobber a newer refresh C', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    const refreshC = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          deviceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return deviceB.promise
      }
      if (catalogCallCount === 3) return refreshC.promise
      return readyCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })

    // Device inspect B takes over generation while A is still pending
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    // A settles while B is still pending -> A must NOT clobber B
    await act(async () => {
      ensureA.reject(new ApiError('stale ensure failure', 500, 'STALE'))
      await Promise.resolve()
    })

    // Leave HarnessesView -> B aborts with no active ensure flight left -> loading terminates cleanly
    fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回机器概览' })).toBeNull(), { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await screen.findByText(/模型目录读取已取消/, {}, { timeout: 5000 })
    expect(screen.queryByText('正在读取模型目录…')).toBeNull()

    // Now start newer in-place refresh C -> C must remain loading until C resolves
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(catalogCallCount).toBe(3), { timeout: 5000 })
    await act(async () => {
      refreshC.resolve(readyCatalog)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro'), { timeout: 5000 })
  }, 20_000)

  it('does not hand off to an already-fulfilled ensure A when device inspect B aborts in the single microtask window', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          deviceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return deviceB.promise
      }
      return readyCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    // Exact microtask interleaving: A resolves -> wait exactly 1 microtask (A's settlement runs) -> immediately abort B
    await act(async () => {
      ensureA.resolve(readyCatalog)
      await Promise.resolve()
      fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回机器概览' })).toBeNull(), { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await screen.findByText(/模型目录读取已取消/, {}, { timeout: 5000 })
    expect(screen.queryByText('正在读取模型目录…')).toBeNull()
    expect(catalogCallCount).toBe(2)
  }, 20_000)

  it('does not hand off to an already-rejected ensure A when device inspect B aborts in the single microtask window, and preserves explicit refresh', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    let catalogCallCount = 0

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          deviceB.reject(new DOMException('操作已取消。', 'AbortError'))
        }, { once: true })
        return deviceB.promise
      }
      return readyCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    await act(async () => {
      ensureA.reject(new ApiError('Gemini CLI 认证失败', 422, 'INSPECT_FAILED'))
      await Promise.resolve()
      fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回机器概览' })).toBeNull(), { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await screen.findByText(/模型目录读取已取消/, {}, { timeout: 5000 })
    expect(screen.queryByText('正在读取模型目录…')).toBeNull()
    expect(catalogCallCount).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(catalogCallCount).toBe(3), { timeout: 5000 })
    await waitFor(() => expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro'), { timeout: 5000 })
  }, 20_000)

  it('protects a newer in-flight refresh C when older ensure A settles and device inspect B aborts concurrently', async () => {
    const ensureA = deferred<InspectResult>()
    const deviceB = deferred<InspectResult>()
    const refreshC = deferred<InspectResult>()
    const newerCatalog: InspectResult = {
      ...readyCatalog,
      models: [{ id: 'gemini-2.5-pro-v2', name: 'Gemini 2.5 Pro v2', isDefault: true, configOptions: [] }],
      catalog: { state: 'ready', modelId: 'gemini-2.5-pro-v2', fetchedAt: '2026-11-29T00:00:00Z' },
    }
    let catalogCallCount = 0
    let refreshCSignal: AbortSignal | undefined

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input: InspectInput, options) => {
      if (input.kind === 'native_sessions') {
        return { kind: 'native_sessions', capabilities: readyCatalog.capabilities, nativeSessions: [] }
      }
      catalogCallCount += 1
      if (catalogCallCount === 1) return ensureA.promise
      if (catalogCallCount === 2) {
        options?.signal?.addEventListener('abort', () => {
          setTimeout(() => deviceB.reject(new DOMException('操作已取消。', 'AbortError')), 10)
        }, { once: true })
        return deviceB.promise
      }
      if (catalogCallCount === 3) { refreshCSignal = options?.signal; return refreshC.promise }
      return newerCatalog
    })

    setupApp()
    await screen.findByText('正在读取模型目录…', {}, { timeout: 5000 })

    // B starts on Devices -> Machine
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(2), { timeout: 5000 })

    // Re-enter Machine via fresh navigation or back+open so B aborts while C starts, interleaving with A settling
    await act(async () => {
      ensureA.resolve(readyCatalog)
      await Promise.resolve()
      fireEvent.click(screen.getByRole('button', { name: '返回机器概览' }))
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: '返回机器概览' })).toBeNull(), { timeout: 5000 })
    fireEvent.click(await screen.findByRole('button', { name: '开发电脑' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }))
    await waitFor(() => expect(catalogCallCount).toBe(3), { timeout: 5000 })
    // Allow B's delayed abort rejection to run while C is already active owner
    await act(async () => {
      await new Promise((done) => setTimeout(done, 25))
    })

    // Keep C's owner active: leaving its panel intentionally cancels pending reads.
    expect(refreshCSignal?.aborted).toBe(false)
    expect(screen.getByRole('button', { name: '读取中…' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^模型 / })).toBeNull()
    expect(catalogCallCount).toBe(3)

    // Once C resolves, C's newer catalog commits cleanly
    await act(async () => {
      refreshC.resolve(newerCatalog)
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro v2'), { timeout: 5000 })
    expect(refreshCSignal?.aborted).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    await waitFor(() => expect(screen.queryByText('正在读取模型目录…')).toBeNull(), { timeout: 5000 })
    expect(screen.getByRole('button', { name: /^模型 / }).textContent).toContain('Gemini 2.5 Pro v2')
  }, 20_000)
})
