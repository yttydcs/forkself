import type { RemoteResource } from './workspace-state'
import { parseWorkloadTarget, remoteId, remoteObject, remoteText } from './remote-contract'

export function parseRemoteResource(value: unknown): RemoteResource {
  const data = remoteObject(value)
  if (data.kind === 'terminal' || data.kind === 'kubernetes-logs') return { kind: data.kind, sessionId: remoteId(data.sessionId) }
  if (data.kind !== 'kubernetes') throw new Error('远程资源类型无效。')
  const namespace = data.namespace === undefined ? undefined : remoteText(data.namespace, 253)
  const target = data.target === undefined ? undefined : parseWorkloadTarget(data.target)
  if (target && target.namespace !== namespace) throw new Error('远程资源的命名空间不一致。')
  return { kind: 'kubernetes', deviceId: remoteId(data.deviceId), ...(namespace ? { namespace } : {}), ...(target ? { target } : {}) }
}
export function buildRemoteWindowUrl(current: string, resource: RemoteResource): string {
  const url = new URL(current); url.search = ''; url.hash = ''; url.searchParams.set('view', 'remote'); url.searchParams.set('resource', JSON.stringify(parseRemoteResource(resource))); return url.href
}
export function parseRemoteWindow(search: string): { resource?: RemoteResource; invalid?: boolean } {
  const params = new URLSearchParams(search)
  if (params.get('view') !== 'remote') return {}
  const raw = params.get('resource')
  try { if (!raw || raw.length > 4096) throw new Error(); return { resource: parseRemoteResource(JSON.parse(raw)) } } catch { return { invalid: true } }
}
