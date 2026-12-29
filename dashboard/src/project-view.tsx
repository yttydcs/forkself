import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowUpRight, BookOpen, Check, ChevronRight, Clock, Cloud, Copy, CornerLeftUp, Cpu, FileCode2, FileDiff, FileText, Folder, FolderKanban, GitBranch, KeyRound, Layers, LogOut, Pause, Pencil, Play, Plus, RefreshCw, Sparkles, Terminal, Ticket, Trash2, UserMinus } from 'lucide-react'
import type { CreatedInvitation, CreateProjectInput, GitDiffResponse, InspectResult, InvitationInput, InvitationPreview, InvitationRole, Machine, Model, Project, ProjectBoundDevice, ProjectBoundDeviceMode, ProjectDetail, ProjectLocationInput, ProjectLocationSyncStatus, RepoManifest, ResidentAgent, Session, UpdateProjectInput, User, WorkspaceProbeDetail, WorkspaceProbeEntry, WorkspaceProbeResponse } from './types'
import { residentAgentRoleKindLabels, residentAgentRoleKindShortLabels } from './types'
import { buildResidentAgentTree, flattenResidentAgentTree, ResidentRoleIcon } from './resident-agent-modal'
import type { MemoryLibrary, MemoryScope, MemoryScopeInfo } from './memory-contract'
import { scriptCasePurposeShortLabels, scriptRuntimeLabels } from './script-contract'
import type { ScriptRun, ScriptSummary } from './script-contract'
import { ScriptStatusBadge } from './script-run-console'
import { credentialTypeLabels, deviceTypeLabels, subscriptionProviderLabels } from './device-resource-contract'
import type { Credential, DeviceProfile, DeviceType, SubscriptionProvider } from './device-resource-contract'
import { accountPoolStrategyLabels } from './account-sync-contract'
import type { AccountPool } from './account-sync-contract'
import { DeviceIcon } from './device-icon'
import { GitDiffModal } from './git-diff-modal'
import { ProjectTimers, type ProjectTimerApi } from './project-timers'
import { UserAvatar } from './user-avatar'
import { buildInviteUrl, buildRepoManifestFromProbe, canCreateProjectSession, canManageProject, extractInviteTokenInput, roleDescriptions, roleLabels, sameDirectoryPath, selectCapableMachine, summarizeDirectoryLabel } from './composer-helpers'
import { FormField, SwitchControl } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { HarnessIcon } from './harness-icon'
import { codexDesktopApprovalHint, harnessLabel } from './harness-label'
import { MachineIcon } from './machine-icon'
import { isCapacityBlockingSession, terminalStatuses } from './session-state'
import { EnsureToastProvider, useToast } from './toast'
import { errorMessage } from './use-platform'
import { Button, ConfirmDialog, Modal, Notice, PresenceDot, Tooltip, time } from './ui'
import './private-profiles.css'
import './session-sharing.css'

const AUTO_OPTION = '__auto__'
const NONE_OPTION = '__none__'
const ON_DEMAND_COORDINATOR = '按需启动独立总控'

function residentCoordinatorStatus(agent?: ResidentAgent) {
  if (!agent) return '未找到负责总控的分身，请检查「项目分身」。'
  const name = `分身「${agent.name}」`
  if (!agent.enabled) return `${name}已暂停，可在「项目分身」中恢复。`
  if (agent.circuitBroken) return `${name}已熔断，请检查「项目分身」。`
  if (!agent.activeSessionId) return `${name}尚未启动，可在「项目分身」中点击「对话」启动会话。`
  return `${name}担任项目总控。`
}

type ProjectTabId = 'overview' | 'settings' | 'timers' | 'members'

const PROJECT_TABS: readonly { id: ProjectTabId; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'settings', label: '执行与设备' },
  { id: 'timers', label: '定时任务' },
  { id: 'members', label: '成员' },
]

export type MemoryScopeTarget = {
  scope: MemoryScope
  projectId?: string
  libraryId?: string
}

type ProjectViewProps = {
  project: Project
  timerApi?: ProjectTimerApi
  detail?: ProjectDetail
  detailLoading: boolean
  detailError: string | null
  machines: Machine[]
  sessions: Session[]
  currentUserId?: string
  currentUser?: User
  origin: string
  leadingAction?: ReactNode
  actions?: ReactNode
  showTitle?: boolean
  onRefresh: () => void
  onStartChat: (params: { projectId: string; machineId?: string; harnessId?: string; cwd?: string; modelId?: string; resumeSessionId?: string; resumeTitle?: string }) => void
  onOpenSession?: (session: Session) => void
  onOpenHarnesses: (params: { projectId: string; machineId?: string; cwd?: string }) => void
  onAddLocation: (projectId: string, input: ProjectLocationInput) => Promise<void>
  onRemoveLocation: (projectId: string, locationId: string) => Promise<void>
  onCreateInvitation: (projectId: string, input: InvitationInput) => Promise<CreatedInvitation>
  onRevokeInvitation: (projectId: string, invitationId: string) => Promise<void>
  onUpdateMemberRole?: (projectId: string, userId: string, role: InvitationRole) => Promise<void>
  onRemoveMember: (projectId: string, userId: string) => Promise<void>
  onLeaveProject?: (projectId: string) => Promise<void>
  onDeleteProject?: (projectId: string, confirmName: string) => Promise<void>
  onBindDevice?: (projectId: string, input: { deviceId: string; mode: ProjectBoundDeviceMode }) => Promise<void>
  onRemoveBoundDevice?: (projectId: string, deviceId: string) => Promise<void>
  onProbeWorkspace?: (machineId: string, input?: { cwd?: string; projectId?: string }, signal?: AbortSignal) => Promise<WorkspaceProbeResponse>
  onUpdateProject?: (projectId: string, patch: UpdateProjectInput) => Promise<void>
  onInspectCatalog?: (machineId: string, harnessId: string, cwd: string, signal?: AbortSignal) => Promise<InspectResult>
  availableMemoryLibraries?: readonly MemoryScopeInfo[]
  onCreateMemoryLibrary?: (input: { name: string; description?: string }) => Promise<MemoryLibrary>
  onOpenMemoryScope?: (target: MemoryScopeTarget) => void
  credentials?: readonly Credential[]
  devices?: readonly DeviceProfile[]
  accountPools?: readonly AccountPool[]
  onSyncLocation?: (projectId: string, locationId: string) => Promise<void>
  onInspectLocationDiff?: (projectId: string, locationId: string, signal?: AbortSignal) => Promise<GitDiffResponse>
  projectScripts?: readonly ScriptSummary[]
  projectScriptsLoading?: boolean
  onRunProjectScript?: (script: ScriptSummary) => Promise<ScriptRun | null>
  onOpenScriptLogs?: (script: ScriptSummary) => void
  onOpenProjectScripts?: (projectId: string) => void
  residentAgents?: readonly ResidentAgent[]
  onOpenResidentAgent?: (agent: ResidentAgent) => void
  onCreateResidentAgent?: (parentAgentId?: string) => void
  onEditResidentAgent?: (agent: ResidentAgent) => void
  onRolloverResidentAgent?: (agent: ResidentAgent) => void
  onToggleResidentAgentEnabled?: (agent: ResidentAgent, enabled: boolean) => void
  onDeleteResidentAgent?: (agent: ResidentAgent) => void
  onBootstrapResidentTeam?: () => Promise<void>
  caseBoard?: ReactNode
}

type PendingConfirm =
  | { kind: 'location'; id: string; cwd: string }
  | { kind: 'device'; id: string; name: string }
  | { kind: 'member'; id: string; name: string }
  | { kind: 'leave' }
  | { kind: 'invitation'; id: string; role: InvitationRole; email?: string }

function extractGitRemoteHost(remote?: string): { hostPort: string; hostname: string } | null {
  const trimmed = (remote ?? '').trim()
  if (!trimmed) return null
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (!parsed.host || parsed.protocol === 'file:') return null
      return { hostPort: parsed.host.toLowerCase(), hostname: parsed.hostname.toLowerCase() }
    } catch {
      return null
    }
  }
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx > 4 && trimmed.startsWith('git@')) {
    const host = trimmed.slice(4, colonIdx).trim().toLowerCase()
    if (host && !host.includes('/') && !host.includes('\\')) {
      return { hostPort: host, hostname: host }
    }
  }
  return null
}

function resolveRepoGitCredentialId(
  remote: string | undefined,
  defaultCredId: string | undefined,
  hostCreds: Record<string, string> | undefined,
): string {
  if (hostCreds) {
    const extracted = extractGitRemoteHost(remote)
    if (extracted) {
      const exact = hostCreds[extracted.hostPort]
      if (exact) return exact
      if (extracted.hostname !== extracted.hostPort) {
        const bare = hostCreds[extracted.hostname]
        if (bare) return bare
      }
    }
  }
  return defaultCredId ?? ''
}

function collectManifestGitHosts(
  primaryUrl: string | undefined,
  subrepos: ReadonlyArray<{ remoteUrl?: string }> | undefined,
  hostCreds: Record<string, string> | undefined,
  extraHosts?: readonly string[],
): string[] {
  const set = new Set<string>()
  const addRemote = (remote?: string) => {
    const extracted = extractGitRemoteHost(remote)
    if (extracted?.hostPort) set.add(extracted.hostPort)
  }
  addRemote(primaryUrl)
  for (const sr of subrepos ?? []) addRemote(sr.remoteUrl)
  for (const [host, credId] of Object.entries(hostCreds ?? {})) {
    const clean = host.trim().toLowerCase()
    if (clean && credId) set.add(clean)
  }
  for (const host of extraHosts ?? []) {
    const clean = host.trim().toLowerCase()
    if (clean) set.add(clean)
  }
  return [...set].sort((a, b) => a.localeCompare(b))
}

function normalizeGitCredentialMap(input: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {}
  for (const [host, credId] of Object.entries(input)) {
    const cleanHost = host.trim().toLowerCase()
    const cleanCred = credId.trim()
    if (cleanHost && cleanCred) cleaned[cleanHost] = cleanCred
  }
  return cleaned
}

const inviteRoleOptions: ChoiceOption<InvitationRole>[] = [
  { value: 'viewer', label: '可查看 (viewer)', description: roleDescriptions.viewer },
  { value: 'editor', label: '可新建 (editor)', description: roleDescriptions.editor },
  { value: 'admin', label: '可管理 (admin)', description: roleDescriptions.admin },
]

const memberRoleOptions: ChoiceOption<InvitationRole>[] = [
  { value: 'viewer', label: roleLabels.viewer, description: roleDescriptions.viewer },
  { value: 'editor', label: roleLabels.editor, description: roleDescriptions.editor },
  { value: 'admin', label: roleLabels.admin, description: roleDescriptions.admin },
]

const inviteExpiryOptions: ChoiceOption<string>[] = [
  { value: '604800', label: '7 天' },
  { value: '2592000', label: '30 天' },
  { value: '86400', label: '24 小时' },
  { value: '3600', label: '1 小时' },
  { value: 'permanent', label: '永久有效' },
]

const inviteUsesOptions: ChoiceOption<string>[] = [
  { value: 'unlimited', label: '无限次数' },
  { value: '1', label: '1 次' },
  { value: '5', label: '5 次' },
  { value: '10', label: '10 次' },
  { value: 'custom', label: '自定义次数' },
]

const syncStatusLabels: Record<ProjectLocationSyncStatus, string> = {
  idle: '待同步',
  syncing: '同步中',
  ready: '已就绪',
  failed: '同步失败',
}

const boundDeviceModeLabels: Record<ProjectBoundDeviceMode, string> = {
  read_only: '只读',
  ask: '需确认',
  allow: '允许执行',
}

const boundDeviceModeOptions: ChoiceOption<ProjectBoundDeviceMode>[] = [
  { value: 'read_only', label: '只读', description: '仅允许查询与读取只读日志，禁止执行变更命令' },
  { value: 'ask', label: '需确认', description: '只读直通，执行命令前在会话内人工确认（推荐）' },
  { value: 'allow', label: '允许执行', description: '免确认经 Remote Relay 执行（建议仅用于受控测试环境）' },
]

function parentDirectoryPath(currentCwd: string, roots: readonly string[], os?: string): string | null {
  const trimmed = currentCwd.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return null
  if (roots.some((root) => sameDirectoryPath(root, trimmed, os))) return null
  const sepIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (sepIndex <= 0) return null
  const parent = trimmed.slice(0, sepIndex)
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}\\`
  return parent
}

function isWorkspaceProbeNotFound(caught: unknown): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    'status' in caught &&
    (caught as { status?: unknown }).status === 404
  )
}

function WorkspaceDirectoryBrowser({
  machine,
  selectedPath,
  projectId,
  disabled = false,
  onProbeWorkspace,
  onSelectEntry,
}: {
  machine?: Machine
  selectedPath: string
  projectId?: string
  disabled?: boolean
  onProbeWorkspace: (machineId: string, input?: { cwd?: string; projectId?: string }, signal?: AbortSignal) => Promise<WorkspaceProbeResponse>
  onSelectEntry: (entry: WorkspaceProbeEntry, detail?: WorkspaceProbeDetail) => void
}) {
  const [browseCwd, setBrowseCwd] = useState('')
  const [probe, setProbe] = useState<WorkspaceProbeResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notInitialized, setNotInitialized] = useState(false)
  const [selectingPath, setSelectingPath] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const detailAbortRef = useRef<AbortController | null>(null)
  const probeWorkspaceRef = useRef(onProbeWorkspace)
  probeWorkspaceRef.current = onProbeWorkspace

  const machineId = machine?.id ?? ''
  const machineOnline = Boolean(machine?.online && !machine.revoked)

  useEffect(() => {
    setBrowseCwd('')
    setProbe(null)
    setError(null)
    setNotInitialized(false)
    setSelectingPath(null)
    detailAbortRef.current?.abort()
  }, [machineId])

  useEffect(() => () => detailAbortRef.current?.abort(), [])

  useEffect(() => {
    if (!machineId || !machineOnline) {
      setProbe(null)
      setLoading(false)
      setError(null)
      setNotInitialized(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setNotInitialized(false)
    void probeWorkspaceRef.current(
      machineId,
      { ...(browseCwd ? { cwd: browseCwd } : {}), ...(projectId ? { projectId } : {}) },
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setProbe(result)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setProbe(null)
          if (isWorkspaceProbeNotFound(caught)) {
            setNotInitialized(true)
            setError(null)
          } else {
            setError(errorMessage(caught))
          }
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [machineId, machineOnline, browseCwd, projectId, reloadTick])

  const effectiveRoots = probe?.roots?.length ? probe.roots : (machine?.roots ?? [])
  const currentDir = probe?.currentCwd || browseCwd
  const parentDir = currentDir ? parentDirectoryPath(currentDir, effectiveRoots, machine?.os) : null
  const canGoUp = Boolean(browseCwd)

  async function handleSelect(entry: WorkspaceProbeEntry) {
    if (disabled || !machineId) return
    onSelectEntry(entry)
    detailAbortRef.current?.abort()
    const controller = new AbortController()
    detailAbortRef.current = controller
    setSelectingPath(entry.path)
    try {
      const result = await onProbeWorkspace(
        machineId,
        { cwd: entry.path, ...(projectId ? { projectId } : {}) },
        controller.signal,
      )
      if (!controller.signal.aborted) {
        onSelectEntry(entry, result.workspace)
      }
    } catch {
      // Keep the basic entry selection even if deep detail probe fails.
    } finally {
      if (!controller.signal.aborted) {
        setSelectingPath((current) => (current === entry.path ? null : current))
      }
    }
  }

  if (!machine || !machineOnline) return null

  const rootDisplayLabel = currentDir
    || (effectiveRoots.length === 1 ? effectiveRoots[0] : '机器可用目录')

  return (
    <div className="dir-browser" aria-label="远程目录浏览器">
      <div className="dir-browser-toolbar">
        <Tooltip content={currentDir || effectiveRoots.join(' · ')}>
          <div className="dir-browser-path mono">
            <Folder size={13} aria-hidden="true" />
            <span>{rootDisplayLabel}</span>
          </div>
        </Tooltip>
        <div className="dir-browser-actions">
          {canGoUp ? (
            <Button
              variant="quiet"
              size="sm"
              disabled={disabled || loading}
              aria-label="返回上级目录"
              onClick={() => setBrowseCwd(parentDir ?? '')}
            >
              <CornerLeftUp size={13} />上级
            </Button>
          ) : null}
          <Button
            variant="quiet"
            size="sm"
            className="icon-button"
            disabled={disabled || loading}
            aria-label="刷新目录列表"
            title="刷新目录列表"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            <RefreshCw size={13} />
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="dir-browser-status" role="status">正在读取目录…</p>
      ) : notInitialized ? (
        <p className="dir-browser-status">尚未初始化工作区，可在下方手动输入路径或先初始化目录。</p>
      ) : error ? (
        <p className="dir-browser-status">无法读取远程目录（{error}），可在下方手动输入路径。</p>
      ) : probe && probe.entries.length > 0 ? (
        <div className="dir-browser-list" role="listbox" aria-label="可选择的目录">
          {probe.entries.map((entry) => {
            const isSelected = sameDirectoryPath(selectedPath, entry.path, machine.os)
            const isBusy = selectingPath === entry.path
            return (
              <div className={`dir-browser-row${isSelected ? ' is-selected' : ''}`} key={entry.path}>
                <Tooltip content={entry.path}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className="dir-browser-select"
                    disabled={disabled}
                    onClick={() => void handleSelect(entry)}
                  >
                    <Folder size={14} aria-hidden="true" />
                    <span className="dir-browser-name">{entry.name}</span>
                    {entry.gitBranch ? (
                      <span className="dir-meta-tag">
                        <GitBranch size={11} aria-hidden="true" />
                        <span>{entry.gitBranch}</span>
                      </span>
                    ) : null}
                    {entry.dirtyCount && entry.dirtyCount > 0 ? (
                      <span className="dir-meta-tag is-dirty">
                        {entry.dirtyCount} 改动
                      </span>
                    ) : null}
                    {entry.hasAgentsMd ? (
                      <span className="dir-meta-tag">AGENTS</span>
                    ) : null}
                    {isBusy ? <span className="dir-meta-tag">探测中…</span> : null}
                  </button>
                </Tooltip>
                <Button
                  variant="quiet"
                  size="sm"
                  className="icon-button dir-browser-enter"
                  disabled={disabled}
                  aria-label={`进入目录 ${entry.name}`}
                  title={`进入 ${entry.name}`}
                  onClick={() => setBrowseCwd(entry.path)}
                >
                  <ChevronRight size={14} />
                </Button>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="dir-browser-status">当前目录下没有子文件夹，可直接使用当前路径或在下方手动输入。</p>
      )}
    </div>
  )
}

export function ProjectView(props: ProjectViewProps) {
  return (
    <EnsureToastProvider>
      <ProjectViewInner {...props} />
    </EnsureToastProvider>
  )
}

function ProjectViewInner({
  project,
  timerApi,
  detail,
  detailLoading,
  detailError,
  machines,
  sessions,
  currentUserId,
  currentUser,
  origin,
  leadingAction,
  actions,
  showTitle = true,
  onRefresh,
  onStartChat,
  onOpenSession,
  onOpenHarnesses,
  onAddLocation,
  onRemoveLocation,
  onCreateInvitation,
  onRevokeInvitation,
  onUpdateMemberRole,
  onRemoveMember,
  onLeaveProject,
  onDeleteProject,
  onBindDevice,
  onRemoveBoundDevice,
  onProbeWorkspace,
  onUpdateProject,
  onInspectCatalog,
  availableMemoryLibraries,
  onCreateMemoryLibrary,
  onOpenMemoryScope,
  credentials,
  devices,
  accountPools,
  onSyncLocation,
  onInspectLocationDiff,
  projectScripts = [],
  projectScriptsLoading = false,
  onRunProjectScript,
  onOpenScriptLogs,
  onOpenProjectScripts,
  residentAgents = [],
  onOpenResidentAgent,
  onCreateResidentAgent,
  onEditResidentAgent,
  onRolloverResidentAgent,
  onToggleResidentAgentEnabled,
  onDeleteResidentAgent,
  onBootstrapResidentTeam,
  caseBoard,
}: ProjectViewProps) {
  const toast = useToast()
  const effectiveProject: Project = detail?.project ? { ...detail.project, ...project } : project
  const isOwner = project.myRole === 'owner'
  const canManage = canManageProject(project.myRole)
  const canCreateSession = canCreateProjectSession(project.myRole)

  const ownedMachines = useMemo(
    () => (currentUserId ? machines.filter((machine) => !machine.ownerId || machine.ownerId === currentUserId) : machines),
    [machines, currentUserId],
  )
  const onlineOwnedMachines = useMemo(
    () => ownedMachines.filter((machine) => machine.online && !machine.revoked),
    [ownedMachines],
  )

  const [repoModalOpen, setRepoModalOpen] = useState(false)
  const [repoPrimaryUrl, setRepoPrimaryUrl] = useState('')
  const [repoPrimaryBranch, setRepoPrimaryBranch] = useState('')
  const [repoSubrepos, setRepoSubrepos] = useState<Array<{ relPath: string; remoteUrl: string; defaultBranch: string }>>([])
  const [repoCredId, setRepoCredId] = useState('')
  const [repoHostCreds, setRepoHostCreds] = useState<Array<{ host: string; credentialId: string }>>([])
  const [repoBusy, setRepoBusy] = useState(false)
  const [repoError, setRepoError] = useState<string | null>(null)
  const [runningScriptId, setRunningScriptId] = useState<string | null>(null)

  const [locationModalOpen, setLocationModalOpen] = useState(false)
  const [locMode, setLocMode] = useState<'attached' | 'managed'>('attached')
  const [locMachineId, setLocMachineId] = useState('')
  const [locCwd, setLocCwd] = useState('')
  const [locName, setLocName] = useState('')
  const [locFingerprint, setLocFingerprint] = useState('')
  const [locRemoteUrl, setLocRemoteUrl] = useState('')
  const [locRemoteBranch, setLocRemoteBranch] = useState('')
  const [locBusy, setLocBusy] = useState(false)
  const [locError, setLocError] = useState<string | null>(null)
  const [syncingLocations, setSyncingLocations] = useState<Record<string, boolean>>({})
  const [diffLocationId, setDiffLocationId] = useState<string | null>(null)

  const [deviceModalOpen, setDeviceModalOpen] = useState(false)
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [selectedDeviceMode, setSelectedDeviceMode] = useState<ProjectBoundDeviceMode>('ask')
  const [deviceModalBusy, setDeviceModalBusy] = useState(false)
  const [deviceModalError, setDeviceModalError] = useState<string | null>(null)
  const [updatingDeviceId, setUpdatingDeviceId] = useState<string | null>(null)

  const [inviteModalOpen, setInviteModalOpen] = useState(false)
  const [inviteRole, setInviteRole] = useState<InvitationRole>('editor')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteExpiry, setInviteExpiry] = useState('604800')
  const [inviteUsesMode, setInviteUsesMode] = useState('1')
  const [inviteCustomUses, setInviteCustomUses] = useState('20')
  const [inviteBusy, setInviteBusy] = useState(false)
  const [inviteError, setInviteError] = useState<string | null>(null)
  const [createdInvite, setCreatedInvite] = useState<CreatedInvitation | null>(null)
  const [copiedInvite, setCopiedInvite] = useState(false)
  const [updatingMemberId, setUpdatingMemberId] = useState<string | null>(null)

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [deleteConfirmName, setDeleteConfirmName] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const [locationProbes, setLocationProbes] = useState<Record<string, { detail?: WorkspaceProbeDetail; loading: boolean; notInitialized?: boolean }>>({})

  const [memoryModalOpen, setMemoryModalOpen] = useState(false)
  const [memoryModalMode, setMemoryModalMode] = useState<'existing' | 'create'>('existing')
  const [selectedLibraryId, setSelectedLibraryId] = useState('')
  const [newLibName, setNewLibName] = useState('')
  const [newLibDesc, setNewLibDesc] = useState('')
  const [memoryModalBusy, setMemoryModalBusy] = useState(false)
  const [memoryModalError, setMemoryModalError] = useState<string | null>(null)
  const [changingLibraryId, setChangingLibraryId] = useState<string | null>(null)
  const [bindWritable, setBindWritable] = useState(false)

  const [defaultMachineId, setDefaultMachineId] = useState(effectiveProject.defaultMachineId ?? '')
  const [defaultHarnessId, setDefaultHarnessId] = useState(effectiveProject.defaultHarnessId ?? '')
  const [defaultModelId, setDefaultModelId] = useState(effectiveProject.defaultModelId ?? '')
  const [defaultAutoApprove, setDefaultAutoApprove] = useState(Boolean(effectiveProject.defaultAutoApprove))
  const [defaultWorktree, setDefaultWorktree] = useState(Boolean(effectiveProject.defaultWorktree))
  const [superAgentSessionId, setSuperAgentSessionId] = useState(effectiveProject.superAgentSessionId ?? '')
  const [gitCredentialId, setGitCredentialId] = useState(effectiveProject.gitCredentialId ?? '')
  const [gitCredentialIds, setGitCredentialIds] = useState<Record<string, string>>(
    () => ({ ...(effectiveProject.gitCredentialIds ?? {}) }),
  )
  const [customGitHostInput, setCustomGitHostInput] = useState('')
  const [extraGitHosts, setExtraGitHosts] = useState<string[]>([])
  const [projectAccountPoolIds, setProjectAccountPoolIds] = useState<Record<string, string>>(
    () => ({ ...(effectiveProject.accountPoolIds ?? {}) }),
  )
  const [catalogModels, setCatalogModels] = useState<Model[]>([])
  const [savingManifestLocId, setSavingManifestLocId] = useState<string | null>(null)
  const [defaultsBusy, setDefaultsBusy] = useState(false)
  const [defaultsError, setDefaultsError] = useState<string | null>(null)
  const [bootstrappingTeam, setBootstrappingTeam] = useState(false)
  const [bootstrapTeamError, setBootstrapTeamError] = useState<string | null>(null)
  const flatResidentNodes = useMemo(
    () => flattenResidentAgentTree(buildResidentAgentTree(residentAgents)),
    [residentAgents],
  )
  const hasResidentAgents = residentAgents.length > 0
  const primaryRootResidentAgent = useMemo(
    () => flatResidentNodes.find(({ agent }) => !agent.parentAgentId && agent.roleKind === 'router')?.agent,
    [flatResidentNodes],
  )

  const [selectedTab, setActiveTab] = useState<ProjectTabId>('overview')
  const tabId = useId()
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const canUseTimers = timerApi && canCreateSession
  const tabs = canUseTimers ? PROJECT_TABS : PROJECT_TABS.filter(tab => tab.id !== 'timers')
  const activeTab = selectedTab === 'timers' && !canUseTimers ? 'overview' : selectedTab

  const locCwdId = useId()
  const locNameId = useId()
  const locRemoteUrlId = useId()
  const locRemoteBranchId = useId()
  const repoPrimaryUrlId = useId()
  const repoPrimaryBranchId = useId()
  const newLibNameId = useId()
  const newLibDescId = useId()
  const defaultModelInputId = useId()
  const defaultAutoApproveHintId = useId()
  const inviteEmailId = useId()
  const inviteCustomUsesId = useId()
  const inviteOutputId = useId()

  const activeProjectIdRef = useRef(project.id)
  activeProjectIdRef.current = project.id
  const probeRequestedRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    setActiveTab('overview')
    setRepoModalOpen(false)
    setRepoBusy(false)
    setRepoError(null)
    setLocationModalOpen(false)
    setLocMode('attached')
    setLocMachineId('')
    setLocCwd('')
    setLocName('')
    setLocFingerprint('')
    setLocRemoteUrl('')
    setLocRemoteBranch('')
    setLocBusy(false)
    setLocError(null)
    setSyncingLocations({})
    setDiffLocationId(null)
    setDeviceModalOpen(false)
    setSelectedDeviceId('')
    setSelectedDeviceMode('ask')
    setDeviceModalBusy(false)
    setDeviceModalError(null)
    setUpdatingDeviceId(null)
    setMemoryModalOpen(false)
    setMemoryModalMode('existing')
    setSelectedLibraryId('')
    setNewLibName('')
    setNewLibDesc('')
    setMemoryModalBusy(false)
    setMemoryModalError(null)
    setChangingLibraryId(null)
    setInviteModalOpen(false)
    setInviteRole('editor')
    setInviteEmail('')
    setInviteExpiry('604800')
    setInviteUsesMode('1')
    setInviteCustomUses('20')
    setInviteBusy(false)
    setInviteError(null)
    setCreatedInvite(null)
    setCopiedInvite(false)
    setUpdatingMemberId(null)
    setPendingConfirm(null)
    setConfirmBusy(false)
    setConfirmError(null)
    setDeleteModalOpen(false)
    setDeleteConfirmName('')
    setDeleteBusy(false)
    setDeleteError(null)
    setLocationProbes({})
    setCatalogModels([])
    setSavingManifestLocId(null)
    setDefaultsBusy(false)
    setDefaultsError(null)
    probeRequestedRef.current.clear()
  }, [project.id])

  const effectiveAccountPoolIdsKey = JSON.stringify(
    Object.entries(effectiveProject.accountPoolIds ?? {})
      .filter(([, poolId]) => Boolean(poolId))
      .sort(([a], [b]) => a.localeCompare(b)),
  )
  const effectiveGitCredentialIdsKey = JSON.stringify(
    Object.entries(effectiveProject.gitCredentialIds ?? {})
      .filter(([host, credId]) => Boolean(host.trim() && credId.trim()))
      .sort(([a], [b]) => a.localeCompare(b)),
  )

  useEffect(() => {
    setDefaultMachineId(effectiveProject.defaultMachineId ?? '')
    setDefaultHarnessId(effectiveProject.defaultHarnessId ?? '')
    setDefaultModelId(effectiveProject.defaultModelId ?? '')
    setDefaultAutoApprove(Boolean(effectiveProject.defaultAutoApprove))
    setDefaultWorktree(Boolean(effectiveProject.defaultWorktree))
    setSuperAgentSessionId(effectiveProject.superAgentSessionId ?? '')
    setGitCredentialId(effectiveProject.gitCredentialId ?? '')
    setGitCredentialIds({ ...(effectiveProject.gitCredentialIds ?? {}) })
    setExtraGitHosts([])
    setCustomGitHostInput('')
    setProjectAccountPoolIds({ ...(effectiveProject.accountPoolIds ?? {}) })
    setDefaultsError(null)
  }, [effectiveProject.id, effectiveProject.defaultMachineId, effectiveProject.defaultHarnessId, effectiveProject.defaultModelId, effectiveProject.defaultAutoApprove, effectiveProject.defaultWorktree, effectiveProject.superAgentSessionId, effectiveProject.gitCredentialId, effectiveGitCredentialIdsKey, effectiveAccountPoolIdsKey])

  const effectiveLocMachineId = useMemo(() => {
    if (locMachineId && ownedMachines.some((m) => m.id === locMachineId)) return locMachineId
    return onlineOwnedMachines[0]?.id ?? ''
  }, [locMachineId, ownedMachines, onlineOwnedMachines])

  const selectedLocMachine = ownedMachines.find((m) => m.id === effectiveLocMachineId)
  const selectedLocOnline = Boolean(selectedLocMachine?.online && !selectedLocMachine.revoked)

  const locations = useMemo(() => detail?.locations ?? [], [detail?.locations])
  const boundDevices = useMemo(() => detail?.boundDevices ?? [], [detail?.boundDevices])
  const members = detail?.members ?? []
  const invitations = detail?.invitations ?? []
  const projectSessions = useMemo(() => sessions.filter((item) => item.projectId === project.id), [sessions, project.id])

  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const detailLoadingRef = useRef(detailLoading)
  detailLoadingRef.current = detailLoading
  const hasSyncingLocation = useMemo(
    () => locations.some((loc) => loc.syncStatus === 'syncing'),
    [locations],
  )

  useEffect(() => {
    if (!hasSyncingLocation) return
    const timer = window.setInterval(() => {
      if (!detailLoadingRef.current) onRefreshRef.current()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [hasSyncingLocation, project.id])

  const deviceMap = useMemo(() => new Map((devices ?? []).map((item) => [item.id, item])), [devices])
  const unboundDevices = useMemo(() => {
    const boundIds = new Set(boundDevices.map((item) => item.deviceId))
    return (devices ?? []).filter((item) => !boundIds.has(item.id))
  }, [devices, boundDevices])
  const effectiveSelectedDeviceId = useMemo(() => {
    if (selectedDeviceId && unboundDevices.some((item) => item.id === selectedDeviceId)) return selectedDeviceId
    return unboundDevices[0]?.id ?? ''
  }, [selectedDeviceId, unboundDevices])
  const devicePickerOptions: ChoiceOption<string>[] = useMemo(
    () => unboundDevices.map((dev) => ({
      value: dev.id,
      label: dev.name,
      description: `${deviceTypeLabels[dev.type]} · ${dev.endpoint}`,
      icon: <DeviceIcon type={dev.type} size={14} />,
    })),
    [unboundDevices],
  )

  const activeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const session of sessions) {
      if (isCapacityBlockingSession(session)) {
        counts.set(session.machineId, (counts.get(session.machineId) ?? 0) + 1)
      }
    }
    return counts
  }, [sessions])

  const boundMachines = useMemo(() => {
    const ids = new Set(locations.map((loc) => loc.machineId))
    if (canCreateSession) {
      for (const m of ownedMachines) ids.add(m.id)
    }
    return machines.filter((machine) => ids.has(machine.id))
  }, [locations, machines, canCreateSession, ownedMachines])

  const firstOnlineLocation = useMemo(
    () =>
      locations.find((loc) => {
        const machine = machines.find((item) => item.id === loc.machineId)
        return Boolean(machine?.online && !machine.revoked)
      }),
    [locations, machines],
  )

  const preferredStartTarget = useMemo((): { machineId: string; cwd: string } | undefined => {
    const selection = selectCapableMachine({
      machines: boundMachines,
      activeCounts,
      preferredMachineId: effectiveProject.defaultMachineId || undefined,
      harnessId: effectiveProject.defaultHarnessId || undefined,
    })
    const fallbackCapable = selection.machine
      ? selection
      : effectiveProject.defaultHarnessId
        ? selectCapableMachine({
            machines: boundMachines,
            activeCounts,
            preferredMachineId: effectiveProject.defaultMachineId || undefined,
          })
        : selection
    const chosenMachine = fallbackCapable.machine ?? onlineOwnedMachines[0]
    if (chosenMachine) {
      const matched = locations.find((loc) => loc.machineId === chosenMachine.id)
      if (matched) return { machineId: matched.machineId, cwd: matched.cwd }
      const isOwned = !currentUserId || !chosenMachine.ownerId || chosenMachine.ownerId === currentUserId
      if (isOwned && chosenMachine.roots.length > 0) {
        const sep = chosenMachine.os.toLowerCase() === 'windows' || /^[a-zA-Z]:/.test(chosenMachine.roots[0]) ? '\\' : '/'
        const cleanRoot = chosenMachine.roots[0].trim().replace(/[\\/]+$/, '')
        return { machineId: chosenMachine.id, cwd: `${cleanRoot}${sep}.aib-workspaces${sep}projects${sep}${project.id}` }
      }
    }
    if (firstOnlineLocation) return { machineId: firstOnlineLocation.machineId, cwd: firstOnlineLocation.cwd }
    return undefined
  }, [boundMachines, activeCounts, effectiveProject.defaultMachineId, effectiveProject.defaultHarnessId, onlineOwnedMachines, locations, currentUserId, project.id, firstOnlineLocation])

  const preferredHarnessLocation = preferredStartTarget ?? firstOnlineLocation ?? locations[0]

  const onProbeWorkspaceRef = useRef(onProbeWorkspace)
  onProbeWorkspaceRef.current = onProbeWorkspace
  const hasProbeWorkspace = Boolean(onProbeWorkspace)

  const defaultMemoryLibrary = useMemo(
    () => detail?.memoryLibraries?.find((item) => item.scope === 'project'),
    [detail?.memoryLibraries],
  )
  const boundMemoryLibraryIds = useMemo(() => {
    const rawIds = detail?.memoryLibraries !== undefined
      ? detail.memoryLibraries
          .filter((entry): entry is MemoryScopeInfo & { libraryId: string } => entry.scope === 'library' && Boolean(entry.libraryId))
          .map((entry) => entry.libraryId)
      : (effectiveProject.memoryLibraryIds ?? [])
    const ids: string[] = []
    const seen = new Set<string>()
    for (const id of rawIds) {
      if (id && !seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
    return ids
  }, [detail?.memoryLibraries, effectiveProject.memoryLibraryIds])

  const memoryLibraryScopeMap = useMemo(() => {
    const map = new Map<string, MemoryScopeInfo>()
    for (const entry of availableMemoryLibraries ?? []) {
      if (entry.scope === 'library' && entry.libraryId) map.set(entry.libraryId, entry)
    }
    for (const entry of detail?.memoryLibraries ?? []) {
      if (entry.scope === 'library' && entry.libraryId) map.set(entry.libraryId, entry)
    }
    return map
  }, [availableMemoryLibraries, detail?.memoryLibraries])

  const unboundMemoryLibraries = useMemo(() => {
    const boundSet = new Set(boundMemoryLibraryIds)
    return (availableMemoryLibraries ?? []).filter(
      (entry): entry is MemoryScopeInfo & { libraryId: string } =>
        entry.scope === 'library' && entry.role === 'owner' && Boolean(entry.libraryId) && !boundSet.has(entry.libraryId!),
    )
  }, [availableMemoryLibraries, boundMemoryLibraryIds])

  const effectiveSelectedLibraryId = useMemo(() => {
    if (selectedLibraryId && unboundMemoryLibraries.some((item) => item.libraryId === selectedLibraryId)) {
      return selectedLibraryId
    }
    return unboundMemoryLibraries[0]?.libraryId ?? ''
  }, [selectedLibraryId, unboundMemoryLibraries])

  const unboundLibraryOptions: ChoiceOption<string>[] = useMemo(
    () =>
      unboundMemoryLibraries.map((item) => ({
        value: item.libraryId,
        label: item.name,
        description: item.description ? `${item.activeCount} 条 · ${item.description}` : `${item.activeCount} 条记忆`,
        icon: <BookOpen size={13} />,
      })),
    [unboundMemoryLibraries],
  )

  function openMemoryModal() {
    const hasUnbound = unboundMemoryLibraries.length > 0
    setBindWritable(false)
    setMemoryModalMode(hasUnbound ? 'existing' : 'create')
    setSelectedLibraryId(unboundMemoryLibraries[0]?.libraryId ?? '')
    setNewLibName('')
    setNewLibDesc('')
    setMemoryModalError(null)
    setMemoryModalOpen(true)
  }

  async function submitBindMemoryLibrary(event: FormEvent) {
    event.preventDefault()
    if (!canManage || !onUpdateProject || memoryModalBusy) return
    const targetProjectId = project.id
    setMemoryModalBusy(true)
    setMemoryModalError(null)
    try {
      let targetLibraryId = ''
      if (memoryModalMode === 'existing') {
        if (!effectiveSelectedLibraryId) return
        targetLibraryId = effectiveSelectedLibraryId
      } else {
        if (!onCreateMemoryLibrary) {
          throw new Error('当前暂不支持新建独立记忆库。')
        }
        const trimmedName = newLibName.trim()
        if (!trimmedName) {
          setMemoryModalError('请输入记忆库名称。')
          return
        }
        const trimmedDesc = newLibDesc.trim()
        const created = await onCreateMemoryLibrary({
          name: trimmedName,
          ...(trimmedDesc ? { description: trimmedDesc } : {}),
        })
        if (activeProjectIdRef.current !== targetProjectId) return
        targetLibraryId = created.id
      }
      const nextIds = boundMemoryLibraryIds.includes(targetLibraryId)
        ? boundMemoryLibraryIds
        : [...boundMemoryLibraryIds, targetLibraryId]
      await onUpdateProject(targetProjectId, {
        memoryLibraryIds: nextIds,
        ...(bindWritable ? { memoryLibraryWriteIds: [...(effectiveProject.memoryLibraryWriteIds ?? []), targetLibraryId] } : {}),
      })
      if (activeProjectIdRef.current !== targetProjectId) return
      setMemoryModalOpen(false)
      setSelectedLibraryId('')
      setNewLibName('')
      setNewLibDesc('')
      toast.success(memoryModalMode === 'create' ? '已新建并绑定记忆库' : '已绑定记忆库')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setMemoryModalError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setMemoryModalBusy(false)
      }
    }
  }

  async function changeMemoryLibrary(libraryId: string, mode: 'read' | 'write' | 'unbind') {
    if (!canManage || !onUpdateProject || changingLibraryId) return
    const targetProjectId = project.id
    setChangingLibraryId(libraryId)
    try {
      const writeIds = (effectiveProject.memoryLibraryWriteIds ?? []).filter((id) => id !== libraryId)
      if (mode === 'write') writeIds.push(libraryId)
      await onUpdateProject(targetProjectId, {
        ...(mode === 'unbind' ? { memoryLibraryIds: boundMemoryLibraryIds.filter((id) => id !== libraryId) } : {}),
        memoryLibraryWriteIds: writeIds,
      })
      if (activeProjectIdRef.current === targetProjectId) {
        toast.success(mode === 'unbind' ? '已解绑记忆库' : mode === 'write' ? '已允许项目写入记忆库' : '已将项目访问改为只读')
      }
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setChangingLibraryId((current) => (current === libraryId ? null : current))
      }
    }
  }

  const locationProbeTargets = useMemo(() => {
    if (!hasProbeWorkspace) return []
    return locations.flatMap((loc) => {
      if (!loc.cwd) return []
      const machine = machines.find((item) => item.id === loc.machineId)
      if (!machine?.online || machine.revoked) return []
      return [{ locId: loc.id, machineId: loc.machineId, cwd: loc.cwd, key: `${project.id}:${loc.id}:${machine.instanceId}:${loc.cwd}` }]
    })
  }, [hasProbeWorkspace, locations, machines, project.id])
  const locationProbeSignature = locationProbeTargets.map((item) => item.key).join('\n')
  const locationProbeTargetsRef = useRef(locationProbeTargets)
  locationProbeTargetsRef.current = locationProbeTargets

  useEffect(() => {
    const targets = locationProbeTargetsRef.current
    if (!onProbeWorkspaceRef.current || !targets.length) return
    const pending = targets.filter((target) => !probeRequestedRef.current.has(target.key))
    if (!pending.length) return
    const controller = new AbortController()
    for (const target of pending) {
      probeRequestedRef.current.add(target.key)
      setLocationProbes((current) => ({ ...current, [target.locId]: { ...current[target.locId], loading: true } }))
      void onProbeWorkspaceRef.current(target.machineId, { cwd: target.cwd, projectId: project.id }, controller.signal)
        .then((result) => {
          if (controller.signal.aborted || activeProjectIdRef.current !== project.id) {
            probeRequestedRef.current.delete(target.key)
            return
          }
          setLocationProbes((current) => ({ ...current, [target.locId]: { detail: result.workspace, loading: false, notInitialized: false } }))
        })
        .catch((caught) => {
          if (controller.signal.aborted || activeProjectIdRef.current !== project.id) {
            probeRequestedRef.current.delete(target.key)
            return
          }
          setLocationProbes((current) => ({
            ...current,
            [target.locId]: {
              ...current[target.locId],
              loading: false,
              notInitialized: isWorkspaceProbeNotFound(caught) ? true : current[target.locId]?.notInitialized,
            },
          }))
        })
    }
    return () => {
      controller.abort()
      for (const target of pending) {
        probeRequestedRef.current.delete(target.key)
      }
    }
  }, [locationProbeSignature, project.id])

  const machineOptions: ChoiceOption<string>[] = useMemo(
    () =>
      ownedMachines.map((machine) => {
        const isOnline = machine.online && !machine.revoked
        const statusLabel = machine.revoked ? '已撤销' : isOnline ? '在线' : '离线'
        return {
          value: machine.id,
          label: machine.name,
          description: isOnline ? undefined : statusLabel,
          disabled: !isOnline,
          icon: (
            <span className="composer-machine-icon">
              <MachineIcon os={machine.os} kind={machine.kind} size={13} />
              <PresenceDot online={isOnline} error={machine.revoked} label={statusLabel} />
            </span>
          ),
        }
      }),
    [ownedMachines],
  )

  const onInspectCatalogRef = useRef(onInspectCatalog)
  onInspectCatalogRef.current = onInspectCatalog
  const hasInspectCatalog = Boolean(onInspectCatalog)
  let catalogMachineId = ''
  let catalogHarnessId = ''
  let catalogCwd = ''
  if (hasInspectCatalog && defaultHarnessId) {
    const candidateLocs = defaultMachineId
      ? locations.filter((loc) => loc.machineId === defaultMachineId)
      : locations
    for (const loc of candidateLocs) {
      if (!loc.cwd) continue
      const machine = machines.find((item) => item.id === loc.machineId)
      if (!machine?.online || machine.revoked) continue
      const harness = machine.harnesses.find((item) => item.id === defaultHarnessId && item.available && item.capabilities.inspect)
      if (harness) {
        catalogMachineId = machine.id
        catalogHarnessId = defaultHarnessId
        catalogCwd = loc.cwd
        break
      }
    }
  }

  useEffect(() => {
    const inspectFn = onInspectCatalogRef.current
    if (!hasInspectCatalog || !inspectFn || !catalogMachineId || !catalogHarnessId || !catalogCwd) {
      setCatalogModels([])
      return
    }
    const controller = new AbortController()
    void inspectFn(catalogMachineId, catalogHarnessId, catalogCwd, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setCatalogModels((res.models ?? []).filter((m) => !m.hidden))
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogModels([])
      })
    return () => controller.abort()
  }, [hasInspectCatalog, catalogMachineId, catalogHarnessId, catalogCwd])

  const defaultMachineOptions: ChoiceOption<string>[] = useMemo(() => [
    { value: AUTO_OPTION, label: '自动选择（按在线与能力）' },
    ...boundMachines.map((machine) => {
      const isOnline = machine.online && !machine.revoked
      const statusLabel = machine.revoked ? '已撤销' : isOnline ? '在线' : '离线'
      return {
        value: machine.id,
        label: machine.name,
        description: isOnline ? undefined : statusLabel,
        icon: (
          <span className="composer-machine-icon">
            <MachineIcon os={machine.os} kind={machine.kind} size={13} />
            <PresenceDot online={isOnline} error={machine.revoked} label={statusLabel} />
          </span>
        ),
      }
    }),
  ], [boundMachines])

  const defaultHarnessOptions: ChoiceOption<string>[] = useMemo(() => {
    const sourceMachines = defaultMachineId
      ? boundMachines.filter((machine) => machine.id === defaultMachineId)
      : boundMachines
    const seen = new Map<string, ChoiceOption<string>>()
    for (const machine of sourceMachines) {
      for (const harness of machine.harnesses) {
        if (!harness.available || seen.has(harness.id)) continue
        seen.set(harness.id, {
          value: harness.id,
          label: harnessLabel(harness, machine.harnesses),
          icon: <HarnessIcon harness={harness} size={14} />,
        })
      }
    }
    if (defaultHarnessId && !seen.has(defaultHarnessId)) {
      seen.set(defaultHarnessId, {
        value: defaultHarnessId,
        label: defaultHarnessId,
        icon: <HarnessIcon harness={{ id: defaultHarnessId }} size={14} />,
      })
    }
    return [{ value: AUTO_OPTION, label: '自动选择' }, ...seen.values()]
  }, [boundMachines, defaultMachineId, defaultHarnessId])

  const defaultModelOptions: ChoiceOption<string>[] = useMemo(() => {
    const list: ChoiceOption<string>[] = [
      { value: AUTO_OPTION, label: '使用 Harness 默认模型', icon: <Cpu size={13} /> },
      ...catalogModels.map((model) => ({
        value: model.id,
        label: model.name || model.id,
        description: model.description || (model.name && model.name !== model.id ? model.id : undefined),
        icon: <Cpu size={13} />,
      })),
    ]
    if (defaultModelId && !catalogModels.some((m) => m.id === defaultModelId)) {
      list.push({ value: defaultModelId, label: defaultModelId, icon: <Cpu size={13} /> })
    }
    return list
  }, [catalogModels, defaultModelId])

  const superAgentOptions: ChoiceOption<string>[] = useMemo(() => {
    const activeProjectSessions = projectSessions.filter((s) => !s.archivedAt)
    const list: ChoiceOption<string>[] = [
      { value: NONE_OPTION, label: ON_DEMAND_COORDINATOR },
      ...activeProjectSessions.map((s) => ({
        value: s.id,
        label: s.title,
        description: `${s.harnessId} · ${s.cwd}`,
        icon: <HarnessIcon harness={{ id: s.harnessId }} size={14} />,
      })),
    ]
    if (superAgentSessionId && !activeProjectSessions.some((s) => s.id === superAgentSessionId)) {
      const archivedMatch = projectSessions.find((s) => s.id === superAgentSessionId)
      list.push({
        value: superAgentSessionId,
        label: archivedMatch?.title ?? superAgentSessionId,
        description: archivedMatch ? '已归档会话' : '已绑定会话',
        icon: <HarnessIcon harness={{ id: archivedMatch?.harnessId ?? 'codex' }} size={14} />,
      })
    }
    return list
  }, [projectSessions, superAgentSessionId])

  const gitCredentialOptions: ChoiceOption<string>[] = useMemo(() => {
    const eligible = (credentials ?? []).filter((cred) => ['ssh_key', 'password', 'api_key'].includes(cred.type))
    const list: ChoiceOption<string>[] = [
      { value: NONE_OPTION, label: '不使用凭据（公开仓库）' },
      ...eligible.map((cred) => ({
        value: cred.id,
        label: cred.name,
        description: credentialTypeLabels[cred.type],
        icon: <KeyRound size={13} />,
      })),
    ]
    const referencedIds = new Set<string>()
    if (gitCredentialId) referencedIds.add(gitCredentialId)
    for (const id of Object.values(gitCredentialIds)) if (id) referencedIds.add(id)
    for (const row of repoHostCreds) if (row.credentialId) referencedIds.add(row.credentialId)
    for (const id of referencedIds) {
      if (!eligible.some((cred) => cred.id === id)) {
        list.push({
          value: id,
          label: id,
          description: '已绑定凭据',
          icon: <KeyRound size={13} />,
        })
      }
    }
    return list
  }, [credentials, gitCredentialId, gitCredentialIds, repoHostCreds])

  const hostGitCredentialOptions: ChoiceOption<string>[] = useMemo(
    () => [
      { value: NONE_OPTION, label: '跟随默认 Git 凭据' },
      ...gitCredentialOptions.slice(1),
    ],
    [gitCredentialOptions],
  )

  const hasBoundGitCredentials = Boolean(
    effectiveProject.gitCredentialId ||
    Object.values(effectiveProject.gitCredentialIds ?? {}).some((id) => Boolean(id)),
  )

  const showGitCredentialField = isOwner && Boolean((credentials && credentials.length > 0) || hasBoundGitCredentials || locations.some((loc) => loc.mode === 'managed'))

  const settingsGitHosts = useMemo(
    () =>
      collectManifestGitHosts(
        effectiveProject.repoManifest?.primaryRemoteUrl,
        effectiveProject.repoManifest?.subrepos,
        gitCredentialIds,
        extraGitHosts,
      ),
    [effectiveProject.repoManifest, gitCredentialIds, extraGitHosts],
  )

  const normalizedDraftGitCredentialIds = useMemo(
    () => normalizeGitCredentialMap(gitCredentialIds),
    [gitCredentialIds],
  )
  const normalizedDraftGitCredentialIdsKey = JSON.stringify(
    Object.entries(normalizedDraftGitCredentialIds).sort(([a], [b]) => a.localeCompare(b)),
  )
  const gitCredentialIdsDirty = isOwner && normalizedDraftGitCredentialIdsKey !== effectiveGitCredentialIdsKey

  const accountPoolProvidersList = useMemo(() => {
    const map = new Map<string, AccountPool[]>()
    for (const pool of accountPools ?? []) {
      const list = map.get(pool.provider) ?? []
      list.push(pool)
      map.set(pool.provider, list)
    }
    for (const [provider, poolId] of Object.entries(effectiveProject.accountPoolIds ?? {})) {
      if (poolId && !map.has(provider)) map.set(provider, [])
    }
    return [...map.entries()].map(([provider, list]) => ({
      provider,
      label: subscriptionProviderLabels[provider as SubscriptionProvider] ?? provider,
      pools: list,
    }))
  }, [accountPools, effectiveProject.accountPoolIds])

  const normalizedDraftAccountPoolIds = useMemo(() => {
    const cleaned: Record<string, string> = {}
    for (const [provider, poolId] of Object.entries(projectAccountPoolIds)) {
      const trimmed = poolId.trim()
      if (trimmed) cleaned[provider] = trimmed
    }
    return cleaned
  }, [projectAccountPoolIds])

  const normalizedEffectiveAccountPoolIdsKey = effectiveAccountPoolIdsKey
  const normalizedDraftAccountPoolIdsKey = JSON.stringify(
    Object.entries(normalizedDraftAccountPoolIds).sort(([a], [b]) => a.localeCompare(b)),
  )
  const accountPoolIdsDirty = isOwner && normalizedDraftAccountPoolIdsKey !== normalizedEffectiveAccountPoolIdsKey
  const showProjectAccountPools = isOwner && accountPoolProvidersList.length > 0

  const defaultsDirty =
    defaultMachineId !== (effectiveProject.defaultMachineId ?? '') ||
    defaultHarnessId !== (effectiveProject.defaultHarnessId ?? '') ||
    defaultModelId.trim() !== (effectiveProject.defaultModelId ?? '') ||
    defaultAutoApprove !== Boolean(effectiveProject.defaultAutoApprove) ||
    defaultWorktree !== Boolean(effectiveProject.defaultWorktree) ||
    (!primaryRootResidentAgent && superAgentSessionId !== (effectiveProject.superAgentSessionId ?? '')) ||
    (isOwner && gitCredentialId !== (effectiveProject.gitCredentialId ?? '')) ||
    gitCredentialIdsDirty ||
    accountPoolIdsDirty

  async function saveProjectDefaults(event: FormEvent) {
    event.preventDefault()
    if (!onUpdateProject || !canManage || !defaultsDirty || defaultsBusy) return
    const targetProjectId = project.id
    setDefaultsBusy(true)
    setDefaultsError(null)
    try {
      const patch: UpdateProjectInput = {
        defaultMachineId,
        defaultHarnessId,
        defaultModelId: defaultModelId.trim(),
        ...(defaultAutoApprove !== Boolean(effectiveProject.defaultAutoApprove) ? { defaultAutoApprove } : {}),
        ...(defaultWorktree !== Boolean(effectiveProject.defaultWorktree) ? { defaultWorktree } : {}),
        ...(!primaryRootResidentAgent && superAgentSessionId !== (effectiveProject.superAgentSessionId ?? '') ? { superAgentSessionId } : {}),
        ...(isOwner && gitCredentialId !== (effectiveProject.gitCredentialId ?? '') ? { gitCredentialId } : {}),
        ...(gitCredentialIdsDirty ? { gitCredentialIds: normalizedDraftGitCredentialIds } : {}),
        ...(accountPoolIdsDirty ? { accountPoolIds: normalizedDraftAccountPoolIds } : {}),
      }
      await onUpdateProject(targetProjectId, patch)
      if (activeProjectIdRef.current !== targetProjectId) return
      toast.success('已保存项目执行设置')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setDefaultsError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setDefaultsBusy(false)
      }
    }
  }

  async function handleSaveRepoManifestFromProbe(locId: string, manifest: RepoManifest) {
    if (!onUpdateProject || !canManage || savingManifestLocId) return
    const targetProjectId = project.id
    setSavingManifestLocId(locId)
    try {
      await onUpdateProject(targetProjectId, { repoManifest: manifest })
      if (activeProjectIdRef.current === targetProjectId) {
        toast.success('已从目录同步项目仓库清单')
      }
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setSavingManifestLocId((cur) => (cur === locId ? null : cur))
      }
    }
  }

  const rootOptions: ChoiceOption<string>[] = useMemo(
    () =>
      (selectedLocMachine?.roots ?? []).map((root) => ({
        value: root,
        label: summarizeDirectoryLabel(root),
        description: root,
        icon: <Folder size={13} />,
      })),
    [selectedLocMachine],
  )

  const hasProjectRepoManifest = Boolean(
    effectiveProject.repoManifest?.primaryRemoteUrl?.trim() ||
    effectiveProject.repoManifest?.subrepos?.length,
  )
  const repoManifestLockedByCredential = Boolean(hasBoundGitCredentials && !isOwner)

  const probedManifestCandidate = useMemo(() => {
    for (const loc of locations) {
      const detailData = locationProbes[loc.id]?.detail
      if (!detailData) continue
      const candidate = buildRepoManifestFromProbe(detailData)
      if (candidate && (candidate.primaryRemoteUrl || candidate.subrepos?.length)) {
        return { loc, manifest: candidate }
      }
    }
    return null
  }, [locations, locationProbes])

  function openRepoModal(prefill?: RepoManifest) {
    const source = prefill ?? effectiveProject.repoManifest
    setRepoPrimaryUrl(source?.primaryRemoteUrl ?? '')
    setRepoPrimaryBranch(source?.defaultBranch ?? '')
    setRepoSubrepos(
      (source?.subrepos ?? []).map((sr) => ({
        relPath: sr.relPath,
        remoteUrl: sr.remoteUrl ?? '',
        defaultBranch: sr.defaultBranch ?? '',
      })),
    )
    setRepoCredId(effectiveProject.gitCredentialId ?? '')
    const existingHostMap = effectiveProject.gitCredentialIds ?? {}
    const detectedHosts = collectManifestGitHosts(source?.primaryRemoteUrl, source?.subrepos, existingHostMap)
    setRepoHostCreds(
      detectedHosts.map((host) => ({
        host,
        credentialId: existingHostMap[host] ?? '',
      })),
    )
    setRepoError(null)
    setRepoModalOpen(true)
  }

  async function submitRepoModal(event: FormEvent) {
    event.preventDefault()
    if (!onUpdateProject || !canManage || repoBusy || repoManifestLockedByCredential) return
    const cleanedSubrepos = repoSubrepos
      .map((sr) => ({
        relPath: sr.relPath.trim().replace(/^[/\\]+|[/\\]+$/g, '').replace(/\\/g, '/'),
        remoteUrl: sr.remoteUrl.trim(),
        ...(sr.defaultBranch.trim() ? { defaultBranch: sr.defaultBranch.trim() } : {}),
      }))
      .filter((sr) => sr.relPath || sr.remoteUrl)
    for (const sr of cleanedSubrepos) {
      if (!sr.relPath || !sr.remoteUrl) {
        setRepoError('子仓库需同时填写子目录相对路径与 Git 仓库地址。')
        return
      }
    }
    const nextHostCreds: Record<string, string> = {}
    for (const row of repoHostCreds) {
      const host = row.host.trim().toLowerCase()
      const credId = row.credentialId.trim()
      if (!host && !credId) continue
      if (!host && credId) {
        setRepoError('按域名匹配 Git 凭据时需填写域名（如 github.com 或 git.example.com:20443）。')
        return
      }
      if (host && credId) {
        if (nextHostCreds[host]) {
          setRepoError(`存在重复的 Git 域名规则：${host}`)
          return
        }
        nextHostCreds[host] = credId
      }
    }
    const nextHostCredsKey = JSON.stringify(
      Object.entries(nextHostCreds).sort(([a], [b]) => a.localeCompare(b)),
    )
    const primaryUrl = repoPrimaryUrl.trim()
    const primaryBranch = repoPrimaryBranch.trim()
    const nextManifest: RepoManifest = {
      ...(primaryUrl ? { primaryRemoteUrl: primaryUrl } : {}),
      ...(primaryBranch ? { defaultBranch: primaryBranch } : {}),
      ...(cleanedSubrepos.length > 0 ? { subrepos: cleanedSubrepos } : {}),
    }
    const targetProjectId = project.id
    setRepoBusy(true)
    setRepoError(null)
    try {
      await onUpdateProject(targetProjectId, {
        repoManifest: nextManifest,
        ...(isOwner && repoCredId !== (effectiveProject.gitCredentialId ?? '') ? { gitCredentialId: repoCredId } : {}),
        ...(isOwner && nextHostCredsKey !== effectiveGitCredentialIdsKey ? { gitCredentialIds: nextHostCreds } : {}),
      })
      if (activeProjectIdRef.current !== targetProjectId) return
      setRepoModalOpen(false)
      setGitCredentialId(repoCredId)
      setGitCredentialIds(nextHostCreds)
      toast.success('已保存项目代码仓库配置')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setRepoError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setRepoBusy(false)
      }
    }
  }

  function openDeviceModal() {
    setSelectedDeviceId(unboundDevices[0]?.id ?? '')
    setSelectedDeviceMode('ask')
    setDeviceModalError(null)
    setDeviceModalOpen(true)
  }

  async function submitBindDevice(event: FormEvent) {
    event.preventDefault()
    if (!canManage || (!onBindDevice && !onUpdateProject) || !effectiveSelectedDeviceId || deviceModalBusy) return
    const targetProjectId = project.id
    setDeviceModalBusy(true)
    setDeviceModalError(null)
    try {
      if (onBindDevice) {
        await onBindDevice(targetProjectId, { deviceId: effectiveSelectedDeviceId, mode: selectedDeviceMode })
      } else if (onUpdateProject) {
        const nextBoundDevices: ProjectBoundDevice[] = [
          ...boundDevices.map((item) => ({ deviceId: item.deviceId, mode: item.mode })),
          { deviceId: effectiveSelectedDeviceId, mode: selectedDeviceMode },
        ]
        await onUpdateProject(targetProjectId, { boundDevices: nextBoundDevices })
      }
      if (activeProjectIdRef.current !== targetProjectId) return
      setDeviceModalOpen(false)
      setSelectedDeviceId('')
      setSelectedDeviceMode('ask')
      toast.success('已绑定远程设备')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setDeviceModalError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setDeviceModalBusy(false)
      }
    }
  }

  async function updateBoundDeviceMode(deviceId: string, nextMode: ProjectBoundDeviceMode) {
    if (!canManage || (!onBindDevice && !onUpdateProject) || updatingDeviceId) return
    const existing = boundDevices.find((item) => item.deviceId === deviceId)
    if (!existing || existing.mode === nextMode) return
    const targetProjectId = project.id
    setUpdatingDeviceId(deviceId)
    try {
      if (onBindDevice) {
        await onBindDevice(targetProjectId, { deviceId, mode: nextMode })
      } else if (onUpdateProject) {
        const nextBoundDevices: ProjectBoundDevice[] = boundDevices.map((item) => ({
          deviceId: item.deviceId,
          mode: item.deviceId === deviceId ? nextMode : item.mode,
        }))
        await onUpdateProject(targetProjectId, { boundDevices: nextBoundDevices })
      }
      if (activeProjectIdRef.current === targetProjectId) {
        toast.success('已更新设备权限档位')
      }
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setUpdatingDeviceId((current) => (current === deviceId ? null : current))
      }
    }
  }

  async function handleUpdateMemberRole(userId: string, nextRole: InvitationRole) {
    if (!canManage || !onUpdateMemberRole || updatingMemberId) return
    const targetProjectId = project.id
    setUpdatingMemberId(userId)
    try {
      await onUpdateMemberRole(targetProjectId, userId, nextRole)
      if (activeProjectIdRef.current === targetProjectId) {
        toast.success(`已调整成员权限为「${roleLabels[nextRole]}」`)
      }
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setUpdatingMemberId((current) => (current === userId ? null : current))
      }
    }
  }

  function openLocationModal() {
    const initialMachine = onlineOwnedMachines[0]
    setLocMode('attached')
    setLocMachineId(initialMachine?.id ?? '')
    setLocCwd(initialMachine?.roots[0] ?? '')
    setLocName('')
    setLocFingerprint('')
    setLocRemoteUrl(effectiveProject.repoManifest?.primaryRemoteUrl ?? '')
    setLocRemoteBranch(effectiveProject.repoManifest?.defaultBranch ?? '')
    setLocError(null)
    setLocationModalOpen(true)
  }

  function openInviteModal() {
    setInviteRole('editor')
    setInviteEmail('')
    setInviteExpiry('604800')
    setInviteUsesMode('1')
    setInviteCustomUses('20')
    setInviteError(null)
    setCreatedInvite(null)
    setCopiedInvite(false)
    setInviteModalOpen(true)
  }

  function closeInviteModal() {
    if (inviteBusy) return
    setInviteModalOpen(false)
    setInviteError(null)
    setCreatedInvite(null)
    setCopiedInvite(false)
  }

  async function submitLocation(event: FormEvent) {
    event.preventDefault()
    if (!effectiveLocMachineId || !selectedLocOnline) return
    if (locMode === 'attached' && !locCwd.trim()) return
    if (locMode === 'managed' && !hasProjectRepoManifest && (repoManifestLockedByCredential || !locRemoteUrl.trim())) return
    const targetProjectId = project.id
    setLocBusy(true)
    setLocError(null)
    try {
      if (locMode === 'managed') {
        if (!hasProjectRepoManifest && locRemoteUrl.trim()) {
          if (!onUpdateProject) {
            throw new Error('当前无法保存仓库清单，请先在项目设置中配置 Git 仓库地址。')
          }
          await onUpdateProject(targetProjectId, {
            repoManifest: {
              ...(effectiveProject.repoManifest ?? {}),
              primaryRemoteUrl: locRemoteUrl.trim(),
              ...(locRemoteBranch.trim() ? { defaultBranch: locRemoteBranch.trim() } : {}),
            },
          })
        }
        await onAddLocation(targetProjectId, {
          machineId: effectiveLocMachineId,
          mode: 'managed',
          ...(locName.trim() ? { name: locName.trim() } : {}),
        })
      } else {
        await onAddLocation(targetProjectId, {
          machineId: effectiveLocMachineId,
          cwd: locCwd.trim(),
          ...(locName.trim() ? { name: locName.trim() } : {}),
          ...(locFingerprint ? { gitRemoteFingerprint: locFingerprint } : {}),
        })
      }
      if (activeProjectIdRef.current !== targetProjectId) return
      setLocationModalOpen(false)
      setLocName('')
      setLocCwd('')
      setLocFingerprint('')
      setLocRemoteUrl('')
      setLocRemoteBranch('')
      toast.success(locMode === 'managed' ? '已绑定节点托管仓库' : '已绑定执行目录')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setLocError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setLocBusy(false)
      }
    }
  }

  async function handleSyncLocation(locationId: string) {
    if (!onSyncLocation || syncingLocations[locationId]) return
    const targetProjectId = project.id
    setSyncingLocations((current) => ({ ...current, [locationId]: true }))
    try {
      await onSyncLocation(targetProjectId, locationId)
      if (activeProjectIdRef.current === targetProjectId) {
        toast.success('已触发仓库同步')
      }
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setSyncingLocations((current) => ({ ...current, [locationId]: false }))
      }
    }
  }

  async function submitInvite(event: FormEvent) {
    event.preventDefault()
    const targetProjectId = project.id
    const isPermanent = inviteExpiry === 'permanent'
    const isUnlimitedUses = inviteUsesMode === 'unlimited'
    let parsedMaxUses: number | undefined
    if (!isUnlimitedUses) {
      const rawUses = inviteUsesMode === 'custom' ? inviteCustomUses : inviteUsesMode
      const n = Number(rawUses)
      if (!Number.isInteger(n) || n < 1 || n > 100000) {
        setInviteError('使用次数须为 1 至 100000 的整数。')
        return
      }
      parsedMaxUses = n
    }
    setInviteBusy(true)
    setInviteError(null)
    setCopiedInvite(false)
    try {
      const payload: InvitationInput = {
        role: inviteRole,
        ...(inviteEmail.trim() ? { email: inviteEmail.trim() } : {}),
        ...(isPermanent ? { permanent: true } : { expiresInSeconds: Number(inviteExpiry) }),
        ...(isUnlimitedUses ? { unlimitedUses: true } : { maxUses: parsedMaxUses }),
      }
      const result = await onCreateInvitation(targetProjectId, payload)
      if (activeProjectIdRef.current !== targetProjectId) return
      setCreatedInvite(result)
      setInviteEmail('')
      toast.success('已生成邀请链接')
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setInviteError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setInviteBusy(false)
      }
    }
  }

  async function copyInviteUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedInvite(true)
      toast.success('已复制邀请链接')
    } catch {
      toast.error('剪贴板不可用，请手动复制邀请链接')
    }
  }

  async function executeConfirm() {
    if (!pendingConfirm) return
    const targetProjectId = project.id
    const action = pendingConfirm
    setConfirmBusy(true)
    setConfirmError(null)
    try {
      if (action.kind === 'location') {
        await onRemoveLocation(targetProjectId, action.id)
      } else if (action.kind === 'device') {
        if (onRemoveBoundDevice) {
          await onRemoveBoundDevice(targetProjectId, action.id)
        } else if (onUpdateProject) {
          const nextBoundDevices: ProjectBoundDevice[] = boundDevices
            .filter((item) => item.deviceId !== action.id)
            .map((item) => ({ deviceId: item.deviceId, mode: item.mode }))
          await onUpdateProject(targetProjectId, { boundDevices: nextBoundDevices })
        } else {
          return
        }
      } else if (action.kind === 'member') {
        await onRemoveMember(targetProjectId, action.id)
      } else if (action.kind === 'leave') {
        if (onLeaveProject) {
          await onLeaveProject(targetProjectId)
        } else if (currentUserId) {
          await onRemoveMember(targetProjectId, currentUserId)
        } else {
          return
        }
      } else {
        await onRevokeInvitation(targetProjectId, action.id)
      }
      if (activeProjectIdRef.current !== targetProjectId) return
      setPendingConfirm(null)
      toast.success(
        action.kind === 'location'
          ? '已移除执行目录'
          : action.kind === 'device'
            ? '已解绑远程设备'
            : action.kind === 'member'
              ? '已移出项目成员'
              : action.kind === 'leave'
                ? '已退出项目'
                : '已撤销邀请链接',
      )
    } catch (caught) {
      if (activeProjectIdRef.current === targetProjectId) {
        setConfirmError(errorMessage(caught))
      }
    } finally {
      if (activeProjectIdRef.current === targetProjectId) {
        setConfirmBusy(false)
      }
    }
  }

  const createdInviteUrl = createdInvite ? buildInviteUrl(origin, createdInvite.inviteToken) : ''
  const detailPending = detailLoading && !detail

  const hasPaneHeader = Boolean(actions || leadingAction)

  const canManageDevices = canManage && Boolean(onBindDevice || onUpdateProject)

  function renderLocationRow(loc: (typeof locations)[number], variant: 'overview' | 'settings' = 'overview') {
    const machine = machines.find((item) => item.id === loc.machineId)
    const isOnline = Boolean(machine?.online && !machine.revoked)
    const isManaged = loc.mode === 'managed'
    const machineLabel = loc.machineName?.trim() || machine?.name || loc.machineId
    const primaryLabel = loc.name?.trim() || (isManaged ? '默认工作目录' : summarizeDirectoryLabel(loc.cwd)) || machineLabel
    const statusLabel = machine?.revoked ? '机器已撤销' : isOnline ? '机器在线' : '机器离线'
    const activeOnLocation = projectSessions.some(
      (session) => !terminalStatuses.has(session.status) && session.machineId === loc.machineId && (session.cwd === loc.cwd || (isManaged && session.cwd.startsWith(loc.cwd))),
    )
    const canRemoveLocation = canManage || (Boolean(currentUserId) && (loc.machineOwnerId === currentUserId || machine?.ownerId === currentUserId))
    const probeState = locationProbes[loc.id]
    const workspace = probeState?.detail
    const instructionFiles = workspace?.localFiles?.instructionFiles ?? []
    const localSkills = workspace?.localFiles?.skills ?? []
    const subrepos = workspace?.subrepos ?? []
    const worktrees = workspace?.worktrees ?? []
    const subreposDirty = subrepos.reduce((sum, sr) => sum + (sr.dirtyCount ?? 0), 0)
    const totalDirtyCount = (workspace?.dirtyCount ?? 0) > 0 ? (workspace?.dirtyCount ?? 0) : subreposDirty
    const effectiveSyncStatus: ProjectLocationSyncStatus = syncingLocations[loc.id] ? 'syncing' : (loc.syncStatus ?? 'idle')
    const isSyncing = effectiveSyncStatus === 'syncing'
    const hasWorkspaceMeta = Boolean(
      isManaged ||
      probeState?.notInitialized ||
      (workspace && (
        workspace.gitBranch ||
        totalDirtyCount > 0 ||
        subrepos.length > 0 ||
        worktrees.length > 0 ||
        instructionFiles.length > 0 ||
        localSkills.length > 0
      )),
    )
    const titleText = variant === 'settings' ? machineLabel : primaryLabel
    const secondaryTag = variant === 'settings'
      ? (primaryLabel !== machineLabel ? primaryLabel : undefined)
      : (primaryLabel !== machineLabel ? machineLabel : undefined)
    return (
      <div className="flat-row" key={loc.id}>
        <div className="flat-row-main">
          <div className="flat-row-title">
            <PresenceDot online={isOnline} error={Boolean(machine?.revoked)} label={statusLabel} />
            <strong>{titleText}</strong>
            {secondaryTag ? <span className="muted-tag">{secondaryTag}</span> : null}
            <span className="muted-tag">{isManaged ? '托管仓库' : '绑定目录'}</span>
            {loc.machineOwnerName ? (
              <span className="muted-tag">由 {loc.machineOwnerName} 关联</span>
            ) : null}
          </div>
          {loc.cwd ? <span className="mono flat-row-sub">{loc.cwd}</span> : null}
          {isManaged && effectiveSyncStatus === 'failed' && loc.syncError ? (
            <Tooltip content={loc.syncError}>
              <span className="flat-row-sub sync-error-hint">{loc.syncError}</span>
            </Tooltip>
          ) : null}
          {hasWorkspaceMeta ? (
            <div className="project-location-meta">
              {isManaged ? (
                <Tooltip content="默认签出到该节点主工作目录（保留构建缓存），新建对话时可按需开启独立 Worktree">
                  <span className="dir-meta-tag is-managed">
                    <Cloud size={11} aria-hidden="true" />
                    <span>托管主目录</span>
                  </span>
                </Tooltip>
              ) : null}
              {isManaged ? (
                <Tooltip
                  content={
                    effectiveSyncStatus === 'failed' && loc.syncError
                      ? `同步失败：${loc.syncError}`
                      : loc.lastSyncedAt
                        ? `最近同步：${time(loc.lastSyncedAt)}`
                        : syncStatusLabels[effectiveSyncStatus]
                  }
                >
                  <span className={`dir-meta-tag is-sync-${effectiveSyncStatus}`}>
                    {isSyncing ? <RefreshCw size={10} className="is-spinning" aria-hidden="true" /> : null}
                    <span>{syncStatusLabels[effectiveSyncStatus]}</span>
                  </span>
                </Tooltip>
              ) : null}
              {probeState?.notInitialized && !workspace ? (
                <span className="dir-meta-tag">尚未初始化工作区</span>
              ) : null}
              {workspace?.gitBranch ? (
                <Tooltip content={workspace.gitRemoteUrl || `Git 分支：${workspace.gitBranch}`}>
                  <span className="dir-meta-tag">
                    <GitBranch size={11} aria-hidden="true" />
                    <span>{workspace.gitBranch}</span>
                  </span>
                </Tooltip>
              ) : null}
              {totalDirtyCount > 0 ? (
                <Tooltip content={`工作区共 ${totalDirtyCount} 项未提交变更`}>
                  <span className="dir-meta-tag is-dirty">
                    {totalDirtyCount} 项未提交
                  </span>
                </Tooltip>
              ) : null}
              {subrepos.length > 0 ? (
                <Tooltip
                  content={subrepos.map((sr) => `${sr.relPath}${sr.gitBranch ? ` (${sr.gitBranch})` : ''}${sr.dirtyCount ? ` · ${sr.dirtyCount} 改动` : ''}`).join('；')}
                >
                  <span className="dir-meta-tag">
                    <Layers size={11} aria-hidden="true" />
                    <span>{subrepos.length} 个子仓</span>
                  </span>
                </Tooltip>
              ) : null}
              {worktrees.length > 0 ? (
                <Tooltip content={worktrees.map((wt) => `${wt.path}${wt.branch ? ` (${wt.branch})` : ''}`).join('；')}>
                  <span className="dir-meta-tag">
                    {worktrees.length} 个 Worktree
                  </span>
                </Tooltip>
              ) : null}
              {instructionFiles.map((file) => (
                <Tooltip key={`instr-${file}`} content={`本地规则文件：${file}`}>
                  <span className="dir-meta-tag">
                    <FileText size={11} aria-hidden="true" />
                    <span>{file}</span>
                  </span>
                </Tooltip>
              ))}
              {localSkills.slice(0, 3).map((skill) => (
                <Tooltip key={`skill-${skill.path}`} content={`本地技能：${skill.path}`}>
                  <span className="dir-meta-tag">
                    <Sparkles size={11} aria-hidden="true" />
                    <span>{skill.name}</span>
                  </span>
                </Tooltip>
              ))}
              {localSkills.length > 3 ? (
                <Tooltip content={localSkills.slice(3).map((skill) => skill.name).join('、')}>
                  <span className="dir-meta-tag">
                    +{localSkills.length - 3} 技能
                  </span>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="flat-row-actions">
          {isManaged && onSyncLocation && canCreateSession ? (
            <Button
              variant="quiet"
              size="sm"
              disabled={!isOnline || isSyncing}
              title={isOnline ? '同步托管仓库最新提交' : '机器离线，无法同步'}
              onClick={() => void handleSyncLocation(loc.id)}
            >
              <RefreshCw size={13} className={isSyncing ? 'is-spinning' : undefined} />
              <span>{isSyncing ? '同步中…' : '同步仓库'}</span>
            </Button>
          ) : null}
          {onInspectLocationDiff ? (
            <Button
              variant="quiet"
              size="sm"
              disabled={!isOnline}
              title={isOnline ? '查看目录代码变更' : '机器离线，无法查看变更'}
              onClick={() => setDiffLocationId(loc.id)}
            >
              <FileDiff size={13} />
              <span>查看变更</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={!canCreateSession || !isOnline}
            onClick={() => onStartChat({
              projectId: project.id,
              machineId: loc.machineId,
              cwd: loc.cwd,
              ...(effectiveProject.defaultHarnessId ? { harnessId: effectiveProject.defaultHarnessId } : {}),
              ...(effectiveProject.defaultModelId ? { modelId: effectiveProject.defaultModelId } : {}),
            })}
          >
            新建对话
          </Button>
          {canRemoveLocation ? (
            <Button
              variant="quiet"
              size="sm"
              disabled={activeOnLocation}
              title={activeOnLocation ? '当前仍有进行中的会话使用此目录，无法移除' : '移除目录绑定'}
              aria-label={`移除目录 ${loc.cwd || primaryLabel}`}
              onClick={() => {
                setConfirmError(null)
                setPendingConfirm({ kind: 'location', id: loc.id, cwd: loc.cwd || primaryLabel })
              }}
            >
              <Trash2 size={14} />
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className={hasPaneHeader ? 'new-chat-shell project-view-shell' : 'machine-page project-view-shell'}>
      {hasPaneHeader ? (
        <header className="remote-pane-header">
          <div className="remote-pane-title">
            {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
            <FolderKanban size={16} aria-hidden="true" />
            <h2 className={showTitle ? undefined : 'sr-only'}>{project.name}</h2>
            <span className="role-pill">{roleLabels[project.myRole]}</span>
          </div>
          <div className="remote-pane-actions">
            <Button
              variant="quiet"
              size="sm"
              onClick={() =>
                onOpenHarnesses({
                  projectId: project.id,
                  machineId: preferredHarnessLocation?.machineId,
                  cwd: preferredHarnessLocation?.cwd,
                })
              }
            >
              原生记录
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canCreateSession || !preferredStartTarget}
              onClick={() =>
                preferredStartTarget &&
                onStartChat({
                  projectId: project.id,
                  machineId: preferredStartTarget.machineId,
                  cwd: preferredStartTarget.cwd,
                  ...(effectiveProject.defaultHarnessId ? { harnessId: effectiveProject.defaultHarnessId } : {}),
                  ...(effectiveProject.defaultModelId ? { modelId: effectiveProject.defaultModelId } : {}),
                })
              }
            >
              <Plus size={14} />新建项目对话
            </Button>
            {actions ? <div className="remote-inline-actions">{actions}</div> : null}
          </div>
        </header>
      ) : (
        <header className="management-header project-standalone-header">
          <div className="management-heading">
            <div className="project-title-row">
              <FolderKanban size={20} aria-hidden="true" />
              <h2 className={showTitle ? undefined : 'sr-only'}>{project.name}</h2>
              <span className="role-pill">{roleLabels[project.myRole]}</span>
            </div>
          </div>
          <div className="management-header-actions">
            <Button
              variant="default"
              size="sm"
              onClick={() =>
                onOpenHarnesses({
                  projectId: project.id,
                  machineId: preferredHarnessLocation?.machineId,
                  cwd: preferredHarnessLocation?.cwd,
                })
              }
            >
              原生记录
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!canCreateSession || !preferredStartTarget}
              onClick={() =>
                preferredStartTarget &&
                onStartChat({
                  projectId: project.id,
                  machineId: preferredStartTarget.machineId,
                  cwd: preferredStartTarget.cwd,
                  ...(effectiveProject.defaultHarnessId ? { harnessId: effectiveProject.defaultHarnessId } : {}),
                  ...(effectiveProject.defaultModelId ? { modelId: effectiveProject.defaultModelId } : {}),
                })
              }
            >
              <Plus size={14} />新建项目对话
            </Button>
          </div>
        </header>
      )}

      <div className="machine-view-tabs" role="tablist" aria-label="项目视图">
        {tabs.map((item, index) => (
          <button
            key={item.id}
            ref={(node) => { tabRefs.current[index] = node }}
            type="button"
            role="tab"
            id={`${tabId}-${item.id}`}
            aria-selected={activeTab === item.id}
            aria-controls={activeTab === item.id ? `${tabId}-panel` : undefined}
            tabIndex={activeTab === item.id ? 0 : -1}
            onClick={() => setActiveTab(item.id)}
            onKeyDown={(event) => {
              const next =
                event.key === 'ArrowRight'
                    ? (index + 1) % tabs.length
                  : event.key === 'ArrowLeft'
                      ? (index + tabs.length - 1) % tabs.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                          ? tabs.length - 1
                        : -1
              if (next < 0) return
              event.preventDefault()
              tabRefs.current[next]?.focus()
              setActiveTab(tabs[next].id)
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="project-view-scroll">
        <div
          className="project-view-inner"
          role="tabpanel"
          id={`${tabId}-panel`}
          aria-labelledby={`${tabId}-${activeTab}`}
          tabIndex={0}
        >
          {detailError ? (
            <Notice tone="error">
              {detailError}
              <button type="button" onClick={onRefresh}>重试</button>
            </Notice>
          ) : null}
          {detailPending ? <p className="muted-note" role="status">正在加载项目配置…</p> : null}

          {activeTab === 'overview' ? (
            <>
              {effectiveProject.description?.trim() ? (
                <p className="project-pane-subtitle">{effectiveProject.description.trim()}</p>
              ) : null}

              {caseBoard}

              <section className="management-section" aria-label="代码仓库">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>代码仓库</h3>
                  </div>
                  {canManage && onUpdateProject && !repoManifestLockedByCredential ? (
                    <Button size="sm" onClick={() => openRepoModal()}>
                      {hasProjectRepoManifest ? <GitBranch size={14} /> : <Plus size={14} />}
                      <span>{hasProjectRepoManifest ? '编辑仓库' : '配置代码仓库'}</span>
                    </Button>
                  ) : null}
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载仓库配置…</p>
                ) : hasProjectRepoManifest ? (
                  <div className="flat-list">
                    {effectiveProject.repoManifest?.primaryRemoteUrl?.trim() ? (
                      <div className="flat-row repo-manifest-row">
                        <div className="flat-row-main">
                          <div className="flat-row-title">
                            <GitBranch size={14} aria-hidden="true" />
                            <strong>主仓库</strong>
                            {effectiveProject.repoManifest.defaultBranch ? (
                              <span className="dir-meta-tag">
                                <GitBranch size={11} aria-hidden="true" />
                                <span>{effectiveProject.repoManifest.defaultBranch}</span>
                              </span>
                            ) : null}
                            {(() => {
                              const matchedId = resolveRepoGitCredentialId(
                                effectiveProject.repoManifest?.primaryRemoteUrl,
                                effectiveProject.gitCredentialId,
                                effectiveProject.gitCredentialIds,
                              )
                              if (!matchedId) return null
                              return (
                                <span className="muted-tag">
                                  <KeyRound size={11} aria-hidden="true" />
                                  <span>{(credentials ?? []).find((c) => c.id === matchedId)?.name ?? '已绑定凭据'}</span>
                                </span>
                              )
                            })()}
                          </div>
                          <Tooltip content={effectiveProject.repoManifest.primaryRemoteUrl}>
                            <span className="mono flat-row-sub repo-remote-url">
                              {effectiveProject.repoManifest.primaryRemoteUrl}
                            </span>
                          </Tooltip>
                        </div>
                      </div>
                    ) : null}
                    {(effectiveProject.repoManifest?.subrepos ?? []).map((sr) => {
                      const matchedCredId = resolveRepoGitCredentialId(
                        sr.remoteUrl,
                        effectiveProject.gitCredentialId,
                        effectiveProject.gitCredentialIds,
                      )
                      return (
                        <div className="flat-row repo-manifest-row" key={sr.relPath}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <Layers size={14} aria-hidden="true" />
                              <strong className="mono">{sr.relPath}</strong>
                              {sr.defaultBranch ? (
                                <span className="dir-meta-tag">
                                  <GitBranch size={11} aria-hidden="true" />
                                  <span>{sr.defaultBranch}</span>
                                </span>
                              ) : null}
                              {matchedCredId ? (
                                <span className="muted-tag">
                                  <KeyRound size={11} aria-hidden="true" />
                                  <span>{(credentials ?? []).find((c) => c.id === matchedCredId)?.name ?? '已绑定凭据'}</span>
                                </span>
                              ) : null}
                            </div>
                            <Tooltip content={sr.remoteUrl}>
                              <span className="mono flat-row-sub repo-remote-url">{sr.remoteUrl}</span>
                            </Tooltip>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : probedManifestCandidate && canManage && onUpdateProject && !repoManifestLockedByCredential ? (
                  <div className="flat-list">
                    <div className="flat-row">
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <GitBranch size={14} aria-hidden="true" />
                          <strong>已识别本地 Git 仓库</strong>
                          {probedManifestCandidate.manifest.subrepos?.length ? (
                            <span className="dir-meta-tag">
                              <Layers size={11} aria-hidden="true" />
                              <span>{probedManifestCandidate.manifest.subrepos.length} 个子仓</span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flat-row-actions">
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={Boolean(savingManifestLocId)}
                          onClick={() => void handleSaveRepoManifestFromProbe(probedManifestCandidate.loc.id, probedManifestCandidate.manifest)}
                        >
                          {savingManifestLocId === probedManifestCandidate.loc.id ? '正在导入…' : '一键导入为项目仓库'}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="project-empty-card">
                    <p className="muted-note">尚未配置代码仓库。</p>
                  </div>
                )}
              </section>

              <section className="management-section" aria-label="执行目录绑定">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>工作目录</h3>
                  </div>
                  {canManage && onlineOwnedMachines.length > 0 ? (
                    <Button size="sm" onClick={openLocationModal}>
                      <Plus size={14} />绑定执行目录
                    </Button>
                  ) : null}
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载执行目录…</p>
                ) : locations.length ? (
                  <div className="flat-list">
                    {locations.map((loc) => renderLocationRow(loc, 'overview'))}
                  </div>
                ) : (
                  <div className="project-empty-card">
                    <p className="muted-note">未单独绑定目录，对话将自动使用在线机器的默认工作目录。</p>
                  </div>
                )}
                {canCreateSession && !detailPending && onlineOwnedMachines.length === 0 && !firstOnlineLocation ? (
                  <Notice tone="info">当前没有在线的可用机器，请先接入机器或启动在线节点后再运行项目对话。</Notice>
                ) : null}
              </section>

              <section className="management-section" aria-label="关联记忆库">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>记忆库</h3>
                  </div>
                  {canManage && onUpdateProject ? (
                    <Button size="sm" disabled={Boolean(changingLibraryId)} onClick={openMemoryModal}>
                      <Plus size={14} />绑定记忆库
                    </Button>
                  ) : null}
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载记忆库配置…</p>
                ) : (
                  <div className="flat-list">
                    <button
                      type="button"
                      className="flat-row flat-row-clickable"
                      disabled={!onOpenMemoryScope}
                      onClick={() => onOpenMemoryScope?.({ scope: 'project', projectId: project.id })}
                    >
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <BookOpen size={14} aria-hidden="true" />
                          <strong>{defaultMemoryLibrary?.name || `${project.name} 默认记忆库`}</strong>
                          <span className="role-pill">默认</span>
                          {defaultMemoryLibrary ? (
                            <span className="muted-tag">{defaultMemoryLibrary.activeCount} 条</span>
                          ) : null}
                        </div>
                      </div>
                      <ArrowUpRight size={15} aria-hidden="true" />
                    </button>
                    {boundMemoryLibraryIds.map((libraryId) => {
                      const info = memoryLibraryScopeMap.get(libraryId)
                      const resolvedName = info?.name ?? libraryId
                      const writable = effectiveProject.memoryLibraryWriteIds?.includes(libraryId) ?? false
                      const canToggleWrite = canManage && onUpdateProject && info?.role === 'owner'
                      return (
                        <div className="flat-row memory-library-bound-row" key={libraryId}>
                          <button
                            type="button"
                            className="memory-library-row-trigger"
                            disabled={!onOpenMemoryScope}
                            onClick={() => onOpenMemoryScope?.({ scope: 'library', libraryId })}
                          >
                            <div className="flat-row-main">
                              <div className="flat-row-title">
                                <BookOpen size={14} aria-hidden="true" />
                                <strong>{resolvedName}</strong>
                                <span className="muted-tag">额外绑定</span>
                                {!canToggleWrite ? <span className="muted-tag">{writable ? '可写' : '只读'}</span> : null}
                                {info ? <span className="muted-tag">{info.activeCount} 条</span> : null}
                              </div>
                              {info?.description ? (
                                <span className="flat-row-sub">{info.description}</span>
                              ) : null}
                            </div>
                            <ArrowUpRight size={15} aria-hidden="true" />
                          </button>
                          {canManage && onUpdateProject ? (
                            <div className="flat-row-actions">
                              {canToggleWrite ? (
                                <SwitchControl
                                  aria-label={`允许项目写入 ${resolvedName}`}
                                  checked={writable}
                                  disabled={Boolean(changingLibraryId)}
                                  onChange={(event) => void changeMemoryLibrary(libraryId, event.target.checked ? 'write' : 'read')}
                                >
                                  {writable ? '可写' : '只读'}
                                </SwitchControl>
                              ) : null}
                              <Button
                                variant="quiet"
                                className="icon-button"
                                disabled={Boolean(changingLibraryId)}
                                aria-label={`解绑记忆库 ${resolvedName}`}
                                title="解绑记忆库"
                                onClick={() => void changeMemoryLibrary(libraryId, 'unbind')}
                              >
                                <Trash2 size={14} />
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {(projectScripts.length > 0 || projectScriptsLoading || onOpenProjectScripts) ? (
                <section className="management-section" aria-label="项目脚本">
                  <div className="management-section-head">
                    <div className="section-title-group">
                      <h3>项目脚本</h3>
                    </div>
                    {onOpenProjectScripts ? (
                      <Button variant="quiet" size="sm" onClick={() => onOpenProjectScripts(project.id)}>
                        <FileCode2 size={14} />管理脚本
                      </Button>
                    ) : null}
                  </div>
                  {projectScriptsLoading && projectScripts.length === 0 ? (
                    <p className="muted-note" role="status">正在加载项目脚本…</p>
                  ) : projectScripts.length > 0 ? (
                    <div className="flat-list">
                      {projectScripts.map((script) => {
                        const isRunning = runningScriptId === script.id
                        return (
                          <div className="flat-row" key={script.id}>
                            <div className="flat-row-main">
                              <div className="flat-row-title">
                                <Terminal size={14} aria-hidden="true" />
                                <strong>{script.name}</strong>
                                <span className="muted-tag">{scriptRuntimeLabels[script.runtime]}</span>
                                <span className="muted-tag">{script.executionMode === 'repo' ? 'CI/CD' : '沙箱'}</span>
                                {script.casePurpose ? (
                                  <span className="muted-tag">{scriptCasePurposeShortLabels[script.casePurpose]}</span>
                                ) : null}
                                {script.cronEnabled && script.cronExpr ? (
                                  <span className="muted-tag">
                                    <Clock size={11} aria-hidden="true" />
                                    {script.cronExpr}
                                  </span>
                                ) : null}
                                {script.lastRunStatus ? <ScriptStatusBadge status={script.lastRunStatus} /> : null}
                              </div>
                              {script.description ? <span className="flat-row-sub">{script.description}</span> : null}
                            </div>
                            <div className="flat-row-actions">
                              {onRunProjectScript && canCreateSession ? (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={isRunning}
                                  aria-label={`运行脚本 ${script.name}`}
                                  onClick={() => {
                                    setRunningScriptId(script.id)
                                    void onRunProjectScript(script)
                                      .catch((caught) => toast.error(errorMessage(caught)))
                                      .finally(() => setRunningScriptId((cur) => (cur === script.id ? null : cur)))
                                  }}
                                >
                                  <Play size={12} />{isRunning ? '启动中…' : '运行'}
                                </Button>
                              ) : null}
                              {onOpenScriptLogs ? (
                                <Button
                                  variant="quiet"
                                  size="sm"
                                  aria-label={`查看日志 ${script.name}`}
                                  onClick={() => onOpenScriptLogs(script)}
                                >
                                  <Terminal size={12} />查看日志
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="project-empty-card">
                      <p className="muted-note">当前项目尚未创建脚本。</p>
                    </div>
                  )}
                </section>
              ) : null}
            </>
          ) : null}

          {activeTab === 'settings' ? (
            <>
              <section className="management-section" aria-label="执行 Agent 的机器">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>执行 Agent 的机器</h3>
                    <span className="muted-tag">Node / K8s 集群</span>
                  </div>
                  {canManage && onlineOwnedMachines.length > 0 ? (
                    <Button size="sm" onClick={openLocationModal}>
                      <Plus size={14} />关联执行机器
                    </Button>
                  ) : null}
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载关联执行机器…</p>
                ) : locations.length > 0 ? (
                  <div className="flat-list">
                    {locations.map((loc) => renderLocationRow(loc, 'settings'))}
                  </div>
                ) : (
                  <div className="project-empty-card">
                    <p className="muted-note">尚未单独关联执行机器，创建会话时可使用在线自有机器的默认工作目录。</p>
                  </div>
                )}
              </section>

              <section className="management-section" aria-label="交给 Agent 使用的机器">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>交给 Agent 使用的机器</h3>
                    <span className="muted-tag">SSH / K8s / HTTP 目标设备</span>
                  </div>
                  {canManageDevices && unboundDevices.length > 0 ? (
                    <Button size="sm" onClick={openDeviceModal}>
                      <Plus size={14} />绑定设备
                    </Button>
                  ) : null}
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载关联设备…</p>
                ) : boundDevices.length > 0 ? (
                  <div className="flat-list">
                    {boundDevices.map((bound) => {
                      const profile = deviceMap.get(bound.deviceId)
                      const resolvedType: DeviceType = profile?.type ?? bound.type ?? 'other'
                      const resolvedName = profile?.name ?? bound.name ?? bound.deviceId
                      const resolvedEndpoint = profile?.endpoint ?? bound.endpoint ?? ''
                      const resolvedNamespace = profile?.namespace ?? bound.namespace ?? ''
                      const rowBusy = updatingDeviceId === bound.deviceId
                      const isOwnBoundDevice = !bound.ownerId
                        ? (isOwner || deviceMap.has(bound.deviceId))
                        : Boolean(currentUserId && bound.ownerId === currentUserId)
                      const canEditBoundMode = canManageDevices && isOwnBoundDevice
                      const canUnbindBoundDevice = Boolean(onRemoveBoundDevice || onUpdateProject) && (
                        canManage || Boolean(currentUserId && bound.ownerId === currentUserId)
                      )
                      return (
                        <div className="flat-row" key={bound.deviceId}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <DeviceIcon type={resolvedType} size={15} />
                              <strong>{resolvedName}</strong>
                              <span className="muted-tag">{deviceTypeLabels[resolvedType]}</span>
                              {bound.ownerName ? (
                                <span className="muted-tag">由 {bound.ownerName} 关联</span>
                              ) : null}
                              {!canEditBoundMode ? (
                                <span className={`dir-meta-tag is-device-mode-${bound.mode}`}>
                                  {boundDeviceModeLabels[bound.mode]}
                                </span>
                              ) : null}
                            </div>
                            {resolvedEndpoint || resolvedNamespace ? (
                              <span className="mono flat-row-sub">
                                {resolvedEndpoint}
                                {resolvedNamespace ? `${resolvedEndpoint ? ' · ' : ''}ns: ${resolvedNamespace}` : ''}
                              </span>
                            ) : null}
                          </div>
                          {canEditBoundMode || canUnbindBoundDevice ? (
                            <div className="flat-row-actions bound-device-actions">
                              {canEditBoundMode ? (
                                <div className="bound-device-mode-select">
                                  <SelectControl
                                    label={`设备 ${resolvedName} 权限档位`}
                                    value={bound.mode}
                                    options={boundDeviceModeOptions}
                                    disabled={Boolean(updatingDeviceId)}
                                    onChange={(nextMode) => void updateBoundDeviceMode(bound.deviceId, nextMode)}
                                  />
                                </div>
                              ) : null}
                              {canUnbindBoundDevice ? (
                                <Button
                                  variant="quiet"
                                  size="sm"
                                  disabled={rowBusy || Boolean(updatingDeviceId)}
                                  title="解绑远程设备"
                                  aria-label={`移除设备 ${resolvedName}`}
                                  onClick={() => {
                                    setConfirmError(null)
                                    setPendingConfirm({ kind: 'device', id: bound.deviceId, name: resolvedName })
                                  }}
                                >
                                  <Trash2 size={14} />
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="project-empty-card">
                    <p className="muted-note">尚未关联远程设备。</p>
                  </div>
                )}
              </section>

              {(residentAgents.length > 0 || (canManage && (onCreateResidentAgent || onBootstrapResidentTeam))) ? (
                <section className="management-section" aria-label="项目分身">
                  <div className="management-section-head">
                    <div className="section-title-group">
                      <h3>项目分身</h3>
                    </div>
                    {canManage ? (
                      <div className="row-actions">
                        {onBootstrapResidentTeam ? (
                          <Button
                            variant="default"
                            size="sm"
                            disabled={bootstrappingTeam}
                            onClick={async () => {
                              if (bootstrappingTeam) return
                              setBootstrappingTeam(true)
                              setBootstrapTeamError(null)
                              try {
                                await onBootstrapResidentTeam()
                              } catch (caught) {
                                setBootstrapTeamError(errorMessage(caught))
                              } finally {
                                setBootstrappingTeam(false)
                              }
                            }}
                          >
                            <Sparkles size={13} />
                            {bootstrappingTeam
                              ? '初始化中…'
                              : hasResidentAgents
                                ? '添加默认分身'
                                : '使用默认分身'}
                          </Button>
                        ) : null}
                        {onCreateResidentAgent ? (
                          <Button variant="default" size="sm" onClick={() => onCreateResidentAgent()}>
                            <Plus size={14} />创建分身
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {bootstrapTeamError ? <Notice tone="error">{bootstrapTeamError}</Notice> : null}
                  {flatResidentNodes.length > 0 ? (
                    <div className="project-resident-list" role="list" aria-label="项目分身列表">
                      {flatResidentNodes.map(({ agent, depth }) => (
                        <div
                          key={agent.id}
                          role="listitem"
                          className="project-resident-row"
                          style={depth > 1 ? { paddingLeft: 10 + (depth - 1) * 20 } : undefined}
                        >
                          <div className="project-resident-main">
                            <ResidentRoleIcon roleKind={agent.roleKind} size={14} />
                            <div className="project-resident-text">
                              <div className="project-resident-title">
                                <strong>{agent.name}</strong>
                                {agent.circuitBroken ? (
                                  <span className="resident-alert-tag is-broken">已熔断</span>
                                ) : null}
                                {!agent.enabled ? <span className="resident-paused-tag">已暂停</span> : null}
                              </div>
                              <span className="project-resident-sub">
                                {[
                                  agent.description || residentAgentRoleKindLabels[agent.roleKind],
                                  residentAgentRoleKindShortLabels[agent.roleKind],
                                  agent.epoch > 0 ? `第 ${agent.epoch} 段对话` : '尚未对话',
                                  agent.defaultWorktree ? '工作区隔离' : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </div>
                          </div>
                          <div className="project-resident-actions">
                            {onOpenResidentAgent ? (
                              <Button variant="quiet" size="sm" onClick={() => onOpenResidentAgent(agent)}>
                                对话
                              </Button>
                            ) : null}
                            {canManage && onEditResidentAgent ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`编辑 ${agent.name}`}
                                title="配置分身"
                                onClick={() => onEditResidentAgent(agent)}
                              >
                                <Pencil size={13} />
                              </Button>
                            ) : null}
                            {canManage && onRolloverResidentAgent ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`为 ${agent.name} 开启新对话`}
                                title="开启新对话"
                                onClick={() => onRolloverResidentAgent(agent)}
                              >
                                <RefreshCw size={13} />
                              </Button>
                            ) : null}
                            {canManage && onToggleResidentAgentEnabled ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={agent.enabled ? `暂停 ${agent.name}` : `恢复 ${agent.name}`}
                                title={agent.enabled ? '暂停自动唤醒' : '恢复自动唤醒'}
                                onClick={() => onToggleResidentAgentEnabled(agent, !agent.enabled)}
                              >
                                {agent.enabled ? <Pause size={13} /> : <Play size={13} />}
                              </Button>
                            ) : null}
                            {canManage && onDeleteResidentAgent ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`移除 ${agent.name}`}
                                title="移除分身"
                                onClick={() => onDeleteResidentAgent(agent)}
                              >
                                <Trash2 size={13} />
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="project-empty-card">
                      <p className="muted-note">还没有项目分身。可以使用默认配置，也可以自己设置分身职责。</p>
                    </div>
                  )}
                </section>
              ) : null}

              {canManage && onUpdateProject && !detailPending ? (
                <section className="management-section" aria-label="默认执行环境">
                  <div className="management-section-head">
                    <div className="section-title-group">
                      <h3>默认执行环境</h3>
                    </div>
                  </div>
                  <form className="project-defaults-form" onSubmit={(event) => void saveProjectDefaults(event)}>
                    <FormField className="field-block" label="默认机器">
                      <SelectControl
                        label="默认机器"
                        value={defaultMachineId || AUTO_OPTION}
                        options={defaultMachineOptions}
                        disabled={defaultsBusy}
                        onChange={(next) => {
                          setDefaultMachineId(next === AUTO_OPTION ? '' : next)
                          setDefaultsError(null)
                        }}
                      />
                    </FormField>
                    <FormField className="field-block" label="默认 Harness">
                      <SelectControl
                        label="默认 Harness"
                        value={defaultHarnessId || AUTO_OPTION}
                        options={defaultHarnessOptions}
                        disabled={defaultsBusy}
                        onChange={(next) => {
                          setDefaultHarnessId(next === AUTO_OPTION ? '' : next)
                          setDefaultsError(null)
                        }}
                      />
                    </FormField>
                    {defaultHarnessId && catalogModels.length > 0 ? (
                      <FormField className="field-block" label="默认模型">
                        <SelectControl
                          label="默认模型"
                          searchable
                          value={defaultModelId || AUTO_OPTION}
                          options={defaultModelOptions}
                          disabled={defaultsBusy}
                          onChange={(next) => {
                            setDefaultModelId(next === AUTO_OPTION ? '' : next)
                            setDefaultsError(null)
                          }}
                        />
                      </FormField>
                    ) : (
                      <FormField label="默认模型" htmlFor={defaultModelInputId}>
                        <input
                          id={defaultModelInputId}
                          value={defaultModelId}
                          disabled={defaultsBusy}
                          maxLength={160}
                          placeholder="留空则使用 Harness 默认模型"
                          onChange={(event) => {
                            setDefaultModelId(event.target.value)
                            setDefaultsError(null)
                          }}
                        />
                      </FormField>
                    )}
                    {primaryRootResidentAgent ? (
                      <FormField className="field-block" label="项目总控会话">
                        <p className="field-hint" role="status">{residentCoordinatorStatus(primaryRootResidentAgent)}</p>
                      </FormField>
                    ) : (
                      <FormField className="field-block" label="项目总控会话">
                        {superAgentOptions.length > 1 ? (
                          <SelectControl
                            label="项目总控会话"
                            value={superAgentSessionId || NONE_OPTION}
                            options={superAgentOptions}
                            disabled={defaultsBusy}
                            onChange={(next) => {
                              setSuperAgentSessionId(next === NONE_OPTION ? '' : next)
                              setDefaultsError(null)
                            }}
                          />
                        ) : (
                          <div className="msg-policy-readonly" role="status">{ON_DEMAND_COORDINATOR}</div>
                        )}
                        {!superAgentSessionId ? (
                          <p className="field-hint">
                            无需预建会话。项目所有者委托的业务问题由 Case 负责人先处理。只有负责人主动上报或无法接手时，系统才在所有者有权使用的执行环境中启动独立总控。总控上报或无法接手时转交本人。权限请求由本人审批。
                          </p>
                        ) : null}
                      </FormField>
                    )}
                    {showGitCredentialField ? (
                      <>
                        <FormField className="field-block" label="Git 凭据">
                          <SelectControl
                            label="Git 凭据"
                            value={gitCredentialId || NONE_OPTION}
                            options={gitCredentialOptions}
                            disabled={defaultsBusy}
                            onChange={(next) => {
                              setGitCredentialId(next === NONE_OPTION ? '' : next)
                              setDefaultsError(null)
                            }}
                          />
                        </FormField>
                        <div className="project-account-pools-block" aria-label="按域名匹配 Git 凭据（可选）">
                          <div className="project-account-pools-head">
                            <span className="project-account-pools-title">按域名匹配 Git 凭据（可选）</span>
                          </div>
                          {settingsGitHosts.length > 0 ? (
                            <div className="project-account-pools-grid">
                              {settingsGitHosts.map((host) => {
                                const currentVal = gitCredentialIds[host] ?? ''
                                return (
                                  <div className="project-account-pool-row" key={host}>
                                    <span className="project-account-pool-provider mono">{host}</span>
                                    <SelectControl
                                      label={`${host} Git 凭据`}
                                      value={currentVal || NONE_OPTION}
                                      options={hostGitCredentialOptions}
                                      disabled={defaultsBusy}
                                      onChange={(next) => {
                                        setGitCredentialIds((prev) => {
                                          const copy = { ...prev }
                                          if (next === NONE_OPTION) {
                                            delete copy[host]
                                          } else {
                                            copy[host] = next
                                          }
                                          return copy
                                        })
                                        setDefaultsError(null)
                                      }}
                                    />
                                  </div>
                                )
                              })}
                            </div>
                          ) : null}
                          <div className="project-git-host-add">
                            <input
                              type="text"
                              className="mono"
                              value={customGitHostInput}
                              disabled={defaultsBusy}
                              placeholder="添加域名，如 github.com 或 git.example.com:20443"
                              aria-label="新增 Git 凭据匹配域名"
                              onChange={(event) => setCustomGitHostInput(event.target.value)}
                            />
                            <Button
                              size="sm"
                              variant="default"
                              disabled={defaultsBusy || !customGitHostInput.trim()}
                              onClick={() => {
                                const clean = customGitHostInput.trim().toLowerCase()
                                if (!clean) return
                                setExtraGitHosts((prev) => (prev.includes(clean) ? prev : [...prev, clean]))
                                setCustomGitHostInput('')
                                setDefaultsError(null)
                              }}
                            >
                              <Plus size={13} />
                              <span>添加域名</span>
                            </Button>
                          </div>
                        </div>
                      </>
                    ) : null}
                    <FormField className="field-block" label="默认目录隔离">
                      <SwitchControl
                        aria-label="默认启用独立 Worktree"
                        checked={defaultWorktree}
                        disabled={defaultsBusy}
                        onChange={(event) => {
                          setDefaultWorktree(event.target.checked)
                          setDefaultsError(null)
                        }}
                      >
                        {defaultWorktree ? '默认独立 Worktree' : '默认主目录直改'}
                      </SwitchControl>
                    </FormField>
                    <FormField
                      className="field-block"
                      label="默认跳过审批"
                      hint={`开启后，平台会自动批准新会话及继承此设置的子会话发出的工具请求。${codexDesktopApprovalHint}`}
                      hintId={defaultAutoApproveHintId}
                    >
                      <SwitchControl
                        aria-label="默认跳过审批"
                        aria-describedby={defaultAutoApproveHintId}
                        checked={defaultAutoApprove}
                        disabled={defaultsBusy}
                        onChange={(event) => {
                          setDefaultAutoApprove(event.target.checked)
                          setDefaultsError(null)
                        }}
                      >
                        {defaultAutoApprove ? '已开启' : '未开启'}
                      </SwitchControl>
                    </FormField>
                    {showProjectAccountPools ? (
                      <div className="project-account-pools-block" aria-label="项目专属账号池（可选）">
                        <div className="project-account-pools-head">
                          <span className="project-account-pools-title">项目专属账号池（可选）</span>
                        </div>
                        <div className="project-account-pools-grid">
                          {accountPoolProvidersList.map(({ provider, label, pools: providerPools }) => {
                            const currentVal = projectAccountPoolIds[provider] ?? ''
                            const options: ChoiceOption<string>[] = [
                              { value: NONE_OPTION, label: '跟随设备默认绑定' },
                              ...providerPools.map((pool) => ({
                                value: pool.id,
                                label: pool.name,
                                description: `${accountPoolStrategyLabels[pool.strategy]} · ${pool.members.length} 个账号`,
                                icon: <HarnessIcon harness={{ id: pool.provider }} size={14} />,
                              })),
                            ]
                            if (currentVal && !providerPools.some((pool) => pool.id === currentVal)) {
                              options.push({
                                value: currentVal,
                                label: currentVal,
                                description: '已绑定账号池',
                                icon: <HarnessIcon harness={{ id: provider }} size={14} />,
                              })
                            }
                            return (
                              <FormField
                                key={provider}
                                className="field-block"
                                label={
                                  <span className="project-pool-provider-label">
                                    <HarnessIcon harness={{ id: provider }} size={14} />
                                    <span>{label}</span>
                                  </span>
                                }
                              >
                                <SelectControl
                                  label={`${label} 项目账号池`}
                                  value={currentVal || NONE_OPTION}
                                  options={options}
                                  disabled={defaultsBusy}
                                  onChange={(next) => {
                                    setProjectAccountPoolIds((prev) => {
                                      const updated = { ...prev }
                                      if (next === NONE_OPTION) delete updated[provider]
                                      else updated[provider] = next
                                      return updated
                                    })
                                    setDefaultsError(null)
                                  }}
                                />
                              </FormField>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}
                    <div className="project-defaults-actions">
                      <Button type="submit" size="sm" variant="primary" disabled={defaultsBusy || !defaultsDirty}>
                        {defaultsBusy ? '保存中…' : '保存默认设置'}
                      </Button>
                    </div>
                    {defaultsError ? <Notice tone="error">{defaultsError}</Notice> : null}
                  </form>
                </section>
              ) : null}

              {isOwner && onDeleteProject ? (
                <section className="management-section" aria-label="删除项目">
                  <div className="management-section-head">
                    <div className="section-title-group">
                      <h3>删除项目</h3>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => {
                        setDeleteConfirmName('')
                        setDeleteError(null)
                        setDeleteModalOpen(true)
                      }}
                    >
                      <Trash2 size={14} />删除项目
                    </Button>
                  </div>
                  <p className="muted-note">
                    永久移除项目配置、成员关系、项目专属知识库、数据表与历史会话记录；本机及远端机器上的真实代码目录不会被删除。
                  </p>
                </section>
              ) : null}
            </>
          ) : null}

          {activeTab === 'timers' && timerApi ? (
            <ProjectTimers key={`${currentUserId}:${project.id}`} api={timerApi} projectId={project.id} sessions={sessions} residentAgents={residentAgents} onOpenSession={onOpenSession} />
          ) : null}
          {activeTab === 'members' ? (
            <>
              <section className="management-section" aria-label="项目成员">
                <div className="management-section-head">
                  <div className="section-title-group">
                    <h3>成员</h3>
                  </div>
                </div>
                {detailPending ? (
                  <p className="muted-note" role="status">正在加载项目成员…</p>
                ) : (
                  <div className="flat-list">
                    {members.map((member) => {
                      const memberUser = currentUser && member.user.id === currentUser.id ? currentUser : member.user
                      const isSelf = Boolean(currentUserId && member.user.id === currentUserId)
                      const canChangeRole = canManage && member.role !== 'owner' && Boolean(onUpdateMemberRole)
                      const canRemoveTarget = canManage && member.role !== 'owner' && !isSelf
                      const canLeave = isSelf && member.role !== 'owner'
                      return (
                        <div className="flat-row" key={member.user.id}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <UserAvatar user={memberUser} size={22} iconSize={14} className="member-avatar" />
                              <strong>{member.user.name}</strong>
                              {isSelf ? <span className="muted-tag">我</span> : null}
                              {!canChangeRole ? <span className="role-pill">{roleLabels[member.role]}</span> : null}
                            </div>
                            <span className="flat-row-sub">{member.user.email}</span>
                          </div>
                          {canChangeRole || canRemoveTarget || canLeave ? (
                            <div className="flat-row-actions member-row-actions">
                              {canChangeRole ? (
                                <div className="member-role-select">
                                  <SelectControl
                                    label={`成员 ${member.user.name} 权限`}
                                    value={member.role as InvitationRole}
                                    options={memberRoleOptions}
                                    disabled={Boolean(updatingMemberId)}
                                    onChange={(nextRole) => {
                                      if (nextRole !== member.role) {
                                        void handleUpdateMemberRole(member.user.id, nextRole)
                                      }
                                    }}
                                  />
                                </div>
                              ) : null}
                              {canLeave ? (
                                <Button
                                  variant="quiet"
                                  size="sm"
                                  aria-label="退出项目"
                                  onClick={() => {
                                    setConfirmError(null)
                                    setPendingConfirm({ kind: 'leave' })
                                  }}
                                >
                                  <LogOut size={14} />退出项目
                                </Button>
                              ) : canRemoveTarget ? (
                                <Button
                                  variant="quiet"
                                  size="sm"
                                  aria-label={`移出成员 ${member.user.name}`}
                                  onClick={() => {
                                    setConfirmError(null)
                                    setPendingConfirm({ kind: 'member', id: member.user.id, name: member.user.name })
                                  }}
                                >
                                  <UserMinus size={14} />移出
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {canManage ? (
                <section className="management-section" aria-label="项目邀请">
                  <div className="management-section-head">
                    <div className="section-title-group">
                      <h3>邀请链接</h3>
                    </div>
                    <Button size="sm" onClick={openInviteModal}>
                      <Ticket size={14} />生成邀请链接
                    </Button>
                  </div>

                  {detailPending ? (
                    <p className="muted-note" role="status">正在加载邀请记录…</p>
                  ) : invitations.length ? (
                    <div className="flat-list">
                      {invitations.map((invite) => {
                        const maxUses = invite.maxUses ?? 1
                        const usedCount = invite.usedCount ?? 0
                        const exhausted = !invite.unlimitedUses && (Boolean(invite.usedAt) || usedCount >= maxUses)
                        const revoked = Boolean(invite.revokedAt)
                        const expiresMs = invite.expiresAt ? Date.parse(invite.expiresAt) : Number.NaN
                        const expired = !invite.permanent && !exhausted && !revoked && Number.isFinite(expiresMs) && expiresMs <= Date.now()
                        const active = !exhausted && !revoked && !expired
                        const stateText = revoked
                          ? '已撤销'
                          : exhausted
                            ? '已用完'
                            : expired && invite.expiresAt
                              ? `已过期（${time(invite.expiresAt)}）`
                              : invite.permanent || !invite.expiresAt
                                ? '永久有效'
                                : `有效至 ${time(invite.expiresAt)}`
                        const usageLabel = `已用 ${usedCount} / ${invite.unlimitedUses ? '∞' : maxUses} 次`
                        return (
                          <div className="flat-row" key={invite.id}>
                            <div className="flat-row-main">
                              <div className="flat-row-title">
                                <span className="role-pill">{roleLabels[invite.role]}</span>
                                {invite.email ? <strong>{invite.email}</strong> : <span className="muted-tag">不限邮箱</span>}
                                <span className="muted-tag">{usageLabel}</span>
                              </div>
                              <span className="flat-row-sub">{stateText}</span>
                            </div>
                            {active ? (
                              <div className="flat-row-actions">
                                {invite.inviteToken ? (
                                  <Button
                                    variant="quiet"
                                    size="sm"
                                    aria-label={`复制邀请链接 ${invite.email || invite.id}`}
                                    onClick={() => void copyInviteUrl(buildInviteUrl(origin, invite.inviteToken!))}
                                  >
                                    <Copy size={13} />复制邀请链接
                                  </Button>
                                ) : null}
                                <Button
                                  variant="quiet"
                                  size="sm"
                                  aria-label={`撤销邀请 ${invite.email || invite.id}`}
                                  onClick={() => {
                                    setConfirmError(null)
                                    setPendingConfirm({
                                      kind: 'invitation',
                                      id: invite.id,
                                      role: invite.role,
                                      email: invite.email,
                                    })
                                  }}
                                >
                                  撤销
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="project-empty-card">
                      <p className="muted-note">暂无待处理或历史邀请链接。</p>
                    </div>
                  )}
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {repoModalOpen && canManage && onUpdateProject ? (
        <Modal
          title="配置代码仓库"
          wide
          close={() => {
            if (!repoBusy) setRepoModalOpen(false)
          }}
          preventClose={repoBusy}
        >
          <form className="dialog-body" onSubmit={(event) => void submitRepoModal(event)}>
            <div className="repo-primary-row">
              <FormField
                label="主仓库地址"
                htmlFor={repoPrimaryUrlId}
                hint="填写 HTTPS 或 SSH Git 地址（勿含密码或令牌）；纯多子仓组合项目可留空。"
              >
                <input
                  id={repoPrimaryUrlId}
                  className="mono"
                  value={repoPrimaryUrl}
                  disabled={repoBusy}
                  onChange={(event) => {
                    setRepoPrimaryUrl(event.target.value)
                    setRepoError(null)
                  }}
                  placeholder="https://github.com/org/repo.git"
                />
              </FormField>
              <FormField
                label="默认分支"
                htmlFor={repoPrimaryBranchId}
                hint="留空则跟随远端默认分支（如 main）。"
              >
                <input
                  id={repoPrimaryBranchId}
                  className="mono"
                  value={repoPrimaryBranch}
                  disabled={repoBusy}
                  maxLength={120}
                  onChange={(event) => setRepoPrimaryBranch(event.target.value)}
                  placeholder="例如 main"
                />
              </FormField>
            </div>

            <FormField
              label="子仓库列表"
              hint="包含多个独立 Git 仓库的复合工程（如 backend、frontend），按子目录相对路径分别检出。"
              action={
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={repoBusy}
                  onClick={() => setRepoSubrepos((cur) => [...cur, { relPath: '', remoteUrl: '', defaultBranch: '' }])}
                >
                  <Plus size={13} />添加子仓库
                </Button>
              }
            >
              {repoSubrepos.length > 0 ? (
                <div className="repo-subrepo-table">
                  <div className="repo-subrepo-head" aria-hidden="true">
                    <span>子目录路径</span>
                    <span>Git 仓库地址</span>
                    <span>默认分支</span>
                    <span />
                  </div>
                  {repoSubrepos.map((sr, idx) => (
                    <div className="repo-subrepo-row" key={idx}>
                      <input
                        className="mono"
                        aria-label={`子仓库 ${idx + 1} 相对路径`}
                        value={sr.relPath}
                        disabled={repoBusy}
                        placeholder="如 backend"
                        onChange={(event) => {
                          const val = event.target.value
                          setRepoSubrepos((cur) => cur.map((item, i) => (i === idx ? { ...item, relPath: val } : item)))
                          setRepoError(null)
                        }}
                      />
                      <input
                        className="mono"
                        aria-label={`子仓库 ${idx + 1} Git 地址`}
                        value={sr.remoteUrl}
                        disabled={repoBusy}
                        placeholder="https://github.com/org/subrepo.git"
                        onChange={(event) => {
                          const val = event.target.value
                          setRepoSubrepos((cur) => cur.map((item, i) => (i === idx ? { ...item, remoteUrl: val } : item)))
                          setRepoError(null)
                        }}
                      />
                      <input
                        className="mono"
                        aria-label={`子仓库 ${idx + 1} 默认分支`}
                        value={sr.defaultBranch}
                        disabled={repoBusy}
                        placeholder="分支"
                        onChange={(event) => {
                          const val = event.target.value
                          setRepoSubrepos((cur) => cur.map((item, i) => (i === idx ? { ...item, defaultBranch: val } : item)))
                        }}
                      />
                      <Button
                        variant="quiet"
                        className="icon-button"
                        disabled={repoBusy}
                        aria-label={`移除子仓库 ${idx + 1}`}
                        title="移除子仓库"
                        onClick={() => setRepoSubrepos((cur) => cur.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="repo-subrepo-empty">暂无子仓库，单仓库项目无需添加。</div>
              )}
            </FormField>

            {isOwner && ((credentials && credentials.length > 0) || hasBoundGitCredentials) ? (
              <>
                <FormField className="field-block" label="默认 Git 凭据" hint="拉取私有仓库时由节点在单次进程内存中使用，绝不写入 .git/config。">
                  <SelectControl
                    label="仓库 Git 凭据"
                    value={repoCredId || NONE_OPTION}
                    options={gitCredentialOptions}
                    disabled={repoBusy}
                    onChange={(next) => setRepoCredId(next === NONE_OPTION ? '' : next)}
                  />
                </FormField>
                <FormField
                  className="field-block"
                  label="按域名匹配 Git 凭据（可选）"
                  hint="跨多个 Git 平台（如同时包含 GitHub 与自建 GitLab）时，按 host 或 host:port 分别指定凭据。"
                  action={
                    <Button
                      size="sm"
                      variant="quiet"
                      disabled={repoBusy}
                      onClick={() => setRepoHostCreds((cur) => [...cur, { host: '', credentialId: '' }])}
                    >
                      <Plus size={13} />
                      <span>添加域名</span>
                    </Button>
                  }
                >
                  {repoHostCreds.length > 0 ? (
                    <div className="repo-subrepo-list">
                      {repoHostCreds.map((row, idx) => (
                        <div className="repo-subrepo-row" key={idx}>
                          <input
                            type="text"
                            className="mono"
                            value={row.host}
                            disabled={repoBusy}
                            placeholder="域名，如 github.com 或 git.example.com:20443"
                            aria-label={`Git 凭据域名 ${idx + 1}`}
                            onChange={(event) => {
                              const nextVal = event.target.value
                              setRepoHostCreds((cur) => cur.map((item, i) => (i === idx ? { ...item, host: nextVal } : item)))
                            }}
                          />
                          <SelectControl
                            label={`Git 域名凭据 ${idx + 1}`}
                            value={row.credentialId || NONE_OPTION}
                            options={hostGitCredentialOptions}
                            disabled={repoBusy}
                            onChange={(next) => {
                              const nextVal = next === NONE_OPTION ? '' : next
                              setRepoHostCreds((cur) => cur.map((item, i) => (i === idx ? { ...item, credentialId: nextVal } : item)))
                            }}
                          />
                          <Button
                            size="sm"
                            variant="quiet"
                            disabled={repoBusy}
                            aria-label={`移除域名规则 ${idx + 1}`}
                            title="移除域名规则"
                            onClick={() => setRepoHostCreds((cur) => cur.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={14} />
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="repo-subrepo-empty">未配置域名规则，所有仓库将统一使用上方默认 Git 凭据。</div>
                  )}
                </FormField>
              </>
            ) : null}

            {repoError ? <Notice tone="error">{repoError}</Notice> : null}
            <div className="dialog-actions">
              <Button variant="quiet" disabled={repoBusy} onClick={() => setRepoModalOpen(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={repoBusy}>
                {repoBusy ? '正在保存…' : '保存仓库配置'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {locationModalOpen ? (
        <Modal
          title="绑定执行目录"
          wide={Boolean(onProbeWorkspace && locMode === 'attached')}
          close={() => {
            if (!locBusy) setLocationModalOpen(false)
          }}
          preventClose={locBusy}
        >
          <form className="dialog-body" onSubmit={(event) => void submitLocation(event)}>
            <div className="segment-control" role="group" aria-label="绑定模式">
              <button
                type="button"
                className={locMode === 'attached' ? 'is-active' : undefined}
                aria-pressed={locMode === 'attached'}
                disabled={locBusy}
                onClick={() => {
                  setLocMode('attached')
                  setLocError(null)
                }}
              >
                <Folder size={13} aria-hidden="true" />
                <span>直连本地目录</span>
              </button>
              <button
                type="button"
                className={locMode === 'managed' ? 'is-active' : undefined}
                aria-pressed={locMode === 'managed'}
                disabled={locBusy}
                onClick={() => {
                  setLocMode('managed')
                  setLocError(null)
                }}
              >
                <Cloud size={13} aria-hidden="true" />
                <span>节点托管仓库</span>
              </button>
            </div>
            <FormField className="field-block" label="执行机器" required>
              <SelectControl
                label="执行机器"
                value={effectiveLocMachineId}
                options={machineOptions}
                disabled={locBusy}
                onChange={(next) => {
                  setLocMachineId(next)
                  const nextMachine = ownedMachines.find((item) => item.id === next)
                  setLocCwd(nextMachine?.roots[0] ?? '')
                  setLocFingerprint('')
                  setLocError(null)
                }}
              />
            </FormField>
            {locMode === 'managed' ? (
              <>
                <div className="managed-mode-bar">
                  <div className="managed-mode-summary">
                    <Cloud size={14} aria-hidden="true" />
                    {hasProjectRepoManifest ? (
                      <>
                        {effectiveProject.repoManifest?.primaryRemoteUrl?.trim() ? (
                          <Tooltip content={effectiveProject.repoManifest.primaryRemoteUrl}>
                            <span className="mono managed-manifest-url">
                              {effectiveProject.repoManifest.primaryRemoteUrl}
                            </span>
                          </Tooltip>
                        ) : (
                          <span className="managed-manifest-url">多子仓工作区</span>
                        )}
                        {effectiveProject.repoManifest?.defaultBranch ? (
                          <span className="dir-meta-tag">
                            <GitBranch size={11} aria-hidden="true" />
                            <span>{effectiveProject.repoManifest.defaultBranch}</span>
                          </span>
                        ) : null}
                        {effectiveProject.repoManifest?.subrepos?.length ? (
                          <Tooltip content={effectiveProject.repoManifest.subrepos.map((sr) => sr.relPath).join('\n')}>
                            <span className="dir-meta-tag">
                              <Layers size={11} aria-hidden="true" />
                              <span>{effectiveProject.repoManifest.subrepos.length} 个子仓</span>
                            </span>
                          </Tooltip>
                        ) : null}
                      </>
                    ) : (
                      <span className="managed-manifest-label">免填目录路径 · 节点自动托管拉取</span>
                    )}
                  </div>
                </div>
                {!hasProjectRepoManifest ? (
                  repoManifestLockedByCredential ? (
                    <Notice tone="info">该项目已绑定项目所有者的 Git 凭据，仅项目所有者可配置仓库清单。</Notice>
                  ) : (
                    <div className="repo-primary-row">
                      <FormField
                        label="Git 仓库地址"
                        htmlFor={locRemoteUrlId}
                        required
                        hint="无需包含密码或令牌；私有仓库可在项目设置中绑定 Git 凭据。"
                      >
                        <input
                          id={locRemoteUrlId}
                          className="mono"
                          value={locRemoteUrl}
                          onChange={(event) => {
                            setLocRemoteUrl(event.target.value)
                            setLocError(null)
                          }}
                          required
                          disabled={locBusy}
                          placeholder="https://github.com/org/repo.git"
                        />
                      </FormField>
                      <FormField
                        label="默认分支"
                        htmlFor={locRemoteBranchId}
                        hint="留空则使用远端默认分支（如 main）。"
                      >
                        <input
                          id={locRemoteBranchId}
                          className="mono"
                          value={locRemoteBranch}
                          onChange={(event) => setLocRemoteBranch(event.target.value)}
                          maxLength={120}
                          disabled={locBusy}
                          placeholder="例如 main"
                        />
                      </FormField>
                    </div>
                  )
                ) : null}
                <FormField label="位置名称" htmlFor={locNameId}>
                  <input
                    id={locNameId}
                    value={locName}
                    onChange={(event) => setLocName(event.target.value)}
                    maxLength={120}
                    disabled={locBusy}
                    placeholder="例如：集群算力节点"
                  />
                </FormField>
              </>
            ) : (
              <>
                {onProbeWorkspace && selectedLocOnline ? (
                  <WorkspaceDirectoryBrowser
                    machine={selectedLocMachine}
                    selectedPath={locCwd}
                    disabled={locBusy}
                    onProbeWorkspace={onProbeWorkspace}
                    onSelectEntry={(entry, probeDetail) => {
                      setLocCwd(entry.path)
                      setLocFingerprint(probeDetail?.gitRemoteFingerprint || entry.gitRemoteFingerprint || '')
                      if (!locName.trim()) setLocName(entry.name)
                      setLocError(null)
                    }}
                  />
                ) : rootOptions.length ? (
                  <FormField className="field-block" label="从允许根目录快速填入">
                    <SelectControl
                      label="从允许根目录快速填入"
                      value={selectedLocMachine?.roots.includes(locCwd) ? locCwd : ''}
                      options={rootOptions}
                      placeholder="选择允许根目录"
                      disabled={locBusy}
                      onChange={(next) => {
                        setLocCwd(next)
                        setLocFingerprint('')
                      }}
                    />
                  </FormField>
                ) : null}
                <FormField label="目录路径" htmlFor={locCwdId} required hint="请填写所选机器允许目录内的绝对路径">
                  <input
                    id={locCwdId}
                    className="mono"
                    value={locCwd}
                    onChange={(event) => {
                      setLocCwd(event.target.value)
                      setLocFingerprint('')
                    }}
                    required
                    disabled={locBusy}
                    placeholder="机器允许目录内的绝对路径"
                  />
                </FormField>
                <FormField label="目录名称（可选）" htmlFor={locNameId}>
                  <input
                    id={locNameId}
                    value={locName}
                    onChange={(event) => setLocName(event.target.value)}
                    maxLength={120}
                    disabled={locBusy}
                    placeholder="例如：主仓库"
                  />
                </FormField>
              </>
            )}
            {!selectedLocOnline ? (
              <Notice tone="warning">
                {onlineOwnedMachines.length > 0
                  ? '所选机器当前离线或已撤销，请选择其他在线机器或等待节点上线。'
                  : '当前没有可用的在线机器，请先接入机器或等待节点上线。'}
              </Notice>
            ) : null}
            {locError ? <Notice tone="error">{locError}</Notice> : null}
            <div className="dialog-actions">
              <Button variant="quiet" disabled={locBusy} onClick={() => setLocationModalOpen(false)}>取消</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  locBusy ||
                  !selectedLocOnline ||
                  !effectiveLocMachineId ||
                  (locMode === 'attached' ? !locCwd.trim() : (!hasProjectRepoManifest && (repoManifestLockedByCredential || !locRemoteUrl.trim())))
                }
              >
                {locBusy ? '正在绑定…' : locMode === 'managed' ? '绑定托管仓库' : '绑定目录'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {memoryModalOpen && canManage && onUpdateProject ? (
        <Modal
          title="绑定记忆库"
          close={() => {
            if (!memoryModalBusy) setMemoryModalOpen(false)
          }}
          preventClose={memoryModalBusy}
        >
          <form className="dialog-body" onSubmit={(event) => void submitBindMemoryLibrary(event)}>
            {unboundMemoryLibraries.length > 0 && onCreateMemoryLibrary ? (
              <div className="segment-control" role="group" aria-label="绑定方式">
                <button
                  type="button"
                  className={memoryModalMode === 'existing' ? 'is-active' : undefined}
                  aria-pressed={memoryModalMode === 'existing'}
                  disabled={memoryModalBusy}
                  onClick={() => {
                    setMemoryModalMode('existing')
                    setMemoryModalError(null)
                  }}
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>选择已有记忆库</span>
                </button>
                <button
                  type="button"
                  className={memoryModalMode === 'create' ? 'is-active' : undefined}
                  aria-pressed={memoryModalMode === 'create'}
                  disabled={memoryModalBusy}
                  onClick={() => {
                    setMemoryModalMode('create')
                    setMemoryModalError(null)
                  }}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>新建并绑定</span>
                </button>
              </div>
            ) : null}

            {memoryModalMode === 'existing' && unboundMemoryLibraries.length > 0 ? (
              <FormField className="field-block" label="选择记忆库" required>
                <SelectControl
                  label="选择记忆库"
                  value={effectiveSelectedLibraryId}
                  options={unboundLibraryOptions}
                  disabled={memoryModalBusy}
                  placeholder="选择已有独立记忆库"
                  onChange={(next) => {
                    setSelectedLibraryId(next)
                    setMemoryModalError(null)
                  }}
                />
              </FormField>
            ) : onCreateMemoryLibrary ? (
              <>
                <FormField label="记忆库名称" htmlFor={newLibNameId} required>
                  <input
                    id={newLibNameId}
                    value={newLibName}
                    disabled={memoryModalBusy}
                    maxLength={120}
                    required
                    placeholder="例如：后端架构规范"
                    onChange={(event) => {
                      setNewLibName(event.target.value)
                      setMemoryModalError(null)
                    }}
                  />
                </FormField>
                <FormField label="说明" htmlFor={newLibDescId}>
                  <input
                    id={newLibDescId}
                    value={newLibDesc}
                    disabled={memoryModalBusy}
                    maxLength={240}
                    placeholder="可选，简要说明适用场景"
                    onChange={(event) => setNewLibDesc(event.target.value)}
                  />
                </FormField>
              </>
            ) : (
              <p className="muted-note">暂无可绑定的独立记忆库，请先在「信息」模块中创建独立记忆库。</p>
            )}

            <SwitchControl checked={bindWritable} disabled={memoryModalBusy} onChange={(event) => setBindWritable(event.target.checked)}>
              允许项目编辑者和会话写入
            </SwitchControl>
            {memoryModalError ? <Notice tone="error">{memoryModalError}</Notice> : null}
            <div className="dialog-actions">
              <Button variant="quiet" disabled={memoryModalBusy} onClick={() => setMemoryModalOpen(false)}>取消</Button>
              <Button
                type="submit"
                variant="primary"
                disabled={
                  memoryModalBusy ||
                  (memoryModalMode === 'existing' && unboundMemoryLibraries.length > 0
                    ? !effectiveSelectedLibraryId
                    : !onCreateMemoryLibrary || !newLibName.trim())
                }
              >
                {memoryModalBusy
                  ? '正在处理…'
                  : memoryModalMode === 'create' || unboundMemoryLibraries.length === 0
                    ? '新建并绑定'
                    : '确认绑定'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {deviceModalOpen && canManageDevices ? (
        <Modal
          title="绑定设备"
          close={() => {
            if (!deviceModalBusy) setDeviceModalOpen(false)
          }}
          preventClose={deviceModalBusy}
        >
          <form className="dialog-body" onSubmit={(event) => void submitBindDevice(event)}>
            <FormField className="field-block" label="选择远程设备" required>
              <SelectControl
                label="选择远程设备"
                value={effectiveSelectedDeviceId}
                options={devicePickerOptions}
                disabled={deviceModalBusy || devicePickerOptions.length === 0}
                placeholder="暂无可绑定的远程设备"
                onChange={(next) => {
                  setSelectedDeviceId(next)
                  setDeviceModalError(null)
                }}
              />
            </FormField>
            <FormField
              className="field-block"
              label="默认权限档位"
              required
              hint="设备凭据归属你个人账户，仅在控制面与中继节点内存中使用，绝不暴露给 Agent"
            >
              <SelectControl
                label="默认权限档位"
                value={selectedDeviceMode}
                options={boundDeviceModeOptions}
                disabled={deviceModalBusy}
                onChange={(next) => {
                  setSelectedDeviceMode(next)
                  setDeviceModalError(null)
                }}
              />
            </FormField>
            {deviceModalError ? <Notice tone="error">{deviceModalError}</Notice> : null}
            <div className="dialog-actions">
              <Button variant="quiet" disabled={deviceModalBusy} onClick={() => setDeviceModalOpen(false)}>取消</Button>
              <Button type="submit" variant="primary" disabled={deviceModalBusy || !effectiveSelectedDeviceId}>
                {deviceModalBusy ? '正在绑定…' : '确认绑定'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {diffLocationId && onInspectLocationDiff ? (() => {
        const targetLoc = locations.find((item) => item.id === diffLocationId)
        if (!targetLoc) return null
        const targetMachine = machines.find((item) => item.id === targetLoc.machineId)
        const locTitle = targetLoc.name?.trim() || summarizeDirectoryLabel(targetLoc.cwd) || targetMachine?.name || targetLoc.id
        return (
          <GitDiffModal
            key={`${project.id}:${targetLoc.id}`}
            title="代码变更"
            subtitle={locTitle}
            loadDiff={(signal) => onInspectLocationDiff(project.id, targetLoc.id, signal)}
            close={() => setDiffLocationId(null)}
          />
        )
      })() : null}

      {inviteModalOpen ? (
        <Modal title="生成邀请链接" close={closeInviteModal} preventClose={inviteBusy}>
          {!createdInvite ? (
            <form className="dialog-body" onSubmit={(event) => void submitInvite(event)}>
              <FormField className="field-block" label="受邀权限" required>
                <SelectControl
                  label="受邀权限"
                  value={inviteRole}
                  disabled={inviteBusy}
                  options={inviteRoleOptions}
                  onChange={setInviteRole}
                />
              </FormField>
              <FormField className="field-block" label="链接有效期" required>
                <SelectControl
                  label="链接有效期"
                  value={inviteExpiry}
                  disabled={inviteBusy}
                  options={inviteExpiryOptions}
                  onChange={(next) => {
                    setInviteExpiry(next)
                    setInviteError(null)
                  }}
                />
              </FormField>
              <FormField className="field-block" label="可使用次数" required>
                <SelectControl
                  label="可使用次数"
                  value={inviteUsesMode}
                  disabled={inviteBusy}
                  options={inviteUsesOptions}
                  onChange={(next) => {
                    setInviteUsesMode(next)
                    setInviteError(null)
                  }}
                />
              </FormField>
              {inviteUsesMode === 'custom' ? (
                <FormField label="自定义次数" htmlFor={inviteCustomUsesId} required hint="填写 1 至 100000 的整数">
                  <input
                    id={inviteCustomUsesId}
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    value={inviteCustomUses}
                    disabled={inviteBusy}
                    required
                    onChange={(event) => {
                      setInviteCustomUses(event.target.value)
                      setInviteError(null)
                    }}
                  />
                </FormField>
              ) : null}
              <FormField label="限定受邀邮箱（可选）" htmlFor={inviteEmailId} hint="留空则不限制接受此邀请的账户邮箱">
                <input
                  id={inviteEmailId}
                  type="email"
                  value={inviteEmail}
                  disabled={inviteBusy}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="name@example.com"
                />
              </FormField>
              {inviteError ? <Notice tone="error">{inviteError}</Notice> : null}
              <div className="dialog-actions">
                <Button variant="quiet" disabled={inviteBusy} onClick={closeInviteModal}>取消</Button>
                <Button type="submit" variant="primary" disabled={inviteBusy}>
                  {inviteBusy ? '正在生成…' : '创建邀请链接'}
                </Button>
              </div>
            </form>
          ) : (
            <div className="dialog-body">
              <div className="success-line">
                <Check size={18} aria-hidden="true" />
                邀请链接已生成
              </div>
              <p className="form-description">
                权限：{roleLabels[createdInvite.invitation.role]} ·{' '}
                {createdInvite.invitation.unlimitedUses
                  ? '不限次数'
                  : `最多使用 ${createdInvite.invitation.maxUses ?? 1} 次`} ·{' '}
                {createdInvite.invitation.permanent || !createdInvite.invitation.expiresAt
                  ? '永久有效'
                  : `有效期至 ${time(createdInvite.invitation.expiresAt)}`}。
                后续可在邀请列表中随时复制或撤销，系统不会自动发送邮件。
              </p>
              <FormField label="邀请链接" htmlFor={inviteOutputId}>
                <div className="token-field">
                  <input id={inviteOutputId} readOnly aria-label="邀请链接" value={createdInviteUrl} />
                  <Button onClick={() => void copyInviteUrl(createdInviteUrl)}>
                    {copiedInvite ? <Check size={15} /> : <Copy size={15} />}
                    {copiedInvite ? '已复制' : '复制链接'}
                  </Button>
                </div>
              </FormField>
              <div className="dialog-actions">
                <Button variant="primary" onClick={closeInviteModal}>完成</Button>
              </div>
            </div>
          )}
        </Modal>
      ) : null}

      {deleteModalOpen && isOwner && onDeleteProject ? (
        <Modal
          title="删除项目"
          close={() => {
            if (!deleteBusy) {
              setDeleteModalOpen(false)
              setDeleteError(null)
            }
          }}
        >
          <form
            className="modal-stack"
            onSubmit={async (event: FormEvent) => {
              event.preventDefault()
              const targetProjectId = project.id
              const trimmed = deleteConfirmName.trim()
              if (trimmed !== effectiveProject.name.trim()) {
                setDeleteError('请输入与当前项目完全一致的名称以确认删除。')
                return
              }
              setDeleteBusy(true)
              setDeleteError(null)
              try {
                await onDeleteProject(targetProjectId, trimmed)
                if (activeProjectIdRef.current === targetProjectId) {
                  setDeleteModalOpen(false)
                }
                toast.success(`已删除项目「${effectiveProject.name}」`)
              } catch (err) {
                if (activeProjectIdRef.current === targetProjectId) {
                  setDeleteError(errorMessage(err))
                }
              } finally {
                if (activeProjectIdRef.current === targetProjectId) {
                  setDeleteBusy(false)
                }
              }
            }}
          >
            <p className="muted-note">
              此操作不可撤销。将永久清理项目「<strong>{effectiveProject.name}</strong>」在平台内的成员、工作区登记、项目知识库、数据表、托管脚本与历史会话记录（不会删除磁盘上的源码文件）。存在运行中会话、脚本或未结案 Case 时无法删除。
            </p>
            <FormField label={`输入项目名称「${effectiveProject.name}」确认删除`}>
              <input
                type="text"
                value={deleteConfirmName}
                onChange={(event) => {
                  setDeleteConfirmName(event.target.value)
                  setDeleteError(null)
                }}
                placeholder={effectiveProject.name}
                disabled={deleteBusy}
                autoFocus
              />
            </FormField>
            {deleteError ? <Notice tone="error">{deleteError}</Notice> : null}
            <div className="modal-actions">
              <Button
                type="button"
                variant="quiet"
                disabled={deleteBusy}
                onClick={() => {
                  setDeleteModalOpen(false)
                  setDeleteError(null)
                }}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="danger"
                disabled={deleteBusy || deleteConfirmName.trim() !== effectiveProject.name.trim()}
              >
                {deleteBusy ? '正在删除…' : '永久删除项目'}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {pendingConfirm ? (
        <ConfirmDialog
          title={
            pendingConfirm.kind === 'location'
              ? '移除执行目录？'
              : pendingConfirm.kind === 'device'
                ? '解绑远程设备？'
                : pendingConfirm.kind === 'member'
                  ? '移出项目成员？'
                  : pendingConfirm.kind === 'leave'
                    ? '退出项目？'
                    : '撤销邀请链接？'
          }
          description={
            pendingConfirm.kind === 'location' ? (
              <>确认从当前项目移除执行目录 <span className="mono">{pendingConfirm.cwd}</span>？移除后将无法在该目录新建项目对话。</>
            ) : pendingConfirm.kind === 'device' ? (
              <>确认将远程设备「{pendingConfirm.name}」从当前项目解绑？解绑后项目会话将不再自动获得该设备的代理访问权限。</>
            ) : pendingConfirm.kind === 'member' ? (
              <>确认将成员「{pendingConfirm.name}」移出当前项目？移出后该成员将失去项目访问权限，其关联至本项目的个人机器与远程设备也会自动解绑。</>
            ) : pendingConfirm.kind === 'leave' ? (
              <>确认退出项目「{project.name}」？退出后将失去该项目访问权限，且你关联到本项目的个人执行机器与远程设备会自动解绑。</>
            ) : (
              <>确认撤销该{roleLabels[pendingConfirm.role]}邀请链接{pendingConfirm.email ? `（${pendingConfirm.email}）` : ''}？撤销后该链接将立即失效。</>
            )
          }
          confirmLabel={
            pendingConfirm.kind === 'location'
              ? '确认移除'
              : pendingConfirm.kind === 'device'
                ? '确认解绑'
                : pendingConfirm.kind === 'member'
                  ? '确认移出'
                  : pendingConfirm.kind === 'leave'
                    ? '确认退出'
                    : '确认撤销'
          }
          busyLabel="正在处理…"
          variant="danger"
          busy={confirmBusy}
          error={confirmError}
          onCancel={() => {
            if (!confirmBusy) {
              setPendingConfirm(null)
              setConfirmError(null)
            }
          }}
          onConfirm={executeConfirm}
        />
      ) : null}
    </div>
  )
}

export type AgentProjectBootstrapInput = {
  machineId: string
  harnessId: string
  cwd?: string
  prompt: string
}

type CreateProjectMode = 'agent' | 'local' | 'git' | 'blank'

type CreateProjectModalProps = {
  close: () => void
  machines?: readonly Machine[]
  currentUserId?: string
  onProbeWorkspace?: (machineId: string, input?: { cwd?: string; projectId?: string }, signal?: AbortSignal) => Promise<WorkspaceProbeResponse>
  onStartAgentBootstrap?: (input: AgentProjectBootstrapInput) => Promise<boolean>
  onCreate: (name: string, extra?: Omit<CreateProjectInput, 'name'>) => Promise<void>
}

type SameRemoteMatch = {
  key: string
  machine: Machine
  entry: WorkspaceProbeEntry
}

function buildAgentBootstrapPrompt(rawPrompt: string): string {
  const trimmed = rawPrompt.trim()
  if (!trimmed) return ''
  if (/forkself\s+project/i.test(trimmed)) return trimmed
  return `${trimmed}\n\n请通过 ForkSelf 平台命令（申请 projects.manage 授权后使用 forkself project）完成项目创建与仓库或目录绑定；如果是代码仓库，请顺带浏览目录结构与说明文档，为新项目写入第一篇精炼的「项目总览」知识库。`
}

export function CreateProjectModal(props: CreateProjectModalProps) {
  return (
    <EnsureToastProvider>
      <CreateProjectModalInner {...props} />
    </EnsureToastProvider>
  )
}

const EMPTY_MACHINES: readonly Machine[] = []

function CreateProjectModalInner({
  close,
  machines = EMPTY_MACHINES,
  currentUserId,
  onProbeWorkspace,
  onStartAgentBootstrap,
  onCreate,
}: CreateProjectModalProps) {
  const toast = useToast()
  const nameId = useId()
  const descId = useId()
  const manualPathId = useId()
  const directRepoUrlId = useId()
  const directRepoBranchId = useId()
  const agentPromptId = useId()

  const ownedMachines = useMemo(
    () => (currentUserId ? machines.filter((machine) => !machine.ownerId || machine.ownerId === currentUserId) : machines),
    [machines, currentUserId],
  )
  const onlineOwnedMachines = useMemo(
    () => ownedMachines.filter((machine) => machine.online && !machine.revoked),
    [ownedMachines],
  )
  const agentCapableMachines = useMemo(
    () => onlineOwnedMachines.filter((machine) => machine.harnesses.some((h) => h.available && h.capabilities.prompt)),
    [onlineOwnedMachines],
  )
  const canBrowse = Boolean(onProbeWorkspace && onlineOwnedMachines.length > 0)
  const canAgentBootstrap = Boolean(onStartAgentBootstrap && agentCapableMachines.length > 0)

  const [mode, setMode] = useState<CreateProjectMode>(() => {
    if (canAgentBootstrap) return 'agent'
    if (canBrowse) return 'local'
    if (machines.length > 0) return 'git'
    return 'blank'
  })

  const [name, setName] = useState('')
  const [nameAutoFilled, setNameAutoFilled] = useState(true)
  const [description, setDescription] = useState('')
  const [directRepoUrl, setDirectRepoUrl] = useState('')
  const [directRepoBranch, setDirectRepoBranch] = useState('')
  const [selectedMachineId, setSelectedMachineId] = useState(() => onlineOwnedMachines[0]?.id ?? '')
  const [selectedCwd, setSelectedCwd] = useState('')
  const [selectedFingerprint, setSelectedFingerprint] = useState('')
  const [repoManifest, setRepoManifest] = useState<RepoManifest | undefined>(undefined)
  const [showManualPath, setShowManualPath] = useState(false)
  const [sameRemoteMatches, setSameRemoteMatches] = useState<SameRemoteMatch[]>([])
  const [pairedKeys, setPairedKeys] = useState<Set<string>>(new Set())
  const [pairingLoading, setPairingLoading] = useState(false)

  const [agentMachineId, setAgentMachineId] = useState(() => agentCapableMachines[0]?.id ?? '')
  const [agentHarnessId, setAgentHarnessId] = useState('')
  const [agentPrompt, setAgentPrompt] = useState('')
  const [agentSelectedCwd, setAgentSelectedCwd] = useState('')
  const [detectedRepos, setDetectedRepos] = useState<WorkspaceProbeEntry[]>([])

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const effectiveMode: CreateProjectMode = useMemo(() => {
    if (mode === 'agent' && !canAgentBootstrap) {
      if (canBrowse) return 'local'
      return machines.length > 0 ? 'git' : 'blank'
    }
    if (mode === 'local' && !canBrowse) {
      return machines.length > 0 ? 'git' : 'blank'
    }
    return mode
  }, [mode, canAgentBootstrap, canBrowse, machines.length])

  const effectiveMachineId = useMemo(() => {
    if (selectedMachineId && onlineOwnedMachines.some((m) => m.id === selectedMachineId)) return selectedMachineId
    return onlineOwnedMachines[0]?.id ?? ''
  }, [selectedMachineId, onlineOwnedMachines])

  const selectedMachine = onlineOwnedMachines.find((m) => m.id === effectiveMachineId)

  const effectiveAgentMachine = useMemo(() => {
    if (agentMachineId) {
      const found = agentCapableMachines.find((m) => m.id === agentMachineId)
      if (found) return found
    }
    return agentCapableMachines[0]
  }, [agentMachineId, agentCapableMachines])

  const availableAgentHarnesses = useMemo(
    () => (effectiveAgentMachine ? effectiveAgentMachine.harnesses.filter((h) => h.available && h.capabilities.prompt) : []),
    [effectiveAgentMachine],
  )

  const effectiveAgentHarnessId = useMemo(() => {
    if (agentHarnessId && availableAgentHarnesses.some((h) => h.id === agentHarnessId)) return agentHarnessId
    return availableAgentHarnesses[0]?.id ?? ''
  }, [agentHarnessId, availableAgentHarnesses])

  const agentMachineOptions: ChoiceOption<string>[] = useMemo(
    () =>
      agentCapableMachines.map((machine) => ({
        value: machine.id,
        label: machine.name,
        icon: (
          <span className="composer-machine-icon">
            <MachineIcon os={machine.os} kind={machine.kind} size={13} />
            <PresenceDot online label="在线" />
          </span>
        ),
      })),
    [agentCapableMachines],
  )

  const agentHarnessOptions: ChoiceOption<string>[] = useMemo(
    () =>
      availableAgentHarnesses.map((harness) => ({
        value: harness.id,
        label: harnessLabel(harness, availableAgentHarnesses),
        icon: <HarnessIcon harness={harness} size={14} />,
      })),
    [availableAgentHarnesses],
  )

  const machineOptions: ChoiceOption<string>[] = useMemo(
    () =>
      ownedMachines.map((machine) => {
        const isOnline = machine.online && !machine.revoked
        const statusLabel = machine.revoked ? '已撤销' : isOnline ? '在线' : '离线'
        return {
          value: machine.id,
          label: machine.name,
          description: isOnline ? undefined : statusLabel,
          disabled: !isOnline,
          icon: (
            <span className="composer-machine-icon">
              <MachineIcon os={machine.os} kind={machine.kind} size={13} />
              <PresenceDot online={isOnline} error={machine.revoked} label={statusLabel} />
            </span>
          ),
        }
      }),
    [ownedMachines],
  )

  const createProbeRef = useRef(onProbeWorkspace)
  createProbeRef.current = onProbeWorkspace
  const hasCreateProbe = Boolean(onProbeWorkspace)
  const otherOnlineMachines = useMemo(
    () => onlineOwnedMachines.filter((machine) => machine.id !== effectiveMachineId),
    [onlineOwnedMachines, effectiveMachineId],
  )
  const otherOnlineSignature = otherOnlineMachines.map((machine) => `${machine.id}:${machine.instanceId}`).join('\n')
  const otherOnlineRef = useRef(otherOnlineMachines)
  otherOnlineRef.current = otherOnlineMachines

  // Silently detect top-level Git repositories on the selected Agent machine for one-click quick pick.
  const targetAgentMachineId = effectiveAgentMachine?.id ?? ''
  useEffect(() => {
    const probeFn = createProbeRef.current
    if (effectiveMode !== 'agent' || !hasCreateProbe || !probeFn || !targetAgentMachineId) {
      setDetectedRepos((cur) => (cur.length ? [] : cur))
      return
    }
    const controller = new AbortController()
    void probeFn(targetAgentMachineId, {}, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        const repos = res.entries
          .filter((entry) => Boolean(entry.isGitRepo || entry.gitBranch || entry.hasAgentsMd))
          .slice(0, 8)
        setDetectedRepos(repos)
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetectedRepos([])
      })
    return () => controller.abort()
  }, [effectiveMode, hasCreateProbe, targetAgentMachineId])

  useEffect(() => {
    const probeFn = createProbeRef.current
    const others = otherOnlineRef.current
    if (effectiveMode !== 'local' || !hasCreateProbe || !probeFn || !selectedFingerprint || !effectiveMachineId || !others.length) {
      setSameRemoteMatches((current) => (current.length ? [] : current))
      setPairedKeys((current) => (current.size ? new Set() : current))
      setPairingLoading(false)
      return
    }
    const controller = new AbortController()
    setPairingLoading(true)
    void Promise.allSettled(
      others.map(async (machine) => {
        const result = await probeFn(machine.id, {}, controller.signal)
        return result.entries
          .filter((entry) => entry.gitRemoteFingerprint && entry.gitRemoteFingerprint === selectedFingerprint)
          .map((entry): SameRemoteMatch => ({
            key: `${machine.id}:${entry.path}`,
            machine,
            entry,
          }))
      }),
    ).then((outcomes) => {
      if (controller.signal.aborted) return
      const matches = outcomes.flatMap((outcome) => (outcome.status === 'fulfilled' ? outcome.value : []))
      const validKeys = new Set(matches.map((item) => item.key))
      setSameRemoteMatches(matches)
      setPairedKeys((current) => {
        const retained = [...current].filter((key) => validKeys.has(key))
        return retained.length === current.size ? current : new Set(retained)
      })
      setPairingLoading(false)
    })
    return () => controller.abort()
  }, [effectiveMode, hasCreateProbe, selectedFingerprint, effectiveMachineId, otherOnlineSignature])

  function handleSelectFolder(entry: WorkspaceProbeEntry, probeDetail?: WorkspaceProbeDetail) {
    setSelectedCwd(entry.path)
    const fingerprint = probeDetail?.gitRemoteFingerprint || entry.gitRemoteFingerprint || ''
    setSelectedFingerprint(fingerprint)
    setRepoManifest(buildRepoManifestFromProbe(probeDetail, entry))
    if (!name.trim() || nameAutoFilled) {
      setName(entry.name)
      setNameAutoFilled(true)
    }
    setError(null)
  }

  function handlePickDetectedRepo(entry: WorkspaceProbeEntry) {
    setAgentSelectedCwd(entry.path)
    setAgentPrompt(`帮我把本机目录 ${entry.path} 创建为项目「${entry.name}」，自动识别并绑定 Git 仓库信息（若其他在线机器有同源仓库也一并关联），并浏览代码结构写入第一篇精炼的「项目总览」知识库。`)
    setError(null)
  }

  function togglePaired(key: string) {
    setPairedKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (effectiveMode === 'agent') {
      if (!onStartAgentBootstrap || !effectiveAgentMachine || !effectiveAgentHarnessId || !agentPrompt.trim()) return
      setBusy(true)
      setError(null)
      try {
        const activeCwd = agentSelectedCwd && agentPrompt.includes(agentSelectedCwd)
          ? agentSelectedCwd
          : undefined
        await onStartAgentBootstrap({
          machineId: effectiveAgentMachine.id,
          harnessId: effectiveAgentHarnessId,
          ...(activeCwd ? { cwd: activeCwd } : {}),
          prompt: buildAgentBootstrapPrompt(agentPrompt),
        })
      } catch (caught) {
        setError(errorMessage(caught))
      } finally {
        setBusy(false)
      }
      return
    }

    const trimmedName = name.trim()
    if (!trimmedName) return
    if (effectiveMode === 'local' && !selectedCwd.trim()) {
      setError('请先在上方选择或输入一个本机目录。')
      return
    }
    if (effectiveMode === 'git' && !directRepoUrl.trim()) {
      setError('请填写 Git 仓库地址。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const initialLocations: ProjectLocationInput[] = []
      if (effectiveMode === 'local' && effectiveMachineId && selectedCwd.trim()) {
        initialLocations.push({
          machineId: effectiveMachineId,
          cwd: selectedCwd.trim(),
          mode: 'attached',
          ...(selectedFingerprint ? { gitRemoteFingerprint: selectedFingerprint } : {}),
        })
        for (const match of sameRemoteMatches) {
          if (!pairedKeys.has(match.key)) continue
          initialLocations.push({
            machineId: match.machine.id,
            cwd: match.entry.path,
            mode: 'attached',
            ...(match.entry.gitRemoteFingerprint ? { gitRemoteFingerprint: match.entry.gitRemoteFingerprint } : {}),
          })
        }
      }
      const trimmedDesc = description.trim()
      const effectiveManifest: RepoManifest | undefined =
        effectiveMode === 'local'
          ? repoManifest
          : effectiveMode === 'git' && directRepoUrl.trim()
            ? {
                primaryRemoteUrl: directRepoUrl.trim(),
                ...(directRepoBranch.trim() ? { defaultBranch: directRepoBranch.trim() } : {}),
              }
            : undefined
      const hasExtra = Boolean(trimmedDesc || effectiveManifest || initialLocations.length > 0)
      if (hasExtra) {
        await onCreate(trimmedName, {
          ...(trimmedDesc ? { description: trimmedDesc } : {}),
          ...(effectiveManifest ? { repoManifest: effectiveManifest } : {}),
          ...(initialLocations.length ? { initialLocations } : {}),
        })
      } else {
        await onCreate(trimmedName)
      }
      toast.success('项目已创建')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const showModeTabs = canAgentBootstrap || canBrowse || machines.length > 0
  const submitDisabled =
    busy ||
    (effectiveMode === 'agent'
      ? !agentPrompt.trim() || !effectiveAgentMachine || !effectiveAgentHarnessId
      : effectiveMode === 'local'
        ? !name.trim() || !selectedCwd.trim()
        : effectiveMode === 'git'
          ? !name.trim() || !directRepoUrl.trim()
          : !name.trim())

  return (
    <Modal
      title="新建项目"
      wide={canBrowse || canAgentBootstrap}
      close={() => {
        if (!busy) close()
      }}
      preventClose={busy}
    >
      <form className="dialog-body" onSubmit={(event) => void submit(event)}>
        {showModeTabs ? (
          <div className="segment-control" role="group" aria-label="创建方式">
            {canAgentBootstrap ? (
              <button
                type="button"
                className={effectiveMode === 'agent' ? 'is-active' : undefined}
                aria-pressed={effectiveMode === 'agent'}
                disabled={busy}
                onClick={() => {
                  setMode('agent')
                  setError(null)
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>让 Agent 初始化</span>
              </button>
            ) : null}
            {canBrowse ? (
              <button
                type="button"
                className={effectiveMode === 'local' ? 'is-active' : undefined}
                aria-pressed={effectiveMode === 'local'}
                disabled={busy}
                onClick={() => {
                  setMode('local')
                  setError(null)
                }}
              >
                <Folder size={13} aria-hidden="true" />
                <span>本机目录</span>
              </button>
            ) : null}
            <button
              type="button"
              className={effectiveMode === 'git' ? 'is-active' : undefined}
              aria-pressed={effectiveMode === 'git'}
              disabled={busy}
              onClick={() => {
                setMode('git')
                setError(null)
              }}
            >
              <GitBranch size={13} aria-hidden="true" />
              <span>Git 仓库</span>
            </button>
            <button
              type="button"
              className={effectiveMode === 'blank' ? 'is-active' : undefined}
              aria-pressed={effectiveMode === 'blank'}
              disabled={busy}
              onClick={() => {
                setMode('blank')
                setError(null)
              }}
            >
              <FileText size={13} aria-hidden="true" />
              <span>空白项目</span>
            </button>
          </div>
        ) : null}

        {effectiveMode === 'agent' ? (
          <div className="agent-bootstrap-panel">
            <div className={agentHarnessOptions.length > 1 ? 'repo-primary-row' : undefined}>
              <FormField className="field-block" label="执行机器">
                <SelectControl
                  label="执行机器"
                  value={effectiveAgentMachine?.id ?? ''}
                  options={agentMachineOptions}
                  disabled={busy}
                  onChange={(next) => {
                    setAgentMachineId(next)
                    setAgentHarnessId('')
                    setAgentSelectedCwd('')
                    setError(null)
                  }}
                />
              </FormField>
              {agentHarnessOptions.length > 1 ? (
                <FormField className="field-block" label="执行智能体">
                  <SelectControl
                    label="执行智能体"
                    value={effectiveAgentHarnessId}
                    options={agentHarnessOptions}
                    disabled={busy}
                    onChange={(next) => {
                      setAgentHarnessId(next)
                      setError(null)
                    }}
                  />
                </FormField>
              ) : null}
            </div>

            {detectedRepos.length > 0 ? (
              <div className="agent-repo-chips" role="group" aria-label="本机发现仓库">
                <span className="agent-repo-chips-label">点选本机仓库：</span>
                <div className="agent-repo-chips-list">
                  {detectedRepos.map((entry) => {
                    const active = agentSelectedCwd === entry.path && agentPrompt.includes(entry.path)
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        className={`agent-repo-chip${active ? ' is-active' : ''}`}
                        disabled={busy}
                        title={entry.path}
                        onClick={() => handlePickDetectedRepo(entry)}
                      >
                        <Folder size={12} aria-hidden="true" />
                        <span>{entry.name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <FormField label="告诉 Agent 要接入什么仓库或项目" htmlFor={agentPromptId} required>
              <textarea
                id={agentPromptId}
                rows={4}
                autoFocus
                value={agentPrompt}
                disabled={busy}
                onChange={(event) => {
                  setAgentPrompt(event.target.value)
                  setError(null)
                }}
                placeholder="例如：把 D:\project\forkself 建个项目并初始化知识库；或把 https://github.com/org/repo.git 拉到这台机器并建好项目"
              />
            </FormField>
          </div>
        ) : null}

        {effectiveMode === 'local' && canBrowse && onProbeWorkspace ? (
          <div className="project-import-block">
            <FormField className="field-block" label="从在线机器选择目录">
              <SelectControl
                label="从在线机器选择目录"
                value={effectiveMachineId}
                options={machineOptions}
                disabled={busy}
                onChange={(next) => {
                  setSelectedMachineId(next)
                  setSelectedCwd('')
                  setSelectedFingerprint('')
                  setRepoManifest(undefined)
                  setSameRemoteMatches([])
                  setPairedKeys(new Set())
                }}
              />
            </FormField>
            <WorkspaceDirectoryBrowser
              machine={selectedMachine}
              selectedPath={selectedCwd}
              disabled={busy}
              onProbeWorkspace={onProbeWorkspace}
              onSelectEntry={handleSelectFolder}
            />
            <div className="project-import-footer">
              {selectedCwd ? (
                <Tooltip content={selectedCwd}>
                  <span className="project-import-selected mono">
                    已选：{selectedCwd}
                    {repoManifest?.subrepos?.length ? ` · ${repoManifest.subrepos.length} 个子仓` : ''}
                  </span>
                </Tooltip>
              ) : (
                <span className="field-hint">点击上方文件夹选择项目代码目录</span>
              )}
              <Button
                variant="quiet"
                size="sm"
                disabled={busy}
                onClick={() => setShowManualPath((current) => !current)}
              >
                {showManualPath ? '收起手动路径' : '手动输入路径'}
              </Button>
            </div>
            {showManualPath ? (
              <FormField label="手动目录路径" htmlFor={manualPathId}>
                <input
                  id={manualPathId}
                  className="mono"
                  value={selectedCwd}
                  disabled={busy}
                  placeholder="机器可用目录内的绝对路径"
                  onChange={(event) => {
                    const val = event.target.value
                    setSelectedCwd(val)
                    setSelectedFingerprint('')
                    setRepoManifest(undefined)
                    if ((!name.trim() || nameAutoFilled) && val.trim()) {
                      const folder = val.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1)
                      if (folder) {
                        setName(folder)
                        setNameAutoFilled(true)
                      }
                    }
                  }}
                />
              </FormField>
            ) : null}
            {pairingLoading ? (
              <p className="field-hint" role="status">正在检测其他在线机器的同源 Git 仓库…</p>
            ) : sameRemoteMatches.length > 0 ? (
              <div className="same-remote-panel" role="group" aria-label="同源仓库自动配对">
                <span className="same-remote-heading">在其他在线机器发现同源仓库，勾选一并绑定：</span>
                {sameRemoteMatches.map((match) => (
                  <label className="same-remote-option" key={match.key}>
                    <input
                      type="checkbox"
                      checked={pairedKeys.has(match.key)}
                      disabled={busy}
                      onChange={() => togglePaired(match.key)}
                    />
                    <MachineIcon os={match.machine.os} size={14} />
                    <strong>{match.machine.name}</strong>
                    <span className="mono same-remote-path">{match.entry.path}</span>
                    {match.entry.gitBranch ? (
                      <span className="dir-meta-tag">
                        <GitBranch size={11} aria-hidden="true" />
                        <span>{match.entry.gitBranch}</span>
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {effectiveMode === 'git' ? (
          <div className="repo-primary-row">
            <FormField label="Git 仓库地址" htmlFor={directRepoUrlId} required>
              <input
                id={directRepoUrlId}
                className="mono"
                autoFocus
                value={directRepoUrl}
                disabled={busy}
                onChange={(event) => {
                  const val = event.target.value
                  setDirectRepoUrl(val)
                  if ((!name.trim() || nameAutoFilled) && val.trim()) {
                    const guessed = val.trim().replace(/\.git$/i, '').split(/[/:]/).filter(Boolean).at(-1)
                    if (guessed) {
                      setName(guessed)
                      setNameAutoFilled(true)
                    }
                  }
                  setError(null)
                }}
                placeholder="https://github.com/org/repo.git"
              />
            </FormField>
            <FormField label="默认分支" htmlFor={directRepoBranchId}>
              <input
                id={directRepoBranchId}
                className="mono"
                value={directRepoBranch}
                disabled={busy}
                maxLength={120}
                onChange={(event) => setDirectRepoBranch(event.target.value)}
                placeholder="例如 main"
              />
            </FormField>
          </div>
        ) : null}

        {effectiveMode !== 'agent' ? (
          <>
            <FormField label="项目名称" htmlFor={nameId} required>
              <input
                id={nameId}
                autoFocus={effectiveMode === 'blank'}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setNameAutoFilled(false)
                }}
                required
                disabled={busy}
                maxLength={120}
                placeholder="例如：ForkSelf"
              />
            </FormField>
            <FormField label="项目说明" htmlFor={descId}>
              <input
                id={descId}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={busy}
                maxLength={240}
                placeholder="一句话说明项目职责（选填）"
              />
            </FormField>
          </>
        ) : null}

        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" variant="primary" disabled={submitDisabled}>
            {effectiveMode === 'agent'
              ? busy ? '正在启动…' : '开始初始化'
              : busy ? '正在创建…' : '创建项目'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function AcceptInviteModal(props: {
  initialToken: string | null
  currentUserEmail?: string
  onPreview: (token: string) => Promise<InvitationPreview>
  onAccept: (token: string) => Promise<void>
  close: () => void
}) {
  return (
    <EnsureToastProvider>
      <AcceptInviteModalInner {...props} />
    </EnsureToastProvider>
  )
}

function AcceptInviteModalInner({
  initialToken,
  currentUserEmail,
  onPreview,
  onAccept,
  close,
}: {
  initialToken: string | null
  currentUserEmail?: string
  onPreview: (token: string) => Promise<InvitationPreview>
  onAccept: (token: string) => Promise<void>
  close: () => void
}) {
  const toast = useToast()
  const tokenId = useId()
  const [rawToken, setRawToken] = useState(initialToken ?? '')
  const [preview, setPreview] = useState<InvitationPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const extracted = extractInviteTokenInput(rawToken)

  useEffect(() => {
    if (initialToken) {
      setRawToken(initialToken)
      setPreview(null)
      setError(null)
    }
  }, [initialToken])

  useEffect(() => {
    if (!extracted) {
      setPreview(null)
      setLoading(false)
      return
    }
    let active = true
    setLoading(true)
    setError(null)
    const timer = window.setTimeout(() => {
      void onPreview(extracted)
        .then((result) => {
          if (active) setPreview(result)
        })
        .catch((caught) => {
          if (active) {
            setPreview(null)
            setError(errorMessage(caught))
          }
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }, 250)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [extracted, onPreview])

  const emailMismatch = Boolean(preview?.email && currentUserEmail && preview.email.toLowerCase() !== currentUserEmail.toLowerCase())

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!extracted || loading || !preview || emailMismatch) return
    setBusy(true)
    setError(null)
    try {
      await onAccept(extracted)
      toast.success(`已加入项目「${preview.project.name}」`)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="接受项目邀请"
      close={() => {
        if (!busy) close()
      }}
      preventClose={busy}
    >
      <form className="dialog-body" onSubmit={(event) => void submit(event)}>
        <FormField label="邀请链接或凭据" htmlFor={tokenId} required>
          <input
            id={tokenId}
            autoFocus={!initialToken}
            value={rawToken}
            onChange={(event) => {
              setRawToken(event.target.value)
              setPreview(null)
              setError(null)
            }}
            required
            disabled={busy}
            placeholder="粘贴完整的 #invite= 链接或邀请凭据"
          />
        </FormField>
        {loading ? <p className="field-hint" role="status">正在校验邀请凭据…</p> : null}
        {preview ? (
          <div className="invite-preview-box">
            <Ticket size={15} aria-hidden="true" />
            <div>
              <strong>项目：{preview.project.name}</strong>
              <span>
                授予权限：{roleLabels[preview.role]} ·{' '}
                {preview.permanent || !preview.expiresAt ? '永久有效' : `有效期至 ${time(preview.expiresAt)}`}
                {preview.email ? ` · 限定账号 ${preview.email}` : ''}
              </span>
            </div>
          </div>
        ) : null}
        {emailMismatch ? (
          <Notice tone="warning">该邀请限定账号邮箱 {preview?.email}，当前登录为 {currentUserEmail}。</Notice>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={close}>取消</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || loading || !extracted || !preview || emailMismatch || Boolean(error && !preview)}
          >
            {busy ? '正在加入…' : '确认加入项目'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
