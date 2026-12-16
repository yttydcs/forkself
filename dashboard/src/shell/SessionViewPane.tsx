import { memo, useCallback, useMemo } from 'react'
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react'
import { sessionAttachmentUrl } from '@/api'
import type { PlatformApi } from '@/api'
import type {
  Case,
  CaseMergeBackResult,
  HandoffCaseInput,
  CaseTakeoverResult,
  ComposerAttachmentItem,
  Machine,
  MessageInput,
  MessageReference,
  Project,
  ResourceActivityData,
  SendMessageResult,
  Session,
  SessionEvent,
  StartConversationInput,
  User,
  Workspace,
  CreateWorkspaceInput,
} from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import type { CatalogEntry } from '@/use-catalog-cache'
import { catalogCacheKey } from '@/use-catalog-cache'
import { buildCloudSkillTokens, canCreateProjectSession, mergeComposerTokens } from '@/composer-helpers'
import { catalogAutoRefreshSignal, isClusterOwner } from '@/catalog-status'
import type { InjectedComposerRef } from '@/use-composer-references'
import { Conversation } from '@/conversation'
import { Notice } from '@/ui'
import { SessionCatalogLoader, SessionLivePane } from '@/app-shell-helpers'
import type { NewConversationSnapshot } from '@/new-conversation'
import type { OpenPlacement, Resource } from '@/workspace-state'
import { EMPTY_SESSION_ATTACHMENTS } from './types'
import type {
  AuthPhase,
  CaseHandoffTarget,
  ComposerReferencesApi,
  EnsureCatalogFn,
  HandoffTarget,
  InspectCaseTarget,
  MemorySaveTarget,
  PlatformRefreshFn,
  SharedOpenStatus,
} from './types'

export type SessionViewPaneProps = {
  api: PlatformApi
  authPhase: AuthPhase
  accountLocked: boolean
  activeUser: User | null
  isPopoutMode: boolean
  session: Session
  paneId?: string
  actions?: ReactNode
  dragHandle?: ReactNode
  allowPopout?: boolean
  onReadThrough?: (sequence: number) => void
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  cloudSkills: readonly CloudSkillSummary[]
  workspacesById: Record<string, Workspace>
  setWorkspacesById: Dispatch<SetStateAction<Record<string, Workspace>>>
  catalogCache: Record<string, CatalogEntry>
  ensureCatalog: EnsureCatalogFn
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  eventHistoryReady: Readonly<Record<string, boolean>>
  eventErrors: Readonly<Record<string, string | null>>
  busyBySession: Readonly<Record<string, boolean>>
  sessionErrors: Readonly<Record<string, string | null>>
  startingSessions: Record<string, boolean>
  sharedOpenState: Record<string, SharedOpenStatus>
  optimisticShared: Record<string, boolean>
  sessionStartErrors: Record<string, string>
  setSessionStartErrors: Dispatch<SetStateAction<Record<string, string>>>
  sessionDrafts: Record<string, string>
  setSessionDrafts: Dispatch<SetStateAction<Record<string, string>>>
  sessionAttachments: Record<string, ComposerAttachmentItem[]>
  setSessionAttachments: Dispatch<SetStateAction<Record<string, ComposerAttachmentItem[]>>>
  sessionAttachmentsRef: MutableRefObject<Record<string, ComposerAttachmentItem[]>>
  sessionModelRevisions: MutableRefObject<Map<string, string>>
  setSessionModels: Dispatch<SetStateAction<Record<string, string>>>
  sessionNativeChoices: Record<string, NonNullable<NewConversationSnapshot['nativeChoices']>>
  setSessionNativeChoices: Dispatch<SetStateAction<Record<string, NonNullable<NewConversationSnapshot['nativeChoices']>>>>
  answered: Record<string, ReadonlySet<string>>
  setAnswered: Dispatch<SetStateAction<Record<string, ReadonlySet<string>>>>
  projectCasesByProject: Record<string, Case[]>
  handleHandoffCaseSubmit: (input: HandoffCaseInput) => Promise<Case>
  sessionCasesBySession: Record<string, Case[]>
  injectedComposerRef: InjectedComposerRef | null
  injectComposerReference: ComposerReferencesApi['injectComposerReference']
  buildReferenceOptions: ComposerReferencesApi['buildReferenceOptions']
  ensureReferenceData: ComposerReferencesApi['ensureReferenceData']
  ensureWorkspaceFiles: ComposerReferencesApi['ensureWorkspaceFiles']
  searchWorkspaceFiles: ComposerReferencesApi['searchWorkspaceFiles']
  uploadComposerAsset: ComposerReferencesApi['uploadComposerAsset']
  revokeBlobUrlIfUnused: (url: string | undefined, exclude?: { paneIds?: ReadonlySet<string>; sessionIds?: ReadonlySet<string> }) => void
  loadChildEvents: (childSessionId: string, signal?: AbortSignal, parentSessionId?: string) => Promise<SessionEvent[] | null>
  canControlSession: (session: Session) => boolean
  sessionModelRevision: (session: Session) => string
  selectedSessionModel: (session: Session) => string
  toggleSessionAutoApprove: (session: Session, next: boolean) => Promise<void>
  runSession: (id: string, operation: () => Promise<unknown>) => Promise<boolean>
  refreshPlatform: PlatformRefreshFn
  loadWorkspaces: (params?: { projectId?: string; machineId?: string }) => Promise<void>
  createWorkspaceAction: (input: CreateWorkspaceInput) => Promise<Workspace>
  deleteWorkspaceAction: (workspaceId: string, force?: boolean) => Promise<void>
  handoffConversation: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
  reopenConversation: (session: Session) => void
  archiveSession: (session: Session) => Promise<void>
  unarchiveSession: (session: Session) => Promise<void>
  handleTakeoverCase: (caseId: string) => Promise<CaseTakeoverResult>
  handleMergeBackCase: (caseId: string, strategy?: 'ff' | 'merge') => Promise<CaseMergeBackResult>
  open: (resource: Resource, placement?: OpenPlacement) => void
  exitPopoutToWorkspace: (sessionId?: string) => void
  popoutSession: (sessionId: string) => void
  onOpenReference: (ref: MessageReference) => void
  onOpenResource: (item: ResourceActivityData) => void
  setShareSessionId: Dispatch<SetStateAction<string | null>>
  setHandoffTarget: Dispatch<SetStateAction<HandoffTarget | null>>
  setCaseHandoffTarget: Dispatch<SetStateAction<CaseHandoffTarget | null>>
  setInspectCaseTarget: Dispatch<SetStateAction<InspectCaseTarget | null>>
  setDeleteSessionTarget: Dispatch<SetStateAction<Session | null>>
  onRequestSaveMemory?: (sessionId: string, initialContent?: string) => void
  memorySaveTarget?: MemorySaveTarget | null
}

export const SessionViewPane = memo(function SessionViewPane({
  api,
  authPhase,
  accountLocked,
  activeUser,
  isPopoutMode,
  session,
  paneId,
  actions,
  dragHandle,
  allowPopout,
  onReadThrough,
  machines,
  allSessions,
  projects,
  cloudSkills,
  workspacesById,
  setWorkspacesById,
  catalogCache,
  ensureCatalog,
  eventsBySession,
  eventHistoryReady,
  eventErrors,
  busyBySession,
  sessionErrors,
  startingSessions,
  sharedOpenState,
  optimisticShared,
  sessionStartErrors,
  setSessionStartErrors,
  sessionDrafts,
  setSessionDrafts,
  sessionAttachments,
  setSessionAttachments,
  sessionAttachmentsRef,
  sessionModelRevisions,
  setSessionModels,
  sessionNativeChoices,
  setSessionNativeChoices,
  answered,
  setAnswered,
  projectCasesByProject,
  handleHandoffCaseSubmit,
  sessionCasesBySession,
  injectedComposerRef,
  injectComposerReference,
  buildReferenceOptions,
  ensureReferenceData,
  ensureWorkspaceFiles,
  searchWorkspaceFiles,
  uploadComposerAsset,
  revokeBlobUrlIfUnused,
  loadChildEvents,
  canControlSession,
  sessionModelRevision,
  selectedSessionModel,
  toggleSessionAutoApprove,
  runSession,
  refreshPlatform,
  loadWorkspaces,
  createWorkspaceAction,
  deleteWorkspaceAction,
  handoffConversation,
  reopenConversation,
  archiveSession,
  unarchiveSession,
  handleTakeoverCase,
  handleMergeBackCase,
  open,
  exitPopoutToWorkspace,
  popoutSession,
  onOpenReference,
  onOpenResource,
  setShareSessionId,
  setHandoffTarget,
  setCaseHandoffTarget,
  setInspectCaseTarget,
  setDeleteSessionTarget,
  onRequestSaveMemory,
}: SessionViewPaneProps) {
  const conversationCases = useMemo(() => {
    const scope = projectCasesByProject[session.projectId || 'personal'] ?? []
    const cases = new Map(scope.map((item) => [item.id, item]))
    for (const item of sessionCasesBySession[session.id] ?? []) {
      const stored = cases.get(item.id)
      if (!stored || item.lastSeq > stored.lastSeq) cases.set(item.id, { ...stored, ...item })
    }
    return [...cases.values()]
  }, [projectCasesByProject, sessionCasesBySession, session.id, session.projectId])
  const loadSessionInbox = useCallback(() => api.listSessionInbox(session.id), [api, session.id])
  const machine = machines.find((item) => item.id === session.machineId)
  const project = session.projectId ? projects.find((item) => item.id === session.projectId) : undefined
  const isCollaboratorShare = Boolean(!api.hasLegacyCredential && session.ownerId && activeUser?.id && session.ownerId !== activeUser.id)
  const shareOpenStatus = isCollaboratorShare ? sharedOpenState[session.id] : 'ready'

  if (shareOpenStatus && typeof shareOpenStatus === 'object' && 'error' in shareOpenStatus) {
    return (
      <section className="remote-pane" aria-label={session.title}>
        {actions || dragHandle ? (
          <header className="remote-pane-header">
            <div className="remote-pane-title">
              {dragHandle ? <div className="conversation-leading-action">{dragHandle}</div> : null}
              <strong>{session.title}</strong>
            </div>
            <div className="remote-pane-actions">{actions ? <div className="remote-inline-actions">{actions}</div> : null}</div>
          </header>
        ) : null}
        <div className="pane-unavailable">
          <Notice tone="error">{shareOpenStatus.error}</Notice>
        </div>
      </section>
    )
  }

  const shareReady = !isCollaboratorShare || shareOpenStatus === 'ready'
  const shareViewToken = isCollaboratorShare ? api.getShareViewToken(session.id) : undefined
  const isSessionOwner = !api.hasLegacyCredential && (!session.ownerId || session.ownerId === activeUser?.id)
  const readOnly = api.hasLegacyCredential
    ? false
    : session.sharedAccess
      ? !(session.sharedAccess.contentMode === 'live' && session.sharedAccess.permission === 'write')
      : isCollaboratorShare
        ? true
        : session.projectId
          ? (!project || !canCreateProjectSession(project.myRole))
          : false
  const readOnlyNotice = session.sharedAccess
    ? (session.sharedAccess.contentMode === 'snapshot'
        ? `当前为静态快照（截止至序号 #${session.sharedAccess.upToSequence ?? 0}）`
        : session.sharedAccess.permission === 'read'
          ? '当前为只读共享会话'
          : undefined)
    : undefined
  const harness = machine?.harnesses.find((item) => item.id === session.harnessId)
  const catKey = catalogCacheKey(session.machineId, session.harnessId, session.cwd, session.projectId, session.id)
  const catalog = catalogCache[catKey]
  const effectiveCatalogResult = catalog?.result
  const canInspectSessionCatalog = Boolean(machine?.online && !machine.revoked && harness?.available && harness.capabilities.inspect)
  const sessionCatalogSignal = catalogAutoRefreshSignal(machine, session.harnessId)
  const presenceEnabled = !api.hasLegacyCredential && authPhase === 'authenticated' && !accountLocked && Boolean(activeUser) && shareReady

  return (
    <div className="session-content">
      <SessionCatalogLoader
        enabled={canInspectSessionCatalog}
        machineId={session.machineId}
        harnessId={session.harnessId}
        cwd={session.cwd}
        projectId={session.projectId}
        sessionId={session.id}
        sessionStatus={session.status}
        sessionModelId={session.modelId}
        machineSignal={sessionCatalogSignal}
        onEnsure={ensureCatalog}
      />
      <SessionLivePane
        api={api}
        sessionId={session.id}
        currentUserId={activeUser?.id}
        presenceEnabled={presenceEnabled}
      >
        {({ viewers, shareFocus, onShareFocusChange, onFocusSequenceChange }) => (
          <Conversation
            key={session.id}
            onReadThrough={onReadThrough}
            session={session}
            machine={machine}
            sessions={allSessions}
            machines={machines}
            eventsBySession={eventsBySession}
            answeredBySession={answered}
            onLoadChildEvents={(childSessionId, signal) => loadChildEvents(childSessionId, signal, session.id)}
            onOpenSession={(targetSessionId, placement = 'right') => {
              if (isPopoutMode) {
                exitPopoutToWorkspace(targetSessionId)
                return
              }
              open({ kind: 'session', sessionId: targetSessionId }, placement)
            }}
            onAnswerChildPermission={(childSessionId, requestId, optionId) =>
              runSession(childSessionId, async () => {
                await api.action(childSessionId, 'permissions', { requestId, optionId })
                setAnswered((current) => ({ ...current, [childSessionId]: new Set([...(current[childSessionId] ?? []), requestId]) }))
              })
            }
            onHandoff={canControlSession(session) && !session.archivedAt ? (handoffOptions) => {
              if (typeof handoffOptions === 'string') {
                setHandoffTarget({ sessionId: session.id, initialPrompt: handoffOptions })
              } else {
                setHandoffTarget({
                  sessionId: session.id,
                  initialPrompt: handoffOptions?.initialPrompt,
                  upToSequence: handoffOptions?.upToSequence,
                })
              }
            } : undefined}
            onHandoffCase={canControlSession(session) && !session.archivedAt && !api.hasLegacyCredential ? (caseOpts) => {
              setCaseHandoffTarget({
                sessionId: session.id,
                upToSequence: caseOpts?.upToSequence,
                initialObjective: caseOpts?.initialObjective,
              })
            } : undefined}
            sessionCases={conversationCases}
            workspacesById={workspacesById}
            proposalActions={canControlSession(session) && !api.hasLegacyCredential ? {
              approve: handleHandoffCaseSubmit,
              dismiss: (proposalId) => api.dismissCaseProposal(session.id, proposalId),
            } : undefined}
            onInspectCase={!api.hasLegacyCredential ? (caseId, initialCase) => {
              if (isPopoutMode) setInspectCaseTarget({ caseId, initialCase })
              else open({ kind: 'case', caseId })
            } : undefined}
            onTakeoverCase={canControlSession(session) && !api.hasLegacyCredential ? async (caseId) => {
              await handleTakeoverCase(caseId)
            } : undefined}
            onMergeBackCase={canControlSession(session) && !api.hasLegacyCredential ? (caseId) => handleMergeBackCase(caseId) : undefined}
            onBranchSession={canControlSession(session) && !session.archivedAt ? handoffConversation : undefined}
            onLoadDiff={(signal) => api.getSessionDiff(session.id, signal)}
            onLoadChildDiff={(childSessionId, signal) => {
              if (shareViewToken) api.registerChildShareSession(childSessionId, session.id)
              return api.getSessionDiff(childSessionId, signal)
            }}
            onCleanupWorktree={canControlSession(session) && session.worktree ? async (force) => {
              await api.cleanupSessionWorktree(session.id, force)
              void refreshPlatform().catch(() => {})
            } : undefined}
            workspace={session.workspaceId ? workspacesById[session.workspaceId] : undefined}
            onLoadWorkspace={!api.hasLegacyCredential ? async (workspaceId, signal) => {
              const ws = await api.getWorkspace(workspaceId, signal)
              setWorkspacesById((current) => ({ ...current, [ws.id]: ws }))
              return ws
            } : undefined}
            onLoadWorkspaceDiff={!api.hasLegacyCredential ? (workspaceId, signal) => api.getWorkspaceDiff(workspaceId, signal) : undefined}
            onMergeBackWorkspace={canControlSession(session) && !api.hasLegacyCredential ? (workspaceId, input) => api.mergeBackWorkspace(workspaceId, input) : undefined}
            onDeleteWorkspace={canControlSession(session) && !api.hasLegacyCredential ? deleteWorkspaceAction : undefined}
            onDeriveWorkspace={canControlSession(session) && !api.hasLegacyCredential ? createWorkspaceAction : undefined}
            onOpenNewSessionInWorkspace={(ws) => {
              open({
                kind: 'new',
                ...(!ws.isPersonal && ws.projectId ? { projectId: ws.projectId } : {}),
                machineId: ws.machineId,
                workspaceId: ws.id,
                cwd: ws.path,
              }, 'tab')
            }}
            onWorkspaceMutated={() => {
              void loadWorkspaces({
                projectId: session.projectId || 'personal',
                machineId: session.machineId,
              })
              void refreshPlatform().catch(() => {})
            }}
            projectName={project?.name}
            currentUser={activeUser ?? undefined}
            events={eventsBySession[session.id] ?? []}
            historyReady={Boolean(eventHistoryReady[session.id])}
            eventError={eventErrors[session.id] ?? null}
            busy={busyBySession[session.id] ?? false}
            starting={Boolean(startingSessions[session.id])}
            readOnly={readOnly}
            readOnlyNotice={readOnlyNotice}
            viewers={viewers}
            shareFocus={shareFocus}
            onShareFocusChange={onShareFocusChange}
            onFocusSequenceChange={onFocusSequenceChange}
            onShare={isSessionOwner ? () => setShareSessionId(session.id) : undefined}
            isShared={optimisticShared[session.id] ?? Boolean(session.shared)}
            startupError={sessionStartErrors[session.id] ?? null}
            actionError={sessionErrors[session.id] ?? null}
            draft={sessionDrafts[session.id] ?? ''}
            onDraftChange={(update) => setSessionDrafts((current) => ({
              ...current,
              [session.id]: typeof update === 'function' ? update(current[session.id] ?? '') : update,
            }))}
            tokens={mergeComposerTokens(effectiveCatalogResult?.tokens ?? [], buildCloudSkillTokens(cloudSkills, session.projectId))}
            inspectLoading={Boolean(catalog?.loading)}
            inspectError={catalog?.error ?? null}
            modelStates={catalog?.modelStates}
            models={effectiveCatalogResult?.models ?? []}
            catalog={effectiveCatalogResult}
            onRefreshCatalog={canInspectSessionCatalog ? () => {
              ensureCatalog({
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                ...(session.projectId ? { projectId: session.projectId } : {}),
                sessionId: session.id,
              }, true)
            } : undefined}
            onWarmClusterCatalog={canInspectSessionCatalog && isClusterOwner(machine, activeUser?.id) ? () => {
              ensureCatalog({
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                ...(session.projectId ? { projectId: session.projectId } : {}),
                sessionId: session.id,
              }, { force: true, warmCluster: true })
            } : undefined}
            onEnsureModelSettings={canInspectSessionCatalog ? (targetModelId, options) => {
              ensureCatalog({
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                ...(session.projectId ? { projectId: session.projectId } : {}),
                modelId: targetModelId,
                sessionId: session.id,
              }, options)
            } : undefined}
            onAutoApproveChange={canControlSession(session) ? (next) => toggleSessionAutoApprove(session, next) : undefined}
            modelSelection={Boolean(effectiveCatalogResult?.capabilities.modelSelection)}
            selectedModelId={selectedSessionModel(session)}
            onModelChange={(next) => {
              sessionModelRevisions.current.set(session.id, sessionModelRevision(session))
              setSessionModels((current) => ({ ...current, [session.id]: next }))
            }}
            persistedNativeChoices={sessionNativeChoices[session.id]}
            onPersistedNativeChoicesChange={(next) => setSessionNativeChoices((current) => ({ ...current, [session.id]: next }))}
            answeredRequestIds={answered[session.id]}
            onPermissionAnswered={(requestId) => setAnswered((current) => ({ ...current, [session.id]: new Set([...(current[session.id] ?? []), requestId]) }))}
            onAction={(action, payload) => {
              setSessionStartErrors((current) => {
                if (!(session.id in current)) return current
                const next = { ...current }
                delete next[session.id]
                return next
              })
              return runSession(session.id, async () => {
                await api.action(session.id, action, payload)
              })
            }}
            onSendMessage={async (payload) => {
              setSessionStartErrors((current) => {
                if (!(session.id in current)) return current
                const next = { ...current }
                delete next[session.id]
                return next
              })
              let result: SendMessageResult | null = null
              const ok = await runSession(session.id, async () => {
                result = await api.sendMessage(session.id, payload)
              })
              return ok ? result : null
            }}
            onLoadSessionInbox={readOnly ? undefined : loadSessionInbox}
            onReorderQueuedMessages={(ids) => api.reorderSessionInbox(session.id, ids)}
            onSteerQueuedMessage={(id) => api.steerSessionInbox(session.id, id)}
            onCancelQueuedMessage={(envelopeId) =>
              runSession(session.id, async () => {
                await api.cancelInboxItem(session.id, envelopeId)
              })
            }
            apiOrigin={api.origin}
            attachmentUrl={shareViewToken ? (assetId, preview) => sessionAttachmentUrl(api.origin, session.id, assetId, preview, shareViewToken) : undefined}
            onUploadAsset={!readOnly && !api.hasLegacyCredential && Boolean(api.currentUser) ? uploadComposerAsset : undefined}
            attachments={sessionAttachments[session.id] ?? EMPTY_SESSION_ATTACHMENTS}
            onAttachmentsChange={(update) => {
              setSessionAttachments((current) => {
                const prev = current[session.id] ?? []
                const nextList = typeof update === 'function' ? update(prev) : update
                if (nextList.length === 0) {
                  if (!(session.id in current)) return current
                  const next = { ...current }
                  delete next[session.id]
                  sessionAttachmentsRef.current = next
                  return next
                }
                const next = { ...current, [session.id]: nextList }
                sessionAttachmentsRef.current = next
                return next
              })
            }}
            onRevokePreviewUrl={(url) => revokeBlobUrlIfUnused(url, { sessionIds: new Set([session.id]) })}
            referenceOptions={buildReferenceOptions(session.projectId, session.id, { machineId: session.machineId, cwd: session.cwd, projectId: session.projectId })}
            onLoadReferences={() => {
              ensureReferenceData(session.projectId)
              ensureWorkspaceFiles({ machineId: session.machineId, cwd: session.cwd, projectId: session.projectId })
            }}
            onSearchWorkspaceFiles={(query) => searchWorkspaceFiles({ machineId: session.machineId, cwd: session.cwd, projectId: session.projectId }, query)}
            api={api}
            injectedReference={paneId && injectedComposerRef?.targetKey === `pane:${paneId}` ? { nonce: injectedComposerRef.nonce, option: injectedComposerRef.option } : null}
            onOpenReference={onOpenReference}
            onOpenResource={onOpenResource}
            onCiteResource={paneId ? (item) => {
              if (item.resourceKind !== 'table' && item.resourceKind !== 'memory' && item.resourceKind !== 'drive_file' && item.resourceKind !== 'session') return
              injectComposerReference(`pane:${paneId}`, {
                kind: item.resourceKind,
                id: item.resourceId,
                label: item.title,
              })
            } : undefined}
            onMachine={(modelId) => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              open({
                kind: 'machine',
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                ...((modelId ?? selectedSessionModel(session)) ? { modelId: modelId ?? selectedSessionModel(session) } : {}),
                ...(session.projectId ? { projectId: session.projectId } : {}),
              })
            }}
            onReopen={() => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              reopenConversation(session)
            }}
            onProject={session.projectId ? () => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              open({ kind: 'project', projectId: session.projectId! })
            } : undefined}
            onResume={() => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              open({
                kind: 'new',
                projectId: session.projectId,
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                resumeSessionId: session.nativeSessionId,
                resumeTitle: session.title,
              })
            }}
            onArchive={canControlSession(session) ? () => void archiveSession(session) : undefined}
            onUnarchive={canControlSession(session) ? () => void unarchiveSession(session) : undefined}
            onDelete={canControlSession(session) && session.archivedAt ? () => setDeleteSessionTarget(session) : undefined}
            onPopout={allowPopout ? () => popoutSession(session.id) : undefined}
            leadingAction={dragHandle}
            workspaceActions={actions}
            showTitle
            onSaveMemory={onRequestSaveMemory ? (initialContent) => onRequestSaveMemory(session.id, initialContent) : undefined}
          />
        )}
      </SessionLivePane>
    </div>
  )
})
