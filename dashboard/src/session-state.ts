import type { Session, SessionEvent, SessionStatus } from './types'
export const terminalStatuses = new Set<SessionStatus>(['closed', 'error', 'interrupted'])
export const busyStatuses = new Set<SessionStatus>(['opening', 'running', 'waiting_permission', 'closing'])
export function isLiveSession(session: Session): boolean {
  return !terminalStatuses.has(session.status) && !session.hibernated
}
export function isBusySession(session: Session): boolean {
  return busyStatuses.has(session.status)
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
