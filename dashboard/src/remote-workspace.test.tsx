import { StrictMode } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { DeviceProfile } from './device-resource-contract'
import type { Machine, Project } from './types'
import type { KubeWorkload, RemoteOperation, RemoteSession } from './remote-contract'
import { findRemoteWorkload, useRemoteWorkspace, remoteQueryKey } from './use-remote-workspace'
import type { RemoteWorkspace } from './use-remote-workspace'
import { KubernetesPane, NamespaceBranch, WorkloadRow } from './kubernetes-workspace'
import { RemoteSessionPane } from './remote-session-pane'
import { RemoteResourceTree } from './remote-resource-tree'
import { RemoteSessionActions } from './remote-session-actions'
import { RemoteDialogs } from './remote-settings'
import { WorkspaceRail } from './workspace-rail'
import { WorkspaceCanvas } from './workspace-canvas'
import { activeWorkspace, createWorkspaceState, openResource, panesOf, splitPane } from './workspace-state'

vi.mock('./remote-terminal', () => ({ default: () => <div>Terminal renderer</div> }))
const date = '2026-11-29T00:00:00Z'
const limits = { maxAssetBytes: 16777216, maxConfigurationBytes: 262144, maxAccountBytes: 268435456, maxAssets: 1000, maxConfigurations: 1000 }
const device: DeviceProfile = { id: 'nas', type: 'kubernetes', name: 'NAS k3s', endpoint: 'https://cluster.example.test', version: 1, createdAt: date, updatedAt: date }
const ssh: DeviceProfile = { ...device, id: 'ssh-device', name: 'SSH example', type: 'ssh', endpoint: 'ssh://example.test:22' }
const machine: Machine = { id: 'node', ownerId: 'owner', name: 'Executor', os: 'linux', arch: 'amd64', version: '1', instanceId: 'instance', capacity: 1, roots: [], harnesses: [], lastSeen: date, online: true, revoked: false, remoteRelay: { connected: true, protocolVersion: 1 } }
const session: RemoteSession = { id: 'remote', deviceId: 'nas', deviceName: 'NAS', title: 'NAS terminal', kind: 'ssh', executorMachineId: 'node', instanceId: 'instance', epoch: 1, status: 'active', createdAt: date, updatedAt: date }
const workload: KubeWorkload = { name: 'api', namespace: 'ns', uid: 'uid-api', resourceVersion: 'rv-1', kind: 'Deployment', desiredReplicas: 2, readyReplicas: 2, availableReplicas: 2 }
const target = { kind: workload.kind, namespace: 'ns', name: workload.name, uid: workload.uid, resourceVersion: workload.resourceVersion }
const complete = { sampledAt: date, partial: false, workloads: [workload] }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
function setupApi() {
  const api = new PlatformApi(), actor = { id: 'owner', key: 'owner:1' }
  vi.spyOn(api, 'currentUser', 'get').mockImplementation(() => ({ id: actor.id, name: 'Owner', email: 'owner@example.test' }))
  vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => actor.key)
  vi.spyOn(api, 'deviceResources').mockResolvedValue({ entries: [device], limits })
  vi.spyOn(api, 'remoteSessions').mockResolvedValue([])
  vi.spyOn(api, 'remoteSettings').mockResolvedValue({ deviceId: device.id, version: 1, executorMachineId: machine.id })
  return { api, actor }
}
function mockRemote(overrides: Partial<RemoteWorkspace> = {}): RemoteWorkspace {
  const { api } = setupApi()
  return { api, identity: 'owner:1', enabled: true, devices: [device], sessions: [session], loaded: true, error: undefined, settings: {}, queries: {}, setup: null, trust: null, dirty: false,
    eligible: () => [machine], updateSession: vi.fn(), isDeleted: () => false, deleteSession: vi.fn(async () => {}), endSession: vi.fn(async () => {}), readSettings: vi.fn(async () => ({ deviceId: 'nas', version: 1 })), saveSettings: vi.fn(async () => {}), approveTrust: vi.fn(async () => {}), start: vi.fn(async () => session),
    query: vi.fn(async () => complete), action: vi.fn(async () => ({ id: 'op', deviceId: 'nas', kind: 'scale', status: 'succeeded' as const, createdAt: date, updatedAt: date, result: { accepted: true as const, target, replicas: 3 } })),
    refresh: vi.fn(), configure: vi.fn(), setTrust: vi.fn(), markDirty: vi.fn(), closeSetup: vi.fn(), closeTrust: vi.fn(), ...overrides }
}
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('account-scoped remote workspace runtime', () => {
  it('rejects a prior client updater even when the new API has the same identity key', async () => {
    const first = setupApi(), second = setupApi(), list = deferred<RemoteSession[]>(), ended = { ...session, status: 'closed' as const }
    vi.mocked(second.api.remoteSessions).mockResolvedValueOnce([ended]).mockReturnValueOnce(list.promise)
    const view = renderHook(({ api }) => useRemoteWorkspace(api, [machine], true), { initialProps: { api: first.api } })
    await waitFor(() => expect(view.result.current.loaded).toBe(true)); const oldUpdate = view.result.current.updateSession
    view.rerender({ api: second.api }); await waitFor(() => expect(view.result.current.sessions).toEqual([ended]))
    act(() => view.result.current.refresh()); await waitFor(() => expect(second.api.remoteSessions).toHaveBeenCalledTimes(2))
    act(() => oldUpdate(ended))
    await act(async () => { list.resolve([]); await list.promise })
    await waitFor(() => expect(view.result.current.isDeleted(ended.id)).toBe(true))
    const other = { ...ended, id: 'second-client' }; act(() => view.result.current.updateSession(other)); expect(view.result.current.sessions).toEqual([other])
  })
  it('keeps failed deletions in the list, fences late poll/WS data after success, and leaves other sessions intact', async () => {
    const { api } = setupApi(), ended = { ...session, status: 'closed' as const }, other = { ...session, id: 'other' }, old = deferred<RemoteSession[]>()
    vi.mocked(api.remoteSessions).mockResolvedValueOnce([ended, other]).mockReturnValueOnce(old.promise)
    const remove = vi.spyOn(api, 'deleteRemoteSession').mockRejectedValueOnce(new ApiError('拒绝删除', 409, 'SESSION_ACTIVE')).mockResolvedValue({ id: ended.id, epoch: 1, deletedAt: date })
    const close = vi.spyOn(api, 'closeRemoteSession')
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true))
    await waitFor(() => expect(view.result.current.sessions).toHaveLength(2))
    await act(async () => { await expect(view.result.current.deleteSession(other)).rejects.toMatchObject({ code: 'SESSION_ACTIVE' }) })
    expect(remove).not.toHaveBeenCalled()
    await act(async () => { await expect(view.result.current.deleteSession(ended)).rejects.toMatchObject({ code: 'SESSION_ACTIVE' }) })
    expect(view.result.current.sessions).toHaveLength(2); expect(view.result.current.isDeleted(ended.id)).toBe(false)
    act(() => view.result.current.refresh()); await waitFor(() => expect(api.remoteSessions).toHaveBeenCalledTimes(2))
    await act(async () => { await view.result.current.deleteSession(ended) })
    await act(async () => { old.resolve([ended, other]); await old.promise; view.result.current.updateSession(ended) })
    expect(view.result.current.sessions.map(item => item.id)).toEqual(['other']); expect(view.result.current.isDeleted(ended.id)).toBe(true)
    expect(close).not.toHaveBeenCalled(); expect(remove).toHaveBeenLastCalledWith(ended.id, ended.epoch, expect.any(AbortSignal))
  })
  it('fences late callbacks after an authoritative list observes deletion in another window', async () => {
    const { api } = setupApi(), ended = { ...session, status: 'lost' as const }
    vi.mocked(api.remoteSessions).mockResolvedValueOnce([ended]).mockResolvedValue([])
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true))
    await waitFor(() => expect(view.result.current.sessions).toHaveLength(1))
    act(() => view.result.current.refresh()); await waitFor(() => expect(view.result.current.isDeleted(ended.id)).toBe(true))
    act(() => view.result.current.updateSession(ended))
    expect(view.result.current.sessions).toEqual([])
  })
  it('preserves a session created after a list request started and ignores a deletion result from the prior account', async () => {
    const { api, actor } = setupApi(), list = deferred<RemoteSession[]>(), deleted = deferred<{ id: string; epoch: number; deletedAt: string }>(), ended = { ...session, status: 'closed' as const }
    vi.mocked(api.remoteSessions).mockReturnValueOnce(list.promise).mockResolvedValue([ended])
    vi.spyOn(api, 'openRemoteSession').mockResolvedValue(ended)
    vi.spyOn(api, 'deleteRemoteSession').mockReturnValue(deleted.promise)
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true))
    await waitFor(() => expect(api.remoteSessions).toHaveBeenCalledOnce())
    await act(async () => { await view.result.current.start(device, 'ssh'); list.resolve([]); await list.promise })
    expect(view.result.current.sessions).toEqual([ended])
    let outcome!: Promise<string>
    act(() => { outcome = view.result.current.deleteSession(ended).then(() => 'unexpected', error => error.name) })
    actor.id = 'other-owner'; actor.key = 'other-owner:2'; view.rerender()
    await waitFor(() => expect(view.result.current.sessions).toEqual([ended]))
    await act(async () => { deleted.resolve({ id: ended.id, epoch: 1, deletedAt: date }); expect(await outcome).toBe('AbortError') })
    expect(view.result.current.isDeleted(ended.id)).toBe(false); expect(view.result.current.sessions).toEqual([ended])
  })
  it('only loads metadata on StrictMode mount; a single explicit start creates one server session', async () => {
    const { api } = setupApi(), create = vi.spyOn(api, 'openRemoteSession').mockResolvedValue({ ...session, status: 'connecting' }), close = vi.spyOn(api, 'closeRemoteSession')
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true), { wrapper: StrictMode })
    await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    expect(create).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
    await act(async () => { await view.result.current.start({ ...device, type: 'ssh' }, 'ssh') })
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0][1]).toMatchObject({ kind: 'ssh', expectedDeviceVersion: 1, expectedSettingsVersion: 1, executorMachineId: 'node', expectedInstanceId: 'instance' })
    expect(view.result.current.sessions[0].status).toBe('connecting')
    view.unmount(); expect(close).not.toHaveBeenCalled()
  })
  it('requires explicit executor configuration without falling back to the Controller or another Node', async () => {
    const { api } = setupApi(), create = vi.spyOn(api, 'openRemoteSession')
    vi.mocked(api.remoteSettings).mockResolvedValue({ deviceId: device.id, version: 0 })
    const view = renderHook(() => useRemoteWorkspace(api, [{ ...machine, remoteRelay: undefined }], true))
    await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    await act(async () => { await expect(view.result.current.start(device, 'kubernetes_exec', { namespace: 'ns', podName: 'pod', podUid: 'uid', container: 'web' })).rejects.toMatchObject({ code: 'REMOTE_SETUP_REQUIRED' }) })
    expect(view.result.current.setup?.id).toBe(device.id); expect(view.result.current.eligible()).toHaveLength(0); expect(create).not.toHaveBeenCalled()
  })
  it('coalesces reads and discards a late result after an account change', async () => {
    const { api, actor } = setupApi(), first = deferred<RemoteOperation>(), second = deferred<RemoteOperation>()
    const query = vi.spyOn(api, 'queryKubernetes').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true))
    await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    let reads!: Promise<unknown[]>
    await act(async () => { reads = Promise.all([view.result.current.query(device, 'workloads', 'ns'), view.result.current.query(device, 'workloads', 'ns')]); await Promise.resolve() })
    await waitFor(() => expect(query).toHaveBeenCalledOnce())
    await act(async () => { first.resolve({ id: 'one', deviceId: 'nas', kind: 'workloads', status: 'succeeded', createdAt: date, updatedAt: date, result: complete }); await reads })
    expect(view.result.current.queries[remoteQueryKey('nas', 'workloads', 'ns')].result?.workloads?.[0].uid).toBe('uid-api')
    let outcome!: Promise<string>
    await act(async () => { outcome = view.result.current.query(device, 'workloads', 'ns', undefined, true).then(() => 'unexpected', error => error.name); await Promise.resolve() })
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2))
    actor.id = 'new-owner'; actor.key = 'new-owner:2'; vi.mocked(api.deviceResources).mockResolvedValue({ entries: [], limits }); view.rerender()
    await act(async () => { second.resolve({ id: 'two', deviceId: 'nas', kind: 'workloads', status: 'succeeded', createdAt: date, updatedAt: date, result: complete }); expect(await outcome).toBe('AbortError') })
    expect(view.result.current.queries).toEqual({})
  })
  it('verifies the accepted mutation target and does not retry an unknown outcome', async () => {
    const { api } = setupApi(), mutate = vi.spyOn(api, 'actKubernetes').mockResolvedValue({ id: 'op', deviceId: 'nas', kind: 'scale', status: 'unknown', createdAt: date, updatedAt: date })
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true)); await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    await act(async () => { await expect(view.result.current.action(device, { action: 'scale', target, replicas: 3 })).rejects.toMatchObject({ code: 'REMOTE_OUTCOME_UNKNOWN' }) })
    expect(mutate).toHaveBeenCalledOnce(); expect(mutate.mock.calls[0][1]).toMatchObject({ target, replicas: 3, expectedInstanceId: 'instance' })
    mutate.mockResolvedValue({ id: 'op-2', deviceId: 'nas', kind: 'scale', status: 'succeeded', createdAt: date, updatedAt: date, result: { accepted: true, target: { ...target, uid: 'replaced' }, replicas: 3 } })
    await act(async () => { await expect(view.result.current.action(device, { action: 'scale', target, replicas: 3 })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' }) })
  })
  it('keeps independent dirty dialogs registered until every source is cleared', async () => {
    const { api } = setupApi(), view = renderHook(() => useRemoteWorkspace(api, [machine], true)), first = Symbol(), second = Symbol()
    await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    act(() => { view.result.current.markDirty(first, true); view.result.current.markDirty(second, true) }); expect(view.result.current.dirty).toBe(true)
    act(() => view.result.current.markDirty(first, false)); expect(view.result.current.dirty).toBe(true)
    act(() => view.result.current.markDirty(second, false)); expect(view.result.current.dirty).toBe(false)
  })
  it('unlocks a paused read without letting its late cleanup delete the newer read', async () => {
    const { api } = setupApi(), old = deferred<RemoteOperation>(), next = deferred<RemoteOperation>()
    let ready = true
    vi.spyOn(api, 'accountVerified', 'get').mockImplementation(() => ready)
    const query = vi.spyOn(api, 'queryKubernetes').mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true)); await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    let oldOutcome!: Promise<string>
    await act(async () => { oldOutcome = view.result.current.query(device, 'workloads', 'ns').then(() => 'unexpected', error => error.name); await Promise.resolve() })
    await waitFor(() => expect(query).toHaveBeenCalledOnce())
    ready = false; view.rerender(); await waitFor(() => expect(view.result.current.queries[remoteQueryKey('nas', 'workloads', 'ns')].loading).toBe(false))
    ready = true; view.rerender(); let newer!: Promise<unknown>
    await act(async () => { newer = view.result.current.query(device, 'workloads', 'ns'); await Promise.resolve() }); await waitFor(() => expect(query).toHaveBeenCalledTimes(2))
    await act(async () => { old.resolve({ id: 'old', deviceId: 'nas', kind: 'workloads', status: 'succeeded', createdAt: date, updatedAt: date, result: complete }); expect(await oldOutcome).toBe('AbortError') })
    let duplicate!: Promise<unknown>
    await act(async () => { duplicate = view.result.current.query(device, 'workloads', 'ns'); next.resolve({ id: 'new', deviceId: 'nas', kind: 'workloads', status: 'succeeded', createdAt: date, updatedAt: date, result: complete }); await Promise.all([newer, duplicate]) })
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('does not replace the visible workload page while looking up a later-page CAS target', async () => {
    const { api } = setupApi(), operation = { id: 'op', deviceId: 'nas', kind: 'workloads', status: 'succeeded' as const, createdAt: date, updatedAt: date }
    vi.spyOn(api, 'queryKubernetes').mockResolvedValueOnce({ ...operation, result: complete }).mockResolvedValueOnce({ ...operation, result: { sampledAt: date, partial: true, nextContinue: 'next', workloads: [] } }).mockResolvedValueOnce({ ...operation, result: { ...complete, workloads: [{ ...workload, resourceVersion: 'rv-2' }] } })
    const view = renderHook(() => useRemoteWorkspace(api, [machine], true)); await waitFor(() => expect(view.result.current.devices).toHaveLength(1))
    await act(async () => { await view.result.current.query(device, 'workloads', 'ns') })
    const visible = view.result.current.queries[remoteQueryKey('nas', 'workloads', 'ns')].result
    await act(async () => { expect((await findRemoteWorkload(target, cursor => view.result.current.query(device, 'workloads', 'ns', undefined, true, cursor, false))).resourceVersion).toBe('rv-2') })
    expect(view.result.current.queries[remoteQueryKey('nas', 'workloads', 'ns')].result).toBe(visible)
    expect(vi.mocked(api.queryKubernetes).mock.calls[2][1].continueToken).toBe('next')
  })
})

describe('minimal cluster and terminal UI behavior', () => {
  it('keeps layout and drag controls on a deleted split placeholder without closing the sibling process', () => {
    const initial = openResource(createWorkspaceState(), { kind: 'terminal', sessionId: 'deleted' }), state = splitPane(initial, panesOf(activeWorkspace(initial).root)[0].id, 'horizontal'), tab = activeWorkspace(state)
    const panes = panesOf(tab.root); panes[1].resource = { kind: 'terminal', sessionId: session.id }
    const remote = mockRemote({ isDeleted: id => id === 'deleted' }), close = vi.fn(), drag = vi.fn(), terminate = vi.spyOn(remote.api!, 'closeRemoteSession')
    const view = render(<WorkspaceCanvas workspace={tab} title={resource => resource.kind === 'terminal' ? resource.sessionId : ''} render={(pane, actions, _isSplit, dragHandle) => <RemoteSessionPane remote={remote} sessionId={pane.resource.kind === 'terminal' ? pane.resource.sessionId : ''} active={false} onNew={vi.fn()} leadingAction={dragHandle} actions={actions} />} onFocus={vi.fn()} onClose={close} onSplit={vi.fn()} onResize={vi.fn()} onPaneDragStart={drag} />)
    expect(view.container.querySelector('.workspace-pane-header')).toBeNull(); expect(view.container.querySelectorAll('.remote-pane-header')).toHaveLength(2)
    const placeholder = screen.getByText('此远程会话记录已删除。').closest('article') as HTMLElement
    fireEvent.dragStart(within(placeholder).getByRole('button', { name: '拖动面板 deleted' })); expect(drag).toHaveBeenCalledOnce()
    fireEvent.click(within(placeholder).getByRole('button', { name: 'deleted 面板布局' })); fireEvent.click(screen.getByRole('menuitem', { name: '关闭面板 deleted' }))
    expect(close).toHaveBeenCalledExactlyOnceWith(panes[0].id); expect(terminate).not.toHaveBeenCalled(); expect(remote.endSession).not.toHaveBeenCalled(); expect(remote.sessions).toEqual([session])
  })
  it('uses the shared NavTree rows for Node, SSH and cluster roots with distinct open and expand actions', async () => {
    const remote = mockRemote({ devices: [ssh, device], sessions: [{ ...session, deviceId: ssh.id }] })
    const open = vi.fn()
    const view = render(<WorkspaceRail remote={remote} api={remote.api} machines={[machine]} sessions={[]} projects={[]} selected={{ kind: 'new' }} error={false} onOpen={open} onNewProject={vi.fn()} onAcceptInvite={vi.fn()} onConnect={vi.fn()} onLogout={vi.fn()} />)
    expect(screen.queryByRole('button', { name: ssh.name })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    const rows = [...view.container.querySelectorAll('.nav-tree-row.is-root')]
    expect(rows.map(row => row.querySelector('.nav-tree-label')?.textContent)).toEqual([machine.name, ssh.name, device.name])
    for (const row of rows) {
      expect(row.querySelector('.nav-tree-icon')).toBeTruthy()
      expect(row.querySelector('.nav-tree-twistie')).toBeTruthy()
    }

    const nodeMain = screen.getByRole('button', { name: machine.name })
    const nodeTwistie = screen.getByRole('button', { name: `收起 ${machine.name}` })
    expect(rows[0].querySelector('.machine-node-icon.online [data-machine-os="linux"]')).toBeTruthy()
    expect(rows[0].querySelector('button.nav-tree-twistie')).toBe(nodeTwistie)
    fireEvent.click(nodeMain)
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'machine', machineId: machine.id })
    expect(nodeTwistie.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(nodeTwistie)
    expect(nodeTwistie.getAttribute('aria-expanded')).toBe('false')
    expect(open).toHaveBeenCalledOnce()

    const sshMain = screen.getByRole('button', { name: ssh.name })
    const terminalName = '终端 remote · NAS terminal · remote'
    expect(sshMain.querySelector('span.nav-tree-twistie.is-decorative')).toBeTruthy()
    expect(sshMain.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: terminalName })).toBeTruthy()
    fireEvent.click(sshMain)
    expect(sshMain.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: terminalName })).toBeNull()
    expect(open).toHaveBeenCalledOnce()

    const clusterMain = screen.getByRole('button', { name: device.name })
    const clusterTwistie = screen.getByRole('button', { name: `展开 ${device.name}` })
    expect(rows[2].querySelector('button.nav-tree-twistie')).toBe(clusterTwistie)
    fireEvent.click(clusterMain)
    expect(open).toHaveBeenNthCalledWith(2, { kind: 'kubernetes', deviceId: device.id })
    expect(clusterTwistie.getAttribute('aria-expanded')).toBe('false')
    expect(remote.query).not.toHaveBeenCalled()
    fireEvent.click(clusterTwistie)
    expect(clusterTwistie.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(remote.query).toHaveBeenCalledExactlyOnceWith(device, 'namespaces', undefined, undefined, false))
    expect(open).toHaveBeenCalledTimes(2)
    expect(remote.start).not.toHaveBeenCalled()
    expect(view.container.querySelector('[title]')).toBeNull()
  })

  it('renders and activates the project, machine, SSH and Kubernetes icons in the collapsed rail', () => {
    const project: Project = { id: 'project', name: '平台项目', ownerId: 'owner', createdAt: date, updatedAt: date, myRole: 'owner' }
    const remote = mockRemote({ devices: [ssh, device] })
    const open = vi.fn()
    const expand = vi.fn()
    const rail = (collapsed: boolean) => <WorkspaceRail collapsed={collapsed} remote={remote} api={remote.api} machines={[machine]} sessions={[]} projects={[project]} selected={{ kind: 'kubernetes', deviceId: device.id }} onOpen={open} onCollapse={expand} onNewProject={vi.fn()} onAcceptInvite={vi.fn()} onConnect={vi.fn()} onLogout={vi.fn()} />
    const { container, rerender } = render(rail(false))
    fireEvent.click(screen.getByRole('button', { name: '展示机器' }))
    rerender(rail(true))

    const projectIcon = screen.getByRole('button', { name: project.name })
    const machineIcon = screen.getByRole('button', { name: machine.name })
    const sshIcon = screen.getByRole('button', { name: `展开 ${ssh.name}` })
    const clusterIcon = screen.getByRole('button', { name: device.name })
    expect(projectIcon.querySelector('svg.lucide-folder-kanban')).toBeTruthy()
    expect(machineIcon.querySelector('svg[data-machine-os="linux"]')).toBeTruthy()
    expect(sshIcon.querySelector('svg.lucide-square-terminal')).toBeTruthy()
    expect(clusterIcon.querySelector('svg.lucide-boxes')).toBeTruthy()
    expect(clusterIcon.getAttribute('aria-current')).toBe('page')
    expect(container.querySelector('[title]')).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()

    fireEvent.click(projectIcon)
    fireEvent.click(machineIcon)
    fireEvent.click(clusterIcon)
    fireEvent.click(sshIcon)
    expect(open.mock.calls).toEqual([
      [{ kind: 'new', projectId: project.id }],
      [{ kind: 'machine', machineId: machine.id }],
      [{ kind: 'kubernetes', deviceId: device.id }],
    ])
    expect(expand).toHaveBeenCalledOnce()
    expect(remote.query).not.toHaveBeenCalled()
  })
  it('uses the shared delete confirmation for logs and disables it if the latest session becomes active', async () => {
    const ended: RemoteSession = { ...session, kind: 'kubernetes_logs', status: 'closed', target: { namespace: 'ns', podName: 'pod', podUid: 'uid', container: 'web' } }, remote = mockRemote()
    const view = render(<RemoteSessionActions remote={remote} session={ended} inline />)
    expect(screen.queryByRole('button', { name: '停止日志' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '删除记录' }))
    const dialog = screen.getByRole('dialog', { name: '删除记录？' })
    expect(within(dialog).getByText('仅移除这条日志记录。')).toBeTruthy(); expect(within(dialog).getByText('ns / pod / web')).toBeTruthy()
    view.rerender(<RemoteSessionActions remote={remote} session={{ ...ended, epoch: 2, status: 'active' }} inline />)
    expect((within(dialog).getByRole('button', { name: '确认删除' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' })); expect(remote.deleteSession).not.toHaveBeenCalled(); expect(remote.endSession).not.toHaveBeenCalled()
  })
  it('uses direct pane buttons, confirms an active termination, and never offers active deletion', async () => {
    const remote = mockRemote(), create = vi.fn()
    render(<RemoteSessionPane remote={remote} sessionId={session.id} active onNew={create} />)
    expect(screen.queryByRole('button', { name: '远程会话操作' })).toBeNull(); expect(screen.queryByRole('button', { name: '删除记录' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建终端' })); expect(create).toHaveBeenCalledWith(session)
    fireEvent.click(screen.getByRole('button', { name: '结束终端' })); expect(remote.endSession).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog', { name: '结束终端？' })).getByRole('button', { name: '确认结束' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(remote.endSession).toHaveBeenCalledExactlyOnceWith(session)
    expect(remote.deleteSession).not.toHaveBeenCalled()
  })
  it('keeps a failed delete confirmation open and shows deleted panes without refetching or mounting a terminal', async () => {
    const ended = { ...session, status: 'failed' as const }, remote = mockRemote({ sessions: [ended], deleteSession: vi.fn(async () => { throw new ApiError('删除失败，请重试。', 503) }) })
    const read = vi.spyOn(remote.api!, 'remoteSession'), close = vi.spyOn(remote.api!, 'closeRemoteSession')
    const view = render(<RemoteSessionPane remote={remote} sessionId={ended.id} active onNew={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '删除记录' }))
    const dialog = screen.getByRole('dialog', { name: '删除记录？' })
    expect(within(dialog).getByText('仅移除这条终端记录。')).toBeTruthy(); expect(remote.deleteSession).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    expect(await within(dialog).findByText('删除失败，请重试。')).toBeTruthy(); expect(screen.getByRole('dialog')).toBe(dialog)
    remote.sessions = []; remote.isDeleted = id => id === ended.id
    view.rerender(<RemoteSessionPane remote={remote} sessionId={ended.id} active onNew={vi.fn()} />)
    expect(screen.getByText('此远程会话记录已删除。')).toBeTruthy(); expect(screen.queryByText('Terminal renderer')).toBeNull()
    expect(read).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
  })
  it('offers ended SSH deletion from the row menu with the same confirmation as a pane', async () => {
    const ended = { ...session, status: 'closed' as const, title: 'NAS · 终端 3' }, remote = mockRemote({ devices: [{ ...device, type: 'ssh' }], sessions: [ended] })
    render(<RemoteResourceTree remote={remote} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: `${ended.title} 操作` }))
    expect(screen.queryByRole('menuitem', { name: '结束终端' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除记录' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '删除记录？' })).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(remote.deleteSession).toHaveBeenCalledExactlyOnceWith(ended)); expect(remote.endSession).not.toHaveBeenCalled()
  })
  it('opens the explicit namespace workload pane when a tree has more results', () => {
    const remote = mockRemote({ queries: { [remoteQueryKey('nas', 'workloads', 'ns')]: { loading: false, result: { ...complete, partial: true, nextContinue: 'next' } } } }), open = vi.fn()
    render(<NamespaceBranch remote={remote} device={device} namespace="ns" open={open} />)
    fireEvent.click(screen.getByRole('button', { name: '展开 ns' }))
    fireEvent.click(screen.getByRole('button', { name: '更多工作负载' }))
    expect(open).toHaveBeenCalledWith({ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }, 'focused')
    expect(remote.query).not.toHaveBeenCalled()
  })
  it('queries overview once per opened scope and renders only complete overview counts', async () => {
    const remote = mockRemote()
    const view = render(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    await waitFor(() => expect(remote.query).toHaveBeenCalledTimes(2))
    expect(vi.mocked(remote.query).mock.calls.map(call => call[1]).sort()).toEqual(['overview', 'workloads'])
    const key = remoteQueryKey('nas', 'overview', 'ns'), list = remoteQueryKey('nas', 'workloads', 'ns')
    const counts = { pods: 4, workloads: 2, totalContainers: 5, runningContainers: 3, readyContainers: 2 }
    remote.queries = { [key]: { loading: false, result: { sampledAt: date, partial: false, counts } }, [list]: { loading: false, result: complete } }
    view.rerender(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    expect(screen.getByText(/工作负载 2 · Pod 4 · 容器 2\/5/)).toBeTruthy()
    remote.queries[key].result = { sampledAt: date, partial: true, counts }
    view.rerender(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    expect(screen.queryByText(/工作负载 2 · Pod 4/)).toBeNull(); expect(screen.getByText('概览未完整读取，暂不显示总数。')).toBeTruthy()
    remote.queries[key].result = { sampledAt: date, partial: false, nextContinue: 'cursor', counts }
    view.rerender(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    expect(screen.queryByText(/工作负载 2 · Pod 4/)).toBeNull()
  })
  it('confirms exact namespace/workload, requires explicit zero scale, and waits for server readback', async () => {
    const pending = deferred<RemoteOperation>(), remote = mockRemote({ action: vi.fn(() => pending.promise) })
    render(<WorkloadRow remote={remote} device={device} workload={workload} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' })); fireEvent.click(await screen.findByRole('menuitem', { name: '副本数' }))
    const dialog = screen.getByRole('dialog', { name: '调整副本数' })
    expect(within(dialog).getByText('ns / Deployment / api')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('副本数'), { target: { value: '0' } })
    const save = within(dialog).getByRole('button', { name: '应用副本数' }) as HTMLButtonElement
    expect(save.disabled).toBe(true); expect(remote.action).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByLabelText('确认缩为 0，停止所有副本')); fireEvent.click(save)
    expect(remote.action).toHaveBeenCalledWith(device, { action: 'scale', target, replicas: 0, confirmScaleToZero: true }); expect(remote.query).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('button', { name: '正在处理…' })).toBeTruthy()
    await act(async () => pending.resolve({ id: 'op', deviceId: 'nas', kind: 'scale', status: 'succeeded', createdAt: date, updatedAt: date, result: { accepted: true, target, replicas: 0 } }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); expect(remote.query).toHaveBeenCalledWith(device, 'workloads', 'ns', undefined, true)
  })
  it('retains a conflicting replica draft, reloads CAS metadata explicitly, and never auto-resubmits', async () => {
    const remote = mockRemote({ action: vi.fn().mockRejectedValueOnce(new ApiError('resource conflict', 409, 'CONFLICT')).mockResolvedValueOnce({}) })
    vi.mocked(remote.query).mockResolvedValue({ ...complete, workloads: [{ ...workload, resourceVersion: 'rv-2', desiredReplicas: 5 }] }).mockResolvedValueOnce({ sampledAt: date, partial: true, nextContinue: 'next', workloads: [] })
    render(<WorkloadRow remote={remote} device={device} workload={workload} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' })); fireEvent.click(await screen.findByRole('menuitem', { name: '副本数' }))
    fireEvent.change(screen.getByLabelText('副本数'), { target: { value: '3' } }); fireEvent.click(screen.getByRole('button', { name: '应用副本数' })); await screen.findByText('resource conflict')
    expect((screen.getByLabelText('副本数') as HTMLInputElement).value).toBe('3'); expect((screen.getByRole('button', { name: '应用副本数' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重新读取状态' })); await screen.findByText(/已刷新状态/)
    expect(remote.action).toHaveBeenCalledOnce(); expect((screen.getByLabelText('副本数') as HTMLInputElement).value).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: '应用副本数' })); await waitFor(() => expect(remote.action).toHaveBeenCalledTimes(2))
    expect(vi.mocked(remote.action).mock.calls[1][1]).toMatchObject({ action: 'scale', target: { ...target, resourceVersion: 'rv-2' }, replicas: 3 })
  })
  it('resets zero confirmation when replicas become non-zero and uses danger variant on restart or zero scale', async () => {
    const remote = mockRemote()
    render(<WorkloadRow remote={remote} device={device} workload={workload} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '副本数' }))
    const dialog = screen.getByRole('dialog', { name: '调整副本数' })
    fireEvent.change(within(dialog).getByLabelText('副本数'), { target: { value: '0' } })
    const checkbox = within(dialog).getByLabelText('确认缩为 0，停止所有副本') as HTMLInputElement
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    expect(within(dialog).getByRole('button', { name: '应用副本数' }).className).toContain('button-danger')

    fireEvent.change(within(dialog).getByLabelText('副本数'), { target: { value: '2' } })
    expect(within(dialog).getByRole('button', { name: '应用副本数' }).className).toContain('button-primary')
    fireEvent.change(within(dialog).getByLabelText('副本数'), { target: { value: '0' } })
    expect((within(dialog).getByLabelText('确认缩为 0，停止所有副本') as HTMLInputElement).checked).toBe(false)
  })
  it('supports backward and forward pagination cursors in KubernetesPane and marks Succeeded pods ready', async () => {
    const succeededPod = { name: 'job-pod', uid: 'pod-job', namespace: 'ns', resourceVersion: '1', phase: 'Succeeded', owners: [], readyContainers: 0, totalContainers: 1, restartCount: 0, containers: [{ name: 'job', ready: false, state: 'terminated', restartCount: 0 }] }
    const query = vi.fn()
      .mockResolvedValueOnce({ sampledAt: date, partial: false, nextContinue: 'page-2', workloads: [workload] })
      .mockResolvedValueOnce({ sampledAt: date, partial: false, counts: { pods: 1, workloads: 1, totalContainers: 1, runningContainers: 0, readyContainers: 0 } })
      .mockResolvedValueOnce({ sampledAt: date, partial: false, workloads: [{ ...workload, uid: 'uid-page-2', name: 'api-2' }] })
      .mockResolvedValueOnce({ sampledAt: date, partial: false, counts: { pods: 1, workloads: 1, totalContainers: 1, runningContainers: 0, readyContainers: 0 } })
      .mockResolvedValueOnce({ sampledAt: date, partial: false, nextContinue: 'page-2', workloads: [workload] })
      .mockResolvedValueOnce({ sampledAt: date, partial: false, counts: { pods: 1, workloads: 1, totalContainers: 1, runningContainers: 0, readyContainers: 0 } })
    let queries: RemoteWorkspace['queries'] = {}
    const remote = mockRemote({
      query: async (...args) => {
        const res = await query(...args)
        const key = remoteQueryKey(args[0].id, args[1], args[2], args[3])
        queries = { ...queries, [key]: { loading: false, result: res } }
        return res
      },
      queries,
    })
    const podKey = remoteQueryKey('nas', 'pods', 'ns', target)
    remote.queries = { [podKey]: { loading: false, result: { sampledAt: date, partial: false, pods: [succeededPod] } } }
    const view = render(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2))
    remote.queries = { ...queries, [podKey]: { loading: false, result: { sampledAt: date, partial: false, pods: [succeededPod] } } }
    view.rerender(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    await waitFor(() => expect(query).toHaveBeenCalledWith(device, 'workloads', 'ns', undefined, true, 'page-2'))
    remote.queries = { ...queries }
    view.rerender(<KubernetesPane remote={remote} resource={{ kind: 'kubernetes', deviceId: 'nas', namespace: 'ns' }} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '上一页' }))
    await waitFor(() => expect(query).toHaveBeenLastCalledWith(device, 'overview', 'ns', undefined, true))
    expect(query).toHaveBeenCalledWith(device, 'workloads', 'ns', undefined, true, undefined)

    // Verify Succeeded Pod dot is ready (not warning)
    const podView = render(<WorkloadRow remote={mockRemote({ queries: { [podKey]: { loading: false, result: { sampledAt: date, partial: false, pods: [succeededPod] } } } })} device={device} workload={workload} open={vi.fn()} />)
    fireEvent.click(podView.getByRole('button', { name: '展开 api' }))
    expect(podView.getByRole('img', { name: 'Succeeded · 0/1 就绪' }).className).toContain('ready')
  })
  it('only locks RemoteSetup on 409 conflicts, guards dirty close, and handles RemoteTrust key change & expiration', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z'))
    const saveSettings = vi.fn().mockRejectedValueOnce(new ApiError('网络波动', 500)).mockRejectedValueOnce(new ApiError('版本冲突', 409)).mockResolvedValueOnce(undefined)
    const approveTrust = vi.fn(async () => {})
    const closeSetup = vi.fn()
    const remote = mockRemote({
      setup: device,
      readSettings: vi.fn(async () => ({ deviceId: device.id, version: 1 })),
      saveSettings,
      approveTrust,
      closeSetup,
    })
    const view = render(<RemoteDialogs remote={remote} />)
    await act(async () => { await Promise.resolve() })
    const setupDialog = screen.getByRole('dialog', { name: `${device.name} · 连接设置` })
    const saveBtn = within(setupDialog).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(saveBtn.disabled).toBe(false)

    // Non-409 error must NOT lock save button
    fireEvent.click(saveBtn)
    await act(async () => { await Promise.resolve() })
    expect(within(setupDialog).getByText('网络波动')).toBeTruthy()
    expect(saveBtn.disabled).toBe(false)

    // 409 error MUST lock save button until reload
    fireEvent.click(saveBtn)
    await act(async () => { await Promise.resolve() })
    expect(within(setupDialog).getByText('版本冲突')).toBeTruthy()
    expect(saveBtn.disabled).toBe(true)

    // Dirty close guard
    fireEvent.click(within(setupDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))

    // RemoteTrust key change & expiry timer
    const challenge = { id: 'c1', fingerprint: 'SHA256:new', previousFingerprint: 'SHA256:old', host: 'example.test', port: 22, expiresAt: '2026-11-30T00:00:10Z' }
    const trustRemote = mockRemote({ trust: { device, challenge }, approveTrust })
    view.rerender(<RemoteDialogs remote={trustRemote} />)
    const trustDialog = screen.getByRole('dialog', { name: '确认 SSH 主机密钥变化' })
    expect(within(trustDialog).getByText('原指纹')).toBeTruthy()
    expect(within(trustDialog).getByText('新指纹')).toBeTruthy()
    const trustBtn = within(trustDialog).getByRole('button', { name: '确认变更并信任' }) as HTMLButtonElement
    expect(trustBtn.className).toContain('button-danger')
    fireEvent.click(within(trustDialog).getByLabelText('我已通过可信渠道核对这个指纹'))
    expect(trustBtn.disabled).toBe(false)

    act(() => { vi.advanceTimersByTime(11_000) })
    expect(within(trustDialog).getByText(/核对请求已过期/)).toBeTruthy()
    expect(trustBtn.disabled).toBe(true)
    vi.useRealTimers()
  })
  it('restores remote root expansion without starting a terminal or querying a cluster', () => {
    const remote = mockRemote({ devices: [ssh, device] })
    const onToggleDevice = vi.fn(), onToggleCluster = vi.fn()
    const props = { remote, open: vi.fn(), foldedDevices: new Set([ssh.id]), expandedClusters: new Set([device.id]), onToggleDevice, onToggleCluster }
    const tree = render(<RemoteResourceTree {...props} />)
    const terminal = screen.getByRole('button', { name: ssh.name })
    expect(terminal.getAttribute('aria-expanded')).toBe('false')
    const cluster = screen.getByRole('button', { name: `收起 ${device.name}` })
    expect(remote.start).not.toHaveBeenCalled()
    expect(remote.query).not.toHaveBeenCalled()
    fireEvent.click(cluster)
    expect(onToggleCluster).toHaveBeenCalledWith(device.id)
    tree.rerender(<RemoteResourceTree {...props} search={ssh.name} />)
    expect(terminal.getAttribute('aria-expanded')).toBe('true')
    expect(onToggleDevice).not.toHaveBeenCalled()
    tree.rerender(<RemoteResourceTree {...props} />)
    expect(terminal.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(terminal)
    expect(onToggleDevice).toHaveBeenCalledWith(ssh.id)
  })
  it('avoids duplicate popout/fingerprint header buttons in RemoteSessionPane and auto-expands SshBranch during search', async () => {
    const challenged = { ...session, error: '主机指纹变化', hostKeyChallenge: { id: 'c', fingerprint: 'SHA256:x', host: 'example.test', port: 22, expiresAt: '2026-11-30T00:05:00Z' } }
    const remote = mockRemote({ devices: [{ ...device, type: 'ssh' }], sessions: [challenged] })
    render(<RemoteSessionPane remote={remote} sessionId={challenged.id} active onPopout={vi.fn()} actions={<button type="button">布局</button>} onNew={vi.fn()} />)
    await screen.findByText('Terminal renderer')
    expect(screen.queryByRole('button', { name: '在独立窗口打开远程会话' })).toBeNull()
    expect(screen.getAllByRole('button', { name: '核对主机指纹' })).toHaveLength(1)

    // Auto-expand collapsed SshBranch when searching
    const treeRemote = mockRemote({ devices: [{ ...device, type: 'ssh' }], sessions: [session] })
    const treeView = render(<RemoteResourceTree remote={treeRemote} open={vi.fn()} />)
    const sshToggle = treeView.getByRole('button', { name: device.name })
    expect(sshToggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(sshToggle)
    expect(sshToggle.getAttribute('aria-expanded')).toBe('false')
    expect(treeView.queryByRole('button', { name: /NAS terminal · remote/ })).toBeNull()
    treeView.rerender(<RemoteResourceTree remote={treeRemote} open={vi.fn()} search="terminal" />)
    expect(sshToggle.getAttribute('aria-expanded')).toBe('true')
    expect(treeView.getByRole('button', { name: /NAS terminal · remote/ })).toBeTruthy()
  })
  it('keeps CronJobs read-only with no unsupported Pod expansion and restricts DaemonSet actions', async () => {
    const remote = mockRemote(), view = render(<WorkloadRow remote={remote} device={device} workload={{ ...workload, kind: 'CronJob' }} open={vi.fn()} />)
    expect((screen.getByRole('button', { name: 'api 仅查看' }) as HTMLButtonElement).disabled).toBe(true); expect(remote.query).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' })); expect(screen.queryByRole('menuitem', { name: '重启' })).toBeNull(); expect(screen.queryByRole('menuitem', { name: '副本数' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' }))
    view.rerender(<WorkloadRow remote={remote} device={device} workload={{ ...workload, kind: 'DaemonSet' }} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' })); expect(await screen.findByRole('menuitem', { name: '重启' })).toBeTruthy(); expect(screen.queryByRole('menuitem', { name: '副本数' })).toBeNull()
  })
  it('does not create or terminate a remote process when a StrictMode view mounts, splits or closes', async () => {
    const remote = mockRemote(), create = vi.spyOn(remote.api!, 'openRemoteSession'), close = vi.spyOn(remote.api!, 'closeRemoteSession')
    const view = render(<StrictMode><RemoteSessionPane remote={remote} sessionId="remote" active onNew={vi.fn()} /></StrictMode>)
    expect(await screen.findByText('Terminal renderer')).toBeTruthy(); expect(create).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
    view.rerender(<StrictMode><RemoteSessionPane remote={remote} sessionId="remote" active onNew={vi.fn()} /><RemoteSessionPane remote={remote} sessionId="remote" active={false} onNew={vi.fn()} /></StrictMode>)
    expect(screen.getAllByText('Terminal renderer')).toHaveLength(2); view.unmount(); expect(close).not.toHaveBeenCalled()
  })
  it('preserves the replica draft while the same account is temporarily unverified', async () => {
    const remote = mockRemote({ queries: { [remoteQueryKey('nas', 'workloads', 'ns')]: { loading: false, result: complete } } }), resource = { kind: 'kubernetes' as const, deviceId: 'nas', namespace: 'ns' }
    const view = render(<KubernetesPane remote={remote} resource={resource} open={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'api 工作负载操作' })); fireEvent.click(await screen.findByRole('menuitem', { name: '副本数' })); fireEvent.change(screen.getByLabelText('副本数'), { target: { value: '7' } })
    remote.enabled = false; view.rerender(<KubernetesPane remote={remote} resource={resource} open={vi.fn()} />); expect(screen.queryByRole('dialog')).toBeNull()
    remote.enabled = true; view.rerender(<KubernetesPane remote={remote} resource={resource} open={vi.fn()} />); expect((screen.getByLabelText('副本数') as HTMLInputElement).value).toBe('7'); expect(remote.action).not.toHaveBeenCalled()
  })
  it('shows short SSH numbers while retaining the complete unique title and target', () => {
    const second = { ...session, id: 'second', title: 'Very long NAS SSH second title 终端 2', createdAt: '2026-11-29T00:01:00Z' }, open = vi.fn(), remote = mockRemote({ devices: [{ ...device, type: 'ssh' }], sessions: [second, { ...session, title: 'Very long NAS legacy title 终端 1' }] })
    const view = render(<RemoteResourceTree remote={remote} open={open} />)
    const first = screen.getByRole('button', { name: '终端 1 · Very long NAS legacy title 终端 1 · remote' }), next = screen.getByRole('button', { name: '终端 2 · Very long NAS SSH second title 终端 2 · second' })
    expect(first.textContent).toBe('终端 1'); expect(next.textContent).toBe('终端 2'); expect(next.getAttribute('aria-label')).toContain(second.title); expect(next.getAttribute('data-tooltip')).toBeNull()
    fireEvent.click(next); expect(open).toHaveBeenCalledWith({ kind: 'terminal', sessionId: 'second' })
    view.rerender(<RemoteResourceTree remote={remote} open={open} search="终端 2" />)
    expect(screen.getByRole('button', { name: '终端 2 · Very long NAS SSH second title 终端 2 · second' })).toBeTruthy(); expect(screen.queryByRole('button', { name: '终端 1 · Very long NAS legacy title 终端 1 · remote' })).toBeNull()
  })
  it('keeps multiple container exec children distinct with unique accessible names and no hover tooltip', () => {
    const podTarget = { namespace: 'ns', podName: 'pod', podUid: 'pod-uid', container: 'web' }
    const first: RemoteSession = { ...session, id: 'exec-1', kind: 'kubernetes_exec', target: podTarget, title: 'Full container terminal one 终端 1' }, second: RemoteSession = { ...first, id: 'exec-2', title: 'Full container terminal two 终端 2', status: 'closed', createdAt: '2026-11-29T00:01:00Z' }
    const pod = { name: 'pod', uid: 'pod-uid', namespace: 'ns', resourceVersion: 'pod-rv', phase: 'Running', owners: [], readyContainers: 1, totalContainers: 1, restartCount: 0, containers: [{ name: 'web', ready: true, state: 'running', restartCount: 0 }] }
    const open = vi.fn(), remote = mockRemote({ sessions: [first, second], queries: { [remoteQueryKey('nas', 'pods', 'ns', target)]: { loading: false, result: { sampledAt: date, partial: false, pods: [pod] } } } })
    render(<WorkloadRow remote={remote} device={device} workload={workload} open={open} />)
    fireEvent.click(screen.getByRole('button', { name: '展开 api' })); fireEvent.click(screen.getByRole('button', { name: 'pod' }))
    const child = screen.getByRole('button', { name: '终端 2 · Full container terminal two 终端 2 · exec-2' })
    expect(child.textContent).toBe('终端 2'); expect(child.getAttribute('data-tooltip')).toBeNull()
    fireEvent.click(child); expect(open).toHaveBeenCalledWith({ kind: 'terminal', sessionId: 'exec-2' })
    fireEvent.click(screen.getByRole('button', { name: `${second.title} 操作` })); expect(screen.getByRole('menuitem', { name: '删除记录' })).toBeTruthy()
  })
  it('offers one-click reconnect and connection settings on failed terminals without native title attributes', async () => {
    const failed: RemoteSession = { ...session, status: 'failed', error: 'SSH 连接超时', target: { namespace: 'ns', podName: 'pod', podUid: 'uid-pod-1', container: 'app' } }
    const remote = mockRemote({ sessions: [failed] })
    const onReconnect = vi.fn()
    const view = render(<RemoteSessionPane remote={remote} sessionId={failed.id} active onNew={vi.fn()} onReconnect={onReconnect} />)
    expect(view.container.querySelector('strong')?.getAttribute('title')).toBeNull()
    expect(view.container.querySelector('.remote-scope')?.getAttribute('title')).toBeNull()
    const reconnectButtons = screen.getAllByRole('button', { name: '重新连接' })
    expect(reconnectButtons.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(reconnectButtons[0])
    await waitFor(() => expect(onReconnect).toHaveBeenCalledExactlyOnceWith(failed))
    fireEvent.click(screen.getByRole('button', { name: '连接设置' }))
    expect(remote.configure).toHaveBeenCalledExactlyOnceWith(device)
  })
})
