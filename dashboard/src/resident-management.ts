import { canManageProject } from './composer-helpers'
import { terminalStatuses } from './session-state'
import type { Machine, Project, ResidentAgent, Session } from './types'

export type ResidentManagementContext = {
  machines: readonly Machine[]
  projects: readonly Project[]
  sessions: readonly Session[]
  residentAgents?: readonly ResidentAgent[]
  canControlSession?: (session: Session) => boolean
  onSetResidentManagement?: (sessionId: string, enabled: boolean) => Promise<void>
}

export function canBindResident(session: Session, canControl: boolean, ownerId?: string, machine?: Machine, project?: Project) {
  if (!canControl || !ownerId || (session.ownerId && session.ownerId !== ownerId)) return false
  if (session.shared || session.sharedAccess || session.residentManagementRestricted || session.residentScope === 'system') return false
  if (session.caseId || session.caseRole || session.archivedAt || terminalStatuses.has(session.status) || session.status === 'closing') return false
  if (!machine || machine.revoked || machine.kind === 'kubernetes_cluster' || (machine.ownerId && machine.ownerId !== ownerId)) return false
  return !session.projectId || (project?.id !== 'personal' && !project?.isPersonal && canManageProject(project?.myRole))
}

export function canChangeResidentManagement(session: Session, eligible: boolean, ownerId?: string, agent?: ResidentAgent) {
  if (!ownerId || session.ownerId !== ownerId) return false
  // Owners must still be able to revoke after a project, role or device changes.
  if (session.residentManagement) return true
  if (!eligible) return false
  if (!session.residentAgentId) return true
  return agent?.id === session.residentAgentId && agent.enabled && agent.ownerId === ownerId && agent.scope !== 'system' &&
    agent.activeSessionId === session.id && agent.automationScopes === undefined &&
    !session.parentSessionId && !session.delegationDepth
}
