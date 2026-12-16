import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi, parseMachine } from './api'
import { parseRemoteOperation, parseRemoteQueryResult, parseRemoteSession, parseRemoteSettings, parseRemoteDeleted, remoteStreamUrl, RemoteContractError } from './remote-contract'
import { buildRemoteWindowUrl, parseRemoteResource, parseRemoteWindow } from './remote-navigation'
import { createWorkspaceState, openResource, panesOf, activeWorkspace, splitPane, findRemoteView, dockResourceAtPane, workspaceTitleResource } from './workspace-state'
import { parseAndValidateWorkspaceDrag, serializeWorkspaceDrag } from './workspace-window-sync'
import { findRemoteWorkload, mergeRemoteSessions, reconcileRemoteSessions } from './use-remote-workspace'
import { remoteSessionLabel } from './remote-session-label'

const stamp = '2026-11-29T12:00:00.123456789Z'
const session = { id: 'remote-1', deviceId: 'nas', deviceName: 'NAS', kind: 'ssh', executorMachineId: 'node-1', instanceId: 'instance-1', epoch: 1, title: 'NAS', status: 'connecting', createdAt: stamp, updatedAt: stamp }
const binding = { expectedDeviceVersion: 1, expectedSettingsVersion: 2, executorMachineId: 'node-1', expectedInstanceId: 'instance-1' }
const counts = { pods: 2, workloads: 1, totalContainers: 3, runningContainers: 2, readyContainers: 1 }
const target = { kind: 'Deployment', namespace: 'ns', name: 'api', uid: 'uid-1', resourceVersion: 'rv-1' }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
function authenticated(origin = 'http://127.0.0.1:24002') { const api = new PlatformApi(origin); vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' }); return api }

describe('public remote DTO boundaries', () => {
  it('accepts version-zero settings and connecting metadata without inventing a live connection', () => {
    expect(parseRemoteSettings({ settings: { deviceId: 'nas', version: 0 } })).toEqual({ deviceId: 'nas', version: 0 })
    expect(parseRemoteSession(session).status).toBe('connecting')
    expect(() => parseRemoteSession({ ...session, kind: 'kubernetes_exec' })).toThrow(RemoteContractError)
    expect(parseRemoteSession({ ...session, kind: 'kubernetes_logs', target: { namespace: 'ns', podName: 'api', podUid: 'pod-uid', container: 'web' }, status: 'closed' }).status).toBe('closed')
  })
  it.each([{ epoch: 0 }, { epoch: 1.5 }, { epoch: Number.MAX_SAFE_INTEGER + 1 }, { id: '../x' }, { status: 'running' }, { createdAt: '2026-02-30T00:00:00Z' }, { updatedAt: '0001-01-01T00:00:00Z' }, { credential: { secret: 'synthetic' } }])('rejects invalid session fields %j', patch => {
    expect(() => parseRemoteSession({ ...session, ...patch })).toThrow(RemoteContractError)
  })
  it('exposes totals only from a complete overview, preserving actual zero values', () => {
    const operation = { id: 'op', deviceId: 'nas', kind: 'overview', status: 'succeeded', createdAt: stamp, updatedAt: stamp, result: { sampledAt: stamp, partial: false, counts } }
    expect(parseRemoteOperation({ operation }).result).toMatchObject({ counts })
    expect(parseRemoteQueryResult({ sampledAt: stamp, partial: false, counts: { pods: 0, workloads: 0, totalContainers: 0, runningContainers: 0, readyContainers: 0 } }).counts?.totalContainers).toBe(0)
    for (const result of [{ ...operation.result, partial: true }, { ...operation.result, nextContinue: 'cursor' }, { ...operation.result, counts: { ...counts, readyContainers: 4 } }]) expect(() => parseRemoteOperation({ operation: { ...operation, result } })).toThrow(RemoteContractError)
    expect(() => parseRemoteOperation({ operation: { ...operation, kind: 'pods' } })).toThrow(RemoteContractError)
    expect(parseRemoteQueryResult({ sampledAt: stamp, partial: true }).counts).toBeUndefined()
  })
  it('rejects secret-bearing and unbounded query responses and preserves pod identity', () => {
    expect(() => parseRemoteQueryResult({ sampledAt: stamp, partial: false, nodes: Array(201).fill({}) })).toThrow()
    expect(() => parseRemoteQueryResult({ sampledAt: stamp, partial: false, unknown: { token: 'synthetic' } })).toThrow()
    const pod = { name: 'api', namespace: 'ns', uid: 'uid-pod', resourceVersion: '9', phase: 'Running', readyContainers: 1, totalContainers: 1, restartCount: 0, containers: [{ name: 'web', state: 'running', ready: true, restartCount: 0 }] }
    expect(parseRemoteQueryResult({ sampledAt: stamp, partial: false, pods: [pod] }).pods?.[0]).toMatchObject(pod)
    expect(() => parseRemoteOperation({ operation: { id: 'op', deviceId: 'nas', kind: 'scale', status: 'pending', createdAt: stamp, updatedAt: stamp, result: { accepted: true, target, replicas: 2 } } })).toThrow()
  })
  it('parses optional relay capability without changing old Node compatibility', () => {
    const machine = { id: 'node', name: 'Node', os: 'linux', arch: 'amd64', version: '1', instanceId: 'i', capacity: 1, roots: [], harnesses: [], lastSeen: stamp, online: true, revoked: false }
    expect(parseMachine(machine).remoteRelay).toBeUndefined()
    expect(parseMachine({ ...machine, remoteRelay: { connected: true, protocolVersion: 1 } }).remoteRelay?.connected).toBe(true)
    expect(() => parseMachine({ ...machine, remoteRelay: { connected: true, protocolVersion: 2 } })).toThrow(ApiError)
  })
})

describe('remote transport and owner-cookie API', () => {
  it('validates deletion receipts against the exact id/epoch and reuses an uncertain attempt key', async () => {
    const writes: RequestInit[] = [], api = authenticated()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { writes.push(init); if (writes.length === 1) throw new TypeError('lost response'); return json({ deleted: { id: 'remote-1', epoch: 1, deletedAt: stamp } }) }))
    await expect(api.deleteRemoteSession('remote-1', 1)).rejects.toThrow()
    await expect(api.deleteRemoteSession('remote-1', 1)).resolves.toEqual({ id: 'remote-1', epoch: 1, deletedAt: stamp })
    expect(writes[0].body).toBe('{"expectedEpoch":1}')
    expect((writes[0].headers as Record<string, string>)['Idempotency-Key']).toBe((writes[1].headers as Record<string, string>)['Idempotency-Key'])
    expect(writes[1].credentials).toBe('include')
    for (const deleted of [{ id: 'other', epoch: 1, deletedAt: stamp }, { id: 'remote-1', epoch: 2, deletedAt: stamp }]) {
      vi.stubGlobal('fetch', vi.fn(async () => json({ deleted })))
      await expect(api.deleteRemoteSession('remote-1', 1)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
    for (const patch of [{ epoch: 0 }, { epoch: 1.5 }, { deletedAt: '2026-02-30T00:00:00Z' }, { password: 'synthetic' }]) expect(() => parseRemoteDeleted({ deleted: { id: 'remote-1', epoch: 1, deletedAt: stamp, ...patch } })).toThrow()
  })
  it('does not deliver invalid deletion inputs or automatically reopen a deleted create receipt', async () => {
    const api = authenticated(), fetcher = vi.fn(async () => json({ error: { code: 'REMOTE_SESSION_DELETED', message: '会话记录已删除，请显式新建。' } }, 410))
    vi.stubGlobal('fetch', fetcher)
    for (const epoch of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) await expect(api.deleteRemoteSession('remote-1', epoch)).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(api.openRemoteSession('nas', { ...binding, kind: 'ssh' })).rejects.toMatchObject({ code: 'REMOTE_SESSION_DELETED', status: 410 })
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('uses the API origin for same-origin WS and never serializes tickets into a URL', () => {
    expect(remoteStreamUrl('http://127.0.0.1:24002', 'remote-1')).toBe('ws://127.0.0.1:24002/api/v1/remote-sessions/remote-1/stream')
    expect(remoteStreamUrl('https://workspace.example.test', 'remote-1')).toContain('wss://workspace.example.test/')
    expect(() => remoteStreamUrl('http://nas.example.test', 'remote-1')).toThrow(/HTTPS/)
    expect(() => remoteStreamUrl('https://workspace.example.test', '../foreign')).toThrow()
  })
  it('blocks legacy and nonloopback insecure remote requests before network access', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    await expect(new PlatformApi('http://127.0.0.1:24002', 'synthetic').remoteSessions()).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(authenticated('http://nas.example.test').remoteSettings('nas')).rejects.toMatchObject({ code: 'TLS_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('keeps the idempotency key/body after a lost create response and sends only selected snapshot fields', async () => {
    const writes: RequestInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { if (url.endsWith('/auth/me')) return json({ user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, csrfToken: 'synthetic' }); writes.push(init!); if (writes.length === 1) throw new TypeError('lost'); return json({ session }, 202) }))
    const api = new PlatformApi(); await api.me()
    const input = { ...binding, kind: 'ssh' as const, cols: 80, rows: 24 }
    await expect(api.openRemoteSession('nas', input)).rejects.toThrow()
    await expect(api.openRemoteSession('nas', input)).resolves.toMatchObject({ status: 'connecting' })
    expect(writes).toHaveLength(2); expect(writes[0].body).toBe(writes[1].body)
    expect((writes[0].headers as Record<string, string>)['Idempotency-Key']).toBe((writes[1].headers as Record<string, string>)['Idempotency-Key'])
    expect(JSON.parse(String(writes[0].body))).toEqual(input); expect(writes[0].credentials).toBe('include')
  })
  it('requires exact-version supported actions and explicit zero scaling before a POST', async () => {
    const api = authenticated(), fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    for (const input of [{ action: 'scale' as const, target, replicas: 0 }, { action: 'scale' as const, target: { ...target, kind: 'DaemonSet' }, replicas: 2 }, { action: 'restart' as const, target: { ...target, resourceVersion: undefined } }]) await expect(api.actKubernetes('nas', { ...binding, ...input })).rejects.toMatchObject({ code: 'INVALID_REMOTE_ACTION' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('obtains a fresh single-use attach ticket without caching it as a stable create reply', async () => {
    const writes: RequestInit[] = []; let next = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/auth/me') ? json({ user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, csrfToken: 'synthetic' }) : (writes.push(init!), json({ ticket: `synthetic-${++next}`, epoch: 1, expiresAt: new Date(Date.now() + 25_000).toISOString() }))))
    const api = new PlatformApi(); await api.me()
    expect((await api.attachRemoteSession('remote-1', 1)).ticket).not.toBe((await api.attachRemoteSession('remote-1', 1)).ticket)
    expect((writes[0].headers as Record<string, string>)['Idempotency-Key']).not.toBe((writes[1].headers as Record<string, string>)['Idempotency-Key'])
    expect(String(writes[0].body)).toBe('{"expectedEpoch":1}')
  })
})

describe('typed workspace resources retain existing layout semantics', () => {
  it('names cluster-led split tabs after the focused scope while preserving existing Agent tab names', () => {
    const cluster = { kind: 'kubernetes' as const, deviceId: 'nas' }, namespace = { ...cluster, namespace: 'ns' }, workload = { ...namespace, target }
    let state = openResource(createWorkspaceState(), cluster)
    state = openResource(state, namespace, 'right')
    expect(workspaceTitleResource(activeWorkspace(state))).toEqual(namespace)
    state = openResource(state, workload)
    expect(workspaceTitleResource(activeWorkspace(state))).toEqual(workload)
    const tab = activeWorkspace(state)
    expect(workspaceTitleResource({ ...tab, focusedPaneId: panesOf(tab.root)[0].id })).toEqual(workload)
    state = openResource(createWorkspaceState(), namespace, 'right')
    expect(workspaceTitleResource(activeWorkspace(state))).toEqual({ kind: 'new' })
  })
  it('splits/focuses the same terminal reference without representing a new process', () => {
    const resource = { kind: 'terminal' as const, sessionId: 'remote-1' }
    let state = openResource(createWorkspaceState(), resource)
    const original = panesOf(activeWorkspace(state).root)[0]
    state = splitPane(state, original.id, 'horizontal')
    expect(panesOf(activeWorkspace(state).root).map(item => item.resource)).toEqual([resource, resource])
    expect(findRemoteView(state, resource)).toBeTruthy()
    const unchanged = dockResourceAtPane(state, resource, original.id, 'center')
    expect(panesOf(activeWorkspace(unchanged).root)).toHaveLength(2)
  })
  it('validates account-scoped drag and independent-window resource references, excluding credentials', () => {
    const resource = { kind: 'kubernetes' as const, deviceId: 'nas', namespace: 'ns', target }
    const raw = serializeWorkspaceDrag({ version: 1, instanceId: 'page', accountScope: 'account', source: { kind: 'rail-resource', resource } })
    expect(parseAndValidateWorkspaceDrag(raw, 'page', 'account').ok).toBe(true)
    expect(parseAndValidateWorkspaceDrag(raw, 'page', 'foreign').ok).toBe(false)
    const url = buildRemoteWindowUrl('https://workspace.example.test/?old=1#old', resource)
    expect(parseRemoteWindow(new URL(url).search).resource).toEqual(resource)
    expect(new URL(url).hash).toBe('')
    expect(parseRemoteWindow('?view=remote&resource=%7B%22kind%22%3A%22ssh%22%7D').invalid).toBe(true)
    expect(() => parseRemoteResource({ ...resource, target: { ...target, namespace: 'foreign' } })).toThrow()
  })
  it('never regresses an active/terminal status from an older list or prior epoch', () => {
    const current = parseRemoteSession({ ...session, status: 'active' })
    expect(mergeRemoteSessions([current], [parseRemoteSession(session)])[0].status).toBe('active')
    expect(mergeRemoteSessions([{ ...current, status: 'closed' }], [current])[0].status).toBe('closed')
    expect(mergeRemoteSessions([{ ...current, status: 'closed' }], [{ ...current, epoch: 2 }])[0].epoch).toBe(2)
  })
  it('labels legacy and long-name terminal siblings distinctly without discarding their identities', () => {
    const first = parseRemoteSession({ ...session, id: 'one', title: 'Long NAS name without a legacy number' }), second = { ...first, id: 'two', createdAt: '2026-11-29T12:01:00Z' }
    expect(remoteSessionLabel(first)).toBe('终端 one'); expect(remoteSessionLabel(second)).toBe('终端 two')
    expect(first.title).toBe('Long NAS name without a legacy number')
    expect(remoteSessionLabel({ ...first, title: 'NAS · 终端 3' })).toBe('终端 3')
    expect(remoteSessionLabel({ ...second, title: 'NAS · 终端 9' })).toBe('终端 9')
    expect(remoteSessionLabel({ ...second, kind: 'kubernetes_logs', title: 'NAS · 日志 4' })).toBe('日志 4')
    expect(remoteSessionLabel({ ...second, kind: 'kubernetes_logs', title: 'NAS · 终端 9' })).toBe('日志 two')
  })
  it('treats lists as authoritative while preserving post-request local changes and fencing removed records', () => {
    const known = parseRemoteSession(session), added = { ...known, id: 'new' }, failed = { ...known, status: 'failed' as const }
    const result = reconcileRemoteSessions([known, added], [], new Set(['new']), new Set())
    expect(result.sessions).toEqual([added]); expect(result.deleted.has(known.id)).toBe(true)
    expect(reconcileRemoteSessions(result.sessions, [known, added], new Set(), result.deleted).sessions).toEqual([added])
    expect(reconcileRemoteSessions([failed], [known], new Set(), new Set()).sessions[0].status).toBe('failed')
  })
  it('locates the exact workload on later pages and bounds missing/repeated pagination', async () => {
    const read = vi.fn().mockResolvedValueOnce({ sampledAt: stamp, partial: true, nextContinue: 'next', workloads: [] }).mockResolvedValueOnce({ sampledAt: stamp, partial: false, workloads: [{ ...target, resourceVersion: 'new', desiredReplicas: 3, readyReplicas: 2, availableReplicas: 2 }] })
    expect((await findRemoteWorkload(target, read)).resourceVersion).toBe('new'); expect(read.mock.calls).toEqual([[undefined], ['next']])
    const loop = vi.fn(async () => ({ sampledAt: stamp, partial: true, nextContinue: 'same' }))
    await expect(findRemoteWorkload(target, loop)).rejects.toThrow(/没有继续前进/); expect(loop).toHaveBeenCalledTimes(2)
    let page = 0; const bounded = vi.fn(async () => ({ sampledAt: stamp, partial: true, nextContinue: `page-${++page}` }))
    await expect(findRemoteWorkload(target, bounded)).rejects.toThrow(/20 页/); expect(bounded).toHaveBeenCalledTimes(20)
    await expect(findRemoteWorkload(target, async () => ({ sampledAt: stamp, partial: true }))).rejects.toThrow(/不完整/)
  })
})
