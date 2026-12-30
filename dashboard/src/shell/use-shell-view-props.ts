import { useMemo } from 'react'
import type { Dispatch, DragEvent as ReactDragEvent, MutableRefObject, SetStateAction } from 'react'
import type { ResidentAgent, Session } from '@/types'
import type { CreatePreviewSessionInput, PreviewSession, UpdatePreviewSessionInput } from '@/preview-session-contract'
import { activeWorkspace, workspaceOpenLimit } from '@/workspace-state'
import type { OpenPlacement, RemoteResource, Resource, WorkspaceState } from '@/workspace-state'
import type { MemorySaveTarget, ShellOpenPlacement, WorkspaceDragSource } from './types'
import type { RailSharedProps } from './WorkspaceSection'
import type { WorkspacePaneContextProps } from './WorkspacePaneContent'
import type { SessionViewPaneProps } from './SessionViewPane'
import type { ShellDialogsSharedProps } from './ShellModals'

type SessionViewShared = Omit<
  SessionViewPaneProps,
  'session' | 'paneId' | 'actions' | 'dragHandle' | 'allowPopout' | 'onReadThrough'
>

export type UseShellViewPropsParams =
  Omit<WorkspacePaneContextProps, 'sessionViewSharedProps' | 'hasMemorySaveTarget'> &
  Omit<SessionViewShared, 'onOpenReference' | 'onOpenResource' | 'onRequestSaveMemory'> &
  Pick<
    ShellDialogsSharedProps,
    | 'popoutClosePrompt'
    | 'managedWindowSession'
    | 'setPopoutClosePrompt'
    | 'memorySaveTarget'
    | 'setMemorySaveTarget'
    | 'markMemorySaveDirty'
    | 'shareSessionId'
    | 'setOptimisticShared'
    | 'handoffTarget'
  > & {
    workspaceRef: MutableRefObject<WorkspaceState>
    previewSessions: readonly PreviewSession[]
    previewSessionsLoaded: boolean
    createPreviewSessionAction: (input: CreatePreviewSessionInput) => Promise<PreviewSession>
    syncPreviewSessionAction: (id: string) => Promise<PreviewSession>
    updatePreviewSessionAction: (id: string, input: UpdatePreviewSessionInput) => Promise<PreviewSession>
    deletePreviewSessionAction: (id: string) => Promise<void>
    resolveRailPaneDrop?: (event: ReactDragEvent<HTMLElement>) => Resource | null
    sidebar?: RailSharedProps['sidebar']
    onSidebarChange?: RailSharedProps['onSidebarChange']
    handleSetResidentManagement: NonNullable<RailSharedProps['onSetResidentManagement']>
    platformError: string | null
    unreadSessionIds: ReadonlySet<string>
    selected: Resource | undefined
    setPurgeArchivedTargets: Dispatch<SetStateAction<Session[] | null>>
    handleOpenReference: SessionViewShared['onOpenReference']
    handleOpenResource: SessionViewShared['onOpenResource']
    handleRequestSaveMemory: SessionViewShared['onRequestSaveMemory']
    confirmPopoutClose: ShellDialogsSharedProps['onConfirmPopoutClose']
    startWorkspaceDrag: (event: ReactDragEvent<HTMLElement>, source: WorkspaceDragSource) => void
    endWorkspaceDrag: () => void
    requestAccountAction: (action: 'logout' | 'connect') => void
    memorySaveTarget: MemorySaveTarget | null
  }

function railPlacement(workspace: WorkspaceState): ShellOpenPlacement {
  return { source: 'rail', lockedAtClick: Boolean(activeWorkspace(workspace).locked) }
}

export function useShellViewProps(p: UseShellViewPropsParams) {
  const {
    sidebar, onSidebarChange,
    api, identityKey, authPhase, accountLocked, activeUser, isPopoutMode, section,
    activeFocusedPaneId, view, mobileRail, remote: remoteWorkspace, workspaceRef, machines, allSessions, projects,
    workspaceList, workspacesLoading, workspacesById, setWorkspacesById, cloudSkills,
    projectDetails, projectDetailLoading, projectDetailErrors, projectScriptsByProject,
    setProjectScriptsByProject, projectScriptsLoading,
    residentAgents,
    previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction, deletePreviewSessionAction,
    resolveRailPaneDrop,
    memoryScopes, ownerCredentials, availableProjectDevices, ownerAccountPools,
    catalogCache, ensureCatalog, runInspect, eventsBySession, eventHistoryReady, earlierHistoryBySession,
    eventErrors, busyBySession, sessionErrors, platformError, unreadSessionIds,
    selected, startingSessions, sharedOpenState, optimisticShared, setOptimisticShared,
    sessionStartErrors, setSessionStartErrors, sessionDrafts, setSessionDrafts,
    reviewDrafts, setReviewDrafts,
    sessionAttachments, setSessionAttachments, sessionAttachmentsRef,
    setSessionModels, sessionNativeChoices, setSessionNativeChoices,
    answered, setAnswered, scriptRunTitles, setScriptRunTitles, tablePaneTitles,
    setTablePaneTitles, memoryPaneTitles, setMemoryPaneTitles, newDrafts, setNewDrafts,
    newComposeByPane, setNewComposeByPane, submittingPanes, paneSubmitErrors,
    paneRevisionRef, draftRevisionRef, injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials, ensureOwnerDevices,
    loadOwnerAccountPools, loadMemoryCatalog, loadProjectScripts,
    loadProject, refreshProjects, refreshPlatform, loadWorkspaces, ensurePersonalWorkspace,
    createWorkspaceAction, deleteWorkspaceAction, loadChildEvents, canControlSession,
    sessionModels, toggleSessionAutoApprove, runSession,
    handoffConversation, reopenConversation, renameSession, archiveSession, unarchiveSession,
    bumpPaneRevision, setWorkspace, setView, selectSection, setTableFocusTarget,
    setMemoryFocusTarget, setScriptsFocusTarget, open, exitPopoutToWorkspace,
    popoutSession, openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, handleSetResidentManagement, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget, setDeleteSessionTarget,
    setPurgeArchivedTargets, handleBootstrapProjectResidentTeam,
    markReadThrough, handleOpenReference,
    handleOpenResource, setShareSessionId, shareSessionId, setHandoffTarget, handoffTarget,
    memorySaveTarget, setMemorySaveTarget,
    markMemorySaveDirty, handleRequestSaveMemory, popoutClosePrompt, setPopoutClosePrompt,
    managedWindowSession, confirmPopoutClose, startWorkspaceDrag, endWorkspaceDrag,
    requestAccountAction, toast,
  } = p

  // SSH and Kubernetes tree actions start a process before opening its tab.
  // Reconnect uses the original start callback and replaces an existing pane.
  const remote = useMemo<typeof remoteWorkspace>(() => ({
    ...remoteWorkspace,
    async start(...args) {
      const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
      if (limit) throw new Error(limit)
      return remoteWorkspace.start(...args)
    },
  }), [remoteWorkspace, workspaceRef])

  // Precision memoized railProps: independent of eventsBySession so streaming tokens never re-render WorkspaceRail.
  const railProps = useMemo<RailSharedProps>(() => ({
    remote, sidebar, onSidebarChange,
    onRemoteDragStart: (event: ReactDragEvent<HTMLElement>, resource: RemoteResource) => startWorkspaceDrag(event, { kind: 'rail-resource', resource }),
    api,
    user: api.currentUser,
    isLegacy: api.hasLegacyCredential,
    machines,
    sessions: allSessions,
    previewSessions,
    previewSessionsLoaded,
    residentAgents,
    unreadSessionIds,
    projects,
    selected,
    error: Boolean(platformError),
    onOpen: (resource, placement) => open(resource, placement ?? railPlacement(workspaceRef.current)),
    onCreatePreviewSession: !api.hasLegacyCredential && !accountLocked ? createPreviewSessionAction : undefined,
    onSyncPreviewSession: !api.hasLegacyCredential && !accountLocked ? syncPreviewSessionAction : undefined,
    onUpdatePreviewSession: !api.hasLegacyCredential && !accountLocked ? updatePreviewSessionAction : undefined,
    onDeletePreviewSession: !api.hasLegacyCredential && !accountLocked ? deletePreviewSessionAction : undefined,
    onPreviewSessionDragStart: (event: ReactDragEvent<HTMLElement>, item: PreviewSession) => startWorkspaceDrag(event, { kind: 'rail-preview', previewSessionId: item.id }),
    onPreviewSessionDragEnd: endWorkspaceDrag,
    resolveDroppedPaneResource: resolveRailPaneDrop,
    onOpenResidentAgent: !api.hasLegacyCredential
      ? (agent: ResidentAgent, placement?: OpenPlacement) => void handleOpenResidentAgent(agent, placement ?? railPlacement(workspaceRef.current))
      : undefined,
    onSetResidentManagement: !api.hasLegacyCredential ? handleSetResidentManagement : undefined,
    onCreateResidentAgent: !api.hasLegacyCredential ? handleOpenCreateResidentAgent : undefined,
    onEditResidentAgent: !api.hasLegacyCredential ? handleOpenEditResidentAgent : undefined,
    onRolloverResidentAgent: !api.hasLegacyCredential ? (agent: ResidentAgent) => setRolloverAgentTarget(agent) : undefined,
    onToggleResidentAgentEnabled: !api.hasLegacyCredential ? (agent: ResidentAgent, enabled: boolean) => void handleToggleResidentAgentEnabled(agent, enabled) : undefined,
    onDeleteResidentAgent: !api.hasLegacyCredential ? (agent: ResidentAgent) => setDeleteAgentTarget(agent) : undefined,
    onPopoutSession: popoutSession,
    canControlSession,
    onArchiveSession: (session: Session) => void archiveSession(session),
    onUnarchiveSession: (session: Session) => void unarchiveSession(session),
    onDeleteSession: (session: Session) => setDeleteSessionTarget(session),
    onPurgeArchivedSessions: (targets: Session[]) => setPurgeArchivedTargets(targets),
    onHandoffSession: (session: Session) => setHandoffTarget({ sessionId: session.id }),
    onSessionDragStart: (event: ReactDragEvent<HTMLElement>, session: Session) => startWorkspaceDrag(event, { kind: 'rail-session', sessionId: session.id }),
    onSessionDragEnd: endWorkspaceDrag,
    onNewProject: () => setView('create-project'),
    onAcceptInvite: () => setView('accept-invite'),
    onConnect: () => requestAccountAction('connect'),
    onLogout: () => requestAccountAction('logout'),
  }), [
    remote, sidebar, onSidebarChange, workspaceRef, startWorkspaceDrag, api, accountLocked, machines, allSessions,
    previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction, deletePreviewSessionAction,
    resolveRailPaneDrop, residentAgents,
    unreadSessionIds, projects, selected, platformError, open,
    handleOpenResidentAgent, handleOpenCreateResidentAgent, handleOpenEditResidentAgent, handleSetResidentManagement,
    setRolloverAgentTarget, handleToggleResidentAgentEnabled, setDeleteAgentTarget,
    popoutSession, canControlSession, archiveSession, unarchiveSession,
    setDeleteSessionTarget, setPurgeArchivedTargets, setHandoffTarget,
    endWorkspaceDrag, setView, requestAccountAction,
  ])

  const sessionViewSharedProps = useMemo<SessionViewShared>(() => ({
    api, authPhase, accountLocked, activeUser, isPopoutMode,
    machines, allSessions, projects, cloudSkills,
    workspacesById, setWorkspacesById, catalogCache, ensureCatalog,
    eventsBySession, eventHistoryReady, earlierHistoryBySession, eventErrors, busyBySession,
    sessionErrors, startingSessions, sharedOpenState,
    optimisticShared, sessionStartErrors, setSessionStartErrors,
    sessionDrafts, setSessionDrafts, sessionAttachments, setSessionAttachments,
    reviewDrafts, setReviewDrafts,
    sessionAttachmentsRef, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices, answered, setAnswered,
    injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles,
    searchWorkspaceFiles, uploadComposerAsset, revokeBlobUrlIfUnused,
    loadChildEvents, canControlSession, sessionModels,
    toggleSessionAutoApprove, runSession, refreshPlatform, loadWorkspaces,
    createWorkspaceAction, deleteWorkspaceAction, handoffConversation,
    reopenConversation, renameSession, archiveSession, unarchiveSession,
    open, exitPopoutToWorkspace, popoutSession, onOpenReference: handleOpenReference,
    onOpenResource: handleOpenResource, setShareSessionId, setHandoffTarget,
    setDeleteSessionTarget,
    onRequestSaveMemory: handleRequestSaveMemory,
  }), [
    api, authPhase, accountLocked, activeUser, isPopoutMode, machines, allSessions,
    projects, cloudSkills, workspacesById, setWorkspacesById, catalogCache, ensureCatalog,
    eventsBySession, eventHistoryReady, earlierHistoryBySession, eventErrors, busyBySession, sessionErrors,
    startingSessions, sharedOpenState, optimisticShared, sessionStartErrors,
    setSessionStartErrors, sessionDrafts, setSessionDrafts, sessionAttachments,
    reviewDrafts, setReviewDrafts,
    setSessionAttachments, sessionAttachmentsRef, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices, answered, setAnswered,
    injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, loadChildEvents, canControlSession,
    sessionModels, toggleSessionAutoApprove, runSession,
    refreshPlatform, loadWorkspaces, createWorkspaceAction, deleteWorkspaceAction,
    handoffConversation, reopenConversation, renameSession, archiveSession, unarchiveSession,
    open, exitPopoutToWorkspace, popoutSession, handleOpenReference,
    handleOpenResource, setShareSessionId, setHandoffTarget,
    setDeleteSessionTarget, handleRequestSaveMemory,
  ])

  const paneContext = useMemo<WorkspacePaneContextProps>(() => ({
    api, identityKey, section, activeFocusedPaneId, view, mobileRail,
    accountLocked, activeUser, remote, machines, allSessions, projects,
    workspaceList, workspacesLoading, cloudSkills, projectDetails, projectDetailLoading,
    projectDetailErrors, projectScriptsByProject, setProjectScriptsByProject,
    projectScriptsLoading,
    residentAgents, previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction, memoryScopes, ownerCredentials, availableProjectDevices,
    ownerAccountPools, catalogCache, ensureCatalog, runInspect, scriptRunTitles,
    setScriptRunTitles, tablePaneTitles, setTablePaneTitles, memoryPaneTitles,
    setMemoryPaneTitles, newDrafts, setNewDrafts, newComposeByPane, setNewComposeByPane,
    submittingPanes, paneSubmitErrors, sharedOpenState, paneRevisionRef, draftRevisionRef,
    injectedComposerRef, buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles,
    searchWorkspaceFiles, uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials,
    ensureOwnerDevices, loadOwnerAccountPools, loadMemoryCatalog, loadProjectScripts,
    loadProject, refreshProjects, refreshPlatform, loadWorkspaces,
    ensurePersonalWorkspace, createWorkspaceAction, bumpPaneRevision, setWorkspace, setView,
    selectSection, setTableFocusTarget, setMemoryFocusTarget, setScriptsFocusTarget, open,
    openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget, handleBootstrapProjectResidentTeam,
    markReadThrough,
    sessionViewSharedProps, hasMemorySaveTarget: Boolean(memorySaveTarget), toast,
  }), [
    api, identityKey, section, activeFocusedPaneId, view, mobileRail, accountLocked, activeUser,
    remote, machines, allSessions, projects, workspaceList, workspacesLoading,
    cloudSkills, projectDetails, projectDetailLoading, projectDetailErrors,
    projectScriptsByProject, setProjectScriptsByProject, projectScriptsLoading,
    residentAgents, previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction,
    memoryScopes, ownerCredentials, availableProjectDevices, ownerAccountPools, catalogCache,
    ensureCatalog, runInspect, scriptRunTitles, setScriptRunTitles, tablePaneTitles,
    setTablePaneTitles, memoryPaneTitles, setMemoryPaneTitles, newDrafts,
    setNewDrafts, newComposeByPane, setNewComposeByPane, submittingPanes, paneSubmitErrors,
    sharedOpenState, paneRevisionRef, draftRevisionRef, injectedComposerRef,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials, ensureOwnerDevices,
    loadOwnerAccountPools, loadMemoryCatalog, loadProjectScripts,
    loadProject, refreshProjects, refreshPlatform, loadWorkspaces, ensurePersonalWorkspace,
    createWorkspaceAction, bumpPaneRevision, setWorkspace, setView, selectSection,
    setTableFocusTarget, setMemoryFocusTarget, setScriptsFocusTarget, open,
    openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget,
    handleBootstrapProjectResidentTeam,
    markReadThrough, sessionViewSharedProps, memorySaveTarget, toast,
  ])

  const overlayDialogsProps = useMemo<ShellDialogsSharedProps>(() => ({
    api, identityKey, activeUser, machines, allSessions, projects,
    projectDetails, eventsBySession, catalogCache, ensureCatalog,
    loadProject, refreshPlatform, popoutClosePrompt, managedWindowSession,
    setPopoutClosePrompt, onConfirmPopoutClose: confirmPopoutClose, memorySaveTarget,
    setMemorySaveTarget, markMemorySaveDirty, shareSessionId, setShareSessionId,
    setOptimisticShared, handoffTarget, setHandoffTarget, handoffConversation,
  }), [
    api, identityKey, activeUser, machines, allSessions, projects, projectDetails,
    eventsBySession, catalogCache, ensureCatalog, loadProject, refreshPlatform,
    popoutClosePrompt, managedWindowSession, setPopoutClosePrompt, confirmPopoutClose,
    memorySaveTarget, setMemorySaveTarget, markMemorySaveDirty, shareSessionId,
    setShareSessionId, setOptimisticShared, handoffTarget, setHandoffTarget,
    handoffConversation,
  ])

  return {
    railProps,
    sessionViewSharedProps,
    paneContext,
    overlayDialogsProps,
  }
}
