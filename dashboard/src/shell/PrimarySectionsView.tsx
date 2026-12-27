import { memo, useCallback } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { LogOut, Settings2, Ticket } from 'lucide-react'
import type { PlatformApi } from '@/api'
import type {
  Machine,
  Project,
  ProjectDetail,
  ResidentAgent,
  ResourceActivityData,
  Session,
  SessionEvent,
  SystemSettings,
  User,
} from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import type { AccountPool } from '@/account-sync-contract'
import type { DeviceProfile } from '@/device-resource-contract'
import type { DeviceResource } from '@/machine-view'
import type { ConfigurationFocusTarget } from '@/configuration-workspace'
import type { SaveResidentPermissions } from '@/session-grants-panel'
import type { ResidentManagementContext } from '@/resident-management'
import type { DriveFocusTarget, MemoryFocusTarget, TableFocusTarget } from '@/memory-workspace'
import type { PrimarySection } from '@/primary-navigation'
import type { ScriptsFocusTarget } from '@/scripts-workspace'
import type { ScriptRun } from '@/script-contract'
import type { RemoteWorkspace } from '@/use-remote-workspace'
import { LazyBoundary } from '@/lazy-boundary'
import { ModuleLoadingFallback } from '@/app-public-routes'
import { AccountProfileHeader } from '@/account-avatar'
import { AccountSessionsPanel } from '@/account-sessions-panel'
import { AccountPreviewPlugins } from '@/account-preview-plugins'
import { Overview } from '@/overview'
import { Button, Notice } from '@/ui'
import { UIButton } from '@/components/ui'
import { errorMessage } from '@/use-platform'
import { findScriptRunView, focusView, openResource, workspaceOpenLimit } from '@/workspace-state'
import type { OpenPlacement, Resource, WorkspaceState } from '@/workspace-state'
import {
  AccountTokensPanel,
  ConfigurationWorkspace,
  DeviceWorkspace,
  MachineView,
  MemoryWorkspace,
  ScriptsWorkspace,
} from './lazy-views'
import type { CancelInspectFn, ModalView, PlatformRefreshFn, RunInspectFn } from './types'

type ToastLike = {
  error: (message: string) => void
  warning: (message: string) => void
}

const DevicesSection = memo(function DevicesSection({
  api,
  identityKey,
  active,
  visited,
  machines,
  allSessions,
  projects,
  projectDetails,
  projectDetailErrors,
  activeUserId,
  nodeTargetVersion,
  isSiteAdmin,
  ownerAccountPools,
  deviceResource,
  platformError,
  onRetryPlatform,
  onRefreshMachines,
  onMachineUpdated,
  onConfigureRemote,
  onConnectionsChanged,
  onOpenConnection,
  onDirtyChange,
  onOpen,
  onSetEnrollModal,
  onOpenConnect,
  onInspectMachine,
  onUpdateMachine,
  onBatchUpdateMachines,
  onLoadProject,
  onInspectCatalog,
  onCancelInspect,
}: {
  api: PlatformApi
  identityKey: string
  active: boolean
  visited: boolean
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  projectDetailErrors: Record<string, string | null>
  activeUserId?: string
  nodeTargetVersion: string
  isSiteAdmin: boolean
  ownerAccountPools: AccountPool[]
  deviceResource: DeviceResource
  platformError: string | null
  onRetryPlatform: () => void
  onRefreshMachines: PlatformRefreshFn
  onMachineUpdated: (machine: Machine) => void
  onConfigureRemote: (device: DeviceProfile) => void
  onConnectionsChanged: () => void
  onOpenConnection: (device: DeviceProfile) => void
  onDirtyChange: (dirty: boolean) => void
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onSetEnrollModal: (initialMode?: 'node' | 'k8s-node' | 'cluster') => void
  onOpenConnect: () => void
  onInspectMachine: (id: string) => void
  onUpdateMachine: (machine: Machine) => Promise<void>
  onBatchUpdateMachines: (machineIds: string[]) => Promise<void>
  onLoadProject: (projectId: string, force?: boolean) => Promise<void>
  onInspectCatalog: RunInspectFn
  onCancelInspect: CancelInspectFn
}) {
  return (
    <div className="primary-section" id="section-devices" tabIndex={-1} hidden={!active}>
      {visited ? (
        <LazyBoundary fallback={<ModuleLoadingFallback />}>
          <DeviceWorkspace
            key={`${identityKey}:devices`}
            api={api}
            active={active}
            machines={machines}
            nodeTargetVersion={nodeTargetVersion}
            resource={deviceResource}
            onNodeSelect={(next) => onOpen(next)}
            onEnroll={onSetEnrollModal}
            onMachineUpdated={onMachineUpdated}
            onRefreshMachines={onRefreshMachines}
            onConnectionSettings={onConfigureRemote}
            onConnectionsChanged={onConnectionsChanged}
            onOpenConnection={onOpenConnection}
            onDirtyChange={onDirtyChange}
          >
            {(mobileDeviceNavButton, nodeActive, deviceContext) => (
              <main className="module-main" aria-label="设备">
                {platformError ? (
                  <div className="page-error">
                    <Notice tone="error">
                      {platformError}
                      <Button variant="quiet" size="sm" onClick={onRetryPlatform}>重试连接</Button>
                    </Notice>
                  </div>
                ) : null}
                {deviceResource.kind === 'machines' ? (
                  <Overview
                    connected
                    machines={machines}
                    sessions={allSessions}
                    machineId={deviceResource.machineId ?? null}
                    currentUserId={activeUserId}
                    nodeTargetVersion={nodeTargetVersion}
                    canManageNodeUpdate={isSiteAdmin}
                    leadingAction={mobileDeviceNavButton}
                    addDeviceAction={deviceContext.addDeviceAction}
                    connections={deviceContext.connections}
                    connectionsLoading={deviceContext.connectionsLoading}
                    onConnection={deviceContext.openConnection}
                    onConnect={onOpenConnect}
                    onEnroll={() => onSetEnrollModal('node')}
                    onCreate={(targetMachineId) => onOpen({ kind: 'new', machineId: targetMachineId })}
                    onSession={(session) => onOpen({ kind: 'session', sessionId: session.id })}
                    onMachine={(id) => onOpen({ kind: 'machine', machineId: id })}
                    onOpenMachine={(id, options) => onOpen({ kind: 'machine', machineId: id, ...options })}
                    onMachineSettings={onInspectMachine}
                    onUpdateMachine={onUpdateMachine}
                    onBatchUpdateMachines={onBatchUpdateMachines}
                  />
                ) : (
                  <LazyBoundary fallback={<ModuleLoadingFallback />}>
                    <MachineView
                      api={api}
                      machine={machines.find((item) => item.id === deviceResource.machineId)}
                      resource={deviceResource}
                      projects={projects}
                      projectDetails={projectDetails}
                      sessions={allSessions}
                      projectError={deviceResource.projectId ? projectDetailErrors[deviceResource.projectId] : null}
                      currentUserId={activeUserId}
                      nodeTargetVersion={nodeTargetVersion}
                      canManageNodeUpdate={isSiteAdmin}
                      accountPools={ownerAccountPools}
                      leadingAction={mobileDeviceNavButton}
                      active={nodeActive}
                      onLoadProject={onLoadProject}
                      onInspect={onInspectCatalog}
                      onCancelInspect={onCancelInspect}
                      onStartChat={(params) => onOpen({ kind: 'new', ...params })}
                      onOpenProject={(id) => onOpen({ kind: 'project', projectId: id })}
                      onOpenSession={(session) => onOpen({ kind: 'session', sessionId: session.id })}
                      onNavigate={(next) => onOpen(next)}
                      onBack={() => onOpen({ kind: 'machines' })}
                      onSettings={() => onInspectMachine(deviceResource.machineId)}
                      onEditDescription={deviceContext.editDescription}
                      onEditCapacity={deviceContext.editCapacity}
                      onMachineUpdated={onMachineUpdated}
                      onClusterUpdated={() => { void onRefreshMachines().catch(() => {}) }}
                      onUpdateMachine={onUpdateMachine}
                    />
                  </LazyBoundary>
                )}
              </main>
            )}
          </DeviceWorkspace>
        </LazyBoundary>
      ) : null}
    </div>
  )
})

const ScriptsSection = memo(function ScriptsSection({
  api,
  identityKey,
  active,
  projects,
  machines,
  focusTarget,
  onDirtyChange,
  onOpenRunInWorkspace,
}: {
  api: PlatformApi
  identityKey: string
  active: boolean
  projects: Project[]
  machines: Machine[]
  focusTarget: ScriptsFocusTarget | null
  onDirtyChange: (dirty: boolean) => void
  onOpenRunInWorkspace: (run: ScriptRun) => void
}) {
  return (
    <div className="primary-section" id="section-scripts" tabIndex={-1} hidden={!active} key={`${identityKey}:scripts`}>
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <ScriptsWorkspace
          api={api}
          active={active}
          projects={projects}
          machines={machines}
          hasLegacyCredential={api.hasLegacyCredential}
          onDirtyChange={onDirtyChange}
          focusTarget={focusTarget}
          onOpenRunInWorkspace={onOpenRunInWorkspace}
        />
      </LazyBoundary>
    </div>
  )
})

const ConfigurationSection = memo(function ConfigurationSection({
  api,
  identityKey,
  active,
  cloudSkillsEnabled,
  isSiteAdmin,
  projects,
  projectDetails,
  machines,
  allSessions,
  eventsBySession,
  focusTarget,
  onOpenSession,
  onSystemSettingsChanged,
  onSaveResidentPermissions,
  residentManagement,
  onCloudSkillsChanged,
  onDirtyChange,
}: {
  api: PlatformApi
  identityKey: string
  active: boolean
  cloudSkillsEnabled: boolean
  isSiteAdmin: boolean
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  machines: Machine[]
  allSessions: Session[]
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  focusTarget: ConfigurationFocusTarget | null
  onOpenSession: (sessionId: string) => void
  onSystemSettingsChanged: (settings: SystemSettings) => void
  onSaveResidentPermissions: SaveResidentPermissions
  residentManagement: ResidentManagementContext
  onCloudSkillsChanged: (skills: CloudSkillSummary[]) => void
  onDirtyChange: (dirty: boolean) => void
}) {
  return (
    <div className="primary-section" id="section-configuration" tabIndex={-1} hidden={!active} key={`${identityKey}:configuration`}>
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <ConfigurationWorkspace
          api={api}
          enableCloudSkills={cloudSkillsEnabled}
          isAdmin={isSiteAdmin}
          onSystemSettingsChanged={onSystemSettingsChanged}
          onSaveResidentPermissions={onSaveResidentPermissions}
          residentManagement={residentManagement}
          projects={projects}
          projectDetails={projectDetails}
          focusTarget={focusTarget}
          onOpenSession={onOpenSession}
          onCloudSkillsChanged={onCloudSkillsChanged}
          onDirtyChange={onDirtyChange}
          active={active}
          machines={machines}
          sessions={allSessions}
          events={eventsBySession}
        />
      </LazyBoundary>
    </div>
  )
})

const InformationSection = memo(function InformationSection({
  api,
  identityKey,
  active,
  machines,
  residentAgents,
  ownerDevices,
  allSessions,
  projects,
  projectDetails,
  activeUserId,
  eventsBySession,
  memoryFocusTarget,
  tableFocusTarget,
  driveFocusTarget,
  onDirtyChange,
  onOpenSession,
  onOpenResource,
  onCloudSkillsChanged,
  onTablesChanged,
  onLibrariesChanged,
}: {
  api: PlatformApi
  identityKey: string
  active: boolean
  machines: Machine[]
  residentAgents: ResidentAgent[]
  ownerDevices: DeviceProfile[]
  allSessions: Session[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  activeUserId?: string
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  memoryFocusTarget: MemoryFocusTarget | null
  tableFocusTarget: TableFocusTarget | null
  driveFocusTarget: DriveFocusTarget | null
  onDirtyChange: (dirty: boolean) => void
  onOpenSession: (sessionId: string) => void
  onOpenResource: (item: ResourceActivityData) => void
  onCloudSkillsChanged: () => void
  onTablesChanged: () => void
  onLibrariesChanged: () => void
}) {
  return (
    <div className="primary-section" id="section-information" tabIndex={-1} hidden={!active} key={`${identityKey}:information`}>
      <LazyBoundary fallback={<ModuleLoadingFallback />}>
        <MemoryWorkspace
          api={api}
          active={active}
          enableUnifiedDrive={true}
          machines={machines}
          residentAgents={residentAgents}
          devices={ownerDevices}
          onDirtyChange={onDirtyChange}
          sessions={allSessions}
          projects={projects}
          projectDetails={projectDetails}
          currentUserId={activeUserId}
          events={eventsBySession}
          focusTarget={memoryFocusTarget}
          tableFocusTarget={tableFocusTarget}
          driveFocusTarget={driveFocusTarget}
          onOpenSession={onOpenSession}
          onOpenResource={onOpenResource}
          onCloudSkillsChanged={onCloudSkillsChanged}
          onTablesChanged={onTablesChanged}
          onLibrariesChanged={onLibrariesChanged}
        />
      </LazyBoundary>
    </div>
  )
})

const AccountSection = memo(function AccountSection({
  api,
  identityKey,
  active,
  activeUser,
  projects,
  onAcceptInvite,
  onConnect,
  onEditAvatar,
  onLogout,
}: {
  api: PlatformApi
  identityKey: string
  active: boolean
  activeUser: User | null
  projects: Project[]
  onAcceptInvite: () => void
  onConnect: () => void
  onEditAvatar: () => void
  onLogout: () => void
}) {
  return (
    <div className="primary-section" id="section-account" tabIndex={-1} hidden={!active}>
      <main className="module-main account-canvas" aria-label="账户">
        <div className="module-body">
          <header className="account-titlebar">
            <h1>账户</h1>
            <div className="account-title-actions">
              {!api.hasLegacyCredential ? (
                <UIButton variant="outline" size="sm" onClick={onAcceptInvite}>
                  <Ticket size={13} />接受项目邀请
                </UIButton>
              ) : null}
              <UIButton variant="outline" size="sm" onClick={onConnect}>
                <Settings2 size={13} />高级连接设置
              </UIButton>
            </div>
          </header>

          <section className="account-group" aria-label="个人资料">
            <div className="account-group-row">
              <AccountProfileHeader
                user={activeUser ?? undefined}
                fallbackHost={new URL(api.origin).host}
                canEditAvatar={!api.hasLegacyCredential && Boolean(activeUser)}
                onEditAvatar={onEditAvatar}
              />
            </div>
            {api.hasLegacyCredential ? (
              <div className="account-group-row">
                <p className="m-0 text-xs text-muted-foreground">信息、脚本与配置需要使用本地账户登录。</p>
              </div>
            ) : null}
          </section>

          {active && <AccountPreviewPlugins />}
          {active && !api.hasLegacyCredential && activeUser ? (
            <AccountSessionsPanel key={identityKey} api={api} />
          ) : null}

          {!api.hasLegacyCredential && Boolean(activeUser) ? (
            <LazyBoundary fallback={null}>
              <AccountTokensPanel
                key={`${identityKey}:account-tokens`}
                api={api}
                active={active}
                projects={projects}
              />
            </LazyBoundary>
          ) : null}

          <section className="account-group" aria-label="退出登录">
            <div className="account-group-row account-danger-row">
              <div className="account-danger-copy">
                <strong>{api.hasLegacyCredential ? '断开当前连接' : '退出登录'}</strong>
                <span>{api.hasLegacyCredential ? '清除当前管理令牌并返回登录页。' : '退出当前账号并返回登录页。'}</span>
              </div>
              <UIButton variant="destructive" size="sm" onClick={onLogout}>
                <LogOut size={13} />{api.hasLegacyCredential ? '断开直连' : '退出登录'}
              </UIButton>
            </div>
          </section>
        </div>
      </main>
    </div>
  )
})

export type PrimarySectionsViewProps = {
  api: PlatformApi
  identityKey: string
  section: PrimarySection
  visitedSections: ReadonlySet<PrimarySection>
  activeUser: User | null
  isSiteAdmin: boolean
  cloudSkillsEnabled: boolean
  nodeTargetVersion: string
  deviceResource: DeviceResource
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  projectDetailErrors: Record<string, string | null>
  projectLoadedRef: MutableRefObject<Set<string>>
  residentAgents: ResidentAgent[]
  ownerDevices: DeviceProfile[]
  ownerAccountPools: AccountPool[]
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  platformError: string | null
  remote: RemoteWorkspace
  workspaceRef: MutableRefObject<WorkspaceState>
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  setMobileRail: Dispatch<SetStateAction<boolean>>
  setView: Dispatch<SetStateAction<ModalView>>
  setEnrollInitialMode: Dispatch<SetStateAction<'node' | 'k8s-node' | 'cluster'>>
  setScriptRunTitles: Dispatch<SetStateAction<Record<string, string>>>
  scriptsFocusTarget: ScriptsFocusTarget | null
  configurationFocusTarget: ConfigurationFocusTarget | null
  memoryFocusTarget: MemoryFocusTarget | null
  tableFocusTarget: TableFocusTarget | null
  driveFocusTarget: DriveFocusTarget | null
  selectSection: (next: PrimarySection) => void
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onOpenResource: (item: ResourceActivityData) => void
  onRetryPlatform: () => void
  onRefreshMachines: PlatformRefreshFn
  onMachineUpdated: (machine: Machine) => void
  onEnsureOwnerDevices: (force?: boolean) => void
  onLoadProject: (projectId: string, force?: boolean) => Promise<void>
  onRefreshProjects: () => Promise<void>
  onLoadMemoryCatalog: (force?: boolean) => void
  onInspectCatalog: RunInspectFn
  onCancelInspect: CancelInspectFn
  onInspectMachine: (id: string) => void
  onUpdateMachine: (machine: Machine) => Promise<void>
  onBatchUpdateMachines: (machineIds: string[]) => Promise<void>
  onSystemSettingsChanged: (settings: SystemSettings) => void
  onSaveResidentPermissions: SaveResidentPermissions
  residentManagement: ResidentManagementContext
  onCloudSkillsChanged: (skills: CloudSkillSummary[]) => void
  onRefreshCloudSkills: () => void
  onInvalidateTableReferences: () => void
  onMarkDeviceDirty: (dirty: boolean) => void
  onMarkScriptsDirty: (dirty: boolean) => void
  onMarkConfigurationDirty: (dirty: boolean) => void
  onMarkMemoryDirty: (dirty: boolean) => void
  onRequestAccountAction: (action: 'logout' | 'connect') => void
  toast: ToastLike
}

export const PrimarySectionsView = memo(function PrimarySectionsView({
  api,
  identityKey,
  section,
  visitedSections,
  activeUser,
  isSiteAdmin,
  cloudSkillsEnabled,
  nodeTargetVersion,
  deviceResource,
  machines,
  allSessions,
  projects,
  projectDetails,
  projectDetailErrors,
  projectLoadedRef,
  residentAgents,
  ownerDevices,
  ownerAccountPools,
  eventsBySession,
  platformError,
  remote,
  workspaceRef,
  setWorkspace,
  setMobileRail,
  setView,
  setEnrollInitialMode,
  setScriptRunTitles,
  scriptsFocusTarget,
  configurationFocusTarget,
  memoryFocusTarget,
  tableFocusTarget,
  driveFocusTarget,
  selectSection,
  onOpen,
  onOpenResource,
  onRetryPlatform,
  onRefreshMachines,
  onMachineUpdated,
  onEnsureOwnerDevices,
  onLoadProject,
  onRefreshProjects,
  onLoadMemoryCatalog,
  onInspectCatalog,
  onCancelInspect,
  onInspectMachine,
  onUpdateMachine,
  onBatchUpdateMachines,
  onSystemSettingsChanged,
  onSaveResidentPermissions,
  residentManagement,
  onCloudSkillsChanged,
  onRefreshCloudSkills,
  onInvalidateTableReferences,
  onMarkDeviceDirty,
  onMarkScriptsDirty,
  onMarkConfigurationDirty,
  onMarkMemoryDirty,
  onRequestAccountAction,
  toast,
}: PrimarySectionsViewProps) {
  const { configure: configureRemote, refresh: refreshRemote, start: startRemote } = remote

  const handleSetEnrollModal = useCallback(
    (initialMode?: 'node' | 'k8s-node' | 'cluster') => {
      setEnrollInitialMode(initialMode ?? 'node')
      setView('enroll')
    },
    [setEnrollInitialMode, setView],
  )
  const handleOpenConnectModal = useCallback(() => setView('connect'), [setView])
  const handleOpenAcceptInvite = useCallback(() => setView('accept-invite'), [setView])
  const handleOpenEditAvatar = useCallback(() => setView('avatar'), [setView])
  const handleConnectAccountAction = useCallback(() => onRequestAccountAction('connect'), [onRequestAccountAction])
  const handleLogoutAccountAction = useCallback(() => onRequestAccountAction('logout'), [onRequestAccountAction])

  const handleConnectionsChanged = useCallback(() => {
    refreshRemote()
    onEnsureOwnerDevices(true)
  }, [onEnsureOwnerDevices, refreshRemote])

  const handleOpenConnection = useCallback(
    (device: DeviceProfile) => {
      if (device.type === 'kubernetes') {
        onOpen({ kind: 'kubernetes', deviceId: device.id })
      } else {
        const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
        if (limit) { toast.warning(limit); return }
        void startRemote(device, 'ssh')
          .then((session) => onOpen({ kind: 'terminal', sessionId: session.id }, 'tab'))
          .catch((caught) => toast.error(errorMessage(caught)))
      }
    },
    [onOpen, startRemote, toast, workspaceRef],
  )

  const handleOpenRunInWorkspace = useCallback(
    (run: ScriptRun) => {
      const existing = findScriptRunView(workspaceRef.current, run.id)
      const limit = !existing && workspaceOpenLimit(workspaceRef.current, 'right')
      if (limit) { toast.warning(limit); return }
      if (run.scriptName) {
        setScriptRunTitles((prev) => ({ ...prev, [run.id]: run.scriptName! }))
      }
      if (existing) {
        setWorkspace((current) => focusView(current, existing.tabId, existing.paneId))
      } else {
        setWorkspace((current) => openResource(current, { kind: 'script-run', runId: run.id, ...(run.scriptName ? { title: run.scriptName } : {}) }, 'right'))
      }
      selectSection('workspace')
      setMobileRail(false)
    },
    [selectSection, setMobileRail, setScriptRunTitles, setWorkspace, toast, workspaceRef],
  )

  const handleOpenSessionById = useCallback(
    (sessionId: string) => onOpen({ kind: 'session', sessionId }),
    [onOpen],
  )

  const handleLibrariesChanged = useCallback(() => {
    onLoadMemoryCatalog(true)
    void onRefreshProjects()
    for (const pid of projectLoadedRef.current) {
      void onLoadProject(pid, true)
    }
  }, [onLoadMemoryCatalog, onLoadProject, onRefreshProjects, projectLoadedRef])

  return (
    <>
      <DevicesSection
        api={api}
        identityKey={identityKey}
        active={section === 'devices'}
        visited={visitedSections.has('devices')}
        machines={machines}
        allSessions={allSessions}
        projects={projects}
        projectDetails={projectDetails}
        projectDetailErrors={projectDetailErrors}
        activeUserId={api.currentUser?.id}
        nodeTargetVersion={nodeTargetVersion}
        isSiteAdmin={isSiteAdmin}
        ownerAccountPools={ownerAccountPools}
        deviceResource={deviceResource}
        platformError={platformError}
        onRetryPlatform={onRetryPlatform}
        onRefreshMachines={onRefreshMachines}
        onMachineUpdated={onMachineUpdated}
        onConfigureRemote={configureRemote}
        onConnectionsChanged={handleConnectionsChanged}
        onOpenConnection={handleOpenConnection}
        onDirtyChange={onMarkDeviceDirty}
        onOpen={onOpen}
        onSetEnrollModal={handleSetEnrollModal}
        onOpenConnect={handleOpenConnectModal}
        onInspectMachine={onInspectMachine}
        onUpdateMachine={onUpdateMachine}
        onBatchUpdateMachines={onBatchUpdateMachines}
        onLoadProject={onLoadProject}
        onInspectCatalog={onInspectCatalog}
        onCancelInspect={onCancelInspect}
      />

      {visitedSections.has('scripts') ? (
        <ScriptsSection
          api={api}
          identityKey={identityKey}
          active={section === 'scripts'}
          projects={projects}
          machines={machines}
          focusTarget={scriptsFocusTarget}
          onDirtyChange={onMarkScriptsDirty}
          onOpenRunInWorkspace={handleOpenRunInWorkspace}
        />
      ) : null}

      {visitedSections.has('configuration') ? (
        <ConfigurationSection
          api={api}
          identityKey={identityKey}
          active={section === 'configuration'}
          cloudSkillsEnabled={cloudSkillsEnabled}
          isSiteAdmin={isSiteAdmin}
          projects={projects}
          projectDetails={projectDetails}
          machines={machines}
          allSessions={allSessions}
          eventsBySession={eventsBySession}
          focusTarget={configurationFocusTarget}
          onOpenSession={handleOpenSessionById}
          onSystemSettingsChanged={onSystemSettingsChanged}
          onSaveResidentPermissions={onSaveResidentPermissions}
          residentManagement={residentManagement}
          onCloudSkillsChanged={onCloudSkillsChanged}
          onDirtyChange={onMarkConfigurationDirty}
        />
      ) : null}

      {visitedSections.has('information') ? (
        <InformationSection
          api={api}
          identityKey={identityKey}
          active={section === 'information'}
          machines={machines}
          residentAgents={residentAgents}
          ownerDevices={ownerDevices}
          allSessions={allSessions}
          projects={projects}
          projectDetails={projectDetails}
          activeUserId={activeUser?.id}
          eventsBySession={eventsBySession}
          memoryFocusTarget={memoryFocusTarget}
          tableFocusTarget={tableFocusTarget}
          driveFocusTarget={driveFocusTarget}
          onDirtyChange={onMarkMemoryDirty}
          onOpenSession={handleOpenSessionById}
          onOpenResource={onOpenResource}
          onCloudSkillsChanged={onRefreshCloudSkills}
          onTablesChanged={onInvalidateTableReferences}
          onLibrariesChanged={handleLibrariesChanged}
        />
      ) : null}

      <AccountSection
        api={api}
        identityKey={identityKey}
        active={section === 'account'}
        activeUser={activeUser}
        projects={projects}
        onAcceptInvite={handleOpenAcceptInvite}
        onConnect={handleConnectAccountAction}
        onEditAvatar={handleOpenEditAvatar}
        onLogout={handleLogoutAccountAction}
      />
    </>
  )
})
