import { memo } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { PlatformApi } from '@/api'
import type {
  Case,
  CaseActionResult,
  CaseMergeBackResult,
  CaseTakeoverResult,
  CreateResidentAgentInput,
  DecideCaseInput,
  HandoffCaseInput,
  InvitationPreview,
  Machine,
  MessageInput,
  Project,
  ProjectDetail,
  ResidentAgent,
  ScopeRef,
  Session,
  SessionEvent,
  StartConversationInput,
  UpdateResidentAgentInput,
  User,
} from '@/types'
import type { DeviceProfile } from '@/device-resource-contract'
import type { PrimarySection } from '@/primary-navigation'
import type { CatalogEntry } from '@/use-catalog-cache'
import type { RemoteWorkspace } from '@/use-remote-workspace'
import type { OpenPlacement, PendingLayoutClose, Resource } from '@/workspace-state'
import { LazyBoundary } from '@/lazy-boundary'
import { AvatarEditorModal } from '@/account-avatar'
import { AppDangerConfirmDialogs } from '@/app-shell-helpers'
import { CaseHandoffModal } from '@/case-handoff-modal'
import { CaseDetailModal } from '@/case-ledger-panel'
import { HandoffSessionModal, SaveMemoryDialog } from '@/conversation'
import { ConnectionDialog, EnrollmentDialog, MachineDialog } from '@/dialogs'
import { RemoteDialogs } from '@/remote-settings'
import { ResidentAgentModal, RolloverResidentAgentModal } from '@/resident-agent-modal'
import type { ResidentAgentSubmitOptions } from '@/resident-agent-modal'
import { SessionShareModal } from '@/session-share-modal'
import { ConfirmDialog, DiscardConfirmDialog, Modal } from '@/ui'
import { WorkspaceRail } from '@/workspace-rail'
import { AcceptInviteModal, CreateProjectModal } from './lazy-views'
import type {
  AuthPhase,
  CaseHandoffTarget,
  EnsureCatalogFn,
  HandoffTarget,
  InspectCaseTarget,
  MemorySaveTarget,
  ModalView,
  PlatformRefreshFn,
  ResidentAgentModalState,
  RunInspectFn,
} from './types'
import type { RailSharedProps } from './WorkspaceSection'

export type ShellDialogsSharedProps = {
  api: PlatformApi
  identityKey: string
  activeUser: User | null
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  catalogCache: Record<string, CatalogEntry>
  ensureCatalog: EnsureCatalogFn
  loadProject: (projectId: string, force?: boolean) => Promise<void>
  refreshPlatform: PlatformRefreshFn
  popoutClosePrompt: boolean
  managedWindowSession: boolean
  setPopoutClosePrompt: Dispatch<SetStateAction<boolean>>
  onConfirmPopoutClose: () => Promise<void>
  memorySaveTarget: MemorySaveTarget | null
  setMemorySaveTarget: Dispatch<SetStateAction<MemorySaveTarget | null>>
  markMemorySaveDirty: (dirty: boolean) => void
  shareSessionId: string | null
  setShareSessionId: Dispatch<SetStateAction<string | null>>
  setOptimisticShared: Dispatch<SetStateAction<Record<string, boolean>>>
  handoffTarget: HandoffTarget | null
  setHandoffTarget: Dispatch<SetStateAction<HandoffTarget | null>>
  handoffConversation: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
}

export const ShellOverlayDialogs = memo(function ShellOverlayDialogs({
  api,
  identityKey,
  activeUser,
  machines,
  allSessions,
  projects,
  projectDetails,
  eventsBySession,
  catalogCache,
  ensureCatalog,
  loadProject,
  refreshPlatform,
  popoutClosePrompt,
  managedWindowSession,
  setPopoutClosePrompt,
  onConfirmPopoutClose,
  memorySaveTarget,
  setMemorySaveTarget,
  markMemorySaveDirty,
  shareSessionId,
  setShareSessionId,
  setOptimisticShared,
  handoffTarget,
  setHandoffTarget,
  handoffConversation,
}: ShellDialogsSharedProps) {
  const saveSession = memorySaveTarget && !api.hasLegacyCredential
    ? allSessions.find((item) => item.id === memorySaveTarget.sessionId)
    : undefined
  const saveProject = saveSession?.projectId
    ? projects.find((item) => item.id === saveSession.projectId)
    : undefined

  const shareSession = shareSessionId && !api.hasLegacyCredential
    ? allSessions.find((item) => item.id === shareSessionId)
    : undefined

  const handoffSession = handoffTarget
    ? allSessions.find((item) => item.id === handoffTarget.sessionId)
    : undefined
  const handoffProject = handoffSession?.projectId
    ? projects.find((item) => item.id === handoffSession.projectId)
    : undefined

  return (
    <>
      <DiscardConfirmDialog
        open={Boolean(popoutClosePrompt && managedWindowSession)}
        title="放弃独立视图中的草稿？"
        description="主工作台请求关闭此浏览器视图。本页仍有未发送或未保存的编辑，关闭视图不会结束远程会话。"
        cancelLabel="保留草稿"
        confirmLabel="丢弃草稿并关闭视图"
        onCancel={() => setPopoutClosePrompt(false)}
        onConfirm={() => void onConfirmPopoutClose()}
      />

      {saveSession && memorySaveTarget ? (
        <SaveMemoryDialog
          key={`${identityKey}:${saveSession.id}:${memorySaveTarget.nonce}`}
          api={api}
          session={saveSession}
          projectRole={saveProject?.myRole}
          events={eventsBySession[saveSession.id] ?? []}
          initialContent={memorySaveTarget.initialContent}
          onDirtyChange={markMemorySaveDirty}
          close={() => setMemorySaveTarget(null)}
          onSaved={() => setMemorySaveTarget(null)}
        />
      ) : null}

      {shareSession ? (
        <SessionShareModal
          key={`${identityKey}:share:${shareSession.id}`}
          api={api}
          session={shareSession}
          events={eventsBySession[shareSession.id] ?? []}
          projectDetail={shareSession.projectId ? projectDetails[shareSession.projectId] : undefined}
          origin={api.origin}
          onSharesChanged={(hasActive) => {
            setOptimisticShared((current) => (current[shareSession.id] === hasActive ? current : { ...current, [shareSession.id]: hasActive }))
            void refreshPlatform().catch(() => {})
          }}
          close={() => setShareSessionId(null)}
        />
      ) : null}

      {handoffSession && handoffTarget ? (
        <HandoffSessionModal
          key={`${identityKey}:handoff:${handoffSession.id}:${handoffTarget.upToSequence ?? ''}:${handoffTarget.initialPrompt ?? ''}`}
          sourceSession={handoffSession}
          machines={machines}
          sessions={allSessions}
          project={handoffProject}
          projectDetail={handoffSession.projectId ? projectDetails[handoffSession.projectId] : undefined}
          currentUserId={activeUser?.id}
          initialPrompt={handoffTarget.initialPrompt}
          upToSequence={handoffTarget.upToSequence}
          inspectCache={catalogCache}
          onLoadProject={(id) => loadProject(id)}
          onEnsureCatalog={ensureCatalog}
          onSubmit={handoffConversation}
          close={() => setHandoffTarget(null)}
        />
      ) : null}
    </>
  )
})

export type ShellModalsProps = {
  api: PlatformApi
  activeUser: User | null
  machines: Machine[]
  allSessions: Session[]
  projects: Project[]
  projectDetails: Record<string, ProjectDetail>
  refreshPlatform: PlatformRefreshFn
  initialApi?: PlatformApi
  section: PrimarySection
  mobileRail: boolean
  setMobileRail: Dispatch<SetStateAction<boolean>>
  railProps: RailSharedProps
  remote: RemoteWorkspace
  view: ModalView
  setView: Dispatch<SetStateAction<ModalView>>
  enrollInitialMode: 'node' | 'k8s-node' | 'cluster'
  machineId: string | null
  busy: boolean
  hasUnsavedWork: boolean
  pendingLayoutClose: PendingLayoutClose | null
  setPendingLayoutClose: Dispatch<SetStateAction<PendingLayoutClose | null>>
  onConfirmLayoutClose: () => void
  pendingAccountAction: 'logout' | 'connect' | null
  setPendingAccountAction: Dispatch<SetStateAction<'logout' | 'connect' | null>>
  onRunAccountAction: (action: 'logout' | 'connect') => void
  pendingInviteToken: string | null
  setPendingInviteToken: Dispatch<SetStateAction<string | null>>
  previewInvite: (token: string) => Promise<InvitationPreview>
  residentAgents: ResidentAgent[]
  residentAgentModal: ResidentAgentModalState
  setResidentAgentModal: Dispatch<SetStateAction<ResidentAgentModalState>>
  ownerDevices: DeviceProfile[]
  caseHandoffTarget: CaseHandoffTarget | null
  setCaseHandoffTarget: Dispatch<SetStateAction<CaseHandoffTarget | null>>
  inspectCaseTarget: InspectCaseTarget | null
  setInspectCaseTarget: Dispatch<SetStateAction<InspectCaseTarget | null>>
  rolloverAgentTarget: ResidentAgent | null
  setRolloverAgentTarget: Dispatch<SetStateAction<ResidentAgent | null>>
  deleteAgentTarget: ResidentAgent | null
  deletingAgent: boolean
  setDeleteAgentTarget: Dispatch<SetStateAction<ResidentAgent | null>>
  onConfirmDeleteAgent: () => Promise<void>
  deleteSessionTarget: Session | null
  deletingSession: boolean
  setDeleteSessionTarget: Dispatch<SetStateAction<Session | null>>
  onConfirmDeleteSession: () => Promise<void>
  purgeArchivedTargets: Session[] | null
  purgingArchived: boolean
  setPurgeArchivedTargets: Dispatch<SetStateAction<Session[] | null>>
  onConfirmPurgeArchived: () => Promise<void>
  resetScopedState: () => void
  setApi: Dispatch<SetStateAction<PlatformApi>>
  setAuthPhase: Dispatch<SetStateAction<AuthPhase>>
  setProfileOverride: Dispatch<SetStateAction<{ key: string; user: User } | null>>
  refreshProjects: () => Promise<void>
  runInspect: RunInspectFn
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onSaveResidentAgent: (
    payload: CreateResidentAgentInput | UpdateResidentAgentInput,
    editingId?: string,
    options?: ResidentAgentSubmitOptions,
  ) => Promise<void>
  onConfirmRolloverResidentAgent: (agent: ResidentAgent, note: string) => Promise<void>
  onHandoffCaseSubmit: (input: HandoffCaseInput) => Promise<Case>
  onOpenAutomation?: (scope: ScopeRef) => void
  onDecideCase: (caseId: string, input: DecideCaseInput) => Promise<CaseActionResult>
  onRetryCase: (caseId: string, reason: string) => Promise<CaseActionResult>
  onCancelCase: (caseId: string, reason: string) => Promise<CaseActionResult>
  onTakeoverCase: (caseId: string) => Promise<CaseTakeoverResult>
  onMergeBackCase: (caseId: string, strategy?: 'ff' | 'merge') => Promise<CaseMergeBackResult>
  onCaseUpdated: (updated: Case) => void
}

export const ShellModals = memo(function ShellModals(props: ShellModalsProps) {
  const {
    api, initialApi, section, mobileRail, setMobileRail, railProps, remote,
    activeUser, machines, allSessions, projects, projectDetails, refreshPlatform, refreshProjects,
    view, setView, enrollInitialMode, machineId, busy, hasUnsavedWork,
    pendingLayoutClose, setPendingLayoutClose, onConfirmLayoutClose,
    pendingAccountAction, setPendingAccountAction, onRunAccountAction,
    pendingInviteToken, setPendingInviteToken, previewInvite,
    residentAgents, residentAgentModal, setResidentAgentModal,
    ownerDevices,
    caseHandoffTarget, setCaseHandoffTarget,
    inspectCaseTarget, setInspectCaseTarget,
    rolloverAgentTarget, setRolloverAgentTarget,
    deleteAgentTarget, deletingAgent, setDeleteAgentTarget, onConfirmDeleteAgent,
    deleteSessionTarget, deletingSession, setDeleteSessionTarget, onConfirmDeleteSession,
    purgeArchivedTargets, purgingArchived, setPurgeArchivedTargets, onConfirmPurgeArchived,
    resetScopedState, setApi, setAuthPhase, setProfileOverride, runInspect, onOpen,
    onSaveResidentAgent, onConfirmRolloverResidentAgent,
    onHandoffCaseSubmit, onOpenAutomation, onDecideCase, onRetryCase, onCancelCase, onTakeoverCase, onMergeBackCase, onCaseUpdated,
  } = props

  const dialogMachine = view === 'machine' ? machines.find((machine) => machine.id === machineId) : undefined

  return (
    <>
      {mobileRail && section === 'workspace' ? (
        <Modal title="工作区导航" className="workspace-drawer" dismissOnBackdrop close={() => setMobileRail(false)}>
          <WorkspaceRail {...railProps} />
        </Modal>
      ) : null}

      <DiscardConfirmDialog
        open={Boolean(pendingLayoutClose)}
        title="放弃未发送的新对话草稿？"
        description="关闭此工作区视图会丢弃尚未发送的新对话草稿。已建立的会话不会被结束，会话内草稿仍可通过重新打开会话恢复。"
        cancelLabel="保留草稿"
        confirmLabel="丢弃草稿并关闭"
        onCancel={() => setPendingLayoutClose(null)}
        onConfirm={onConfirmLayoutClose}
      />

      {pendingAccountAction === 'connect' ? (
        <DiscardConfirmDialog
          title="放弃未保存的修改？"
          description="切换连接会清除本页未保存内容，请先确认是否需要保存。"
          cancelLabel="继续编辑"
          confirmLabel="继续连接设置"
          onCancel={() => setPendingAccountAction(null)}
          onConfirm={() => {
            setPendingAccountAction(null)
            onRunAccountAction('connect')
          }}
        />
      ) : null}

      {pendingAccountAction === 'logout' ? (
        <ConfirmDialog
          title={hasUnsavedWork ? '放弃未保存的修改并退出？' : api.hasLegacyCredential ? '确认断开直连？' : '确认退出登录？'}
          description={
            hasUnsavedWork
              ? '退出后，本页未发送的消息、未保存编辑和待重试操作会被清除。'
              : api.hasLegacyCredential
                ? '断开后将返回登录页，当前内存中的管理令牌会被清除。'
                : '退出后将返回登录页，需要重新登录以继续使用。'
          }
          cancelLabel={hasUnsavedWork ? '继续编辑' : '取消'}
          confirmLabel={hasUnsavedWork ? '丢弃并退出' : api.hasLegacyCredential ? '断开直连' : '退出登录'}
          variant="danger"
          onCancel={() => setPendingAccountAction(null)}
          onConfirm={() => {
            setPendingAccountAction(null)
            onRunAccountAction('logout')
          }}
        />
      ) : null}

      {view === 'connect' ? (
        <ConnectionDialog
          current={api.hasLegacyCredential ? api : null}
          close={() => setView(null)}
          onConnect={(next) => {
            resetScopedState()
            setApi(next)
            setAuthPhase('authenticated')
            setView(null)
          }}
          onDisconnect={() => {
            resetScopedState()
            setApi(initialApi ?? new PlatformApi())
            setAuthPhase('unauthenticated')
            setView(null)
          }}
        />
      ) : null}

      {view === 'enroll' ? (
        <EnrollmentDialog
          api={api}
          initialMode={enrollInitialMode}
          close={() => setView(null)}
          onClusterCreated={(created) => {
            void refreshPlatform().catch(() => {})
            onOpen({ kind: 'machine', machineId: created.id })
          }}
        />
      ) : null}

      {view === 'machine' && dialogMachine ? (
        <MachineDialog
          machine={dialogMachine}
          sessions={allSessions}
          canManage={!api.currentUser || !dialogMachine.ownerId || dialogMachine.ownerId === api.currentUser.id}
          close={() => setView(null)}
          revoke={async () => {
            await api.revoke(dialogMachine.id)
            setView(null)
            void refreshPlatform().catch(() => {})
            void refreshProjects().catch(() => {})
          }}
          busy={busy}
        />
      ) : null}

      {view === 'avatar' && activeUser && !api.hasLegacyCredential ? (
        <AvatarEditorModal
          user={activeUser}
          close={() => setView(null)}
          onSave={async (avatar) => {
            const expectedKey = api.identityKey
            const updated = await api.updateAvatar(avatar)
            setProfileOverride({ key: expectedKey, user: updated })
          }}
        />
      ) : null}

      {view === 'create-project' ? (
        <LazyBoundary fallback={null}>
          <CreateProjectModal
            close={() => setView(null)}
            machines={machines}
            currentUserId={activeUser?.id}
            onProbeWorkspace={(targetMachineId, input, signal) => api.probeMachineWorkspace(targetMachineId, input, signal)}
            onCreate={async (name, extra) => {
              const project = await api.createProject({ name, ...extra })
              setView(null)
              await refreshProjects()
              onOpen({ kind: 'project', projectId: project.id })
            }}
          />
        </LazyBoundary>
      ) : null}

      {(view === 'accept-invite' || (pendingInviteToken && !api.hasLegacyCredential)) ? (
        <LazyBoundary fallback={null}>
          <AcceptInviteModal
            initialToken={pendingInviteToken}
            currentUserEmail={api.currentUser?.email}
            onPreview={previewInvite}
            onAccept={async (token) => {
              const project = await api.acceptInvitation(token)
              setPendingInviteToken(null)
              setView(null)
              await refreshProjects()
              onOpen({ kind: 'project', projectId: project.id })
            }}
            close={() => {
              setPendingInviteToken(null)
              setView(null)
            }}
          />
        </LazyBoundary>
      ) : null}

      {residentAgentModal ? (() => {
        const scope = residentAgentModal.mode === 'edit' ? residentAgentModal.agent.scope : residentAgentModal.scope
        const targetProjectId = residentAgentModal.mode === 'edit' ? residentAgentModal.agent.projectId : residentAgentModal.projectId
        const targetProject = targetProjectId ? projects.find((item) => item.id === targetProjectId) : undefined
        const targetProjectLocations = targetProjectId ? (projectDetails[targetProjectId]?.locations ?? []) : []
        const siblings = residentAgents.filter(
          (item) => item.scope === scope && (scope !== 'project' || item.projectId === targetProjectId),
        )
        return (
          <ResidentAgentModal
            scope={scope}
            projectId={targetProjectId}
            projectName={targetProject?.name}
            editingAgent={residentAgentModal.mode === 'edit' ? residentAgentModal.agent : null}
            initialParentAgentId={residentAgentModal.mode === 'create' ? residentAgentModal.parentAgentId : undefined}
            siblingAgents={siblings}
            machines={machines}
            devices={ownerDevices}
            defaultMachineId={targetProject?.defaultMachineId}
            defaultHarnessId={targetProject?.defaultHarnessId}
            defaultModelId={targetProject?.defaultModelId}
            defaultCwd={targetProjectLocations[0]?.cwd}
            onInspectCatalog={(targetMachineId, targetHarnessId, cwd, signal) =>
              runInspect(
                targetMachineId,
                targetHarnessId,
                { kind: 'catalog', cwd, ...(targetProjectId ? { projectId: targetProjectId } : {}) },
                signal,
              )
            }
            onProbeWorkspace={(targetMachineId, input, signal) =>
              api.probeMachineWorkspace(targetMachineId, input, signal)
            }
            onClose={() => setResidentAgentModal(null)}
            onSubmit={onSaveResidentAgent}
          />
        )
      })() : null}

      {caseHandoffTarget ? (() => {
        const sourceSession = allSessions.find((item) => item.id === caseHandoffTarget.sessionId)
        if (!sourceSession) return null
        return (
          <CaseHandoffModal
            session={sourceSession}
            initialObjective={caseHandoffTarget.initialObjective}
            onLoadProtocols={async (scopeRef, signal) => {
              const inv = await api.discoverAutomation(
                { scope: scopeRef.scope, ...(scopeRef.id ? { scopeId: scopeRef.id } : {}), kind: 'protocols' },
                signal,
              )
              return inv.items
            }}
            onLoadWorkspaces={(targetProjectId, signal) =>
              api.listWorkspaces({ projectId: targetProjectId }, signal)
            }
            onOpenAutomation={onOpenAutomation}
            onSubmit={onHandoffCaseSubmit}
            onClose={() => setCaseHandoffTarget(null)}
          />
        )
      })() : null}

      {inspectCaseTarget ? (
        <CaseDetailModal
          caseId={inspectCaseTarget.caseId}
          initialCase={inspectCaseTarget.initialCase}
          onLoadDetail={(caseId, signal) => api.getCase(caseId, signal)}
          onLoadEvents={(caseId, afterSeq, signal) => api.listCaseEvents(caseId, { afterSeq, limit: 100 }, signal)}
          onDecide={onDecideCase}
          onRetry={onRetryCase}
          onCancel={onCancelCase}
          onTakeover={onTakeoverCase}
          onMergeBack={onMergeBackCase}
          onOpenSession={(sessionId) => onOpen({ kind: 'session', sessionId })}
          onCaseUpdated={onCaseUpdated}
          onClose={() => setInspectCaseTarget(null)}
        />
      ) : null}

      {rolloverAgentTarget ? (
        <RolloverResidentAgentModal
          agent={rolloverAgentTarget}
          onClose={() => setRolloverAgentTarget(null)}
          onConfirm={(note) => onConfirmRolloverResidentAgent(rolloverAgentTarget, note)}
        />
      ) : null}

      <AppDangerConfirmDialogs
        deleteAgentTarget={deleteAgentTarget}
        deletingAgent={deletingAgent}
        onCancelDeleteAgent={() => { if (!deletingAgent) setDeleteAgentTarget(null) }}
        onConfirmDeleteAgent={() => void onConfirmDeleteAgent()}
        deleteSessionTarget={deleteSessionTarget}
        deletingSession={deletingSession}
        onCancelDeleteSession={() => { if (!deletingSession) setDeleteSessionTarget(null) }}
        onConfirmDeleteSession={() => void onConfirmDeleteSession()}
        purgeArchivedTargets={purgeArchivedTargets}
        purgingArchived={purgingArchived}
        onCancelPurgeArchived={() => { if (!purgingArchived) setPurgeArchivedTargets(null) }}
        onConfirmPurgeArchived={() => void onConfirmPurgeArchived()}
      />

      <RemoteDialogs remote={remote} />
    </>
  )
})
