import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { PlatformApi } from './api'
import { SharedReviewPage } from './attachment-review'
import type {
  AuthStatus,
  Machine,
  ResidentAgent,
  Session,
  User,
} from './types'
import { consumeInviteFragment } from './composer-helpers'
import { useCatalogCache } from './use-catalog-cache'
import { useComposerReferences } from './use-composer-references'
import { useWindowSync } from './use-window-sync'
import { useDashboardUpdate } from './use-dashboard-update'
import { useWorkspaceDnd } from './use-workspace-dnd'
import { readWorkspaceFilters } from './use-workspace-filters'
import { useWorkspaceLayout } from './use-workspace-layout'
import { usePlatform } from './use-platform'
import { useSessionUnread } from './use-session-unread'
import { ToastProvider, useToast } from './toast'
import { GlobalTitleTooltipBridge } from './ui'
import { PrimaryNavigation } from './primary-navigation'
import type { PrimarySection } from './primary-navigation'
import type { ConfigurationFocusTarget } from './configuration-workspace'
import type { ScriptsFocusTarget } from './scripts-workspace'
import { ModelPreferencesProvider } from './model-preferences'
import { SessionQuestionProvider } from './session-question-provider'
import { PersonalPluginProvider } from './personal-plugin-context'
import { parseMessageSelectionFromSearch } from './message-contract'
import { AccountBoundaryGate } from './app-shell-helpers'
import type { DeviceResource } from './machine-view'
import type { DriveFocusTarget, MemoryFocusTarget, TableFocusTarget } from './memory-workspace'
import { useRemoteWorkspace } from './use-remote-workspace'
import { parseRemoteWindow } from './remote-navigation'
import {
  createWorkspaceState,
  panesOf,
} from './workspace-state'
import type { PendingLayoutClose, Resource, WorkspaceSidebar } from './workspace-state'
import { buildAccountViewScope, parsePopoutLaunchParams } from './workspace-window-sync'
import type { ParsedPopoutLaunch } from './workspace-window-sync'
import { readPendingEmailActionToken } from './shell/types'
import type {
  AuthPhase,
  HandoffTarget,
  MemorySaveTarget,
  ModalView,
  ResidentAgentModalState,
  SharedOpenStatus,
  ShellOpenPlacement,
} from './shell/types'
import { useProjectListSync, useShellProjectData } from './shell/use-shell-auth-and-data'
import { useSessionActions } from './shell/use-session-actions'
import { useResidentAndCaseActions } from './shell/use-resident-and-case-actions'
import { useShellNavigation, useWorkspaceRouting } from './shell/use-shell-navigation'
import { useShellLifecycle, useShellSessionSubscriptions } from './shell/use-shell-lifecycle'
import { useShellViewProps } from './shell/use-shell-view-props'
import { ShellPublicAndAuthRoutes } from './shell/ShellAuthGate'
import { WorkspaceSection } from './shell/WorkspaceSection'
import { PrimarySectionsView } from './shell/PrimarySectionsView'
import { ShellModals, ShellOverlayDialogs } from './shell/ShellModals'
import { PopoutSessionView } from './shell/PopoutSessionView'

export {
  catalogCacheKey,
  mergeBaseCatalogResult,
  mergeModelCatalogResult,
  pruneModelStatesAfterBase,
} from './use-catalog-cache'

function subscribeToFragment(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

export function App({ initialApi }: { initialApi?: PlatformApi } = {}) {
  const hash = useSyncExternalStore(subscribeToFragment, () => window.location.hash, () => '')
  const review = hash.match(/^#review=([^&]*)$/)
  return (
    <ToastProvider>
      <GlobalTitleTooltipBridge />
      {review ? <SharedReviewPage key={review[1]} token={review[1]} initialApi={initialApi} /> : <AppContent initialApi={initialApi} />}
    </ToastProvider>
  )
}

function AppContent({ initialApi }: { initialApi?: PlatformApi } = {}) {
  const toast = useToast()
  const [api, setApi] = useState<PlatformApi>(() => initialApi ?? new PlatformApi())
  const accountBoundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary, () => api.accountBoundary)
  const accountLocked = Boolean(api.currentUser && !api.accountVerified)
  const [identityKey, setIdentityKey] = useState(() => api.identityKey)
  const [profileOverride, setProfileOverride] = useState<{ key: string; user: User } | null>(null)
  const activeUser = (profileOverride?.key === identityKey ? profileOverride.user : api.currentUser) ?? null
  const [authPhase, setAuthPhase] = useState<AuthPhase>(() => (api.hasLegacyCredential || api.currentUser ? 'authenticated' : 'checking'))
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null)
  const [authStatusError, setAuthStatusError] = useState<string | null>(null)
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(() => consumeInviteFragment())
  const [publicShareToken, setPublicShareToken] = useState<string | null>(() => new URLSearchParams(window.location.search).get('share')?.trim() || null)
  const [publicTableShareToken, setPublicTableShareToken] = useState<string | null>(() => new URLSearchParams(window.location.search).get('tableShare')?.trim() || null)
  const [emailActionToken, setEmailActionToken] = useState<string | null>(() => readPendingEmailActionToken())
  const [emailActionAwaitingLogin, setEmailActionAwaitingLogin] = useState(false)
  const [authCheckRevision, setAuthCheckRevision] = useState(0)
  const [popoutLaunch, setPopoutLaunch] = useState<ParsedPopoutLaunch>(() => parsePopoutLaunchParams(window.location.search))

  const [view, setView] = useState<ModalView>(null)
  const [enrollInitialMode, setEnrollInitialMode] = useState<'node' | 'k8s-node' | 'cluster'>('node')
  const [section, setSection] = useState<PrimarySection>(() => (parseMessageSelectionFromSearch(window.location.search) ? 'information' : 'workspace'))
  const [visitedSections, setVisitedSections] = useState<ReadonlySet<PrimarySection>>(
    () => new Set(parseMessageSelectionFromSearch(window.location.search) ? ['workspace', 'information'] : ['workspace']),
  )
  const [deviceResource, setDeviceResource] = useState<DeviceResource>({ kind: 'machines' })
  const [configurationDirty, setConfigurationDirty] = useState(false)
  const [scriptsDirty, setScriptsDirty] = useState(false)
  const [deviceDirty, setDeviceDirty] = useState(false)
  const [memoryDirty, setMemoryDirty] = useState(false)
  const [memorySaveDirty, setMemorySaveDirty] = useState(false)
  const [scriptsFocusTarget, setScriptsFocusTarget] = useState<ScriptsFocusTarget | null>(null)
  const [configurationFocusTarget, setConfigurationFocusTarget] = useState<ConfigurationFocusTarget | null>(null)
  const [scriptRunTitles, setScriptRunTitles] = useState<Record<string, string>>({})
  const [tablePaneTitles, setTablePaneTitles] = useState<Record<string, string>>({})
  const [memoryPaneTitles, setMemoryPaneTitles] = useState<Record<string, string>>({})
  const [memorySaveTarget, setMemorySaveTarget] = useState<MemorySaveTarget | null>(null)
  const memorySaveNonceRef = useRef(0)
  const [shareSessionId, setShareSessionId] = useState<string | null>(null)
  const [sharedOpenState, setSharedOpenState] = useState<Record<string, SharedOpenStatus>>({})
  const [retainedSharedSessions, setRetainedSharedSessions] = useState<Record<string, Session>>({})
  const [handoffTarget, setHandoffTarget] = useState<HandoffTarget | null>(null)
  const [pendingAccountAction, setPendingAccountAction] = useState<'logout' | 'connect' | null>(null)
  const [pendingLayoutClose, setPendingLayoutClose] = useState<PendingLayoutClose | null>(null)
  const [workspace, setWorkspace] = useState(createWorkspaceState)
  const [remoteLaunch, setRemoteLaunch] = useState(() => parseRemoteWindow(window.location.search))
  const [isRemoteWindow] = useState(() => Boolean(remoteLaunch.resource || remoteLaunch.invalid))
  const railCollapsed = workspace.sidebar?.collapsed ?? false
  const [mobileRail, setMobileRail] = useState(false)
  const [machineId, setMachineId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [residentAgentModal, setResidentAgentModal] = useState<ResidentAgentModalState>(null)
  const [rolloverAgentTarget, setRolloverAgentTarget] = useState<ResidentAgent | null>(null)
  const [memoryFocusTarget, setMemoryFocusTarget] = useState<MemoryFocusTarget | null>(null)
  const [tableFocusTarget, setTableFocusTarget] = useState<TableFocusTarget | null>(null)
  const [driveFocusTarget, setDriveFocusTarget] = useState<DriveFocusTarget | null>(null)

  const identityAbortRef = useRef<AbortController>(new AbortController())
  const openSessionIdSetRef = useRef<ReadonlySet<string>>(new Set())
  const machinesRef = useRef<Machine[]>([])
  const sessionsRef = useRef<Session[]>([])
  const workspaceRef = useRef(workspace)
  workspaceRef.current = workspace
  const unsavedWorkRef = useRef(false)
  const explicitWindowCloseRef = useRef(false)
  const clearMovingPaneIfRemovedRef = useRef<(removed: ReadonlySet<string>) => void>(() => {})
  const openRef = useRef<(resource: Resource, placement?: ShellOpenPlacement) => void>(() => {})
  const exitPopoutToWorkspaceRef = useRef<(sessionId?: string) => void>(() => {})
  const ensureOwnerDevicesRef = useRef<(force?: boolean) => void>(() => {})

  const isSiteAdmin = Boolean(!api.hasLegacyCredential && activeUser?.isSiteAdmin)
  const devicesVisited = visitedSections.has('devices')

  const projectData = useShellProjectData({
    api,
    authPhase,
    identityKey,
    accountLocked,
    activeUser,
    isSiteAdmin,
    publicShareToken,
    section,
    devicesVisited,
    identityAbortRef,
    toast,
  })
  const {
    cloudSkillsEnabled, cloudSkills, setCloudSkills, refreshCloudSkills,
    nodeTargetVersion, handleSystemSettingsChanged,
    projects, projectsError, projectDetails, projectDetailLoading, projectDetailErrors,
    projectLoadedRef, refreshProjects, loadProject,
    workspacesById, setWorkspacesById, workspaceList, workspacesLoading,
    loadWorkspaces, ensurePersonalWorkspace, createWorkspaceAction, deleteWorkspaceAction,
    residentAgents, setResidentAgents, lastResidentSyncSigRef, refreshResidentAgents,
    previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction, deletePreviewSessionAction,
    projectScriptsByProject, setProjectScriptsByProject, projectScriptsLoading,
    loadProjectScripts,
    resetProjectDataState,
  } = projectData

  const catalog = useCatalogCache({
    api,
    authPhase,
    identityAbortRef,
    machinesRef,
    sessionsRef,
  })
  const { catalogCache, ensureCatalog, runInspect, cancelInspect, reset: resetCatalog } = catalog

  const isPopoutMode = popoutLaunch.mode === 'session' || popoutLaunch.mode === 'invalid'
  const popoutSessionId = popoutLaunch.mode === 'session' ? popoutLaunch.sessionId : null
  const {
    active,
    selected,
    workspaceSelectedId,
    openSessionIdSet,
    readySharedSessionIds,
    pollableSubscribedIds,
    pollableSelectedSessionId,
    foregroundSessionIds,
    handleShareExpired,
  } = useShellSessionSubscriptions({
    api,
    workspace,
    section,
    isPopoutMode,
    popoutSessionId,
    sharedOpenState,
    setSharedOpenState,
    setRetainedSharedSessions,
    openSessionIdSetRef,
  })

  const liveApi = !publicShareToken && !publicTableShareToken && !emailActionToken && authPhase === 'authenticated' ? api : null
  const platform = usePlatform(
    liveApi,
    pollableSelectedSessionId,
    pollableSubscribedIds,
    accountLocked,
    foregroundSessionIds,
    { readySharedSessionIds, onShareExpired: handleShareExpired },
  )
  const {
    refresh: refreshPlatform,
    runSession,
    updateSession: updatePlatformSession,
    updateMachineMetadata,
  } = platform

  useProjectListSync(
    projectData.projectListReady && !accountLocked ? liveApi : null,
    identityKey, projects, platform.sessions, refreshProjects,
  )

  const remote = useRemoteWorkspace(
    liveApi,
    platform.machines,
    !publicShareToken && !publicTableShareToken && !accountLocked && (section === 'workspace' || section === 'devices'),
  )
  const {
    enabled: remoteEnabled,
    devices: remoteDevices,
    sessions: remoteSessions,
    start: startRemote,
    deleteSession: deleteRemoteSession,
  } = remote

  const sessionActions = useSessionActions({
    api,
    authPhase,
    accountLocked,
    activeUser,
    isPopoutMode,
    projects,
    platformSessions: platform.sessions,
    openSessionIdSet,
    foregroundSessionIds,
    openSessionIdSetRef,
    sharedOpenState,
    setSharedOpenState,
    retainedSharedSessions,
    setRetainedSharedSessions,
    identityAbortRef,
    workspaceRef,
    setWorkspace,
    setMobileRail,
    setHandoffTarget,
    clearMovingPaneIfRemovedRef,
    refreshPlatform,
    runSession,
    updatePlatformSession,
    openRef,
    exitPopoutToWorkspaceRef,
    toast,
  })
  const {
    newDrafts, setNewDrafts, newDraftsRef,
    newComposeByPane, setNewComposeByPane, newComposeRef,
    submittingPanes, paneSubmitErrors,
    sessionDrafts, setSessionDrafts,
    reviewDrafts, setReviewDrafts,
    sessionAttachments, setSessionAttachments, sessionAttachmentsRef,
    setSessionModels, sessionNativeChoices, setSessionNativeChoices,
    sessionStartErrors, setSessionStartErrors, startingSessions,
    optimisticShared, setOptimisticShared, answered, setAnswered,
    deleteSessionTarget, setDeleteSessionTarget, deletingSession,
    purgeArchivedTargets, setPurgeArchivedTargets, purgingArchived,
    submittingPaneLocksRef, paneRevisionRef, draftRevisionRef,
    allSessions,
    bumpPaneRevision, revokeBlobUrlIfUnused, cleanupRemovedPanes,
    sessionModels, canControlSession,
    reopenConversation, startFromPane, resumeOnlyFromPane, loadChildEvents,
    renameSession, archiveSession, unarchiveSession,
    handleConfirmDeleteSession, handleConfirmPurgeArchivedSessions,
    toggleSessionAutoApprove, handoffConversation, resetSessionActionState,
  } = sessionActions

  machinesRef.current = platform.machines
  sessionsRef.current = allSessions

  const residentActions = useResidentAndCaseActions({
    api,
    projects,
    allSessions,
    residentAgents,
    workspaceRef,
    setResidentAgents,
    setResidentAgentModal,
    updatePlatformSession,
    refreshPlatform,
    refreshProjects,
    refreshResidentAgents,
    ensureOwnerDevicesRef,
    openRef,
    toast,
  })
  const {
    deleteAgentTarget, setDeleteAgentTarget, deletingAgent,
    handleOpenResidentAgent, handleOpenCreateResidentAgent, handleOpenEditResidentAgent, handleSetResidentManagement,
    handleSaveResidentAgent, handleToggleResidentAgentEnabled,
    handleConfirmRolloverResidentAgent, handleConfirmDeleteResidentAgent,
    handleBootstrapProjectResidentTeam,
    resetResidentActionState,
  } = residentActions

  const { selectSection, isDisposableNewPane, open, authorizedRemote } = useWorkspaceRouting({
    section,
    setSection,
    setVisitedSections,
    setDeviceResource,
    setWorkspace,
    setMobileRail,
    workspaceRef,
    submittingPaneLocksRef,
    newDraftsRef,
    newComposeRef,
    bumpPaneRevision,
    cleanupRemovedPanes,
    remoteEnabled,
    remoteDevices,
    remoteSessions,
  })
  openRef.current = open

  const references = useComposerReferences({
    api,
    authPhase,
    identityAbortRef,
    machines: platform.machines,
    projects,
    allSessions,
    remoteDevices,
  })
  const {
    memoryScopes, ownerCredentials, ownerDevices, ownerAccountPools,
    availableProjectDevices, injectedComposerRef,
    ensureOwnerCredentials, ensureOwnerDevices, loadOwnerAccountPools,
    loadMemoryCatalog, ensureReferenceData, uploadComposerAsset,
    ensureWorkspaceFiles, searchWorkspaceFiles, buildReferenceOptions,
    injectComposerReference, invalidateTableReferences,
    reset: resetReferences,
  } = references
  ensureOwnerDevicesRef.current = ensureOwnerDevices

  const accountViewScope = authPhase === 'authenticated' && !accountLocked
    ? buildAccountViewScope(api.origin, api.currentUser?.id, api.hasLegacyCredential)
    : null
  const dragAccountScope = accountViewScope ?? `local::${identityKey}`
  const hasReviewDraft = Object.values(reviewDrafts).some(list => list.length > 0)
  const popoutDirty = configurationDirty || Object.values(newDrafts).some(Boolean) || Object.values(sessionDrafts).some(Boolean) || hasReviewDraft || Object.values(sessionAttachments).some((list) => list.length > 0)
  const hasReachableNewDraft = useMemo(
    () => !isPopoutMode && workspace.tabs.some((tab) => panesOf(tab.root).some((pane) => pane.resource.kind === 'new' && (Boolean(newDrafts[pane.id]?.trim()) || Boolean(newComposeByPane[pane.id]?.attachments?.length)))),
    [isPopoutMode, workspace.tabs, newDrafts, newComposeByPane],
  )
  const hasUnsavedWork = remote.dirty || configurationDirty || scriptsDirty || deviceDirty || memoryDirty || memorySaveDirty || hasReachableNewDraft || hasReviewDraft || Object.values(sessionDrafts).some((value) => Boolean(value.trim())) || Object.values(sessionAttachments).some((list) => list.length > 0)
  unsavedWorkRef.current = hasUnsavedWork
  useDashboardUpdate(Boolean(liveApi) && !accountLocked && !isPopoutMode && !isRemoteWindow, unsavedWorkRef)
  useWorkspaceLayout({
    api: popoutLaunch.mode !== 'none' || isRemoteWindow ? null : liveApi,
    identityKey,
    scope: accountViewScope,
    streamConnected: platform.streamConnected,
    workspace,
    toast,
    apply: (next, removed) => {
      cleanupRemovedPanes(removed)
      setWorkspace(next)
    },
    protected: ({ id, resource }) => {
      if (submittingPaneLocksRef.current.has(id)) return true
      if (resource.kind === 'new') return Boolean(newDraftsRef.current[id]?.trim() || newComposeRef.current[id]?.attachments?.length)
      if (resource.kind === 'session') {
        return Boolean(sessionActions.sessionDraftsRef.current[resource.sessionId]?.trim() || reviewDrafts[resource.sessionId]?.length || sessionAttachmentsRef.current[resource.sessionId]?.length)
      }
      return remote.dirty && (resource.kind === 'terminal' || resource.kind === 'kubernetes-logs' || resource.kind === 'kubernetes')
    },
  })

  const windowSync = useWindowSync({
    api,
    identityKey,
    accountViewScope,
    popoutLaunch,
    setPopoutLaunch,
    isPopoutMode,
    sessions: platform.sessions,
    sessionsLoaded: platform.sessionsLoaded,
    retainedSharedSessions,
    allSessions,
    popoutDirty,
    unsavedWorkRef,
    explicitWindowCloseRef,
    setWorkspace,
    setSection,
    open,
    toast,
  })
  const {
    authorizedPopoutSession, managedWindowSession,
    popoutClosePrompt, setPopoutClosePrompt, popoutHighlight,
    remoteMenuEntries, focusRemoteView, requestCloseRemoteView,
    confirmPopoutClose, exitPopoutToWorkspace, popoutSession,
    clearRemoteViews, clearLaunchTimers, reset: resetWindowSync,
  } = windowSync
  exitPopoutToWorkspaceRef.current = exitPopoutToWorkspace

  const dnd = useWorkspaceDnd({
    api,
    activeUser,
    dragAccountScope,
    workspace,
    workspaceRef,
    setWorkspace,
    allSessions,
    previewSessions,
    projects,
    remoteSessions,
    remoteDevices,
    authorizedRemote,
    isDisposableNewPane,
    bumpPaneRevision,
    cleanupRemovedPanes,
    newDraftsRef,
    setNewDrafts,
    newComposeRef,
    setNewComposeByPane,
    onInjectReference: injectComposerReference,
    toast,
  })
  const {
    activeDrag, movingPane, tabDropIndex, setTabDropIndex, activeCanvasDrag,
    cancelMoveMode, startWorkspaceDrag, endWorkspaceDrag, resolveRailPaneDrop,
    handlePaneDrop, handleTabBarDrop, handleSplitWithDuplicatePreserve,
    startMovePane, chooseDockPosition, clearMovingPaneIfRemoved, reset: resetDnd,
  } = dnd
  clearMovingPaneIfRemovedRef.current = clearMovingPaneIfRemoved

  const activeUnreadSessionId = accountLocked || memorySaveTarget || handoffTarget ? null : isPopoutMode
    ? (authorizedPopoutSession && !view && !popoutClosePrompt ? authorizedPopoutSession.id : null)
    : (section === 'workspace' && !view && !mobileRail ? workspaceSelectedId : null)
  const unread = useSessionUnread(
    liveApi,
    platform.identityVersion,
    platform.sessions,
    platform.sessionsLoaded,
    platform.eventsBySession,
    platform.eventHistoryReady,
    activeUnreadSessionId,
  )
  const { markReadThrough } = unread

  const resetScopedState = useCallback(() => {
    identityAbortRef.current.abort()
    identityAbortRef.current = new AbortController()
    resetWindowSync()
    resetCatalog()
    resetReferences()
    resetDnd()
    resetProjectDataState()
    resetSessionActionState()
    resetResidentActionState()
    setWorkspace(createWorkspaceState())
    setSection('workspace')
    setVisitedSections(new Set(['workspace']))
    setDeviceResource({ kind: 'machines' })
    setConfigurationDirty(false)
    setScriptsDirty(false)
    setDeviceDirty(false)
    setMemoryDirty(false)
    setMemorySaveDirty(false)
    setScriptsFocusTarget(null)
    setConfigurationFocusTarget(null)
    setScriptRunTitles({})
    setTablePaneTitles({})
    setMemoryPaneTitles({})
    setMemorySaveTarget(null)
    setShareSessionId(null)
    setHandoffTarget(null)
    setPendingAccountAction(null)
    setPendingLayoutClose(null)
    setMobileRail(false)
    setMachineId(null)
    setResidentAgentModal(null)
    setRolloverAgentTarget(null)
    setMemoryFocusTarget(null)
    setTableFocusTarget(null)
    setDriveFocusTarget(null)
    toast.clear()
  }, [resetCatalog, resetDnd, resetProjectDataState, resetReferences, resetResidentActionState, resetSessionActionState, resetWindowSync, toast])

  useShellLifecycle({
    api,
    authPhase,
    authCheckRevision,
    identityKey,
    accountLocked,
    publicShareToken,
    publicTableShareToken,
    isPopoutMode,
    activeTabId: active.id,
    hasUnsavedWork,
    remoteEnabled,
    remoteLaunch,
    setRemoteLaunch,
    unreadWarning: unread.warning,
    emailActionAwaitingLogin,
    emailActionToken,
    setEmailActionToken,
    setEmailActionAwaitingLogin,
    setAuthPhase,
    setAuthStatus,
    setAuthStatusError,
    setIdentityKey,
    setView,
    setWorkspace,
    identityAbortRef,
    explicitWindowCloseRef,
    resetScopedState,
    resetDnd,
    clearRemoteViews,
    clearLaunchTimers,
    platformSessions: platform.sessions,
    residentAgents,
    lastResidentSyncSigRef,
    refreshResidentAgents,
    toast,
  })

  const markConfigurationDirty = useCallback((dirty: boolean) => setConfigurationDirty((current) => (current === dirty ? current : dirty)), [])
  const markScriptsDirty = useCallback((dirty: boolean) => setScriptsDirty((current) => (current === dirty ? current : dirty)), [])
  const markDeviceDirty = useCallback((dirty: boolean) => setDeviceDirty((current) => (current === dirty ? current : dirty)), [])
  const markMemoryDirty = useCallback((dirty: boolean) => setMemoryDirty((current) => (current === dirty ? current : dirty)), [])
  const markMemorySaveDirty = useCallback((dirty: boolean) => setMemorySaveDirty((current) => (current === dirty ? current : dirty)), [])
  const previewInvite = useCallback((token: string) => api.previewInvitation(token), [api])

  const nav = useShellNavigation({
    api,
    isPopoutMode,
    nodeTargetVersion,
    machines: platform.machines,
    allSessions,
    previewSessions,
    projects,
    remoteDevices,
    remoteSessions,
    scriptRunTitles,
    setScriptRunTitles,
    tablePaneTitles,
    setTablePaneTitles,
    memoryPaneTitles,
    setMemoryPaneTitles,
    pendingLayoutClose,
    setPendingLayoutClose,
    setPendingAccountAction,
    setView,
    setMachineId,
    setBusy,
    setMobileRail,
    setWorkspace,
    setScriptsFocusTarget,
    setDriveFocusTarget,
    workspaceRef,
    submittingPaneLocksRef,
    newDraftsRef,
    unsavedWorkRef,
    authorizedRemote,
    startRemote,
    deleteRemoteSession,
    cleanupRemovedPanes,
    refreshPlatform,
    refreshProjects,
    open,
    selectSection,
    exitPopoutToWorkspace,
    toast,
  })
  const {
    handleUpdateMachine,
    handleBatchUpdateMachines,
    title,
    popoutRemote,
    newRemoteTerminal,
    reconnectRemoteTerminal,
    requestLayoutClose,
    confirmLayoutClose,
    runAccountAction,
    requestAccountAction,
    inspectMachine,
    openHarnesses,
    handleRetryPlatform,
    handleRetryProjects,
    openOrFocusSplitTable,
    handleOpenResource,
    handleOpenReference,
  } = nav

  const handleRequestSaveMemory = useMemo(
    () => api.hasLegacyCredential
      ? undefined
      : (sessionId: string, initialContent?: string) =>
          setMemorySaveTarget({ sessionId, initialContent, nonce: ++memorySaveNonceRef.current }),
    [api.hasLegacyCredential],
  )

  const sidebar = useMemo(() => workspace.sidebar ?? { filters: readWorkspaceFilters(accountViewScope) },
    [accountViewScope, workspace.sidebar])
  const handleSidebarChange = useCallback((update: (prev: WorkspaceSidebar) => WorkspaceSidebar) => {
    setWorkspace(current => ({ ...current, sidebar: update(current.sidebar ?? {}) }))
  }, [])
  const handleToggleRailCollapsed = useCallback(() => {
    handleSidebarChange(prev => ({ ...prev, collapsed: !prev.collapsed }))
  }, [handleSidebarChange])
  const handleOpenMobileRail = useCallback(() => setMobileRail(true), [])

  const { railProps, sessionViewSharedProps, paneContext, overlayDialogsProps } = useShellViewProps({
    workspaceRef,
    sidebar: accountViewScope ? sidebar : undefined,
    onSidebarChange: accountViewScope ? handleSidebarChange : undefined,
    api, identityKey, authPhase, accountLocked, activeUser, isPopoutMode, section,
    activeFocusedPaneId: active.focusedPaneId, view, mobileRail, remote,
    machines: platform.machines, allSessions, projects, workspaceList, workspacesLoading,
    workspacesById, setWorkspacesById, cloudSkills, projectDetails, projectDetailLoading,
    projectDetailErrors, projectScriptsByProject, setProjectScriptsByProject,
    projectScriptsLoading,
    residentAgents, previewSessions, previewSessionsLoaded, createPreviewSessionAction, syncPreviewSessionAction, updatePreviewSessionAction, deletePreviewSessionAction,
    resolveRailPaneDrop,
    memoryScopes, ownerCredentials,
    availableProjectDevices, ownerAccountPools, catalogCache, ensureCatalog, runInspect,
    eventsBySession: platform.eventsBySession, eventHistoryReady: platform.eventHistoryReady,
    earlierHistoryBySession: platform.earlierHistoryBySession,
    eventErrors: platform.eventErrors, busyBySession: platform.busyBySession,
    sessionErrors: platform.sessionErrors, platformError: platform.error,
    unreadSessionIds: unread.unreadSessionIds, selected, startingSessions, sharedOpenState,
    optimisticShared, setOptimisticShared, sessionStartErrors, setSessionStartErrors,
    sessionDrafts, setSessionDrafts, sessionAttachments, setSessionAttachments,
    reviewDrafts, setReviewDrafts,
    sessionAttachmentsRef, setSessionModels,
    sessionNativeChoices, setSessionNativeChoices, answered, setAnswered,
    scriptRunTitles, setScriptRunTitles, tablePaneTitles, setTablePaneTitles,
    memoryPaneTitles, setMemoryPaneTitles, newDrafts, setNewDrafts,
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
    managedWindowSession: Boolean(managedWindowSession), confirmPopoutClose,
    startWorkspaceDrag, endWorkspaceDrag, requestAccountAction, toast,
  })

  if (
    (emailActionToken && !emailActionAwaitingLogin) ||
    publicTableShareToken ||
    publicShareToken ||
    authPhase !== 'authenticated'
  ) {
    return (
      <ShellPublicAndAuthRoutes
        api={api}
        activeUser={activeUser}
        authPhase={authPhase}
        authStatus={authStatus}
        authStatusError={authStatusError}
        pendingInviteToken={pendingInviteToken}
        setPendingInviteToken={setPendingInviteToken}
        emailActionToken={emailActionToken}
        setEmailActionToken={setEmailActionToken}
        emailActionAwaitingLogin={emailActionAwaitingLogin}
        setEmailActionAwaitingLogin={setEmailActionAwaitingLogin}
        publicTableShareToken={publicTableShareToken}
        setPublicTableShareToken={setPublicTableShareToken}
        publicShareToken={publicShareToken}
        setPublicShareToken={setPublicShareToken}
        setAuthCheckRevision={setAuthCheckRevision}
        setVisitedSections={setVisitedSections}
        setSection={setSection}
        setTableFocusTarget={setTableFocusTarget}
        workspaceRef={workspaceRef}
        setWorkspace={setWorkspace}
        previewInvite={previewInvite}
        resetScopedState={resetScopedState}
        setApi={setApi}
        setAuthPhase={setAuthPhase}
      />
    )
  }

  return (
    <AccountBoundaryGate api={api} boundary={accountBoundary} dirty={hasUnsavedWork}>
      <ModelPreferencesProvider key={identityKey} api={api} identityKey={identityKey}>
        <PersonalPluginProvider api={api}>
        <SessionQuestionProvider api={api}>
        {isPopoutMode ? (
          <PopoutSessionView
            api={api}
            popoutHighlight={popoutHighlight}
            popoutLaunch={popoutLaunch}
            popoutSessionId={popoutSessionId}
            sessionsLoaded={platform.sessionsLoaded}
            authorizedPopoutSession={authorizedPopoutSession}
            sharedOpenState={sharedOpenState}
            view={view}
            popoutClosePrompt={popoutClosePrompt}
            hasMemorySaveTarget={Boolean(memorySaveTarget)}
            onExitPopoutToWorkspace={exitPopoutToWorkspace}
            onMarkReadThrough={markReadThrough}
            sessionViewSharedProps={sessionViewSharedProps}
          />
        ) : (
          <>
            <div className="workspace-shell">
              <a className="skip-link" href={section === 'workspace' ? '#workspace-content' : `#section-${section}`}>跳到主要内容</a>
              <PrimaryNavigation
                section={section}
                user={activeUser ?? undefined}
                unread={unread.unreadSessionIds.size > 0}
                scriptsDirty={scriptsDirty}
                configurationDirty={configurationDirty}
                informationDirty={memoryDirty}
                deviceDirty={deviceDirty || remote.dirty}
                onSelect={selectSection}
              />
              <WorkspaceSection
                hidden={section !== 'workspace'}
                workspace={workspace}
                setWorkspace={setWorkspace}
                activeTabId={active.id}
                railProps={railProps}
                railCollapsed={railCollapsed}
                onToggleRailCollapsed={handleToggleRailCollapsed}
                onOpenMobileRail={handleOpenMobileRail}
                platformError={platform.error}
                projectsError={projectsError}
                onRetryPlatform={handleRetryPlatform}
                onRetryProjects={handleRetryProjects}
                movingPane={movingPane}
                onCancelMoveMode={cancelMoveMode}
                activeDrag={activeDrag}
                activeCanvasDrag={activeCanvasDrag}
                tabDropIndex={tabDropIndex}
                setTabDropIndex={setTabDropIndex}
                title={title}
                remoteViewList={remoteMenuEntries}
                isDisposableNewPane={isDisposableNewPane}
                onRequestLayoutClose={requestLayoutClose}
                onOpen={open}
                onStartWorkspaceDrag={startWorkspaceDrag}
                onEndWorkspaceDrag={endWorkspaceDrag}
                onPaneDrop={handlePaneDrop}
                onTabBarDrop={handleTabBarDrop}
                onSplitWithDuplicatePreserve={handleSplitWithDuplicatePreserve}
                onStartMovePane={startMovePane}
                onChooseDockPosition={chooseDockPosition}
                onPopoutSession={popoutSession}
                onPopoutRemote={popoutRemote}
                onFocusRemoteView={focusRemoteView}
                onRequestCloseRemoteView={requestCloseRemoteView}
                paneContext={paneContext}
              />
              <PrimarySectionsView
                api={api}
                identityKey={identityKey}
                section={section}
                visitedSections={visitedSections}
                activeUser={activeUser}
                isSiteAdmin={isSiteAdmin}
                cloudSkillsEnabled={cloudSkillsEnabled}
                nodeTargetVersion={nodeTargetVersion}
                deviceResource={deviceResource}
                machines={platform.machines}
                allSessions={allSessions}
                projects={projects}
                projectDetails={projectDetails}
                projectDetailErrors={projectDetailErrors}
                projectLoadedRef={projectLoadedRef}
                residentAgents={residentAgents}
                ownerDevices={ownerDevices}
                ownerAccountPools={ownerAccountPools}
                eventsBySession={platform.eventsBySession}
                platformError={platform.error}
                remote={remote}
                workspaceRef={workspaceRef}
                setWorkspace={setWorkspace}
                setMobileRail={setMobileRail}
                setView={setView}
                setEnrollInitialMode={setEnrollInitialMode}
                setScriptRunTitles={setScriptRunTitles}
                scriptsFocusTarget={scriptsFocusTarget}
                configurationFocusTarget={configurationFocusTarget}
                memoryFocusTarget={memoryFocusTarget}
                tableFocusTarget={tableFocusTarget}
                driveFocusTarget={driveFocusTarget}
                selectSection={selectSection}
                onOpen={open}
                onOpenResource={handleOpenResource}
                onRetryPlatform={handleRetryPlatform}
                onRefreshMachines={refreshPlatform}
                onMachineUpdated={updateMachineMetadata}
                onEnsureOwnerDevices={ensureOwnerDevices}
                onLoadProject={loadProject}
                onRefreshProjects={refreshProjects}
                onLoadMemoryCatalog={loadMemoryCatalog}
                onInspectCatalog={runInspect}
                onCancelInspect={cancelInspect}
                onInspectMachine={inspectMachine}
                onUpdateMachine={handleUpdateMachine}
                onBatchUpdateMachines={handleBatchUpdateMachines}
                onSystemSettingsChanged={handleSystemSettingsChanged}
                onSaveResidentPermissions={handleSaveResidentAgent}
                residentManagement={railProps}
                onCloudSkillsChanged={setCloudSkills}
                onRefreshCloudSkills={refreshCloudSkills}
                onInvalidateTableReferences={invalidateTableReferences}
                onMarkDeviceDirty={markDeviceDirty}
                onMarkScriptsDirty={markScriptsDirty}
                onMarkConfigurationDirty={markConfigurationDirty}
                onMarkMemoryDirty={markMemoryDirty}
                onRequestAccountAction={requestAccountAction}
                toast={toast}
              />
            </div>
            <ShellModals
              api={api}
              activeUser={activeUser}
              machines={platform.machines}
              allSessions={allSessions}
              projects={projects}
              projectDetails={projectDetails}
              refreshPlatform={refreshPlatform}
              initialApi={initialApi}
              section={section}
              mobileRail={mobileRail}
              setMobileRail={setMobileRail}
              railProps={railProps}
              remote={remote}
              view={view}
              setView={setView}
              enrollInitialMode={enrollInitialMode}
              machineId={machineId}
              busy={busy}
              hasUnsavedWork={hasUnsavedWork}
              pendingLayoutClose={pendingLayoutClose}
              setPendingLayoutClose={setPendingLayoutClose}
              onConfirmLayoutClose={confirmLayoutClose}
              pendingAccountAction={pendingAccountAction}
              setPendingAccountAction={setPendingAccountAction}
              onRunAccountAction={runAccountAction}
              pendingInviteToken={pendingInviteToken}
              setPendingInviteToken={setPendingInviteToken}
              previewInvite={previewInvite}
              residentAgents={residentAgents}
              residentAgentModal={residentAgentModal}
              setResidentAgentModal={setResidentAgentModal}
              ownerDevices={ownerDevices}
              rolloverAgentTarget={rolloverAgentTarget}
              setRolloverAgentTarget={setRolloverAgentTarget}
              deleteAgentTarget={deleteAgentTarget}
              deletingAgent={deletingAgent}
              setDeleteAgentTarget={setDeleteAgentTarget}
              onConfirmDeleteAgent={handleConfirmDeleteResidentAgent}
              deleteSessionTarget={deleteSessionTarget}
              deletingSession={deletingSession}
              setDeleteSessionTarget={setDeleteSessionTarget}
              onConfirmDeleteSession={handleConfirmDeleteSession}
              purgeArchivedTargets={purgeArchivedTargets}
              purgingArchived={purgingArchived}
              setPurgeArchivedTargets={setPurgeArchivedTargets}
              onConfirmPurgeArchived={handleConfirmPurgeArchivedSessions}
              resetScopedState={resetScopedState}
              setApi={setApi}
              setAuthPhase={setAuthPhase}
              setProfileOverride={setProfileOverride}
              refreshProjects={refreshProjects}
              runInspect={runInspect}
              onOpen={open}
              selectSection={selectSection}
              ensurePersonalWorkspace={ensurePersonalWorkspace}
              handoffConversation={handoffConversation}
              onSaveResidentAgent={handleSaveResidentAgent}
              onConfirmRolloverResidentAgent={handleConfirmRolloverResidentAgent}
            />
          </>
        )}
        <ShellOverlayDialogs {...overlayDialogsProps} />
        </SessionQuestionProvider>
        </PersonalPluginProvider>
      </ModelPreferencesProvider>
    </AccountBoundaryGate>
  )
}
