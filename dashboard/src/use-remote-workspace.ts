import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { DeviceProfile } from './device-resource-contract'
import type { Machine } from './types'
import type { HostKeyChallenge, KubeWorkload, PodTarget, RemoteActionInput, RemoteBinding, RemoteOperation, RemoteQueryInput, RemoteQueryResult, RemoteSession, RemoteSettings, WorkloadTarget } from './remote-contract'
import { canDeleteRemoteSession } from './remote-contract'
import { errorMessage } from './use-platform'

const noSubscription = () => () => {}
export type QueryEntry = { loading: boolean; result?: RemoteQueryResult; error?: string; stale?: boolean }
export const remoteQueryKey = (deviceId: string, kind: RemoteQueryInput['kind'], namespace?: string, target?: WorkloadTarget) => JSON.stringify([deviceId, kind, namespace ?? '', target?.uid ?? ''])
export function mergeRemoteSessions(current: RemoteSession[], incoming: RemoteSession[]): RemoteSession[] {
  const previous = new Map(current.map(session => [session.id, session]))
  const terminal = (session: RemoteSession) => ['closed', 'failed', 'lost'].includes(session.status)
  const result = incoming.map(session => { const saved = previous.get(session.id); previous.delete(session.id); return saved && (saved.epoch > session.epoch || saved.epoch === session.epoch && (Date.parse(saved.updatedAt) > Date.parse(session.updatedAt) || Date.parse(saved.updatedAt) === Date.parse(session.updatedAt) && (terminal(saved) && !terminal(session) || saved.status === 'active' && session.status === 'connecting'))) ? saved : session })
  return [...result, ...previous.values()].slice(0, 1000)
}
export function reconcileRemoteSessions(current: RemoteSession[], incoming: RemoteSession[], preserveMissing: ReadonlySet<string>, tombstones: ReadonlySet<string>) {
  const present = new Set(incoming.map(session => session.id)), deleted = new Set(tombstones)
  for (const session of current) if (!present.has(session.id) && !preserveMissing.has(session.id)) deleted.add(session.id)
  return { sessions: mergeRemoteSessions(current.filter(session => present.has(session.id) || preserveMissing.has(session.id)), incoming).filter(session => !deleted.has(session.id)), deleted }
}
export async function findRemoteWorkload(target: WorkloadTarget, readPage: (cursor?: string) => Promise<RemoteQueryResult>): Promise<KubeWorkload> {
  const seen = new Set<string>(); let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const result = await readPage(cursor), found = result.workloads?.find(item => item.uid === target.uid)
    if (found) { if (found.kind !== target.kind || found.name !== target.name || found.namespace !== target.namespace) throw new Error('工作负载身份已变化，请重新选择。'); return found }
    if (!result.nextContinue) throw new Error(result.partial ? '读取结果不完整，尚未找到目标，请稍后重试。' : '工作负载已不存在或无权读取，请重新选择。')
    if (seen.has(result.nextContinue)) throw new Error('资源分页没有继续前进，请重新读取。')
    seen.add(result.nextContinue); cursor = result.nextContinue
  }
  throw new Error('已达到 20 页读取上限，尚未找到目标。请缩小范围后重试。')
}
function pause(ms: number, signal: AbortSignal) { return new Promise<void>((resolve, reject) => { if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return } const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms); const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }; signal.addEventListener('abort', abort, { once: true }) }) }
export async function waitRemoteOperation(api: PlatformApi, initial: RemoteOperation, signal: AbortSignal): Promise<RemoteOperation> {
  let operation = initial
  const end = Date.now() + 65_000
  while (operation.status === 'pending') { if (Date.now() >= end) throw new ApiError('等待结果已超时，请重新读取资源状态。操作不会因此撤销。', 0, 'REMOTE_OUTCOME_UNKNOWN'); await pause(1000, signal); operation = await api.remoteOperation(initial.id, signal); if (operation.deviceId !== initial.deviceId || operation.kind !== initial.kind) throw new ApiError('远程操作上下文已变化。', 0, 'INVALID_RESPONSE') }
  return operation
}
export function useRemoteWorkspace(api: PlatformApi | null, machines: Machine[], active: boolean) {
  const identity = useSyncExternalStore(api?.subscribeIdentity ?? noSubscription, () => api?.identityKey ?? '')
  const boundary = useSyncExternalStore(api?.subscribeAccountBoundary ?? noSubscription, () => api?.accountBoundary.status ?? 'signed-out')
  const [inventory, setInventory] = useState<{ scope: string; devices: DeviceProfile[]; sessions: RemoteSession[]; deleted: Set<string>; loaded: boolean; error?: string }>({ scope: '', devices: [], sessions: [], deleted: new Set(), loaded: false })
  const sessionRevision = useRef(0), sessionRevisions = useRef(new Map<string, number>())
  const [settings, setSettings] = useState<Record<string, RemoteSettings>>({})
  const [queries, setQueries] = useState<Record<string, QueryEntry>>({})
  const [setup, setSetup] = useState<DeviceProfile | null>(null)
  const [trust, setTrust] = useState<{ device: DeviceProfile; challenge: HostKeyChallenge } | null>(null)
  const [dirty, setDirty] = useState(false)
  const dirtySources = useRef(new Set<symbol>())
  const markDirty = useCallback((source: symbol, value: boolean) => { if (value) dirtySources.current.add(source); else dirtySources.current.delete(source); setDirty(dirtySources.current.size > 0) }, [])
  const [revision, setRevision] = useState(0)
  const flights = useRef(new Map<string, { promise: Promise<RemoteQueryResult>; controller: AbortController }>())
  const settingsCache = useRef(new Map<string, RemoteSettings>())
  const operations = useRef(new Set<AbortController>())
  const locks = useRef(new Set<string>())
  const current = useRef({ api, identity, machines, inventory, settings })
  current.current = { api, identity, machines, inventory, settings }
  const enabled = Boolean(api?.currentUser && !api.hasLegacyCredential && api.accountVerified && boundary === 'ready')
  const valid = useCallback((client: PlatformApi, epoch: string, signal?: AbortSignal) => current.current.api === client && client.identityKey === epoch && client.accountVerified && !signal?.aborted, [])
  useEffect(() => {
    setInventory({ scope: identity, devices: [], sessions: [], deleted: new Set(), loaded: false }); setSettings({}); setQueries({}); setSetup(null); setTrust(null)
    sessionRevisions.current.clear(); sessionRevision.current = 0
    settingsCache.current.clear(); flights.current.clear(); locks.current.clear(); dirtySources.current.clear(); setDirty(false)
    return () => { for (const controller of operations.current) controller.abort(); operations.current.clear() }
  }, [api, identity])
  useEffect(() => { if (!enabled) { for (const controller of operations.current) controller.abort(); flights.current.clear(); setQueries(previous => Object.fromEntries(Object.entries(previous).map(([key, entry]) => [key, entry.loading ? { ...entry, loading: false, stale: Boolean(entry.result), error: '读取已暂停，请重新读取。' } : entry]))) } }, [enabled])
  useEffect(() => {
    if (!api || !enabled || !active) return
    const controller = new AbortController(), epoch = identity
    let timer: number | undefined
    const load = async () => {
      try {
        const result = await api.deviceResources(controller.signal)
        const devices = result.entries.filter(item => item.type === 'ssh' || item.type === 'kubernetes')
        if (!valid(api, epoch, controller.signal)) return
        setInventory(previous => ({ ...previous, scope: epoch, devices, loaded: true, error: undefined }))
        const started = sessionRevision.current
        const sessions = devices.length ? await api.remoteSessions(undefined, controller.signal) : []
        if (valid(api, epoch, controller.signal)) setInventory(previous => {
          if (previous.scope !== epoch) return previous
          const preserve = new Set(previous.sessions.filter(session => (sessionRevisions.current.get(session.id) ?? 0) > started).map(session => session.id))
          return { scope: epoch, devices, ...reconcileRemoteSessions(previous.sessions, sessions, preserve, previous.deleted), loaded: true }
        })
      } catch (caught) { if (valid(api, epoch, controller.signal)) setInventory(previous => ({ ...previous, scope: epoch, loaded: true, error: errorMessage(caught) })) }
      if (!controller.signal.aborted) timer = window.setTimeout(load, 5000)
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, identity, enabled, active, revision, valid])
  const updateSession = useCallback((session: RemoteSession) => { if (!api || !valid(api, identity)) return; sessionRevisions.current.set(session.id, ++sessionRevision.current); setInventory(previous => previous.scope === identity && !previous.deleted.has(session.id) ? { ...previous, sessions: mergeRemoteSessions(previous.sessions, [session]) } : previous) }, [api, identity, valid])
  const controller = () => { if (!api || !enabled) throw new ApiError('请先登录个人账户后再试。', 403, 'ACCOUNT_REQUIRED'); const value = new AbortController(); operations.current.add(value); return value }
  async function changeSession(session: RemoteSession, remove: boolean) {
    if (current.current.inventory.scope !== identity) throw new ApiError('请先登录个人账户后再试。', 403, 'ACCOUNT_REQUIRED')
    const latest = current.current.inventory.sessions.find(item => item.id === session.id)
    if (!latest || latest.epoch !== session.epoch) throw new ApiError('会话记录已变化，请重新读取。', 409, 'EPOCH_CHANGED')
    if (remove && !canDeleteRemoteSession(latest)) throw new ApiError('请先结束终端，再删除记录。', 409, 'SESSION_ACTIVE')
    const lock = `session:${identity}:${session.id}`
    if (locks.current.has(lock)) throw new ApiError('正在处理此会话，请稍候。', 409, 'REMOTE_BUSY')
    const ctl = controller(), client = api!, epoch = identity; locks.current.add(lock)
    try {
      if (remove) {
        await client.deleteRemoteSession(session.id, session.epoch, ctl.signal)
        if (!valid(client, epoch, ctl.signal)) throw new DOMException('Aborted', 'AbortError')
        setInventory(previous => previous.scope === epoch ? { ...previous, sessions: previous.sessions.filter(item => item.id !== session.id), deleted: new Set([...previous.deleted, session.id]) } : previous)
      } else {
        const result = await client.closeRemoteSession(session.id, session.epoch, ctl.signal)
        if (!valid(client, epoch, ctl.signal)) throw new DOMException('Aborted', 'AbortError')
        updateSession(result)
      }
    } finally { locks.current.delete(lock); operations.current.delete(ctl) }
  }
  async function readSettings(device: DeviceProfile, signal: AbortSignal, force = false) {
    const key = `${device.id}:${device.version}`
    if (force) settingsCache.current.delete(key)
    const cached = settingsCache.current.get(key)
    if (cached) return cached
    const value = await api!.remoteSettings(device.id, signal)
    if (!valid(api!, identity, signal)) throw new DOMException('Aborted', 'AbortError')
    settingsCache.current.set(key, value); setSettings(previous => ({ ...previous, [device.id]: value })); return value
  }
  function eligible() { return current.current.machines.filter(machine => machine.ownerId === api?.currentUser?.id && machine.online && !machine.revoked && machine.remoteRelay?.connected && machine.remoteRelay.protocolVersion === 1) }
  async function binding(device: DeviceProfile, signal: AbortSignal): Promise<RemoteBinding> {
    const value = await readSettings(device, signal)
    const executor = eligible().find(item => item.id === value.executorMachineId)
    if (!executor) { if (valid(api!, identity, signal)) setSetup(device); throw new ApiError(value.executorMachineId ? '执行设备当前不可用，请检查连接设置。' : '请先为这项资源选择执行设备。', 409, 'REMOTE_SETUP_REQUIRED') }
    const latest = current.current.inventory.devices.find(item => item.id === device.id)
    if (latest && latest.version > device.version) throw new ApiError('连接资料已变化，请刷新后重试。', 409, 'DEVICE_CHANGED')
    return { expectedDeviceVersion: device.version, expectedSettingsVersion: value.version, executorMachineId: executor.id, expectedInstanceId: executor.instanceId }
  }
  async function saveSettings(device: DeviceProfile, executorMachineId: string) {
    const ctl = controller(), client = api!, epoch = identity
    try { const before = await readSettings(device, ctl.signal); const value = await client.saveRemoteSettings(device.id, { executorMachineId, expectedVersion: before.version, expectedDeviceVersion: device.version }, ctl.signal); if (!valid(client, epoch, ctl.signal)) return; settingsCache.current.set(`${device.id}:${device.version}`, value); setSettings(previous => ({ ...previous, [device.id]: value })); setQueries({}); setSetup(null) } finally { operations.current.delete(ctl) }
  }
  async function approveTrust() {
    if (!trust) return
    const ctl = controller(), client = api!, epoch = identity
    try { const before = await readSettings(trust.device, ctl.signal); const value = await client.trustRemoteHost(trust.device.id, { challengeId: trust.challenge.id, expectedDeviceVersion: trust.device.version, expectedSettingsVersion: before.version }, ctl.signal); if (!valid(client, epoch, ctl.signal)) return; settingsCache.current.set(`${trust.device.id}:${trust.device.version}`, value); setSettings(previous => ({ ...previous, [trust.device.id]: value })); setTrust(null) } finally { operations.current.delete(ctl) }
  }
  async function start(device: DeviceProfile, kind: RemoteSession['kind'], target?: PodTarget) {
    const lock = device.id
    if (locks.current.has(lock)) throw new ApiError('正在建立连接，请稍候。', 409, 'REMOTE_BUSY')
    const ctl = controller(), client = api!, epoch = identity; locks.current.add(lock)
    try {
      const input = { ...await binding(device, ctl.signal), kind, ...(target ? { target } : {}), ...(kind === 'kubernetes_exec' ? { command: ['/bin/sh'], cols: 80, rows: 24 } : kind === 'ssh' ? { cols: 80, rows: 24 } : { logs: { tailLines: 200, follow: true, timestamps: false } }) }
      const session = await client.openRemoteSession(device.id, input, ctl.signal)
      if (!valid(client, epoch, ctl.signal)) throw new DOMException('Aborted', 'AbortError')
      updateSession(session); return session
    } finally { locks.current.delete(lock); operations.current.delete(ctl) }
  }
  async function query(device: DeviceProfile, kind: RemoteQueryInput['kind'], namespace?: string, target?: WorkloadTarget, force = false, continueToken?: string, publish = true): Promise<RemoteQueryResult> {
    const key = remoteQueryKey(device.id, kind, namespace, target)
    const flightKey = JSON.stringify([key, continueToken ?? '', publish])
    const existing = flights.current.get(flightKey)
    if (existing) return existing.promise
    if (publish && !force && !continueToken && queries[key]?.result && !queries[key].stale) return queries[key].result!
    const ctl = controller(), client = api!, epoch = identity
    if (publish) setQueries(previous => ({ ...previous, [key]: { ...previous[key], loading: true, error: undefined } }))
    const flight = (async () => {
      try {
        const input = { ...await binding(device, ctl.signal), kind, limit: 100, ...(namespace ? { namespace } : {}), ...(target ? { target } : {}), ...(continueToken ? { continueToken } : {}) }
        const operation = await waitRemoteOperation(client, await client.queryKubernetes(device.id, input, ctl.signal), ctl.signal)
        if (!valid(client, epoch, ctl.signal)) throw new DOMException('Aborted', 'AbortError')
        const latest = current.current.inventory.devices.find(item => item.id === device.id), latestSettings = settingsCache.current.get(`${device.id}:${device.version}`), machine = current.current.machines.find(item => item.id === input.executorMachineId)
        if (latest && latest.version !== device.version || latestSettings?.version !== input.expectedSettingsVersion || machine?.instanceId !== input.expectedInstanceId) throw new ApiError('连接资料或执行设备已变化，请重新读取。', 409, 'REMOTE_CONTEXT_CHANGED')
        if (operation.status !== 'succeeded' || !operation.result || 'accepted' in operation.result) throw new ApiError(operation.error || '未能读取资源，请重试。', 0, operation.errorCode || 'REMOTE_QUERY_FAILED')
        const result = operation.result
        if (publish) setQueries(previous => ({ ...previous, [key]: { loading: false, result } })); return result
      } catch (caught) { if (publish && valid(client, epoch, ctl.signal)) setQueries(previous => ({ ...previous, [key]: { ...previous[key], loading: false, error: errorMessage(caught), stale: Boolean(previous[key]?.result) } })); throw caught }
      finally { if (flights.current.get(flightKey)?.controller === ctl) flights.current.delete(flightKey); operations.current.delete(ctl) }
    })()
    flights.current.set(flightKey, { promise: flight, controller: ctl }); return flight
  }
  async function action(device: DeviceProfile, input: Omit<RemoteActionInput, keyof RemoteBinding>) {
    const ctl = controller(), client = api!, epoch = identity
    try { const operation = await waitRemoteOperation(client, await client.actKubernetes(device.id, { ...await binding(device, ctl.signal), ...input }, ctl.signal), ctl.signal); if (!valid(client, epoch, ctl.signal)) throw new DOMException('Aborted', 'AbortError'); if (operation.status !== 'succeeded') throw new ApiError(operation.error || '操作结果未确认，请重新读取状态；不要重复提交。', 0, operation.errorCode || 'REMOTE_OUTCOME_UNKNOWN'); const result = operation.result; if (operation.kind !== input.action || !result || !('accepted' in result) || !result.accepted || ['kind', 'namespace', 'name', 'uid'].some(key => result.target[key as keyof WorkloadTarget] !== input.target[key as keyof WorkloadTarget]) || input.action === 'scale' && result.replicas !== input.replicas) throw new ApiError('操作确认与目标不一致，请重新读取状态。', 0, 'INVALID_RESPONSE'); return operation } finally { operations.current.delete(ctl) }
  }
  const devices = inventory.scope === identity ? inventory.devices : []
  const sessions = inventory.scope === identity ? inventory.sessions : []
  return { api, identity, enabled, devices, sessions, loaded: inventory.scope === identity && inventory.loaded, error: inventory.scope === identity ? inventory.error : undefined, settings, queries, setup, trust, dirty, eligible, updateSession, readSettings, saveSettings, approveTrust, start, query, action,
    isDeleted: (id: string) => inventory.scope === identity && inventory.deleted.has(id), deleteSession: (session: RemoteSession) => changeSession(session, true), endSession: (session: RemoteSession) => changeSession(session, false),
    refresh: () => setRevision(value => value + 1), configure: setSetup, setTrust, markDirty, closeSetup: () => setSetup(null), closeTrust: () => setTrust(null) }
}
export type RemoteWorkspace = ReturnType<typeof useRemoteWorkspace>
export function useRemoteDirty(remote: RemoteWorkspace, dirty: boolean) { const source = useRef(Symbol()); useEffect(() => { remote.markDirty(source.current, dirty); return () => remote.markDirty(source.current, false) }, [remote.markDirty, dirty]) }
