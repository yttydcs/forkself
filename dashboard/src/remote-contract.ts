import { hasControlChars, isPlainObject, isValidRfc3339Timestamp } from './shared/contract-validators'

export type RemoteSettings = { deviceId: string; version: number; executorMachineId?: string; sshHostKeyFingerprint?: string }
export type HostKeyChallenge = { id: string; fingerprint: string; previousFingerprint?: string; host: string; port: number; expiresAt: string }
export type PodTarget = { namespace: string; podName: string; podUid: string; container: string }
export type WorkloadTarget = { kind: string; namespace: string; name: string; uid: string; resourceVersion?: string }
export type RemoteSession = { id: string; deviceId: string; deviceName: string; kind: 'ssh' | 'kubernetes_exec' | 'kubernetes_logs'; executorMachineId: string; instanceId: string; epoch: number; title: string; status: 'connecting' | 'active' | 'closed' | 'failed' | 'lost'; createdAt: string; updatedAt: string; target?: PodTarget; error?: string; errorCode?: string; hostKeyChallenge?: HostKeyChallenge }
export type RemoteDeleted = { id: string; epoch: number; deletedAt: string }
export function canDeleteRemoteSession(session: RemoteSession): boolean { return ['closed', 'failed', 'lost'].includes(session.status) }
export type RemoteBinding = { expectedDeviceVersion: number; expectedSettingsVersion: number; executorMachineId: string; expectedInstanceId: string }
export type RemoteOpenInput = RemoteBinding & { kind: RemoteSession['kind']; cols?: number; rows?: number; target?: PodTarget; command?: string[]; logs?: { tailLines?: number; follow?: boolean; timestamps?: boolean } }
export type RemoteQueryInput = RemoteBinding & { kind: 'overview' | 'namespaces' | 'workloads' | 'pods' | 'services' | 'nodes'; namespace?: string; target?: WorkloadTarget; limit?: number; continueToken?: string }
export type RemoteActionInput = RemoteBinding & { action: 'restart' | 'scale'; target: WorkloadTarget; replicas?: number; confirmScaleToZero?: boolean }
export type KubeObject = { name: string; namespace?: string; uid: string; resourceVersion: string }
export type KubeWorkload = KubeObject & { kind: string; desiredReplicas: number; readyReplicas: number; availableReplicas: number }
export type KubeContainer = { name: string; image?: string; ready: boolean; state: string; reason?: string; restartCount: number }
export type KubePod = KubeObject & { phase: string; owners: { kind: string; name: string; uid: string }[]; readyContainers: number; totalContainers: number; restartCount: number; containers: KubeContainer[] }
export type KubeService = KubeObject & { type: string; clusterIP?: string; ports: { name?: string; port: number; protocol: string; targetPort?: string }[] }
export type KubeNode = KubeObject & { ready?: boolean; roles: string[]; kubeletVersion?: string; osImage?: string }
export type RemoteQueryResult = { sampledAt: string; partial: boolean; nextContinue?: string; namespaces?: KubeObject[]; workloads?: KubeWorkload[]; pods?: KubePod[]; services?: KubeService[]; nodes?: KubeNode[]; counts?: { pods: number; workloads: number; totalContainers: number; runningContainers: number; readyContainers: number } }
export type RemoteActionResult = { accepted: true; target: WorkloadTarget; replicas?: number }
export type RemoteOperation = { id: string; deviceId: string; kind: string; status: 'pending' | 'succeeded' | 'failed' | 'unknown' | 'expired'; createdAt: string; updatedAt: string; result?: RemoteQueryResult | RemoteActionResult; error?: string; errorCode?: string; hostKeyChallenge?: HostKeyChallenge }
export class RemoteContractError extends Error { constructor(message = '远程资源响应无效，请重新读取。') { super(message); this.name = 'RemoteContractError' } }
export function remoteObject(value: unknown): Record<string, unknown> { if (!isPlainObject(value)) throw new RemoteContractError(); return value }
export function remoteText(value: unknown, max = 256): string { if (typeof value !== 'string' || !value.trim() || [...value].length > max || hasControlChars(value, { rejectDel: true })) throw new RemoteContractError(); return value }
export function remoteId(value: unknown): string { const id = remoteText(value, 128); if (!/^[A-Za-z0-9_.-]+$/.test(id) || id === '.' || id === '..') throw new RemoteContractError(); return id }
export function remoteInteger(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new RemoteContractError(); return value }
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') throw new RemoteContractError(); return value }
function timestamp(value: unknown): string {
  const result = remoteText(value, 40)
  if (!isValidRfc3339Timestamp(result)) throw new RemoteContractError()
  return result
}
function choice<T extends string>(value: unknown, values: readonly T[]): T { if (!values.includes(value as T)) throw new RemoteContractError(); return value as T }
function optionalText(data: Record<string, unknown>, key: string, max = 256) { return data[key] === undefined ? {} : { [key]: remoteText(data[key], max) } }
function list<T>(value: unknown, parse: (item: unknown) => T, max = 200): T[] { if (!Array.isArray(value) || value.length > max) throw new RemoteContractError(); return value.map(parse) }
function publicOnly(value: unknown, depth = 0) { if (depth > 20) throw new RemoteContractError(); if (Array.isArray(value)) { for (const item of value) publicOnly(item, depth + 1) } else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { if (['secret', 'credential', 'password', 'token', 'privatekey', 'clientkeydata'].includes(key.toLowerCase().replace(/[_-]/g, ''))) throw new RemoteContractError('远程响应包含不应发送到浏览器的凭据字段。'); publicOnly(item, depth + 1) } }
export function parseRemoteSettings(value: unknown): RemoteSettings { const data = remoteObject(remoteObject(value).settings); publicOnly(data); return { deviceId: remoteId(data.deviceId), version: remoteInteger(data.version), ...optionalText(data, 'executorMachineId', 128), ...optionalText(data, 'sshHostKeyFingerprint', 128) } }
function challenge(value: unknown): HostKeyChallenge { const data = remoteObject(value); return { id: remoteId(data.id), fingerprint: remoteText(data.fingerprint, 128), ...optionalText(data, 'previousFingerprint', 128), host: remoteText(data.host, 253), port: remoteInteger(data.port, 1, 65535), expiresAt: timestamp(data.expiresAt) } }
export function parsePodTarget(value: unknown): PodTarget { const data = remoteObject(value); return { namespace: remoteText(data.namespace, 253), podName: remoteText(data.podName, 253), podUid: remoteText(data.podUid, 128), container: remoteText(data.container, 253) } }
export function parseWorkloadTarget(value: unknown): WorkloadTarget { const data = remoteObject(value); return { kind: remoteText(data.kind, 80), namespace: remoteText(data.namespace, 253), name: remoteText(data.name, 253), uid: remoteText(data.uid, 128), ...optionalText(data, 'resourceVersion', 128) } }
export function parseRemoteSession(value: unknown): RemoteSession {
  const data = remoteObject(value); publicOnly(data)
  const kind = choice(data.kind, ['ssh', 'kubernetes_exec', 'kubernetes_logs'] as const)
  const target = data.target === undefined ? undefined : parsePodTarget(data.target)
  if (kind !== 'ssh' && !target || kind === 'ssh' && target) throw new RemoteContractError()
  return { id: remoteId(data.id), deviceId: remoteId(data.deviceId), deviceName: remoteText(data.deviceName, 128), kind, executorMachineId: remoteId(data.executorMachineId), instanceId: remoteId(data.instanceId), epoch: remoteInteger(data.epoch, 1), title: remoteText(data.title, 512), status: choice(data.status, ['connecting', 'active', 'closed', 'failed', 'lost'] as const), createdAt: timestamp(data.createdAt), updatedAt: timestamp(data.updatedAt), ...(target ? { target } : {}), ...optionalText(data, 'error', 4096), ...optionalText(data, 'errorCode', 128), ...(data.hostKeyChallenge === undefined ? {} : { hostKeyChallenge: challenge(data.hostKeyChallenge) }) }
}
export function parseRemoteSessionResponse(value: unknown) { return parseRemoteSession(remoteObject(value).session) }
export function parseRemoteDeleted(value: unknown): RemoteDeleted { const data = remoteObject(remoteObject(value).deleted); publicOnly(data); return { id: remoteId(data.id), epoch: remoteInteger(data.epoch, 1), deletedAt: timestamp(data.deletedAt) } }
export function parseRemoteSessions(value: unknown) { return list(remoteObject(value).sessions, parseRemoteSession, 1000) }
function kubeObject(value: unknown): KubeObject { const data = remoteObject(value); return { name: remoteText(data.name, 253), uid: remoteText(data.uid, 128), resourceVersion: remoteText(data.resourceVersion, 128), ...optionalText(data, 'namespace', 253) } }
export function workloadTarget(workload: KubeWorkload): WorkloadTarget { if (!workload.namespace) throw new RemoteContractError('工作负载缺少命名空间。'); return { kind: workload.kind, namespace: workload.namespace, name: workload.name, uid: workload.uid, resourceVersion: workload.resourceVersion } }
export function parseRemoteQueryResult(value: unknown): RemoteQueryResult {
  const data = remoteObject(value); publicOnly(data)
  const result: RemoteQueryResult = { sampledAt: timestamp(data.sampledAt), partial: boolean(data.partial), ...optionalText(data, 'nextContinue', 8192) }
  if (data.namespaces !== undefined) result.namespaces = list(data.namespaces, kubeObject)
  if (data.workloads !== undefined) result.workloads = list(data.workloads, value => { const item = remoteObject(value); return { ...kubeObject(item), kind: remoteText(item.kind, 80), desiredReplicas: remoteInteger(item.desiredReplicas), readyReplicas: remoteInteger(item.readyReplicas), availableReplicas: remoteInteger(item.availableReplicas) } })
  if (data.pods !== undefined) result.pods = list(data.pods, value => { const item = remoteObject(value); return { ...kubeObject(item), phase: remoteText(item.phase, 80), owners: item.owners === undefined ? [] : list(item.owners, owner => { const record = remoteObject(owner); return { kind: remoteText(record.kind, 80), name: remoteText(record.name, 253), uid: remoteText(record.uid, 128) } }, 20), readyContainers: remoteInteger(item.readyContainers), totalContainers: remoteInteger(item.totalContainers), restartCount: remoteInteger(item.restartCount), containers: list(item.containers, value => { const container = remoteObject(value); return { name: remoteText(container.name, 253), ready: boolean(container.ready), state: remoteText(container.state, 80), restartCount: remoteInteger(container.restartCount), ...optionalText(container, 'image', 2048), ...optionalText(container, 'reason', 512) } }, 200) } })
  if (data.services !== undefined) result.services = list(data.services, value => { const item = remoteObject(value); return { ...kubeObject(item), type: remoteText(item.type, 80), ...optionalText(item, 'clusterIP', 128), ports: item.ports === undefined ? [] : list(item.ports, value => { const port = remoteObject(value); return { port: remoteInteger(port.port, 1, 65535), protocol: remoteText(port.protocol, 20), ...optionalText(port, 'name', 253), ...optionalText(port, 'targetPort', 253) } }) } })
  if (data.nodes !== undefined) result.nodes = list(data.nodes, value => { const item = remoteObject(value); return { ...kubeObject(item), ...(item.ready === undefined ? {} : { ready: boolean(item.ready) }), roles: item.roles === undefined ? [] : list(item.roles, value => remoteText(value, 128), 50), ...optionalText(item, 'kubeletVersion', 128), ...optionalText(item, 'osImage', 512) } })
  if (data.counts !== undefined) { if (result.partial || result.nextContinue) throw new RemoteContractError('不完整的资源列表不能声明全局数量。'); const counts = remoteObject(data.counts); result.counts = { pods: remoteInteger(counts.pods), workloads: remoteInteger(counts.workloads), totalContainers: remoteInteger(counts.totalContainers), runningContainers: remoteInteger(counts.runningContainers), readyContainers: remoteInteger(counts.readyContainers) }; if (result.counts.readyContainers > result.counts.totalContainers || result.counts.runningContainers > result.counts.totalContainers) throw new RemoteContractError() }
  return result
}
export function parseRemoteOperation(value: unknown): RemoteOperation {
  const data = remoteObject(remoteObject(value).operation); publicOnly(data)
  const status = choice(data.status, ['pending', 'succeeded', 'failed', 'unknown', 'expired'] as const)
  let result: RemoteOperation['result']
  if (data.result !== undefined) { const raw = remoteObject(data.result); result = raw.accepted === true ? { accepted: true, target: parseWorkloadTarget(raw.target), ...(raw.replicas === undefined ? {} : { replicas: remoteInteger(raw.replicas, 0, 1000) }) } : parseRemoteQueryResult(raw) }
  if (status === 'succeeded' && !result || status !== 'succeeded' && result) throw new RemoteContractError()
  if (result && !('accepted' in result) && result.counts && data.kind !== 'overview') throw new RemoteContractError('只有完整概览可以提供资源总数。')
  return { id: remoteId(data.id), deviceId: remoteId(data.deviceId), kind: remoteText(data.kind, 80), status, createdAt: timestamp(data.createdAt), updatedAt: timestamp(data.updatedAt), ...(result ? { result } : {}), ...optionalText(data, 'error', 4096), ...optionalText(data, 'errorCode', 128), ...(data.hostKeyChallenge === undefined ? {} : { hostKeyChallenge: challenge(data.hostKeyChallenge) }) }
}
export function parseRemoteAttach(value: unknown) { const data = remoteObject(value); return { ticket: remoteText(data.ticket, 512), expiresAt: timestamp(data.expiresAt), epoch: remoteInteger(data.epoch, 1) } }
export function remoteTransportAllowed(origin: string): boolean { const url = new URL(origin); return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) }
export function remoteStreamUrl(origin: string, sessionId: string): string { const url = new URL(origin); if (!remoteTransportAllowed(origin)) throw new RemoteContractError('远程连接需要 HTTPS，请通过安全地址访问平台。'); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; url.pathname = `/api/v1/remote-sessions/${encodeURIComponent(remoteId(sessionId))}/stream`; url.search = ''; url.hash = ''; return url.href }
