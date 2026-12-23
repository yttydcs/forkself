import type { ConversationStartError } from '@/api'
import type { Case, ComposerAttachmentItem, ResidentAgent, ResidentAgentScope, Session } from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import { parseEmailActionTokenFromLocation } from '@/message-contract'
import type { useCatalogCache } from '@/use-catalog-cache'
import type { useComposerReferences } from '@/use-composer-references'
import type { usePlatform } from '@/use-platform'
import type { useWorkspaceDnd } from '@/use-workspace-dnd'
import type { OpenPlacement } from '@/workspace-state'

export type ShellOpenPlacement = OpenPlacement | { source: 'rail'; lockedAtClick: boolean }
export type AuthPhase = 'checking' | 'unauthenticated' | 'authenticated'
export type SessionStartFailure = Pick<ConversationStartError, 'phase' | 'message'>
export type SessionModelChoice = { id: string; revision?: string }
export type ModalView = 'connect' | 'enroll' | 'machine' | 'create-project' | 'accept-invite' | 'avatar' | null

export type PlatformRefreshFn = ReturnType<typeof usePlatform>['refresh']
export type EnsureCatalogFn = ReturnType<typeof useCatalogCache>['ensureCatalog']
export type RunInspectFn = ReturnType<typeof useCatalogCache>['runInspect']
export type CancelInspectFn = ReturnType<typeof useCatalogCache>['cancelInspect']
export type ComposerReferencesApi = ReturnType<typeof useComposerReferences>
export type WorkspaceDragSource = NonNullable<ReturnType<typeof useWorkspaceDnd>['activeDrag']>

export type ResidentAgentModalState =
  | { mode: 'create'; scope: ResidentAgentScope; projectId?: string; parentAgentId?: string; bindSession?: Session }
  | { mode: 'edit'; agent: ResidentAgent }
  | null

export type CaseHandoffTarget = {
  sessionId: string
  upToSequence?: number
  initialObjective?: string
}

export type InspectCaseTarget = {
  caseId: string
  initialCase?: Case | null
}

export type MemorySaveTarget = {
  sessionId: string
  initialContent?: string
  nonce: number
}

export type HandoffTarget = {
  sessionId: string
  initialPrompt?: string
  upToSequence?: number
}

export type SharedOpenStatus = 'opening' | 'ready' | { error: string }

export const EMPTY_SESSION_ATTACHMENTS: ComposerAttachmentItem[] = []
export const EMPTY_CLOUD_SKILLS: readonly CloudSkillSummary[] = []
export const EMAIL_ACTION_SESSION_KEY = 'aibuilder.pendingEmailActionToken'

export function readPendingEmailActionToken(): string | null {
  const fromLoc = parseEmailActionTokenFromLocation(window.location.pathname, window.location.search)
  if (fromLoc) return fromLoc
  try {
    return window.sessionStorage.getItem(EMAIL_ACTION_SESSION_KEY)?.trim() || null
  } catch {
    return null
  }
}

export function writePendingEmailActionToken(token: string | null) {
  try {
    if (token) window.sessionStorage.setItem(EMAIL_ACTION_SESSION_KEY, token)
    else window.sessionStorage.removeItem(EMAIL_ACTION_SESSION_KEY)
  } catch {
    // Ignore storage unavailability.
  }
}
