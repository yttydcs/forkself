import { createContext, memo, useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react'
import { sessionAttachmentUrl } from '@/api'
import type { PlatformApi } from '@/api'
import type { EarlierHistory } from '@/use-earlier-history'
import { mergeCitations, reconcileReviewDrafts, type ReviewCitation } from '@/review-citation'
import { withReviewImages } from '@/review-message'
import type {
  ComposerAttachmentItem,
  Machine,
  MessageAttachment,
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
import { Conversation, type HandoffTriggerOptions } from '@/conversation'
import { latestErrorSequence } from '@/session-state'
import { SessionEventsContext } from '@/session-events-context'
import { useSessionWorkCases } from '@/use-session-work-cases'
import { Notice } from '@/ui'
import { SessionCatalogLoader, SessionLivePane } from '@/app-shell-helpers'
import type { NewConversationSnapshot } from '@/new-conversation'
import { createWebsiteResource, type OpenPlacement, type Resource } from '@/workspace-state'
import { EMPTY_SESSION_ATTACHMENTS } from './types'
import type {
  AuthPhase,
  ComposerReferencesApi,
  EnsureCatalogFn,
  HandoffTarget,
  MemorySaveTarget,
  PlatformRefreshFn,
  SessionModelChoice,
  SessionStartFailure,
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
  hidden?: boolean
  actions?: ReactNode
  dragHandle?: ReactNode
  allowPopout?: boolean
  onReadThrough?: (sessionId: string, sequence: number) => void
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
  earlierHistoryBySession?: Readonly<Record<string, EarlierHistory>>
  eventErrors: Readonly<Record<string, string | null>>
  busyBySession: Readonly<Record<string, boolean>>
  sessionErrors: Readonly<Record<string, string | null>>
  startingSessions: Record<string, boolean>
  sharedOpenState: Record<string, SharedOpenStatus>
  optimisticShared: Record<string, boolean>
  sessionStartErrors: Record<string, SessionStartFailure>
  setSessionStartErrors: Dispatch<SetStateAction<Record<string, SessionStartFailure>>>
  sessionDrafts: Record<string, string>
  setSessionDrafts: Dispatch<SetStateAction<Record<string, string>>>
  reviewDrafts: Record<string, ReviewCitation[]>
  setReviewDrafts: Dispatch<SetStateAction<Record<string, ReviewCitation[]>>>
  sessionAttachments: Record<string, ComposerAttachmentItem[]>
  setSessionAttachments: Dispatch<SetStateAction<Record<string, ComposerAttachmentItem[]>>>
  sessionAttachmentsRef: MutableRefObject<Record<string, ComposerAttachmentItem[]>>
  setSessionModels: Dispatch<SetStateAction<Record<string, SessionModelChoice>>>
  sessionNativeChoices: Record<string, NonNullable<NewConversationSnapshot['nativeChoices']>>
  setSessionNativeChoices: Dispatch<SetStateAction<Record<string, NonNullable<NewConversationSnapshot['nativeChoices']>>>>
  answered: Record<string, ReadonlySet<string>>
  setAnswered: Dispatch<SetStateAction<Record<string, ReadonlySet<string>>>>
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
  sessionModels: Readonly<Record<string, SessionModelChoice>>
  toggleSessionAutoApprove: (session: Session, next: boolean) => Promise<void>
  runSession: (id: string, operation: () => Promise<unknown>) => Promise<boolean>
  refreshPlatform: PlatformRefreshFn
  loadWorkspaces: (params?: { projectId?: string; machineId?: string }) => Promise<void>
  createWorkspaceAction: (input: CreateWorkspaceInput) => Promise<Workspace>
  deleteWorkspaceAction: (workspaceId: string, force?: boolean) => Promise<void>
  handoffConversation: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
  reopenConversation: (session: Session, selectedModelId: string) => void
  renameSession: (session: Session, title: string) => Promise<void>
  archiveSession: (session: Session) => Promise<void>
  unarchiveSession: (session: Session) => Promise<void>
  open: (resource: Resource, placement?: OpenPlacement, sourcePaneId?: string) => void
  exitPopoutToWorkspace: (sessionId?: string) => void
  popoutSession: (sessionId: string) => void
  onOpenReference: (ref: MessageReference) => void
  onOpenResource: (item: ResourceActivityData) => void
  setShareSessionId: Dispatch<SetStateAction<string | null>>
  setHandoffTarget: Dispatch<SetStateAction<HandoffTarget | null>>
  setDeleteSessionTarget: Dispatch<SetStateAction<Session | null>>
  onRequestSaveMemory?: (sessionId: string, initialContent?: string) => void
  memorySaveTarget?: MemorySaveTarget | null
}

const emptyEvents: SessionEvent[] = []
const PaneControls = createContext<Pick<SessionViewPaneProps, 'actions' | 'dragHandle'>>({})

function PaneActions() {
  return useContext(PaneControls).actions
}

function PaneDragHandle() {
  return useContext(PaneControls).dragHandle
}

const paneActions = <PaneActions />
const paneDragHandle = <PaneDragHandle />

type SessionBodyProps = Omit<SessionViewPaneProps, 'eventsBySession' | 'earlierHistoryBySession' | 'sessionDrafts' | 'reviewDrafts' | 'sessionModels' | 'hidden'> & {
  earlierHistory?: EarlierHistory
  events: SessionEvent[]
  draft: string
  citations?: readonly ReviewCitation[]
  model?: SessionModelChoice
}

// Recently visited tabs stay mounted to preserve drafts and scroll position.
// Defer only appended text. Repaired history, access changes and controls must
// reach the pane even while hidden.
function usePresentedEvents(events: SessionEvent[], hidden: boolean) {
  const saved = useRef<{ received: SessionEvent[]; shown: SessionEvent[] } | null>(null)
  const shown = useMemo(() => {
    const last = saved.current
    if (!hidden || !last || last.received.length > events.length) return events
    if (last.received === events) return last.shown
    for (let i = last.received.length; i < events.length; i++) {
      if (events[i].type !== 'assistant_delta') return events
    }
    return last.received.every((event, i) => events[i] === event) ? last.shown : events
  }, [hidden, events])
  useLayoutEffect(() => { saved.current = { received: events, shown } }, [events, shown])
  return shown
}

// Keep freshly created layout controls and other sessions' streams outside
// the memoized body. They can still update their own consumers independently.
export function SessionViewPane({
  actions, dragHandle, eventsBySession, earlierHistoryBySession, sessionDrafts, reviewDrafts, sessionModels, hidden = false, ...props
}: SessionViewPaneProps) {
  const { id } = props.session
  const events = usePresentedEvents(eventsBySession[id] ?? emptyEvents,
    hidden && Boolean(props.eventHistoryReady[id]) && !props.eventErrors[id] && props.session.status === 'running')
  return (
    <SessionEventsContext.Provider value={eventsBySession}>
      <PaneControls.Provider value={{ actions, dragHandle }}>
        <SessionBody
          {...props}
          actions={actions ? paneActions : undefined}
          dragHandle={dragHandle ? paneDragHandle : undefined}
          events={events}
          earlierHistory={earlierHistoryBySession?.[id]}
          draft={sessionDrafts[id] ?? ''}
          citations={reviewDrafts?.[id]}
          model={sessionModels[id]}
        />
      </PaneControls.Provider>
    </SessionEventsContext.Provider>
  )
}

const SessionBody = memo(function SessionBody({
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
  events,
  eventHistoryReady,
  earlierHistory,
  eventErrors,
  busyBySession,
  sessionErrors,
  startingSessions,
  sharedOpenState,
  optimisticShared,
  sessionStartErrors,
  setSessionStartErrors,
  draft,
  setSessionDrafts,
  citations,
  setReviewDrafts,
  sessionAttachments,
  setSessionAttachments,
  sessionAttachmentsRef,
  setSessionModels,
  sessionNativeChoices,
  setSessionNativeChoices,
  answered,
  setAnswered,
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
  model,
  toggleSessionAutoApprove,
  runSession,
  refreshPlatform,
  loadWorkspaces,
  createWorkspaceAction,
  deleteWorkspaceAction,
  handoffConversation,
  reopenConversation,
  renameSession,
  archiveSession,
  unarchiveSession,
  open,
  exitPopoutToWorkspace,
  popoutSession,
  onOpenReference,
  onOpenResource,
  setShareSessionId,
  setHandoffTarget,
  setDeleteSessionTarget,
  onRequestSaveMemory,
}: SessionBodyProps) {
  const markRead = useCallback((sequence: number) => onReadThrough?.(session.id, sequence), [onReadThrough, session.id])
  const startHandoff = useCallback((options?: string | HandoffTriggerOptions) => {
    setHandoffTarget(typeof options === 'string'
      ? { sessionId: session.id, initialPrompt: options }
      : { sessionId: session.id, initialPrompt: options?.initialPrompt, upToSequence: options?.upToSequence })
  }, [session.id, setHandoffTarget])
  const saveMemory = useCallback((content?: string) => onRequestSaveMemory?.(session.id, content), [onRequestSaveMemory, session.id])
  const lastError = useMemo(() => latestErrorSequence(events), [events])
  const revision = `${session.configState ?? ''}:${session.modelId ?? ''}:${JSON.stringify(session.configOptions ?? {})}:${lastError}`
  const selectedModelId = session.configState === 'unknown' ? ''
    : session.configState === 'confirmed' && model?.revision !== revision
      ? session.modelId ?? '' : model?.id ?? session.modelId ?? ''
  const loadSessionInbox = useCallback(() => api.listSessionInbox(session.id), [api, session.id])
  const machine = machines.find((item) => item.id === session.machineId)
  const project = session.projectId ? projects.find((item) => item.id === session.projectId) : undefined
  const isCollaboratorShare = Boolean(!api.hasLegacyCredential && session.ownerId && activeUser?.id && session.ownerId !== activeUser.id)
  const shareOpenStatus = isCollaboratorShare ? sharedOpenState[session.id] : 'ready'
  const openCaseResource = useCallback((resource: Resource, placement?: OpenPlacement) => {
    if (isPopoutMode) exitPopoutToWorkspace()
    open(resource, placement)
  }, [isPopoutMode, exitPopoutToWorkspace, open])
  const openSession = useCallback((targetSessionId: string, placement: 'right' | 'focused' | 'tab' = 'right') => {
    if (isPopoutMode) exitPopoutToWorkspace(targetSessionId)
    else open({ kind: 'session', sessionId: targetSessionId }, placement)
  }, [isPopoutMode, exitPopoutToWorkspace, open])
  const openAttachment = useCallback(({ assetId }: MessageAttachment, sourceId?: string) => {
    open({ kind: 'attachment', sessionId: sourceId ?? session.id, assetId }, 'right', paneId)
  }, [open, session.id, paneId])
  const identity = api.identityKey
  const openWebsite = useCallback((url: string) => {
    if (!paneId || api.identityKey !== identity) return
    open(createWebsiteResource(session.id, identity, url), 'right', paneId)
  }, [api, identity, open, session.id, paneId])
  const citeResource = useCallback((item: ResourceActivityData) => {
    if (item.resourceKind !== 'table' && item.resourceKind !== 'memory' && item.resourceKind !== 'drive_file' && item.resourceKind !== 'session') return
    injectComposerReference(`pane:${paneId}`, {
      kind: item.resourceKind,
      id: item.resourceId,
      label: item.title,
    })
  }, [paneId, injectComposerReference])
  const workCases = useSessionWorkCases(api,
    !api.hasLegacyCredential && !accountLocked && authPhase === 'authenticated' && shareOpenStatus === 'ready' &&
      session.sharedAccess?.contentMode !== 'snapshot' ? project?.id : undefined,
    session, activeUser?.id, openCaseResource)

  const catKey = catalogCacheKey(session.machineId, session.harnessId, session.cwd, session.projectId, session.id)
  const catalog = catalogCache[catKey]
  const effectiveCatalogResult = catalog?.result
  const tokens = useMemo(
    () => mergeComposerTokens(effectiveCatalogResult?.tokens ?? [], buildCloudSkillTokens(cloudSkills, session.projectId)),
    [effectiveCatalogResult?.tokens, cloudSkills, session.projectId],
  )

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

  const startError = sessionStartErrors[session.id]
  const shareReady = !isCollaboratorShare || shareOpenStatus === 'ready'
  const shareViewToken = isCollaboratorShare ? api.getShareViewToken(session.id) : undefined
  const isSessionOwner = !api.hasLegacyCredential && (!session.ownerId || session.ownerId === activeUser?.id)
  function removeCitations(entries: readonly ReviewCitation[]) {
    // Only clear the objects in the submitted snapshot. A new draft may already exist in another pane.
    const removing = new Set(entries)
    setReviewDrafts(current => {
      const active = current[session.id]
      if (!active) return current
      const remaining = active.filter(entry => !removing.has(entry))
      if (remaining.length === active.length) return current
      const next = { ...current }
      if (remaining.length) next[session.id] = remaining
      else delete next[session.id]
      return next
    })
  }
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
            workCases={workCases}
            onReadThrough={onReadThrough ? markRead : undefined}
            session={session}
            machine={machine}
            sessions={allSessions}
            machines={machines}
            answeredBySession={answered}
            onLoadChildEvents={(childSessionId, signal) => loadChildEvents(childSessionId, signal, session.id)}
            onOpenSession={openSession}
            onAnswerChildPermission={(childSessionId, requestId, optionId) =>
              runSession(childSessionId, async () => {
                await api.action(childSessionId, 'permissions', { requestId, optionId })
                setAnswered((current) => ({ ...current, [childSessionId]: new Set([...(current[childSessionId] ?? []), requestId]) }))
              })
            }
            onHandoff={canControlSession(session) && !session.archivedAt ? startHandoff : undefined}
            workspacesById={workspacesById}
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
            events={events}
            historyReady={Boolean(eventHistoryReady[session.id])}
            earlierHistory={earlierHistory}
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
            startupError={startError?.phase === 'open' ? startError.message : null}
            actionError={sessionErrors[session.id] ?? (startError?.phase === 'message' ? startError.message : null)}
            draft={draft}
            replyReview={isSessionOwner && !session.sharedAccess && !session.archivedAt && session.residentScope !== 'system' && !readOnly ? {
              onDraft: entry => setReviewDrafts(prev => ({
                ...prev, [session.id]: mergeCitations(prev[session.id] ?? [], [entry]),
              })),
              onNotesChange: notes => setReviewDrafts(prev => reconcileReviewDrafts(prev, session.id, null, notes)),
            } : undefined}
            review={citations?.length && isSessionOwner && !session.sharedAccess ? {
              entries: citations, onRemove: entry => removeCitations([entry]),
              onOpen: paneId && !isPopoutMode ? openAttachment : undefined,
            } : undefined}
            onDraftChange={(update) => setSessionDrafts((current) => ({
              ...current,
              [session.id]: typeof update === 'function' ? update(current[session.id] ?? '') : update,
            }))}
            tokens={tokens}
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
            selectedModelId={selectedModelId}
            onModelChange={(next) => {
              setSessionModels((current) => ({ ...current, [session.id]: { id: next, revision } }))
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
            onSendMessage={async (payload, entries) => {
              setSessionStartErrors((current) => {
                if (!(session.id in current)) return current
                const next = { ...current }
                delete next[session.id]
                return next
              })
              let result: SendMessageResult | null = null
              const ok = await runSession(session.id, async () => {
                if (entries?.length) {
                  if (!isSessionOwner || session.sharedAccess || session.archivedAt || session.residentScope === 'system') {
                    throw new Error('只有会话所有者可以发送标注。')
                  }
                  const identity = api.identityKey
                  const message = await withReviewImages(api, session.id, session.projectId, payload, entries)
                  if (identity !== api.identityKey) throw new Error('账号已更换，未发送标注。')
                  result = await api.sendMessage(session.id, message)
                  if (result.queued) result = { ...result, queuedAttachments: message.attachments }
                  removeCitations(entries)
                } else {
                  result = await api.sendMessage(session.id, payload)
                }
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
            onOpenAttachment={paneId && !isPopoutMode ? openAttachment : undefined}
            onOpenWebsite={paneId && !isPopoutMode && !accountLocked && authPhase === 'authenticated' &&
              isSessionOwner && !readOnly && !session.sharedAccess && !session.archivedAt &&
              session.residentScope !== 'system' ? openWebsite : undefined}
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
            onCiteResource={paneId ? citeResource : undefined}
            onMachine={(modelId) => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              open({
                kind: 'machine',
                machineId: session.machineId,
                harnessId: session.harnessId,
                cwd: session.cwd,
                ...((modelId ?? selectedModelId) ? { modelId: modelId ?? selectedModelId } : {}),
                ...(session.projectId ? { projectId: session.projectId } : {}),
              })
            }}
            onReopen={() => {
              if (isPopoutMode) exitPopoutToWorkspace(session.id)
              reopenConversation(session, selectedModelId)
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
            onRenameSession={isSessionOwner && !session.sharedAccess && !readOnly && !startingSessions[session.id]
              ? (title) => renameSession(session, title)
              : undefined}
            onArchive={canControlSession(session) ? () => void archiveSession(session) : undefined}
            onUnarchive={canControlSession(session) ? () => void unarchiveSession(session) : undefined}
            onDelete={canControlSession(session) && session.archivedAt ? () => setDeleteSessionTarget(session) : undefined}
            onPopout={allowPopout ? () => popoutSession(session.id) : undefined}
            leadingAction={dragHandle}
            workspaceActions={actions}
            showTitle
            onSaveMemory={onRequestSaveMemory ? saveMemory : undefined}
          />
        )}
      </SessionLivePane>
    </div>
  )
})
