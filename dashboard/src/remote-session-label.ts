import type { RemoteSession } from './remote-contract'

export function remoteSessionLabel(session: RemoteSession): string {
  const kind = session.kind === 'kubernetes_logs' ? '日志' : '终端'
  const suffix = new RegExp(`${kind} ([1-9][0-9]*)$`).exec(session.title)
  return `${kind} ${suffix?.[1] ?? session.id.slice(-8)}`
}
