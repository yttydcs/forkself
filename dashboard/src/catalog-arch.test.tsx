import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, catalogCacheKey, mergeBaseCatalogResult, mergeModelCatalogResult, pruneModelStatesAfterBase } from './app'
import { ApiError, PlatformApi } from './api'
import { describeCatalogStatus, describeModelSettingsStatus, isModelSettingsUnloaded } from './catalog-status'
import { Composer } from './composer'
import { Conversation } from './conversation'
import { NewConversationPage } from './new-conversation'
import type { InspectInput, InspectResult, Machine, NativeConfigOption, Project, ProjectDetail, Session } from './types'

const baseCaps = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }
const modelCaps = { models: true, skills: true, commands: true, nativeSessions: false, nativeHistory: false, modelSelection: true }
const emptyCaps = { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false }

function makeClusterMachine(overrides: Partial<Machine> = {}): Machine {
  return {
    id: 'cluster-1',
    ownerId: 'owner-1',
    kind: 'kubernetes_cluster',
    name: '弹性集群',
    os: 'linux',
    arch: 'amd64',
    version: '1.0.0',
    instanceId: 'inst-cluster-1',
    capacity: 4,
    roots: ['/workspace'],
    harnesses: [
      { id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 0 },
    ],
    lastSeen: '2026-12-07T00:00:00Z',
    online: true,
    revoked: false,
    sessionConfig: true,
    clusterConfig: {
      deviceResourceId: 'dev-k8s-1',
      namespace: 'agents',
      image: 'registry.example.test/ai-builder-node:latest',
      imagePullPolicy: 'IfNotPresent',
      controllerUrl: 'https://controller.example.test',
      minReplicas: 0,
      maxReplicas: 4,
      idleTtlSeconds: 600,
      workspaceStorage: 'platform',
    },
    clusterStatus: {
      desiredReplicas: 0,
      readyReplicas: 0,
      busyReplicas: 0,
      provisioningReplicas: 0,
      relayConnected: true,
      workers: [],
    },
    ...overrides,
  }
}

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('unified catalog architecture contract & UI state machine', () => {
  it('describes every catalog errorCode, activity, and warning cleanly and preserves lastGood in mergeBaseCatalogResult', () => {
    const authDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'failed', errorCode: 'auth_required' },
    })
    expect(authDesc.message).toContain('尚未登录或缺少有效账号凭据')
    expect(authDesc.action).toBe('refresh')

    const timeoutDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'failed', errorCode: 'timeout' },
    })
    expect(timeoutDesc.message).toContain('读取模型目录超时')

    const unsupportedDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'failed', errorCode: 'unsupported' },
    })
    expect(unsupportedDesc.message).toContain('暂不支持自动查询模型目录')

    const unavailableDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'failed', errorCode: 'model_unavailable' },
    })
    expect(unavailableDesc.message).toContain('不支持所选模型')

    const startupDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: {
        state: 'unloaded',
        activity: 'failed',
        errorCode: 'startup_failed',
        error: 'Native catalog refresh failed; check local Harness startup.',
      },
      warnings: [
        'Native catalog refresh failed; check local Harness startup.',
        '额外保留的诊断提醒',
      ],
    })
    expect(startupDesc.message).toContain('Harness 启动失败')
    expect(startupDesc.warnings).toEqual(['额外保留的诊断提醒'])

    const warningOnlyDesc = describeCatalogStatus({
      kind: 'catalog',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle' },
      warnings: ['当前处于降级模式，仅返回已缓存模型。'],
    })
    expect(warningOnlyDesc.message).toBeNull()
    expect(warningOnlyDesc.warnings).toEqual(['当前处于降级模式，仅返回已缓存模型。'])

    const lastGood: InspectResult = {
      kind: 'catalog',
      harnessKey: 'acp:antigravity',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 2, modelId: 'model-a', fetchedAt: '2026-12-07T00:00:00Z' },
      models: [{ id: 'model-a', name: 'Model A', isDefault: true }],
    }
    const failedIncoming: InspectResult = {
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: {
        state: 'unloaded',
        activity: 'failed',
        errorCode: 'timeout',
        error: 'worker probe timed out',
        lastAttemptAt: '2026-12-07T00:05:00Z',
      },
      models: [],
    }
    const merged = mergeBaseCatalogResult(lastGood, failedIncoming, false)
    expect(merged.models).toEqual(lastGood.models)
    expect(merged.capabilities).toEqual(lastGood.capabilities)
    expect(merged.catalog).toEqual({
      state: 'stale',
      modelId: 'model-a',
      fetchedAt: '2026-12-07T00:00:00Z',
      revision: 2,
      activity: 'failed',
      errorCode: 'timeout',
      error: 'worker probe timed out',
      lastAttemptAt: '2026-12-07T00:05:00Z',
    })
  })

  it('renders 0-replica awaiting_worker hint, owner-only 加载模型 warm button, and allows default-model sending', async () => {
    const cluster = makeClusterMachine()
    const project: Project = {
      id: 'proj-1',
      name: '集群项目',
      ownerId: 'owner-1',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
      myRole: 'editor',
    }
    const details: Record<string, ProjectDetail> = {
      'proj-1': {
        project,
        members: [],
        locations: [{ id: 'loc-1', projectId: 'proj-1', machineId: cluster.id, cwd: '/workspace', createdAt: '2026-12-07T00:00:00Z' }],
      },
    }
    const cacheKey = `${cluster.id}::antigravity::/workspace::proj-1`
    const awaitingWorkerCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'awaiting_worker', revision: 0 },
      models: [],
    }
    const onEnsureCatalog = vi.fn()
    const onStart = vi.fn().mockResolvedValue(true)

    const view = render(
      <NewConversationPage
        machines={[cluster]}
        sessions={[]}
        projects={[project]}
        projectDetails={details}
        currentUserId="owner-1"
        draft="直接用默认模型发送"
        onDraftChange={vi.fn()}
        initialProjectId="proj-1"
        initialMachineId={cluster.id}
        initialHarnessId="antigravity"
        initialCwd="/workspace"
        onLoadProject={vi.fn()}
        inspectCache={{ [cacheKey]: { result: awaitingWorkerCatalog, loading: false, error: null } }}
        onEnsureCatalog={onEnsureCatalog}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    expect(screen.getByText(/当前集群暂无在线 Worker，可直接以默认模型发送/)).toBeTruthy()
    const warmBtn = screen.getByRole('button', { name: '加载模型' })
    fireEvent.click(warmBtn)
    expect(onEnsureCatalog).toHaveBeenLastCalledWith(
      { machineId: cluster.id, harnessId: 'antigravity', cwd: '/workspace', projectId: 'proj-1' },
      { force: true, warmCluster: true },
    )

    // Must NOT block sending with native default model
    const sendBtn = screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)
    fireEvent.click(sendBtn)
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce())
    expect(onStart.mock.calls[0][0].modelId).toBeUndefined()

    // Server explicit warning is prioritized when warming up
    view.rerender(
      <NewConversationPage
        machines={[cluster]}
        sessions={[]}
        projects={[project]}
        projectDetails={details}
        currentUserId="owner-1"
        draft="直接用默认模型发送"
        onDraftChange={vi.fn()}
        initialProjectId="proj-1"
        initialMachineId={cluster.id}
        initialHarnessId="antigravity"
        initialCwd="/workspace"
        onLoadProject={vi.fn()}
        inspectCache={{
          [cacheKey]: {
            result: {
              ...awaitingWorkerCatalog,
              warnings: ['正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。'],
            },
            loading: false,
            error: null,
          },
        }}
        onEnsureCatalog={onEnsureCatalog}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.getByText('正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。')).toBeTruthy()

    // Non-owner must NOT see 加载模型 warm button, and can still send with default model
    view.rerender(
      <NewConversationPage
        machines={[cluster]}
        sessions={[]}
        projects={[project]}
        projectDetails={details}
        currentUserId="member-2"
        draft="成员默认模型发送"
        onDraftChange={vi.fn()}
        initialProjectId="proj-1"
        initialMachineId={cluster.id}
        initialHarnessId="antigravity"
        initialCwd="/workspace"
        onLoadProject={vi.fn()}
        inspectCache={{ [cacheKey]: { result: awaitingWorkerCatalog, loading: false, error: null } }}
        onEnsureCatalog={onEnsureCatalog}
        onStart={onStart}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: '加载模型' })).toBeNull()
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('renders awaiting_credentials, auth_required errorCode, and warnings in NewConversationPage and Composer', () => {
    const cluster = makeClusterMachine()
    const cacheKey = `${cluster.id}::antigravity::/workspace::`
    const onEnsureCatalog = vi.fn()
    const baseProps = {
      machines: [cluster],
      sessions: [],
      projects: [],
      projectDetails: {},
      currentUserId: 'owner-1',
      draft: '测试消息',
      onDraftChange: vi.fn(),
      initialMachineId: cluster.id,
      initialHarnessId: 'antigravity',
      initialCwd: '/workspace',
      onLoadProject: vi.fn(),
      onEnsureCatalog,
      onStart: vi.fn().mockResolvedValue(true),
      onCreateProject: vi.fn(),
      onOpenMachines: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenHarnesses: vi.fn(),
    }

    const view = render(
      <NewConversationPage
        {...baseProps}
        inspectCache={{
          [cacheKey]: {
            result: {
              kind: 'catalog',
              capabilities: emptyCaps,
              catalog: { state: 'unloaded', activity: 'awaiting_credentials' },
              models: [],
            },
            loading: false,
            error: null,
          },
        }}
      />,
    )
    expect(screen.getByText(/正在等待或同步账号池凭据，完成后将自动加载模型/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新读取' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)

    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{
          [cacheKey]: {
            result: {
              kind: 'catalog',
              capabilities: emptyCaps,
              catalog: { state: 'unloaded', activity: 'failed', errorCode: 'auth_required' },
              models: [],
            },
            loading: false,
            error: null,
          },
        }}
      />,
    )
    expect(screen.getByText(/当前 Harness 尚未登录或缺少有效账号凭据/)).toBeTruthy()

    view.rerender(
      <NewConversationPage
        {...baseProps}
        inspectCache={{
          [cacheKey]: {
            result: {
              kind: 'catalog',
              capabilities: modelCaps,
              catalog: { state: 'ready', activity: 'idle' },
              models: [{ id: 'm1', name: 'Model 1', isDefault: true, configOptions: [] }],
              warnings: ['部分扩展模型暂未同步，已显示可用子集。'],
            },
            loading: false,
            error: null,
          },
        }}
      />,
    )
    expect(screen.getByText('部分扩展模型暂未同步，已显示可用子集。')).toBeTruthy()

    // Composer standalone (session view) awaiting_worker bottom warm entry
    const onWarmClusterCatalog = vi.fn()
    view.unmount()
    const composerView = render(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        catalog={{
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'awaiting_worker' },
          models: [],
        }}
        models={[]}
        onWarmClusterCatalog={onWarmClusterCatalog}
      />,
    )
    const warmButtons = screen.getAllByRole('button', { name: '加载模型' })
    expect(warmButtons).toHaveLength(1)
    fireEvent.click(warmButtons[0])
    expect(onWarmClusterCatalog).toHaveBeenCalledOnce()

    composerView.rerender(
      <Composer
        value=""
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        catalog={{
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'awaiting_worker' },
          models: [],
        }}
        models={[]}
      />,
    )
    expect(screen.queryByRole('button', { name: '加载模型' })).toBeNull()
    expect(screen.getByText('默认模型 · 待命')).toBeTruthy()
  })

  it('auto-fetches with refreshPolicy=auto, manually refreshes with refreshPolicy=force, warms cluster with warmCluster=true, and auto-reloads when catalogRevision or readyReplicas changes', async () => {
    const cluster = makeClusterMachine()
    const machinesRef = { current: [cluster] }
    const calls: InspectInput[] = []
    let inspectIndex = 0
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      calls.push(input)
      inspectIndex += 1
      if (inspectIndex === 1) {
        return {
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'awaiting_worker', revision: 0 },
          models: [],
        }
      }
      if (input.warmCluster) {
        return {
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'awaiting_worker', revision: 0 },
          models: [],
          warnings: ['正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。'],
        }
      }
      if (input.refreshPolicy === 'force') {
        // Failed force refresh must preserve lastGood models
        return {
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'failed', errorCode: 'timeout', error: 'probe timed out' },
          models: [],
        }
      }
      const rev = machinesRef.current[0].harnesses[0].catalogRevision ?? 0
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: rev, fetchedAt: '2026-12-07T00:01:00Z' },
        models: [
          {
            id: rev >= 2 ? 'model-v2' : 'model-v1',
            name: rev >= 2 ? 'Model V2' : 'Model V1',
            isDefault: true,
            configOptions: [],
          },
        ],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    await screen.findByText(/当前集群暂无在线 Worker/, {}, { timeout: 5000 })
    expect(calls[0]).toMatchObject({ kind: 'catalog', refreshPolicy: 'auto' })
    expect(calls[0].forceRefresh).toBeUndefined()

    // Owner clicks 加载模型 -> sends refreshPolicy: 'force', warmCluster: true
    fireEvent.click(screen.getByRole('button', { name: '加载模型' }))
    await screen.findByText('正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。', {}, { timeout: 5000 })
    expect(calls[1]).toMatchObject({ kind: 'catalog', refreshPolicy: 'force', warmCluster: true })

    // 3s machine poll reports readyReplicas: 1 -> auto triggers refreshPolicy: 'auto' and loads Model V1
    machinesRef.current = [
      makeClusterMachine({
        clusterStatus: {
          desiredReplicas: 1,
          readyReplicas: 1,
          busyReplicas: 0,
          provisioningReplicas: 0,
          relayConnected: true,
          workers: [
            {
              workerId: 'w-1',
              podName: 'pod-1',
              phase: 'ready',
              online: true,
              activeSessionCount: 0,
              boundAccounts: { antigravity: 'acc-1' },
              createdAt: '2026-12-07T00:00:30Z',
            },
          ],
        },
      }),
    ]
    await screen.findByRole('button', { name: /模型 Model V1/ }, { timeout: 6000 })
    expect(calls[2]).toMatchObject({ kind: 'catalog', refreshPolicy: 'auto' })

    // Next 3s machine poll bumps catalogRevision to 2 -> auto triggers refreshPolicy: 'auto' and upgrades to Model V2
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 2 }],
        clusterStatus: machinesRef.current[0].clusterStatus,
      }),
    ]
    await screen.findByRole('button', { name: /模型 Model V2/ }, { timeout: 6000 })
    expect(calls[3]).toMatchObject({ kind: 'catalog', refreshPolicy: 'auto' })

    // Harness readinessRevision change triggers automatic refreshPolicy: 'auto' (cross-member safe, no clusterStatus scraping needed)
    const callsBeforeReadinessChange = calls.length
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 2, readinessRevision: 1 }],
        clusterStatus: machinesRef.current[0].clusterStatus,
      }),
    ]
    await waitFor(() => expect(calls.length).toBeGreaterThan(callsBeforeReadinessChange), { timeout: 6000 })
    expect(calls[calls.length - 1]).toMatchObject({ kind: 'catalog', refreshPolicy: 'auto' })

    // Simulate failed force refresh (e.g. via stale -> refresh): wait by triggering a stale-error response via manual refresh?
    // Verify lastGood protection end-to-end when catalogRevision bumps to 3 and returns timeout error without models:
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 3 }],
        clusterStatus: machinesRef.current[0].clusterStatus,
      }),
    ]
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockResolvedValueOnce({
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'failed', errorCode: 'timeout', error: 'timeout' },
      models: [],
    })
    await screen.findByText(/读取模型目录超时.*已保留上次缓存/, {}, { timeout: 6000 })
    expect(screen.getByRole('button', { name: /模型 Model V2/ })).toBeTruthy()

    // Manual 重新读取 sends refreshPolicy: 'force'
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    await waitFor(() => expect(calls.some((entry) => entry.refreshPolicy === 'force' && !entry.warmCluster)).toBe(true), { timeout: 5000 })
  }, 25_000)

  it('passes sessionId from SessionCatalogLoader and does not leak tokens across different cwd directories', async () => {
    const machine: Machine = {
      id: 'm-1',
      ownerId: 'owner-1',
      name: '开发机',
      os: 'linux',
      arch: 'amd64',
      version: '1.0.0',
      instanceId: 'inst-m-1',
      capacity: 4,
      roots: ['/repo-a', '/repo-b'],
      harnesses: [
        { id: 'codex', name: 'Codex CLI', protocol: 'codex-app-server', available: true, capabilities: baseCaps, catalogRevision: 1 },
      ],
      lastSeen: '2026-12-07T00:00:00Z',
      online: true,
      revoked: false,
      sessionConfig: true,
    }
    const sessionB: Session = {
      id: 'sess-repo-b',
      ownerId: 'owner-1',
      machineId: 'm-1',
      harnessId: 'codex',
      cwd: '/repo-b',
      title: '项目 B 会话',
      status: 'idle',
      capabilities: baseCaps,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    let resolveRepoB!: (result: InspectResult) => void
    const inspectCalls: InspectInput[] = []
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      inspectCalls.push(input)
      if (input.cwd === '/repo-a') {
        return {
          kind: 'catalog',
          capabilities: modelCaps,
          catalog: { state: 'ready', activity: 'idle', revision: 1 },
          models: [{ id: 'gpt-a', name: 'GPT A', isDefault: true }],
          tokens: [{ id: 'secret-skill-a', kind: 'skill', prefix: '$', name: 'secret-skill-a', insertText: '$secret-skill-a' }],
        }
      }
      return new Promise<InspectResult>((resolve) => {
        resolveRepoB = resolve
      })
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: [machine] })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [sessionB] })
      if (url.pathname.endsWith('/events')) return jsonResponse({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    // Wait for /repo-a catalog (with $secret-skill-a) to load into catalogCache
    await screen.findByRole('button', { name: /模型 GPT A/ }, { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    // Open session in /repo-b while /repo-b catalog is still pending
    fireEvent.click(await screen.findByRole('button', { name: '项目 B 会话' }, { timeout: 5000 }))
    await waitFor(() => expect(inspectCalls.some((item) => item.cwd === '/repo-b' && item.sessionId === 'sess-repo-b')).toBe(true), { timeout: 5000 })
    const repoBCall = inspectCalls.find((item) => item.cwd === '/repo-b')
    expect(repoBCall).toMatchObject({ kind: 'catalog', cwd: '/repo-b', sessionId: 'sess-repo-b', refreshPolicy: 'auto' })

    // Typing '$' in /repo-b session must NOT autocomplete /repo-a's $secret-skill-a
    const sessionInput = await screen.findByLabelText('会话消息', {}, { timeout: 5000 })
    fireEvent.change(sessionInput, { target: { value: '$secret', selectionStart: 7 } })
    expect(screen.queryByRole('option', { name: /secret-skill-a/ })).toBeNull()

    // Once /repo-b resolves with its own token, it appears cleanly
    await act(async () => {
      resolveRepoB({
        kind: 'catalog',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [{ id: 'gpt-b', name: 'GPT B', isDefault: true }],
        tokens: [{ id: 'repo-b-skill', kind: 'skill', prefix: '$', name: 'repo-b-skill', insertText: '$repo-b-skill' }],
      })
    })
    fireEvent.change(sessionInput, { target: { value: '$repo', selectionStart: 5 } })
    expect(await screen.findByRole('option', { name: /repo-b-skill/ }, { timeout: 5000 })).toBeTruthy()
  }, 15_000)

  it('renders cached default model thinking-effort immediately on 0-replica snapshot hit and avoids re-probing cached or empty configOptions models', () => {
    const cluster = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 2 }],
    })
    const effortOption: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    }
    const proEffortOption: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ],
    }
    const snapshotCatalog: InspectResult = {
      kind: 'catalog',
      harnessKey: 'acp:antigravity',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 2, fetchedAt: '2026-12-07T00:00:00Z' },
      models: [
        { id: 'model-default', name: 'Model Default', isDefault: true, configOptions: [effortOption] },
        { id: 'model-pro', name: 'Model Pro', configOptions: [proEffortOption] },
        { id: 'model-plain', name: 'Model Plain', configOptions: [] },
      ],
    }
    const cacheKey = `${cluster.id}::antigravity::/workspace::`
    const onEnsureCatalog = vi.fn()

    render(
      <NewConversationPage
        machines={[cluster]}
        sessions={[]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner-1"
        draft=""
        onDraftChange={vi.fn()}
        initialMachineId={cluster.id}
        initialHarnessId="antigravity"
        initialCwd="/workspace"
        onLoadProject={vi.fn()}
        inspectCache={{ [cacheKey]: { result: snapshotCatalog, loading: false, error: null } }}
        onEnsureCatalog={onEnsureCatalog}
        onStart={vi.fn().mockResolvedValue(true)}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    // Without manually picking a model on a 0-replica cluster, default model + default thought_level immediately appear
    expect(screen.getByRole('button', { name: '模型 Model Default · Medium' })).toBeTruthy()
    const callsAfterMount = onEnsureCatalog.mock.calls.length

    // Switching to cached Model Pro immediately switches thinking-effort to High with zero extra modelId probe
    fireEvent.click(screen.getByRole('button', { name: /模型 Model Default/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: /Model Pro/ }))
    expect(screen.getByRole('button', { name: '模型 Model Pro · High' })).toBeTruthy()
    expect(onEnsureCatalog).toHaveBeenCalledTimes(callsAfterMount)

    // Switching to Model Plain (confirmed empty configOptions: []) does not trigger settingsUnloaded or redundant probe
    fireEvent.click(screen.getByRole('button', { name: /模型 Model Pro/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: /Model Plain/ }))
    expect(screen.getByRole('button', { name: '模型 Model Plain' })).toBeTruthy()
    expect(screen.queryByText(/尚未读取/)).toBeNull()
    expect(onEnsureCatalog).toHaveBeenCalledTimes(callsAfterMount)
  })

  it('handles unloaded per-model thinking-effort on 0-replica cluster with non-blocking send, owner-only 加载模型设置 warm button, and auto-backfill once worker is ready', async () => {
    const effortA: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
    }
    const effortB: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
    }
    const cluster = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 1 }],
    })
    const machinesRef = { current: [cluster] }
    const inspectCalls: InspectInput[] = []

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      inspectCalls.push(input)
      const isReady = (machinesRef.current[0].clusterStatus?.readyReplicas ?? 0) > 0
      if (input.modelId === 'model-b') {
        if (!isReady) {
          return {
            kind: 'catalog',
            harnessKey: 'acp:antigravity',
            capabilities: modelCaps,
            catalog: { state: 'stale', activity: 'awaiting_worker', revision: 1 },
            models: [
              { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
              { id: 'model-b', name: 'Model B' },
            ],
            ...(input.warmCluster ? { warnings: ['正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。'] } : {}),
          }
        }
        return {
          kind: 'catalog',
          harnessKey: 'acp:antigravity',
          capabilities: modelCaps,
          catalog: { state: 'ready', activity: 'idle', modelId: 'model-b', revision: 2 },
          configOptions: [effortB],
          models: [
            { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
            { id: 'model-b', name: 'Model B', configOptions: [effortB] },
          ],
        }
      }
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', modelId: 'model-a', revision: 1 },
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
          { id: 'model-b', name: 'Model B' },
        ],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    await screen.findByRole('button', { name: '模型 Model A · Medium' }, { timeout: 5000 })

    // Switch to Model B whose configOptions are not yet cached on 0-replica cluster
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model B' }))

    await screen.findByText(/该模型的思考强度设置尚未读取，可先用模型默认设置发送/, {}, { timeout: 5000 })
    expect(inspectCalls.some((item) => item.modelId === 'model-b' && item.refreshPolicy === 'auto')).toBe(true)

    // Sending must NOT be blocked while Model B's thinking-effort is unloaded
    fireEvent.change(screen.getByLabelText('新对话消息'), { target: { value: '用 Model B 默认设置发送' } })
    expect((screen.getByRole('button', { name: '开始对话' }) as HTMLButtonElement).disabled).toBe(false)

    // Owner clicks 加载模型设置 -> sends modelId: 'model-b', refreshPolicy: 'force', warmCluster: true
    fireEvent.click(screen.getByRole('button', { name: '加载模型设置' }))
    await screen.findByText('正在拉起弹性 Worker 预热模型目录，就绪后将自动加载。', {}, { timeout: 5000 })
    expect(inspectCalls.some((item) => item.modelId === 'model-b' && item.refreshPolicy === 'force' && item.warmCluster === true)).toBe(true)

    // Worker becomes ready on 3s poll -> automatically fetches Model B configOptions and renders Model B · High
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 1 }],
        clusterStatus: {
          desiredReplicas: 1,
          readyReplicas: 1,
          busyReplicas: 0,
          provisioningReplicas: 0,
          relayConnected: true,
          workers: [
            { workerId: 'w-1', podName: 'pod-1', phase: 'ready', online: true, activeSessionCount: 0, boundAccounts: { antigravity: 'acc-1' }, createdAt: '2026-12-07T00:01:00Z' },
          ],
        },
      }),
    ]
    await screen.findByRole('button', { name: '模型 Model B · High' }, { timeout: 6000 })
  }, 20_000)

  it('converges cleanly after incompatible thinking-effort or model fallback (decision A2) and awaiting_credentials model settings', () => {
    // 1. mergeModelCatalogResult preserves models and leaves base catalog unpolluted when per-model inspect returns no configOptions
    const existing: InspectResult = {
      kind: 'catalog',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 1, modelId: 'model-a', fetchedAt: '2026-12-07T00:00:00Z' },
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [{ id: 'effort', name: '推理强度', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }, { value: 'ultra', name: 'Ultra' }] }] },
        { id: 'model-b', name: 'Model B' },
      ],
    }
    const awaitingCreds: InspectResult = {
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'awaiting_credentials', revision: 1 },
      models: [],
    }
    const mergedCreds = mergeModelCatalogResult(existing, awaitingCreds, 'model-b')
    expect(mergedCreds.models).toHaveLength(2)
    expect(mergedCreds.catalog?.state).toBe('ready')
    expect(mergedCreds.catalog?.activity).toBe('idle')
    expect(mergedCreds.catalog?.modelId).toBe('model-a')

    // 2. When catalogRevision bumps (A2 account fallback removes 'ultra' effort and removes incompatible model-b),
    // mergeBaseCatalogResult drops stale incompatible options from older revision
    const afterFallbackCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 2, modelId: 'model-a', fetchedAt: '2026-12-07T00:02:00Z' },
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [{ id: 'effort', name: '推理强度', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] },
      ],
    }
    const converged = mergeBaseCatalogResult(existing, afterFallbackCatalog, true)
    expect(converged.models).toEqual(afterFallbackCatalog.models)

    // 3. In Conversation, when Node confirms fallback to actual model + effort ('low'), Composer clears stale user choice and shows confirmed fallback
    const machine: Machine = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 1 }],
    })
    const sessionBefore: Session = {
      id: 'sess-a2',
      ownerId: 'owner-1',
      machineId: machine.id,
      harnessId: 'antigravity',
      cwd: '/workspace',
      title: 'A2 回退会话',
      status: 'idle',
      modelId: 'model-a',
      configState: 'confirmed',
      configOptions: { effort: 'ultra' },
      capabilities: baseCaps,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    }
    const convView = render(
      <Conversation
        session={sessionBefore}
        machine={machine}
        events={[]}
        eventError={null}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onSendMessage={vi.fn().mockResolvedValue({ commandId: 'cmd-1' })}
        onMachine={vi.fn()}
        models={existing.models}
        catalog={existing}
        modelSelection
      />,
    )
    expect(screen.getByRole('button', { name: '模型 Model A · Ultra' })).toBeTruthy()

    // Account rotation fallback: session confirms effort='low', catalog updates to revision 2 (no 'ultra')
    const sessionAfterFallback: Session = {
      ...sessionBefore,
      configOptions: { effort: 'low' },
      updatedAt: '2026-12-07T00:02:00Z',
    }
    convView.rerender(
      <Conversation
        session={sessionAfterFallback}
        machine={{ ...machine, harnesses: [{ ...machine.harnesses[0], catalogRevision: 2 }] }}
        events={[
          {
            eventId: 'ev-notice-1',
            sessionId: sessionBefore.id,
            sequence: 1,
            type: 'notice',
            text: '当前账号不支持所选思考强度「ultra」，已自动回退为原生默认设置继续执行。',
            createdAt: '2026-12-07T00:02:00Z',
          },
        ]}
        eventError={null}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onSendMessage={vi.fn().mockResolvedValue({ commandId: 'cmd-2' })}
        onMachine={vi.fn()}
        models={afterFallbackCatalog.models}
        catalog={afterFallbackCatalog}
        modelSelection
      />,
    )
    expect(screen.getByRole('button', { name: '模型 Model A · Low' })).toBeTruthy()
    expect(screen.queryByText(/已选的原生设置不再可用/)).toBeNull()
    expect(screen.getByText(/已自动回退为原生默认设置继续执行/)).toBeTruthy()

    // 4. Non-owner in Composer with per-model awaiting_credentials shows credentials hint + 重新读取, no 加载模型设置
    convView.unmount()
    render(
      <Composer
        value="用默认设置发送"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        placeholder="输入消息"
        canSend
        sessionConfig
        models={mergedCreds.models}
        catalog={mergedCreds}
        modelStates={{ 'model-b': { loading: false, activity: 'awaiting_credentials' } }}
        modelSelection
        selectedModelId="model-b"
        onModelChange={vi.fn()}
        onEnsureModelSettings={vi.fn()}
      />,
    )
    expect(screen.getByText(/该模型的思考强度设置尚未读取，正在等待或同步账号池凭据/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '加载模型设置' })).toBeNull()
    expect(screen.getByRole('button', { name: '重新读取' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('enforces P1-3, P1-12, P1-13, Nit-1, and Nit-2 invariants cleanly', async () => {
    // [P1-3] Never infer configOptions: [] from state=ready + catalog.modelId when configOptions is omitted
    const omittedOptionsCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', modelId: 'model-x' },
      models: [{ id: 'model-x', name: 'Model X', isDefault: true }],
    }
    expect(isModelSettingsUnloaded(omittedOptionsCatalog, omittedOptionsCatalog.models!, 'model-x', true)).toBe(true)
    const mergedOmitted = mergeModelCatalogResult(omittedOptionsCatalog, omittedOptionsCatalog, 'model-x')
    expect(mergedOmitted.models?.[0].configOptions).toBeUndefined()

    const explicitEmptyCatalog: InspectResult = {
      ...omittedOptionsCatalog,
      models: [{ id: 'model-x', name: 'Model X', isDefault: true, configOptions: [] }],
    }
    expect(isModelSettingsUnloaded(explicitEmptyCatalog, explicitEmptyCatalog.models!, 'model-x', true)).toBe(false)

    // [P1-12] mergeBaseCatalogResult preserves local tokens for the exact same baseKey when shared projection omits tokens
    const existingWithTokens: InspectResult = {
      kind: 'catalog',
      capabilities: { models: true, skills: true, commands: true, nativeSessions: false, nativeHistory: false, modelSelection: true },
      catalog: { state: 'ready', activity: 'idle', revision: 1 },
      models: [{ id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] }],
      tokens: [{ id: 'local-skill', kind: 'skill', prefix: '$', name: 'local-skill', insertText: '$local-skill' }],
    }
    const sharedProjection: InspectResult = {
      kind: 'catalog',
      capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
      catalog: { state: 'ready', activity: 'idle', revision: 2 },
      models: [{ id: 'model-b', name: 'Model B', isDefault: true, configOptions: [] }],
    }
    const mergedSameKey = mergeBaseCatalogResult(existingWithTokens, sharedProjection, true)
    expect(mergedSameKey.models).toEqual(sharedProjection.models)
    expect(mergedSameKey.tokens).toEqual(existingWithTokens.tokens)
    expect(mergedSameKey.capabilities.skills).toBe(true)
    expect(mergedSameKey.capabilities.commands).toBe(true)

    // [Nit-2] Non-owner in awaiting_worker never sees server warning referencing hidden 「加载模型」 button
    const serverWarmWarningCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: emptyCaps,
      catalog: { state: 'unloaded', activity: 'awaiting_worker' },
      models: [],
      warnings: ['集群当前无在线 Worker，可直接以原生默认模型发送，或点击「加载模型」预热。'],
    }
    const nonOwnerCatalogDesc = describeCatalogStatus(serverWarmWarningCatalog, null, false, { canWarmCluster: false })
    expect(nonOwnerCatalogDesc.action).toBe('none')
    expect(nonOwnerCatalogDesc.message).not.toContain('加载模型')
    expect(nonOwnerCatalogDesc.warnings.every((item) => !item.includes('加载模型'))).toBe(true)
    const nonOwnerModelDesc = describeModelSettingsStatus(serverWarmWarningCatalog, null, { canWarmCluster: false })
    expect(nonOwnerModelDesc.action).toBe('none')
    expect(nonOwnerModelDesc.message).not.toContain('加载模型')

    // [P1-13] Composer with settingsUnloaded + leftover draft nativeValues must NOT block send and omits unconfirmed configOptions
    const onSubmit = vi.fn().mockResolvedValue(true)
    const unloadedModelCatalog: InspectResult = {
      kind: 'catalog',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 1 },
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
        { id: 'model-b', name: 'Model B' },
      ],
    }
    const composerView = render(
      <Composer
        value="用未加载设置的模型发送"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        placeholder="输入消息"
        canSend
        sessionConfig
        contextKey="ctx-1"
        models={unloadedModelCatalog.models}
        catalog={unloadedModelCatalog}
        modelStates={{ 'model-b': { loading: false, activity: 'awaiting_worker' } }}
        modelSelection
        selectedModelId="model-b"
        onModelChange={vi.fn()}
        persistedNativeChoices={{ scope: 'ctx-1::model-b::', values: { effort: 'stale-ultra' } }}
        onEnsureModelSettings={vi.fn()}
      />,
    )
    expect(screen.queryByText(/已选的原生设置不再可用/)).toBeNull()
    const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)
    fireEvent.click(sendBtn)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce())
    expect(onSubmit.mock.calls[0][0].configOptions).toBeUndefined()
    composerView.unmount()

    // [Nit-1] NewConversationPage yields completely to Composer when settingsUnloaded is active (single status banner & button)
    const cluster = makeClusterMachine()
    const cacheKey = `${cluster.id}::antigravity::/workspace::`
    render(
      <NewConversationPage
        machines={[cluster]}
        sessions={[]}
        projects={[]}
        projectDetails={{}}
        currentUserId="owner-1"
        draft=""
        onDraftChange={vi.fn()}
        initialMachineId={cluster.id}
        initialHarnessId="antigravity"
        initialCwd="/workspace"
        initialModelId="model-b"
        onLoadProject={vi.fn()}
        inspectCache={{
          [cacheKey]: {
            result: unloadedModelCatalog,
            loading: false,
            error: '基础目录告警',
            modelStates: { 'model-b': { loading: false, error: '单模型探测失败' } },
          },
        }}
        onEnsureCatalog={vi.fn()}
        onStart={vi.fn().mockResolvedValue(true)}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )
    expect(screen.getAllByRole('button', { name: '重新读取' })).toHaveLength(1)
    expect(screen.getByText(/模型设置读取失败：单模型探测失败/)).toBeTruthy()
    expect(screen.queryByText(/模型目录读取失败：基础目录告警/)).toBeNull()
  })

  it('recovers after INSPECT_TIMEOUT without locking out the same version, keeps per-model state isolated from base refresh, and auto-reloads on readinessRevision for non-owner', async () => {
    const nonOwnerCluster = makeClusterMachine({
      ownerId: 'other-owner',
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 0, readinessRevision: 0 }],
      clusterStatus: undefined,
    })
    const project: Project = {
      id: 'proj-shared',
      name: '共享集群项目',
      ownerId: 'other-owner',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
      myRole: 'editor',
    }
    const machinesRef = { current: [nonOwnerCluster] }
    let baseAttempts = 0
    const inspectCalls: InspectInput[] = []

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      inspectCalls.push(input)
      if (input.modelId === 'model-b') {
        return {
          kind: 'catalog',
          capabilities: emptyCaps,
          catalog: { state: 'unloaded', activity: 'awaiting_credentials' },
          models: [],
        }
      }
      baseAttempts += 1
      if (baseAttempts === 1) {
        throw new ApiError('查询等待超时，请稍后重试。', 408, 'INSPECT_TIMEOUT')
      }
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [] },
          { id: 'model-b', name: 'Model B' },
        ],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'member-2', email: 'member@example.test', name: 'Member' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [project] })
      if (url.pathname.endsWith(`/projects/${project.id}`)) {
        return jsonResponse({
          project,
          members: [],
          locations: [{ id: 'loc-1', projectId: project.id, machineId: nonOwnerCluster.id, cwd: '/workspace', createdAt: '2026-12-07T00:00:00Z' }],
        })
      }
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    // Switch scope to shared project so non-owner uses the cluster machine without clusterStatus
    fireEvent.click(await screen.findByRole('button', { name: /对话范围/ }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('option', { name: /共享集群项目/ }, { timeout: 5000 }))

    // 1st attempt times out with INSPECT_TIMEOUT
    await screen.findByText(/查询等待超时/, {}, { timeout: 5000 })
    expect(baseAttempts).toBe(1)

    // [P1-7] Switch scope away and back -> same version is NOT permanently locked out after INSPECT_TIMEOUT
    fireEvent.click(screen.getByRole('button', { name: /对话范围/ }))
    fireEvent.click(screen.getByRole('option', { name: /个人对话/ }))
    fireEvent.click(screen.getByRole('button', { name: /对话范围/ }))
    fireEvent.click(screen.getByRole('option', { name: /共享集群项目/ }))
    await screen.findByRole('button', { name: /模型 Model A/ }, { timeout: 5000 })
    expect(baseAttempts).toBe(2)

    // [P1-13] Select Model B -> its per-model awaiting_credentials state is stored in modelStates['model-b']
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model B' }))
    await screen.findByText(/该模型的思考强度设置尚未读取，正在等待或同步账号池凭据/, {}, { timeout: 5000 })

    // [P1-8] Non-owner's readinessRevision bumps (with clusterStatus still omitted) -> triggers auto base refresh
    // AND base refresh must NOT erase Model B's per-model awaiting_credentials state!
    const callsBeforeReadiness = inspectCalls.length
    machinesRef.current = [
      makeClusterMachine({
        ownerId: 'other-owner',
        harnesses: [{ ...nonOwnerCluster.harnesses[0], readinessRevision: 1 }],
        clusterStatus: undefined,
      }),
    ]
    await waitFor(() => expect(inspectCalls.length).toBeGreaterThan(callsBeforeReadiness), { timeout: 6000 })
    expect(screen.getByText(/该模型的思考强度设置尚未读取，正在等待或同步账号池凭据/)).toBeTruthy()

    // Switching back to Model A shows clean ready state with NO leaked Model B status
    fireEvent.click(screen.getByRole('button', { name: /模型 Model B/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model A' }))
    expect(screen.queryByText(/正在等待或同步账号池凭据/)).toBeNull()
  }, 20_000)

  it('[P1-3] isolates live catalog, modelStates, and request ownership per sessionId on the same cluster/harness/cwd/project', async () => {
    expect(catalogCacheKey('c1', 'h1', '/repo', 'p1')).toBe('c1::h1::/repo::p1')
    expect(catalogCacheKey('c1', 'h1', '/repo', 'p1', 's1')).toBe('c1::h1::/repo::p1::session:s1')
    expect(catalogCacheKey('c1', 'h1', '/repo', 'p1', 's2')).toBe('c1::h1::/repo::p1::session:s2')

    const cluster = makeClusterMachine({
      clusterStatus: {
        desiredReplicas: 2,
        readyReplicas: 2,
        busyReplicas: 2,
        provisioningReplicas: 0,
        relayConnected: true,
        workers: [],
      },
    })
    const project: Project = {
      id: 'proj-1',
      name: '并发账号项目',
      ownerId: 'owner-1',
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
      myRole: 'owner',
    }
    const sessionPro: Session = {
      id: 'sess-pro',
      ownerId: 'owner-1',
      projectId: 'proj-1',
      machineId: cluster.id,
      harnessId: 'antigravity',
      cwd: '/workspace',
      title: '高配账号会话',
      status: 'idle',
      capabilities: baseCaps,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:02Z',
    }
    const sessionFree: Session = {
      id: 'sess-free',
      ownerId: 'owner-1',
      projectId: 'proj-1',
      machineId: cluster.id,
      harnessId: 'antigravity',
      cwd: '/workspace',
      title: '基础账号会话',
      status: 'idle',
      capabilities: baseCaps,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:01Z',
    }
    let resolvePro!: (value: InspectResult) => void
    let resolveFree!: (value: InspectResult) => void

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      if (input.sessionId === 'sess-pro') {
        return new Promise<InspectResult>((resolve) => { resolvePro = resolve })
      }
      if (input.sessionId === 'sess-free') {
        return new Promise<InspectResult>((resolve) => { resolveFree = resolve })
      }
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [{ id: 'shared-model', name: 'Shared Model', isDefault: true, configOptions: [] }],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [project] })
      if (url.pathname.endsWith(`/projects/${project.id}`)) {
        return jsonResponse({
          project,
          members: [],
          locations: [{ id: 'loc-1', projectId: project.id, machineId: cluster.id, cwd: '/workspace', createdAt: '2026-12-07T00:00:00Z' }],
        })
      }
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: [cluster] })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [sessionPro, sessionFree] })
      if (url.pathname.endsWith('/events')) return jsonResponse({ events: [], nextSequence: 0 })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    const projectSessions = within(await screen.findByRole('group', { name: `${project.name} 的会话` }, { timeout: 5000 }))

    // Open both sessions concurrently on the same (cluster, harness, cwd, project)
    fireEvent.click(await projectSessions.findByRole('button', { name: '高配账号会话' }))
    await waitFor(() => expect(resolvePro).toBeDefined(), { timeout: 5000 })

    fireEvent.click(projectSessions.getByRole('button', { name: '基础账号会话' }))
    await waitFor(() => expect(resolveFree).toBeDefined(), { timeout: 5000 })

    // Resolve both with different account-tier model lists
    await act(async () => {
      resolvePro({
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [{ id: 'pro-ultra', name: 'Pro Ultra', isDefault: true, configOptions: [] }],
      })
      resolveFree({
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [{ id: 'free-lite', name: 'Free Lite', isDefault: true, configOptions: [] }],
      })
    })

    // Active session (基础账号会话) must show Free Lite, NOT overwritten by Pro Ultra
    await screen.findByRole('button', { name: /模型 Free Lite/ }, { timeout: 5000 })
    expect(screen.queryByRole('button', { name: /Pro Ultra/ })).toBeNull()

    // Switch back to 高配账号会话 -> must show Pro Ultra, NOT overwritten by Free Lite
    fireEvent.click(projectSessions.getByRole('button', { name: '高配账号会话' }))
    await screen.findByRole('button', { name: /模型 Pro Ultra/ }, { timeout: 5000 })
    expect(screen.queryByRole('button', { name: /Free Lite/ })).toBeNull()
  }, 15_000)

  it('[P1-2] does not duplicate an in-flight auto ensureCatalog on readinessRevision jitter, and follows up only if the in-flight result was still unsettled', async () => {
    const cluster = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 0, readinessRevision: 0 }],
    })
    const machinesRef = { current: [cluster] }
    const inspectCalls: InspectInput[] = []
    let resolveFirst!: (value: InspectResult) => void

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      inspectCalls.push(input)
      if (inspectCalls.length === 1) {
        return new Promise<InspectResult>((resolve) => { resolveFirst = resolve })
      }
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 1 },
        models: [{ id: 'model-settled', name: 'Model Settled', isDefault: true, configOptions: [] }],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    await waitFor(() => expect(inspectCalls).toHaveLength(1), { timeout: 5000 })

    // While first probe is still in flight (e.g. A1 lease push+probe), 3s poll reports readinessRevision: 1 with catalogRevision still 0
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 0, readinessRevision: 1 }],
      }),
    ]
    await act(async () => {
      await new Promise((done) => setTimeout(done, 3300))
    })
    // Must NOT preempt or send a duplicate request while in flight
    expect(inspectCalls).toHaveLength(1)

    // When the in-flight probe succeeds with ready models, no redundant follow-up request is sent
    await act(async () => {
      resolveFirst({
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 0 },
        models: [{ id: 'model-from-first', name: 'Model From First', isDefault: true, configOptions: [] }],
      })
      await Promise.resolve()
    })
    await screen.findByRole('button', { name: /模型 Model From First/ }, { timeout: 5000 })
    expect(inspectCalls).toHaveLength(1)
  }, 15_000)

  it('[P1-2] triggers one follow-up auto convergence when an in-flight auto probe with pendingFollowup settles as stale/idle', async () => {
    const cluster = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 1, readinessRevision: 0 }],
    })
    const machinesRef = { current: [cluster] }
    const inspectCalls: InspectInput[] = []
    let resolveFirst!: (value: InspectResult) => void

    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      inspectCalls.push(input)
      if (inspectCalls.length === 1) {
        return new Promise<InspectResult>((resolve) => { resolveFirst = resolve })
      }
      return {
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'ready', activity: 'idle', revision: 2 },
        models: [{ id: 'model-fresh', name: 'Model Fresh', isDefault: true, configOptions: [] }],
      }
    })

    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    await waitFor(() => expect(inspectCalls).toHaveLength(1), { timeout: 5000 })

    // Mid-flight readinessRevision bumps (e.g. account rotation completed), queued as pendingFollowup without preempting
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 1, readinessRevision: 1 }],
      }),
    ]
    await act(async () => {
      await new Promise((done) => setTimeout(done, 3300))
    })
    expect(inspectCalls).toHaveLength(1)

    // In-flight probe settles as stale/idle -> must fire one follow-up auto fetch and converge to Model Fresh
    await act(async () => {
      resolveFirst({
        kind: 'catalog',
        harnessKey: 'acp:antigravity',
        capabilities: modelCaps,
        catalog: { state: 'stale', activity: 'idle', revision: 1 },
        models: [{ id: 'model-stale', name: 'Model Stale', isDefault: true, configOptions: [] }],
      })
      await Promise.resolve()
    })
    await screen.findByRole('button', { name: /模型 Model Fresh/ }, { timeout: 5000 })
    expect(inspectCalls).toHaveLength(2)
    expect(inspectCalls[1]).toMatchObject({ kind: 'catalog', refreshPolicy: 'auto' })
  }, 15_000)

  it('[P1-6] preserves per-model failure state even when response carries lastGood cached configOptions, without polluting base catalog or other models', async () => {
    const effortA: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'medium',
      options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }],
    }
    const effortB: NativeConfigOption = {
      id: 'thought_level',
      name: '思考强度',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
    }

    // 1. Unit assertion: mergeModelCatalogResult keeps base catalog clean on per-model failed response that still carries cached configOptions
    const baseReady: InspectResult = {
      kind: 'catalog',
      harnessKey: 'acp:antigravity',
      capabilities: modelCaps,
      catalog: { state: 'ready', activity: 'idle', revision: 2, modelId: 'model-a', fetchedAt: '2026-12-07T00:00:00Z' },
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
        { id: 'model-b', name: 'Model B', configOptions: [effortB] },
      ],
    }
    const failedModelBWithLastGood: InspectResult = {
      kind: 'catalog',
      harnessKey: 'acp:antigravity',
      capabilities: modelCaps,
      catalog: { state: 'stale', activity: 'failed', errorCode: 'timeout', error: 'model-b probe timed out', modelId: 'model-b', revision: 2 },
      configOptions: [effortB],
      models: [
        { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
        { id: 'model-b', name: 'Model B', configOptions: [effortB] },
      ],
    }
    const merged = mergeModelCatalogResult(baseReady, failedModelBWithLastGood, 'model-b')
    expect(merged.catalog).toEqual(baseReady.catalog)
    expect(merged.models?.find((m) => m.id === 'model-b')?.configOptions).toEqual([effortB])

    // 2. End-to-end App flow: model-b starts unloaded -> first auto fetch fails with lastGood cached effortB ->
    // modelStates['model-b'] retains timeout failure, effortB picker stays usable, M1 revision bump does NOT wipe M2's failure,
    // and switching back to model-a is clean!
    const cluster = makeClusterMachine({
      harnesses: [{ id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: baseCaps, catalogRevision: 2 }],
    })
    const machinesRef = { current: [cluster] }
    let baseCalls = 0
    vi.spyOn(PlatformApi.prototype, 'inspectAndWait').mockImplementation(async (_machineId, _harnessId, input) => {
      if (input.kind !== 'catalog') return { kind: input.kind, capabilities: emptyCaps }
      if (input.modelId === 'model-b') {
        return failedModelBWithLastGood
      }
      baseCalls += 1
      if (baseCalls >= 2) {
        // Shared catalogRevision bumped to 3 because M1 was updated; M2 still carries its old cached effortB
        return {
          ...baseReady,
          catalog: { ...baseReady.catalog!, revision: 3 },
          models: [
            { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
            { id: 'model-b', name: 'Model B', configOptions: [effortB] },
          ],
        }
      }
      return {
        ...baseReady,
        models: [
          { id: 'model-a', name: 'Model A', isDefault: true, configOptions: [effortA] },
          { id: 'model-b', name: 'Model B' },
        ],
      }
    })
    const fetcher = vi.fn(async (input: string) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/auth/status')) return jsonResponse({ setupRequired: false, registration: 'invitation', loginMethods: ['password'] })
      if (url.pathname.endsWith('/auth/me')) return jsonResponse({ user: { id: 'owner-1', email: 'owner@example.test', name: 'Owner' }, csrfToken: 'csrf-1' })
      if (url.pathname.endsWith('/projects')) return jsonResponse({ projects: [] })
      if (url.pathname.endsWith('/machines')) return jsonResponse({ machines: machinesRef.current })
      if (url.pathname.endsWith('/sessions')) return jsonResponse({ sessions: [] })
      if (url.pathname.endsWith('/preferences/model-pins')) return jsonResponse({ version: 1, modelPins: {} })
      return jsonResponse({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)

    render(<App />)
    await screen.findByRole('button', { name: '模型 Model A · Medium' }, { timeout: 5000 })

    // Switch to Model B -> response carries cached effortB + activity: failed / errorCode: timeout
    fireEvent.click(screen.getByRole('button', { name: /模型 Model A/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model B' }))

    // Model B shows BOTH its cached effortB summary AND its preserved per-model failure banner
    await screen.findByText(/读取模型目录超时.*已保留上次缓存：model-b probe timed out/, {}, { timeout: 5000 })
    expect(screen.getByRole('button', { name: '模型 Model B · High' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '重新读取' })).toHaveLength(1)

    // M1 backfill bumps shared catalogRevision to 3 -> auto base refresh runs, but Model B's failure banner MUST stay preserved!
    machinesRef.current = [
      makeClusterMachine({
        harnesses: [{ ...cluster.harnesses[0], catalogRevision: 3 }],
      }),
    ]
    await waitFor(() => expect(baseCalls).toBeGreaterThanOrEqual(2), { timeout: 6000 })
    expect(screen.getByText(/读取模型目录超时.*已保留上次缓存：model-b probe timed out/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '模型 Model B · High' })).toBeTruthy()

    // Switch back to Model A -> base catalog was NOT polluted; Model A shows clean Medium with zero error banner
    fireEvent.click(screen.getByRole('button', { name: /模型 Model B/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model A' }))
    expect(screen.getByRole('button', { name: '模型 Model A · Medium' })).toBeTruthy()
    expect(screen.queryByText(/model-b probe timed out/)).toBeNull()

    // Base force refresh (via Devices -> Harness -> 刷新模型与设置) re-probes Model A only while Model B keeps old cached effortB:
    // Model B's per-model failure state MUST stay preserved instead of being wiped wholesale!
    const prunedAfterForceBase = pruneModelStatesAfterBase(
      {
        'model-a': { loading: false, activity: 'failed', errorCode: 'timeout', error: 'old model-a error' },
        'model-b': { loading: false, activity: 'failed', errorCode: 'timeout', error: 'model-b probe timed out' },
        'model-removed': { loading: false, activity: 'failed', errorCode: 'timeout', error: 'gone' },
      },
      baseReady,
      {
        ...baseReady,
        catalog: { state: 'ready', activity: 'idle', modelId: 'model-a', revision: 4 },
      },
      {
        ...baseReady,
        catalog: { state: 'ready', activity: 'idle', modelId: 'model-a', revision: 4 },
      },
      true,
    )
    expect(prunedAfterForceBase).toEqual({
      'model-b': { loading: false, activity: 'failed', errorCode: 'timeout', error: 'model-b probe timed out' },
    })

    // End-to-end check: trigger Devices -> Harness explicit base force refresh, then switch back to Model B
    fireEvent.click(screen.getByRole('button', { name: '设备' }))
    fireEvent.click(await screen.findByRole('button', { name: '弹性集群' }, { timeout: 5000 }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Harness' }, { timeout: 5000 }))
    const refreshBtn = await screen.findByRole('button', { name: '刷新模型与设置' }, { timeout: 5000 })
    await waitFor(() => expect((refreshBtn as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 })
    fireEvent.click(refreshBtn)
    await waitFor(() => expect(baseCalls).toBeGreaterThanOrEqual(4), { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: '工作区' }))
    fireEvent.click(screen.getByRole('button', { name: /模型 .*Model A/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('button', { name: '选择模型 Model B' }))
    expect(screen.getByText(/读取模型目录超时.*已保留上次缓存：model-b probe timed out/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '模型 Model B · High' })).toBeTruthy()
  }, 20_000)
})
