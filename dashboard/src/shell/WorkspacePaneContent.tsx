import { CaseWarRoom } from '@/case-detail-modal'
import { canCreateProjectSession } from '@/composer-helpers'
import { memo } from 'react'
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type {
  Case,
  CaseActionResult,
  CaseMergeBackResult,
  CaseTakeoverResult,
  CreateWorkspaceInput,
  DecideCaseInput,
  Machine,
  MessageInput,
  OpenSession,
  Project,
  ProjectDetail,
  ResidentAgent,
  ResidentAgentScope,
  Session,
  StartConversationInput,
  User,
  Workspace,
} from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import type { ScriptRun, ScriptSummary } from '@/script-contract'
import type { Credential, DeviceProfile } from '@/device-resource-contract'
import type { AccountPool } from '@/account-sync-contract'
import type { CatalogEntry } from '@/use-catalog-cache'
import type { InjectedComposerRef } from '@/use-composer-references'
import type { RemoteWorkspace } from '@/use-remote-workspace'
import type { RemoteSession as ExternalSession } from '@/remote-contract'
import type { PrimarySection } from '@/primary-navigation'
import type { MemoryFocusTarget, TableFocusTarget } from '@/memory-workspace'
import type { ScriptsFocusTarget } from '@/scripts-workspace'
import { canManageProject } from '@/composer-helpers'
import { LazyBoundary } from '@/lazy-boundary'
import { ModuleLoadingFallback } from '@/app-public-routes'
import { ProjectLoader } from '@/app-shell-helpers'
import { NewConversationPage } from '@/new-conversation'
import type { NewConversationSnapshot } from '@/new-conversation'
import { KubernetesPane } from '@/kubernetes-workspace'
import { Notice } from '@/ui'
import { replacePaneResource } from '@/workspace-state'
import type { OpenPlacement, Pane, RemoteResource, Resource, WorkspaceState } from '@/workspace-state'
import {
  MemorySplitPane,
  ProjectView,
  RemoteSessionPane,
  ScriptRunPane,
  TableSplitPane,
} from './lazy-views'
import type {
  ComposerReferencesApi,
  EnsureCatalogFn,
  ModalView,
  PlatformRefreshFn,
  RunInspectFn,
  SharedOpenStatus,
} from './types'
import { SessionViewPane } from './SessionViewPane'
import type { SessionViewPaneProps } from './SessionViewPane'

type ToastLike = {
  success: (message: string) => void
}

export type WorkspacePaneContextProps = {
  api: PlatformApi
  identityKey: string
  section: PrimarySection
  activeFocusedPaneId: string | null
  view: ModalView
  mobileRail: boolean
  accountLocked: boolean
  activeUser: User | null
  remote: RemoteWorkspace
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  workspaceList: Workspace[]
  workspacesLoading: boolean
  cloudSkills: readonly CloudSkillSummary[]
  projectDetails: Record<string, ProjectDetail>
  projectDetailLoading: Record<string, boolean>
  projectDetailErrors: Record<string, string | null>
  projectScriptsByProject: Record<string, ScriptSummary[]>
  setProjectScriptsByProject: Dispatch<SetStateAction<Record<string, ScriptSummary[]>>>
  projectScriptsLoading: Record<string, boolean>
  projectCasesByProject: Record<string, Case[]>
  projectCasesLoading: Record<string, boolean>
  projectCasesError: Record<string, string | null>
  residentAgents: ResidentAgent[]
  memoryScopes: ComposerReferencesApi['memoryScopes']
  ownerCredentials: Credential[]
  availableProjectDevices: DeviceProfile[]
  ownerAccountPools: AccountPool[]
  catalogCache: Record<string, CatalogEntry>
  ensureCatalog: EnsureCatalogFn
  runInspect: RunInspectFn
  scriptRunTitles: Record<string, string>
  setScriptRunTitles: Dispatch<SetStateAction<Record<string, string>>>
  tablePaneTitles: Record<string, string>
  setTablePaneTitles: Dispatch<SetStateAction<Record<string, string>>>
  memoryPaneTitles: Record<string, string>
  setMemoryPaneTitles: Dispatch<SetStateAction<Record<string, string>>>
  newDrafts: Record<string, string>
  setNewDrafts: Dispatch<SetStateAction<Record<string, string>>>
  newComposeByPane: Record<string, NewConversationSnapshot>
  setNewComposeByPane: Dispatch<SetStateAction<Record<string, NewConversationSnapshot>>>
  submittingPanes: Record<string, boolean>
  paneSubmitErrors: Record<string, string>
  sharedOpenState: Record<string, SharedOpenStatus>
  paneRevisionRef: MutableRefObject<Map<string, number>>
  draftRevisionRef: MutableRefObject<Map<string, number>>
  injectedComposerRef: InjectedComposerRef | null
  buildReferenceOptions: ComposerReferencesApi['buildReferenceOptions']
  ensureReferenceData: ComposerReferencesApi['ensureReferenceData']
  ensureWorkspaceFiles: ComposerReferencesApi['ensureWorkspaceFiles']
  searchWorkspaceFiles: ComposerReferencesApi['searchWorkspaceFiles']
  uploadComposerAsset: ComposerReferencesApi['uploadComposerAsset']
  revokeBlobUrlIfUnused: (url: string | undefined, exclude?: { paneIds?: ReadonlySet<string>; sessionIds?: ReadonlySet<string> }) => void
  ensureOwnerCredentials: () => void
  ensureOwnerDevices: (force?: boolean) => void
  loadOwnerAccountPools: () => void
  loadMemoryCatalog: (force?: boolean) => void
  loadProjectScriptsAndCases: (projectId: string) => void
  loadProjectCases: (projectId: string) => void
  loadProject: (projectId: string, force?: boolean) => Promise<void>
  refreshProjects: () => Promise<void>
  refreshPlatform: PlatformRefreshFn
  loadWorkspaces: (params?: { projectId?: string; machineId?: string }) => Promise<void>
  ensurePersonalWorkspace: (machineId: string) => Promise<Workspace | null>
  createWorkspaceAction: (input: CreateWorkspaceInput) => Promise<Workspace>
  bumpPaneRevision: (paneId: string) => void
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setView: Dispatch<SetStateAction<ModalView>>
  selectSection: (next: PrimarySection) => void
  setTableFocusTarget: Dispatch<SetStateAction<TableFocusTarget | null>>
  setMemoryFocusTarget: Dispatch<SetStateAction<MemoryFocusTarget | null>>
  setScriptsFocusTarget: Dispatch<SetStateAction<ScriptsFocusTarget | null>>
  open: (resource: Resource, placement?: OpenPlacement) => void
  openOrFocusSplitTable: (tableId: string, label?: string) => void
  openHarnesses: (params?: { machineId?: string; harnessId?: string; projectId?: string; cwd?: string; modelId?: string }) => void
  popoutRemote: (resource: RemoteResource) => void
  newRemoteTerminal: (session: ExternalSession) => Promise<void>
  reconnectRemoteTerminal: (paneId: string, session: ExternalSession) => Promise<void>
  startFromPane: (paneId: string, originResource: Resource, input: StartConversationInput, message: MessageInput) => Promise<boolean>
  resumeOnlyFromPane: (paneId: string, originResource: Resource, input: OpenSession) => Promise<boolean>
  handleOpenResidentAgent: (agent: ResidentAgent, placement?: OpenPlacement) => Promise<void>
  handleOpenCreateResidentAgent: (params: { scope: ResidentAgentScope; projectId?: string; parentAgentId?: string }) => void
  handleOpenEditResidentAgent: (agent: ResidentAgent) => void
  setRolloverAgentTarget: Dispatch<SetStateAction<ResidentAgent | null>>
  handleToggleResidentAgentEnabled: (agent: ResidentAgent, enabled: boolean) => Promise<void>
  setDeleteAgentTarget: Dispatch<SetStateAction<ResidentAgent | null>>
  handleBootstrapProjectResidentTeam: (projectId: string) => Promise<void>
  handleDecideCase: (caseId: string, input: DecideCaseInput) => Promise<CaseActionResult>
  handleRetryCase: (caseId: string, reason: string) => Promise<CaseActionResult>
  handleCancelCase: (caseId: string, reason: string) => Promise<CaseActionResult>
  handleTakeoverCase: (caseId: string) => Promise<CaseTakeoverResult>
  handleMergeBackCase: (caseId: string, strategy?: 'ff' | 'merge') => Promise<CaseMergeBackResult>
  handleCaseUpdated: (updated: Case) => void
  markReadThrough: (sessionId: string, sequence: number) => void
  sessionViewSharedProps: Omit<SessionViewPaneProps, 'session' | 'paneId' | 'actions' | 'dragHandle' | 'allowPopout' | 'onReadThrough'>
  hasMemorySaveTarget: boolean
  toast: ToastLike
}

export type WorkspacePaneContentProps = {
  pane: Pane
  actions?: ReactNode
  isSplit?: boolean
  dragHandle?: ReactNode
  ctx: WorkspacePaneContextProps
}

export const WorkspacePaneContent = memo(function WorkspacePaneContent({
  pane,
  actions,
  isSplit = false,
  dragHandle,
  ctx,
}: WorkspacePaneContentProps) {
  const resource = pane.resource
  const {
    api, identityKey, section, activeFocusedPaneId, view, mobileRail, accountLocked,
    activeUser, remote, machines, allSessions, projects, workspaceList, workspacesLoading,
    cloudSkills, projectDetails, projectDetailLoading, projectDetailErrors,
    projectScriptsByProject, setProjectScriptsByProject, projectScriptsLoading,
    projectCasesByProject, projectCasesLoading, projectCasesError, residentAgents,
    memoryScopes, ownerCredentials, availableProjectDevices, ownerAccountPools,
    catalogCache, ensureCatalog, runInspect, setScriptRunTitles, tablePaneTitles,
    setTablePaneTitles, memoryPaneTitles, setMemoryPaneTitles, newDrafts, setNewDrafts,
    newComposeByPane, setNewComposeByPane, submittingPanes, paneSubmitErrors,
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
    handleToggleResidentAgentEnabled, setDeleteAgentTarget, handleBootstrapProjectResidentTeam,
    handleDecideCase, handleRetryCase, handleCancelCase, handleTakeoverCase, handleMergeBackCase, handleCaseUpdated, markReadThrough,
    sessionViewSharedProps, hasMemorySaveTarget, toast,
  } = ctx

  if (resource.kind === 'terminal' || resource.kind === 'kubernetes-logs') {
    return (
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <RemoteSessionPane
          key={`${identityKey}:${resource.sessionId}`}
          remote={remote}
          sessionId={resource.sessionId}
          active={section === 'workspace' && pane.id === activeFocusedPaneId && !view && !mobileRail && !accountLocked}
          leadingAction={dragHandle}
          actions={actions}
          onPopout={() => popoutRemote(resource)}
          onNew={newRemoteTerminal}
          onReconnect={(targetSession) => reconnectRemoteTerminal(pane.id, targetSession)}
        />
      </LazyBoundary>
    )
  }

  if (resource.kind === 'kubernetes') {
    return (
      <KubernetesPane
        key={`${identityKey}:${resource.deviceId}:${resource.namespace ?? ''}:${resource.target?.uid ?? ''}`}
        remote={remote}
        resource={resource}
        leadingAction={dragHandle}
        actions={actions}
        open={open}
      />
    )
  }

  if (resource.kind === 'script-run') {
    return (
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <ScriptRunPane
          key={`${identityKey}:script-run:${resource.runId}`}
          api={api}
          runId={resource.runId}
          active={section === 'workspace' && !view && !mobileRail && !accountLocked}
          leadingAction={dragHandle}
          actions={actions}
          onRunLoaded={(loaded) => {
            if (loaded.scriptName) {
              setScriptRunTitles((prev) => (prev[loaded.id] === loaded.scriptName ? prev : { ...prev, [loaded.id]: loaded.scriptName! }))
            }
          }}
        />
      </LazyBoundary>
    )
  }

  if (resource.kind === 'table') {
    return (
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <TableSplitPane
          key={`${identityKey}:table:${resource.tableId}`}
          api={api}
          tableId={resource.tableId}
          title={tablePaneTitles[resource.tableId] ?? resource.title}
          active={section === 'workspace' && !view && !mobileRail && !accountLocked}
          currentUserId={activeUser?.id}
          leadingAction={dragHandle}
          actions={actions}
          onTableLoaded={(loaded) => {
            setTablePaneTitles((prev) => (prev[loaded.id] === loaded.name ? prev : { ...prev, [loaded.id]: loaded.name }))
          }}
          onOpenFull={(targetTableId) => {
            setTableFocusTarget({ nonce: Date.now(), tableId: targetTableId })
            selectSection('information')
          }}
          onNavigateToTable={(targetTableId) => openOrFocusSplitTable(targetTableId)}
        />
      </LazyBoundary>
    )
  }

  if (resource.kind === 'memory') {
    return (
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <MemorySplitPane
          key={`${identityKey}:memory:${resource.memoryId}`}
          api={api}
          memoryId={resource.memoryId}
          title={memoryPaneTitles[resource.memoryId] ?? resource.title}
          leadingAction={dragHandle}
          actions={actions}
          onMemoryLoaded={(loaded) => {
            setMemoryPaneTitles((prev) => (prev[loaded.id] === loaded.title ? prev : { ...prev, [loaded.id]: loaded.title }))
          }}
          onOpenFull={(loaded) => {
            setMemoryFocusTarget({
              nonce: Date.now(),
              scope: loaded.scope,
              ...(loaded.projectId ? { projectId: loaded.projectId } : {}),
              ...(loaded.libraryId ? { libraryId: loaded.libraryId } : {}),
            })
            selectSection('information')
          }}
        />
      </LazyBoundary>
    )
  }

  if (resource.kind === 'new') {
    const paneSnap = newComposeByPane[pane.id]
    const newWorkspaceScope = {
      machineId: paneSnap?.resolvedMachineId || paneSnap?.machineId || resource.machineId,
      cwd: paneSnap?.resolvedCwd || paneSnap?.cwd || resource.cwd,
      projectId: paneSnap?.projectId || resource.projectId || undefined,
    }
    return (
      <NewConversationPage
        key={`${pane.id}:${JSON.stringify(resource)}`}
        machines={machines}
        sessions={allSessions}
        projects={projects}
        workspaces={workspaceList}
        workspacesLoading={workspacesLoading}
        cloudSkills={cloudSkills}
        projectDetails={projectDetails}
        currentUserId={api.currentUser?.id}
        draft={newDrafts[pane.id] ?? ''}
        onDraftChange={(next) => {
          draftRevisionRef.current.set(pane.id, paneRevisionRef.current.get(pane.id) ?? 0)
          setNewDrafts((current) => ({ ...current, [pane.id]: next }))
        }}
        snapshot={newComposeByPane[pane.id]}
        externalError={paneSubmitErrors[pane.id]}
        onSnapshotChange={(next) => {
          setNewComposeByPane((current) => {
            const prev = current[pane.id]
            if (
              prev &&
              prev.projectId === next.projectId &&
              prev.machineId === next.machineId &&
              prev.harnessId === next.harnessId &&
              prev.workspaceId === next.workspaceId &&
              prev.cwd === next.cwd &&
              prev.modelId === next.modelId &&
              prev.modelReviewed === next.modelReviewed &&
              prev.worktree === next.worktree &&
              prev.autoApprove === next.autoApprove &&
              prev.nativeChoices === next.nativeChoices &&
              prev.attachments === next.attachments &&
              prev.resolvedMachineId === next.resolvedMachineId &&
              prev.resolvedWorkspaceId === next.resolvedWorkspaceId &&
              prev.resolvedCwd === next.resolvedCwd
            ) {
              return current
            }
            return { ...current, [pane.id]: next }
          })
        }}
        externalSubmitting={Boolean(submittingPanes[pane.id])}
        initialProjectId={resource.projectId}
        initialMachineId={resource.machineId}
        initialHarnessId={resource.harnessId}
        initialWorkspaceId={resource.workspaceId}
        initialCwd={resource.cwd}
        initialModelId={resource.modelId}
        requireModelReview={resource.requireModelReview}
        resumeSessionId={resource.resumeSessionId}
        resumeTitle={resource.resumeTitle}
        onClearResume={() => {
          bumpPaneRevision(pane.id)
          setWorkspace((current) => replacePaneResource(current, pane.id, { kind: 'new' }))
        }}
        onLoadProject={(id) => loadProject(id)}
        onLoadWorkspaces={(params) => { void loadWorkspaces(params) }}
        onEnsurePersonalWorkspace={!api.hasLegacyCredential ? ensurePersonalWorkspace : undefined}
        onCreateWorkspace={!api.hasLegacyCredential ? createWorkspaceAction : undefined}
        onProbeMachine={(machineId, cwd, signal) => api.probeMachineWorkspace(machineId, cwd ? { cwd } : {}, signal)}
        inspectCache={catalogCache}
        onEnsureCatalog={ensureCatalog}
        onStart={(input, message) => startFromPane(pane.id, resource, input, message)}
        onResumeOnly={(input) => resumeOnlyFromPane(pane.id, resource, input)}
        onCreateProject={() => setView('create-project')}
        onOpenMachines={() => open({ kind: 'machines' })}
        onOpenProject={(id) => open({ kind: 'project', projectId: id })}
        onOpenHarnesses={openHarnesses}
        referenceOptions={buildReferenceOptions(newWorkspaceScope.projectId, undefined, newWorkspaceScope)}
        onLoadReferences={() => {
          ensureReferenceData(newWorkspaceScope.projectId)
          ensureWorkspaceFiles(newWorkspaceScope)
        }}
        onSearchWorkspaceFiles={(query) => searchWorkspaceFiles(newWorkspaceScope, query)}
        onUploadAsset={!api.hasLegacyCredential && Boolean(api.currentUser) ? uploadComposerAsset : undefined}
        onRevokePreviewUrl={(url) => revokeBlobUrlIfUnused(url, { paneIds: new Set([pane.id]) })}
        injectedReference={injectedComposerRef?.targetKey === `pane:${pane.id}` ? { nonce: injectedComposerRef.nonce, option: injectedComposerRef.option } : null}
        leadingAction={dragHandle}
        workspaceActions={actions}
        showTitle={!isSplit}
      />
    )
  }

  if (resource.kind === 'case') {
    const cases = Object.values(projectCasesByProject).flat()
    const initial = cases.find((item) => item.id === resource.caseId)
    const project = projects.find((entry) => entry.id === initial?.scope.id)
    return <CaseWarRoom caseId={resource.caseId} initialCase={initial} cases={cases} sessions={allSessions}
      leadingAction={dragHandle} workspaceActions={actions}
      canDecide={initial?.scope.scope === 'personal' || canCreateProjectSession(project?.myRole)}
      onOpenCase={(caseId) => open({ kind: 'case', caseId })}
      onOpenSession={(sessionId) => open({ kind: 'session', sessionId }, 'tab')}
      onLoadDetail={(id, signal) => api.getCase(id, signal)}
      onLoadEvents={(id, afterSeq, signal) => api.listCaseEvents(id, { afterSeq, limit: 100 }, signal)}
      onDecide={handleDecideCase} onRetry={handleRetryCase} onCancel={handleCancelCase}
      onTakeover={handleTakeoverCase} onMergeBack={!api.hasLegacyCredential ? handleMergeBackCase : undefined} onCaseUpdated={handleCaseUpdated} />
  }

  if (resource.kind === 'project') {
    const project = projects.find((item) => item.id === resource.projectId)
    if (!project) {
      return (
        <div className="pane-unavailable">
          {actions ? <div className="pane-unavailable-actions">{actions}</div> : null}
          <Notice>项目不存在或你已失去访问权限。</Notice>
        </div>
      )
    }
    return (
      <ProjectLoader
        projectId={project.id}
        load={loadProject}
        onLoadCredentials={project.myRole === 'owner' ? ensureOwnerCredentials : undefined}
        onLoadDevices={canManageProject(project.myRole) ? ensureOwnerDevices : undefined}
        onLoadAccountPools={project.myRole === 'owner' ? loadOwnerAccountPools : undefined}
        onLoadMemories={loadMemoryCatalog}
        onLoadScripts={!api.hasLegacyCredential ? loadProjectScriptsAndCases : undefined}
      >
        <LazyBoundary fallback={<ModuleLoadingFallback />}>
          <ProjectView
            key={project.id}
            project={project}
            detail={projectDetails[project.id]}
            detailLoading={Boolean(projectDetailLoading[project.id])}
            detailError={projectDetailErrors[project.id] ?? null}
            machines={machines}
            sessions={allSessions}
            currentUserId={activeUser?.id}
            currentUser={activeUser ?? undefined}
            origin={api.origin}
            leadingAction={dragHandle}
            actions={actions}
            showTitle={true}
            onRefresh={() => loadProject(project.id, true)}
            onStartChat={(params) => open({ kind: 'new', ...params })}
            onOpenHarnesses={openHarnesses}
            onAddLocation={async (pid, input) => {
              await api.addProjectLocation(pid, input)
              void loadProject(pid, true)
            }}
            onRemoveLocation={async (pid, locId) => {
              await api.removeProjectLocation(pid, locId)
              void loadProject(pid, true)
            }}
            onCreateInvitation={async (pid, input) => {
              const res = await api.createInvitation(pid, input)
              void loadProject(pid, true)
              return res
            }}
            onRevokeInvitation={async (pid, invId) => {
              await api.revokeInvitation(pid, invId)
              void loadProject(pid, true)
            }}
            onUpdateMemberRole={async (pid, uid, role) => {
              await api.updateProjectMemberRole(pid, uid, role)
              await Promise.all([refreshProjects(), loadProject(pid, true)])
            }}
            onRemoveMember={async (pid, uid) => {
              await api.removeProjectMember(pid, uid)
              await Promise.all([refreshProjects(), loadProject(pid, true)])
            }}
            onLeaveProject={async (pid) => {
              if (!activeUser?.id) return
              await api.removeProjectMember(pid, activeUser.id)
              await Promise.all([refreshProjects(), refreshPlatform()])
            }}
            onBindDevice={async (pid, input) => {
              await api.bindProjectDevice(pid, input)
              void loadProject(pid, true)
            }}
            onRemoveBoundDevice={async (pid, deviceId) => {
              await api.removeProjectBoundDevice(pid, deviceId)
              void loadProject(pid, true)
            }}
            onProbeWorkspace={(targetMachineId, input, signal) => api.probeMachineWorkspace(targetMachineId, input, signal)}
            onUpdateProject={async (pid, patch) => {
              await api.updateProject(pid, patch)
              await Promise.all([refreshProjects(), loadProject(pid, true)])
            }}
            onInspectCatalog={(targetMachineId, targetHarnessId, cwd, signal) =>
              runInspect(targetMachineId, targetHarnessId, { kind: 'catalog', cwd, projectId: project.id, forceRefresh: true }, signal)
            }
            availableMemoryLibraries={memoryScopes.filter((entry) => entry.scope === 'library')}
            onCreateMemoryLibrary={!api.hasLegacyCredential ? async (input) => {
              const res = await api.createMemoryLibrary(input)
              loadMemoryCatalog(true)
              return res.library
            } : undefined}
            onOpenMemoryScope={!api.hasLegacyCredential ? (target) => {
              setMemoryFocusTarget({ nonce: Date.now(), ...target })
              selectSection('information')
            } : undefined}
            credentials={ownerCredentials}
            devices={availableProjectDevices}
            accountPools={ownerAccountPools}
            onSyncLocation={async (pid, locId) => {
              await api.syncProjectLocation(pid, locId)
              void loadProject(pid, true)
            }}
            onInspectLocationDiff={(pid, locId, signal) => api.getProjectLocationDiff(pid, locId, signal)}
            projectScripts={projectScriptsByProject[project.id] ?? []}
            projectScriptsLoading={Boolean(projectScriptsLoading[project.id])}
            onRunProjectScript={!api.hasLegacyCredential ? async (script) => {
              const res = await api.runScript(script.id)
              const run: ScriptRun = { ...res.run, scriptName: res.run.scriptName ?? script.name }
              setScriptRunTitles((prev) => ({ ...prev, [run.id]: script.name }))
              setProjectScriptsByProject((prev) => ({
                ...prev,
                [project.id]: (prev[project.id] ?? []).map((item) =>
                  item.id === script.id ? { ...item, lastRunStatus: run.status, lastRunAt: run.createdAt } : item,
                ),
              }))
              open({ kind: 'script-run', runId: run.id, title: script.name }, 'right')
              toast.success(`已触发脚本「${script.name}」`)
              return run
            } : undefined}
            onOpenScriptLogs={!api.hasLegacyCredential ? (script) => {
              setScriptsFocusTarget({ nonce: Date.now(), projectId: project.id, scriptId: script.id, tab: 'runs' })
              selectSection('scripts')
            } : undefined}
            onOpenProjectScripts={!api.hasLegacyCredential ? (pid) => {
              setScriptsFocusTarget({ nonce: Date.now(), projectId: pid })
              selectSection('scripts')
            } : undefined}
            residentAgents={!api.hasLegacyCredential ? residentAgents.filter((agent) => agent.scope === 'project' && agent.projectId === project.id) : undefined}
            onOpenResidentAgent={!api.hasLegacyCredential ? (agent) => void handleOpenResidentAgent(agent) : undefined}
            onCreateResidentAgent={!api.hasLegacyCredential ? (parentAgentId) => handleOpenCreateResidentAgent({ scope: 'project', projectId: project.id, parentAgentId }) : undefined}
            onEditResidentAgent={!api.hasLegacyCredential ? handleOpenEditResidentAgent : undefined}
            onRolloverResidentAgent={!api.hasLegacyCredential ? (agent) => setRolloverAgentTarget(agent) : undefined}
            onToggleResidentAgentEnabled={!api.hasLegacyCredential ? (agent, enabled) => void handleToggleResidentAgentEnabled(agent, enabled) : undefined}
            onDeleteResidentAgent={!api.hasLegacyCredential ? (agent) => setDeleteAgentTarget(agent) : undefined}
            onBootstrapResidentTeam={!api.hasLegacyCredential ? () => handleBootstrapProjectResidentTeam(project.id) : undefined}
            onOpenCase={(caseId) => open({ kind: 'case', caseId })}
            projectCases={!api.hasLegacyCredential ? (projectCasesByProject[project.id] ?? []).filter((item) => !item.parentCaseId) : undefined}
            projectCasesLoading={Boolean(projectCasesLoading[project.id])}
            projectCasesError={projectCasesError[project.id] ?? null}
            onRefreshCases={!api.hasLegacyCredential ? () => loadProjectCases(project.id) : undefined}
            onLoadCaseDetail={!api.hasLegacyCredential ? (caseId, signal) => api.getCase(caseId, signal) : undefined}
            onLoadCaseEvents={!api.hasLegacyCredential ? (caseId, afterSeq, signal) => api.listCaseEvents(caseId, { afterSeq, limit: 100 }, signal) : undefined}
            onDecideCase={!api.hasLegacyCredential ? handleDecideCase : undefined}
            onRetryCase={!api.hasLegacyCredential ? handleRetryCase : undefined}
            onCancelCase={!api.hasLegacyCredential ? handleCancelCase : undefined}
            onTakeoverCase={!api.hasLegacyCredential ? handleTakeoverCase : undefined}
            onMergeBackCase={!api.hasLegacyCredential ? handleMergeBackCase : undefined}
            onOpenCaseSession={(sessionId) => open({ kind: 'session', sessionId })}
            onCaseUpdated={handleCaseUpdated}
          />
        </LazyBoundary>
      </ProjectLoader>
    )
  }

  if (resource.kind !== 'session') {
    return (
      <div className="pane-unavailable">
        {actions ? <div className="pane-unavailable-actions">{actions}</div> : null}
        <Notice>该资源请在对应模块中查看。</Notice>
      </div>
    )
  }

  const session = allSessions.find((item) => item.id === resource.sessionId)
  if (!session) {
    const shareState = sharedOpenState[resource.sessionId]
    const shareErr = shareState && typeof shareState === 'object' && 'error' in shareState ? shareState.error : null
    return (
      <section className="remote-pane" aria-label="对话">
        {actions || dragHandle ? (
          <header className="remote-pane-header">
            <div className="remote-pane-title">
              {dragHandle ? <div className="conversation-leading-action">{dragHandle}</div> : null}
              <strong>对话</strong>
            </div>
            <div className="remote-pane-actions">{actions ? <div className="remote-inline-actions">{actions}</div> : null}</div>
          </header>
        ) : null}
        <div className="pane-unavailable">
          <Notice tone={shareErr ? 'error' : 'warning'}>{shareErr ?? '对话尚未加载或已不可用。'}</Notice>
        </div>
      </section>
    )
  }

  return (
    <SessionViewPane
      {...sessionViewSharedProps}
      session={session}
      paneId={pane.id}
      onReadThrough={
        section === 'workspace' && pane.id === activeFocusedPaneId && !view && !mobileRail && !hasMemorySaveTarget
          ? (sequence) => markReadThrough(session.id, sequence)
          : undefined
      }
      actions={actions}
      dragHandle={dragHandle}
      allowPopout
    />
  )
})
