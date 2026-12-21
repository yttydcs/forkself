import type { Session, SessionEvent, SessionStatus } from './types'
export const terminalStatuses = new Set<SessionStatus>(['closed', 'error', 'interrupted'])
export const busyStatuses = new Set<SessionStatus>(['opening', 'running', 'waiting_permission', 'closing'])
export function isLiveSession(session: Session): boolean {
  return !terminalStatuses.has(session.status) && !session.hibernated
}
export function isBusySession(session: Session): boolean {
  return busyStatuses.has(session.status)
}
export function sessionArchiveAction(session: Session): { label: string; disabled: boolean } {
  if (terminalStatuses.has(session.status)) return { label: '归档对话', disabled: false }
  const blocked = (reason: string) => ({ label: `归档对话（${reason}）`, disabled: true })
  switch (session.status) {
    case 'idle':
      if (session.residentAgentId) return blocked('已绑定分身')
      if (session.caseId) return blocked('已关联 Case')
      if ((session.queuedInboxCount ?? 0) > 0) return blocked('有排队消息')
      return { label: '结束并归档', disabled: false }
    case 'opening': return blocked('正在连接')
    case 'running': return blocked('正在运行')
    case 'waiting_permission': return blocked('等待审批')
    case 'closing': return blocked('正在结束')
    case 'disconnected': return blocked('连接中断')
    default: return blocked('状态未知')
  }
}
export function isCapacityBlockingSession(session: Session): boolean {
  return isLiveSession(session) && session.status !== 'idle'
}
export function canAutoResumeSession(session: Session): boolean {
  return Boolean(session.nativeSessionId && session.capabilities.resume && session.configState !== 'unknown')
}
export function latestErrorSequence(events: readonly SessionEvent[]): number {
  for (let index = events.length - 1; index >= 0; index--) if (events[index].type === 'error') return events[index].sequence
  return 0
}
