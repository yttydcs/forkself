import { useMemo } from 'react'
import type { Dispatch, DragEvent as ReactDragEvent, SetStateAction } from 'react'
import type { ResidentAgent, Session } from '@/types'
import type { OpenPlacement, RemoteResource, Resource } from '@/workspace-state'
import type { MemorySaveTarget, WorkspaceDragSource } from './types'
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

export function useShellViewProps(p: UseShellViewPropsParams) {
  const {
    api, identityKey, authPhase, accountLocked, activeUser, isPopoutMode, section,
    activeFocusedPaneId, view, mobileRail, remote, machines, allSessions, projects,
    workspaceList, workspacesLoading, workspacesById, setWorkspacesById, cloudSkills,
    projectDetails, projectDetailLoading, projectDetailErrors, projectScriptsByProject,
    setProjectScriptsByProject, projectScriptsLoading, projectCasesByProject,
    projectCasesLoading, projectCasesError, sessionCasesBySession, residentAgents,
    memoryScopes, ownerCredentials, availableProjectDevices, ownerAccountPools,
    catalogCache, ensureCatalog, runInspect, eventsBySession, eventHistoryReady,
    eventErrors, busyBySession, sessionErrors, platformError, unreadSessionIds,
    selected, startingSessions, sharedOpenState, optimisticShared, setOptimisticShared,
    sessionStartErrors, setSessionStartErrors, sessionDrafts, setSessionDrafts,
    sessionAttachments, setSessionAttachments, sessionAttachmentsRef,
    sessionModelRevisions, setSessionModels, sessionNativeChoices, setSessionNativeChoices,
    answered, setAnswered, scriptRunTitles, setScriptRunTitles, tablePaneTitles,
    setTablePaneTitles, memoryPaneTitles, setMemoryPaneTitles, newDrafts, setNewDrafts,
    newComposeByPane, setNewComposeByPane, submittingPanes, paneSubmitErrors,
    paneRevisionRef, draftRevisionRef, injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials, ensureOwnerDevices,
    loadOwnerAccountPools, loadMemoryCatalog, loadProjectScriptsAndCases, loadProjectCases,
    loadProject, refreshProjects, refreshPlatform, loadWorkspaces, ensurePersonalWorkspace,
    createWorkspaceAction, deleteWorkspaceAction, loadChildEvents, canControlSession,
    sessionModelRevision, selectedSessionModel, toggleSessionAutoApprove, runSession,
    handoffConversation, reopenConversation, archiveSession, unarchiveSession,
    bumpPaneRevision, setWorkspace, setView, selectSection, setTableFocusTarget,
    setMemoryFocusTarget, setScriptsFocusTarget, open, exitPopoutToWorkspace,
    popoutSession, openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget, setDeleteSessionTarget,
    setPurgeArchivedTargets, handleBootstrapProjectResidentTeam, handleDecideCase,
    handleRetryCase, handleCancelCase, handleTakeoverCase, handleMergeBackCase, handleCaseUpdated, markReadThrough, handleOpenReference,
    handleOpenResource, setShareSessionId, shareSessionId, setHandoffTarget, handoffTarget,
    handleHandoffCaseSubmit, setCaseHandoffTarget, setInspectCaseTarget, memorySaveTarget, setMemorySaveTarget,
    markMemorySaveDirty, handleRequestSaveMemory, popoutClosePrompt, setPopoutClosePrompt,
    managedWindowSession, confirmPopoutClose, startWorkspaceDrag, endWorkspaceDrag,
    requestAccountAction, toast,
  } = p

  // Precision memoized railProps: independent of eventsBySession so streaming tokens never re-render WorkspaceRail.
  const railProps = useMemo<RailSharedProps>(() => ({
    remote,
    onRemoteDragStart: (event: ReactDragEvent<HTMLElement>, resource: RemoteResource) => startWorkspaceDrag(event, { kind: 'rail-resource', resource }),
    api,
    user: api.currentUser,
    isLegacy: api.hasLegacyCredential,
    machines,
    sessions: allSessions,
    caseTrees: projectCasesByProject,
    onLoadCases: loadProjectCases,
    residentAgents,
    unreadSessionIds,
    projects,
    selected,
    error: Boolean(platformError),
    onOpen: open,
    onOpenResidentAgent: !api.hasLegacyCredential ? (agent: ResidentAgent, placement?: OpenPlacement) => void handleOpenResidentAgent(agent, placement) : undefined,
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
    remote, startWorkspaceDrag, api, machines, allSessions, residentAgents, projectCasesByProject, loadProjectCases,
    unreadSessionIds, projects, selected, platformError, open,
    handleOpenResidentAgent, handleOpenCreateResidentAgent, handleOpenEditResidentAgent,
    setRolloverAgentTarget, handleToggleResidentAgentEnabled, setDeleteAgentTarget,
    popoutSession, canControlSession, archiveSession, unarchiveSession,
    setDeleteSessionTarget, setPurgeArchivedTargets, setHandoffTarget,
    endWorkspaceDrag, setView, requestAccountAction,
  ])

  const sessionViewSharedProps = useMemo<SessionViewShared>(() => ({
    api, authPhase, accountLocked, activeUser, isPopoutMode,
    machines, allSessions, projects, cloudSkills,
    workspacesById, setWorkspacesById, catalogCache, ensureCatalog,
    eventsBySession, eventHistoryReady, eventErrors, busyBySession,
    sessionErrors, startingSessions, sharedOpenState,
    optimisticShared, sessionStartErrors, setSessionStartErrors,
    sessionDrafts, setSessionDrafts, sessionAttachments, setSessionAttachments,
    sessionAttachmentsRef, sessionModelRevisions, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices, answered, setAnswered,
    projectCasesByProject, handleHandoffCaseSubmit, sessionCasesBySession, injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles,
    searchWorkspaceFiles, uploadComposerAsset, revokeBlobUrlIfUnused,
    loadChildEvents, canControlSession, sessionModelRevision, selectedSessionModel,
    toggleSessionAutoApprove, runSession, refreshPlatform, loadWorkspaces,
    createWorkspaceAction, deleteWorkspaceAction, handoffConversation,
    reopenConversation, archiveSession, unarchiveSession, handleTakeoverCase, handleMergeBackCase,
    open, exitPopoutToWorkspace, popoutSession, onOpenReference: handleOpenReference,
    onOpenResource: handleOpenResource, setShareSessionId, setHandoffTarget,
    setCaseHandoffTarget, setInspectCaseTarget, setDeleteSessionTarget,
    onRequestSaveMemory: handleRequestSaveMemory,
  }), [
    api, authPhase, accountLocked, activeUser, isPopoutMode, machines, allSessions,
    projects, cloudSkills, workspacesById, setWorkspacesById, catalogCache, ensureCatalog,
    eventsBySession, eventHistoryReady, eventErrors, busyBySession, sessionErrors,
    startingSessions, sharedOpenState, optimisticShared, sessionStartErrors,
    setSessionStartErrors, sessionDrafts, setSessionDrafts, sessionAttachments,
    setSessionAttachments, sessionAttachmentsRef, sessionModelRevisions, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices, answered, setAnswered,
    projectCasesByProject, handleHandoffCaseSubmit, sessionCasesBySession, injectedComposerRef, injectComposerReference,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, loadChildEvents, canControlSession,
    sessionModelRevision, selectedSessionModel, toggleSessionAutoApprove, runSession,
    refreshPlatform, loadWorkspaces, createWorkspaceAction, deleteWorkspaceAction,
    handoffConversation, reopenConversation, archiveSession, unarchiveSession,
    handleTakeoverCase, handleMergeBackCase, open, exitPopoutToWorkspace, popoutSession, handleOpenReference,
    handleOpenResource, setShareSessionId, setHandoffTarget, setCaseHandoffTarget,
    setInspectCaseTarget, setDeleteSessionTarget, handleRequestSaveMemory,
  ])

  const paneContext = useMemo<WorkspacePaneContextProps>(() => ({
    api, identityKey, section, activeFocusedPaneId, view, mobileRail,
    accountLocked, activeUser, remote, machines, allSessions, projects,
    workspaceList, workspacesLoading, cloudSkills, projectDetails, projectDetailLoading,
    projectDetailErrors, projectScriptsByProject, setProjectScriptsByProject,
    projectScriptsLoading, projectCasesByProject, projectCasesLoading, projectCasesError,
    residentAgents, memoryScopes, ownerCredentials, availableProjectDevices,
    ownerAccountPools, catalogCache, ensureCatalog, runInspect, scriptRunTitles,
    setScriptRunTitles, tablePaneTitles, setTablePaneTitles, memoryPaneTitles,
    setMemoryPaneTitles, newDrafts, setNewDrafts, newComposeByPane, setNewComposeByPane,
    submittingPanes, paneSubmitErrors, sharedOpenState, paneRevisionRef, draftRevisionRef,
    injectedComposerRef, buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles,
    searchWorkspaceFiles, uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials,
    ensureOwnerDevices, loadOwnerAccountPools, loadMemoryCatalog, loadProjectScriptsAndCases,
    loadProjectCases, loadProject, refreshProjects, refreshPlatform, loadWorkspaces,
    ensurePersonalWorkspace, createWorkspaceAction, bumpPaneRevision, setWorkspace, setView,
    selectSection, setTableFocusTarget, setMemoryFocusTarget, setScriptsFocusTarget, open,
    openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget, handleBootstrapProjectResidentTeam,
    handleDecideCase, handleRetryCase, handleCancelCase, handleTakeoverCase, handleMergeBackCase, handleCaseUpdated, markReadThrough,
    sessionViewSharedProps, hasMemorySaveTarget: Boolean(memorySaveTarget), toast,
  }), [
    api, identityKey, section, activeFocusedPaneId, view, mobileRail, accountLocked, activeUser,
    remote, machines, allSessions, projects, workspaceList, workspacesLoading,
    cloudSkills, projectDetails, projectDetailLoading, projectDetailErrors,
    projectScriptsByProject, setProjectScriptsByProject, projectScriptsLoading,
    projectCasesByProject, projectCasesLoading, projectCasesError, residentAgents,
    memoryScopes, ownerCredentials, availableProjectDevices, ownerAccountPools, catalogCache,
    ensureCatalog, runInspect, scriptRunTitles, setScriptRunTitles, tablePaneTitles,
    setTablePaneTitles, memoryPaneTitles, setMemoryPaneTitles, newDrafts,
    setNewDrafts, newComposeByPane, setNewComposeByPane, submittingPanes, paneSubmitErrors,
    sharedOpenState, paneRevisionRef, draftRevisionRef, injectedComposerRef,
    buildReferenceOptions, ensureReferenceData, ensureWorkspaceFiles, searchWorkspaceFiles,
    uploadComposerAsset, revokeBlobUrlIfUnused, ensureOwnerCredentials, ensureOwnerDevices,
    loadOwnerAccountPools, loadMemoryCatalog, loadProjectScriptsAndCases, loadProjectCases,
    loadProject, refreshProjects, refreshPlatform, loadWorkspaces, ensurePersonalWorkspace,
    createWorkspaceAction, bumpPaneRevision, setWorkspace, setView, selectSection,
    setTableFocusTarget, setMemoryFocusTarget, setScriptsFocusTarget, open,
    openOrFocusSplitTable, openHarnesses, popoutRemote, newRemoteTerminal,
    reconnectRemoteTerminal, startFromPane, resumeOnlyFromPane, handleOpenResidentAgent,
    handleOpenCreateResidentAgent, handleOpenEditResidentAgent, setRolloverAgentTarget,
    handleToggleResidentAgentEnabled, setDeleteAgentTarget,
    handleBootstrapProjectResidentTeam, handleDecideCase, handleRetryCase, handleCancelCase, handleTakeoverCase, handleMergeBackCase,
    handleCaseUpdated, markReadThrough, sessionViewSharedProps, memorySaveTarget, toast,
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
