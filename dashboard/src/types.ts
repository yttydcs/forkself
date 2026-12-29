import type { NodeStorageReport } from './storage-contract'
import type { GitPushPolicy, WorkspaceKind } from './workspace-contract'

export type {
  ActorRef,
  AutomationChangeSet,
  AutomationDiscoverKind,
  AutomationDraft,
  AutomationDraftDecisionInput,
  AutomationDraftDetail,
  AutomationDraftInput,
  AutomationDraftListResponse,
  AutomationDraftStatus,
  AutomationDryRunHistory,
  AutomationDryRunInput,
  AutomationDryRunOutcome,
  AutomationDryRunTrigger,
  AutomationInventory,
  AutomationInventoryItem,
  AutomationIssue,
  AutomationManifest,
  AutomationReleaseListResponse,
  AutomationReleaseRecord,
  AutomationReleaseResult,
  AutomationRepoImport,
  AutomationRollbackInput,
  AutomationSimulation,
  AutomationSummaryCard,
  AutomationTraceEntry,
  AutomationValidation,
  Case,
  CaseActionResult,
  CaseCard,
  CaseClaim,
  CaseClaimFinding,
  CaseDelegationInput,
  CaseDelegationResult,
  CaseDetailResponse,
  CaseEvent,
  CaseEventsResponse,
  CaseFact,
  CaseInboxEntry,
  CaseInboxListResponse,
  CaseListResponse,
  CaseMergeBackResult,
  CaseNodeMetrics,
  CaseStatus,
  CaseTakeoverResult,
  CaseTreeMetrics,
  CreateCaseInput,
  CreateChildCaseInput,
  DecideCaseInput,
  DecisionEvidence,
  DecisionOption,
  DecisionPacket,
  ExecutionRef,
  HandoffChildPlan,
  HandoffCaseInput,
  KernelScope,
  ListCasesParams,
  MachineDiscoverAttributes,
  ProtocolAutonomy,
  ProtocolDiscoverAttributes,
  ResidentAutomationScope,
  ScopeRef,
  ScriptDiscoverAttributes,
  UpdateMachineCaseLabelsInput,
  VersionedRef,
  VisibleProject,
} from './kernel-contract'
export {
  automationDiscoverKindLabels,
  automationDiscoverKinds,
  automationDraftStatusLabels,
  automationDraftStatuses,
  caseQueueReasonLabel,
  caseQueueReasonLabels,
  caseStatusLabels,
  caseStatuses,
  extractMachineAttributes,
  extractProtocolAttributes,
  extractScriptAttributes,
  isTerminalCaseStatus,
  kernelScopeLabels,
  kernelScopes,
  protocolAutonomyLabels,
  residentAutomationScopeLabels,
  residentAutomationScopes,
  terminalCaseStatuses,
} from './kernel-contract'
export type {
  ScriptCasePurpose,
  ScriptCreateInput,
  ScriptDetail,
  ScriptSummary,
  ScriptUpdateInput,
} from './script-contract'
export {
  isValidScriptCaseMetric,
  scriptCasePurposeCompactLabels,
  scriptCasePurposeLabels,
  scriptCasePurposes,
  scriptCasePurposeShortLabels,
} from './script-contract'
export type { NodeStorageReport } from './storage-contract'
export type {
  CreateBranchWorkspaceInput,
  CreateMainWorkspaceInput,
  CreateWorkspaceInput,
  GitPushPolicy,
  ListWorkspacesParams,
  MergeBackWorkspaceInput,
  UpdateWorkspaceInput,
  Workspace,
  WorkspaceDiffResponse,
  WorkspaceKind,
  WorkspaceMergeBackRepoResult,
  WorkspaceMergeBackResult,
  WorkspaceMergeStrategy,
  WorkspaceNonGitChange,
  WorkspaceRepoDiff,
  WorkspaceRepoSnapshot,
  WorkspaceSessionRef,
  WorkspaceStatus,
} from './workspace-contract'

export type Capabilities = {
  prompt: boolean
  interrupt: boolean
  permissions: boolean
  resume: boolean
  steer: boolean
  inspect?: boolean
  fork?: boolean
  forkAt?: boolean
}

export type Harness = {
  id: string
  name: string
  protocol: 'acp' | 'codex-app-server' | 'pi-rpc'
  pluginVersion?: string
  accountProvider?: string
  available: boolean
  reason?: string
  capabilities: Capabilities
  catalogRevision?: number
  readinessRevision?: number
}

export type MachineKind = 'node' | 'kubernetes_cluster'
export type ClusterWorkspaceStorage = 'platform' | 'pvc'
export type ClusterWorkspaceStorageAccessMode = 'rwo' | 'rwx'
export type ClusterImagePullPolicy = 'IfNotPresent' | 'Always' | 'Never'
export type ClusterWorkerPhase = 'provisioning' | 'ready' | 'busy' | 'draining' | 'error'
export type K8sNodePhase = 'provisioning' | 'ready' | 'offline' | 'revoked' | 'error'

export type ClusterMachineConfig = {
  deviceResourceId: string
  namespace: string
  image: string
  imagePullPolicy: ClusterImagePullPolicy
  controllerUrl: string
  env?: Record<string, string>
  minReplicas: number
  maxReplicas: number
  idleTtlSeconds: number
  workspaceStorage: ClusterWorkspaceStorage
  workspaceStorageAccessMode?: ClusterWorkspaceStorageAccessMode
  existingPvcName?: string
  storageClassName?: string
  storageSizeGiB?: number
  accountPoolIds?: Record<string, string>
}

export type K8sNodeConfig = {
  deviceResourceId: string
  namespace: string
  image: string
  imagePullPolicy: ClusterImagePullPolicy
  controllerUrl: string
  capacity: number
  storageClassName?: string
  storageSizeGiB: number
  env?: Record<string, string>
  generation?: number
}

export type K8sNodeStatus = {
  workloadName: string
  phase: K8sNodePhase
  relayConnected: boolean
  lastReconciledAt?: string
  lastError?: string
}

export type ClusterWorkerSummary = {
  workerId: string
  machineId?: string
  podName: string
  phase: ClusterWorkerPhase
  online: boolean
  activeSessionCount: number
  boundAccounts?: Record<string, string>
  createdAt: string
  lastActiveAt?: string
  error?: string
}

export type ClusterMachineStatus = {
  desiredReplicas: number
  readyReplicas: number
  busyReplicas: number
  provisioningReplicas: number
  relayConnected: boolean
  lastReconciledAt?: string
  lastError?: string
  workers: ClusterWorkerSummary[]
}

export type CreateClusterMachineInput = {
  name: string
  description?: string
  clusterConfig: ClusterMachineConfig
}

export type UpdateClusterMachineInput = {
  name?: string
  description?: string
  clusterConfig?: Partial<ClusterMachineConfig>
}

export type CreateK8sNodeInput = {
  name: string
  description?: string
  k8sNodeConfig: K8sNodeConfig
}

export type UpdateK8sNodeInput = {
  name?: string
  description?: string
  restart?: boolean
  k8sNodeConfig?: Partial<K8sNodeConfig>
}

export const nodeUpdateChannels = ['stable', 'dev', 'pinned'] as const
export type NodeUpdateChannel = (typeof nodeUpdateChannels)[number]
export const nodeUpdateRolloutModes = ['manual', 'auto_when_idle'] as const
export type NodeUpdateRolloutMode = (typeof nodeUpdateRolloutModes)[number]
export const nodeSelfUpdateModes = ['binary', 'container', 'disabled'] as const
export type NodeSelfUpdateMode = (typeof nodeSelfUpdateModes)[number]
export const machineUpdateStates = ['idle', 'pending', 'downloading', 'restarting', 'failed'] as const
export type MachineUpdateState = (typeof machineUpdateStates)[number]

export type NodeUpdateSettingsInput = {
  channel: NodeUpdateChannel
  targetVersion: string
  releaseSourceUrl: string
  rolloutMode: NodeUpdateRolloutMode
  requireIdle: boolean
  defaultWorkerImage: string
  autoCheck: boolean
  checkIntervalMinutes: number
  autoSetTarget: boolean
}

export type NodeUpdateSettings = NodeUpdateSettingsInput & {
  lastCheckedAt?: string
  lastCheckError?: string
  latestAvailableVersion?: string
}

export type AttachmentQuotaSettings = {
  maxAssetBytes: number
  maxAccountBytes: number
  maxAssets: number
}

export type SystemSettings = {
  version: number
  updatedAt?: string
  nodeUpdate: NodeUpdateSettings
  attachmentQuota?: AttachmentQuotaSettings
}

export type SaveSystemSettingsInput = {
  expectedVersion: number
  nodeUpdate: NodeUpdateSettingsInput
  attachmentQuota?: AttachmentQuotaSettings
}

export type NodeReleaseArtifact = {
  filename: string
  size: number
  sha256: string
}

export type NodeReleaseSummary = {
  version: string
  channel?: string
  commit?: string
  builtAt?: string
  source?: string
  artifacts: Record<string, NodeReleaseArtifact>
}

export type NodeReleasesResponse = {
  releases: NodeReleaseSummary[]
  targetVersion: string
}

export type SyncNodeReleaseInput = {
  version?: string
  channel?: NodeUpdateChannel | string
  sourceUrl?: string
}

export type UpdateMachineInput = {
  version?: string
  force?: boolean
}

export type UpdateMachineResult = {
  ok: boolean
  machine?: Machine
  commandId?: string
  version?: string
}

export type UpdateMachinesBatchInput = {
  machineIds?: string[]
  version?: string
  force?: boolean
}

export type UpdateMachinesBatchItem = {
  machineId: string
  machineName?: string
  status?: string
  commandId?: string
  version?: string
  error?: string
}

export type UpdateMachinesBatchResult = {
  targetVersion?: string
  queued: string[]
  skipped: Array<{ machineId: string; reason?: string }>
  failed: Array<{ machineId: string; error?: string }>
  results?: UpdateMachinesBatchItem[]
}

export type Machine = {
  id: string
  ownerId?: string
  kind?: MachineKind
  name: string
  description?: string
  metadataVersion?: number
  os: string
  arch: string
  version: string
  nodeChannel?: string
  nodeCommit?: string
  buildTime?: string
  selfUpdateMode?: NodeSelfUpdateMode
  selfUpdate?: boolean
  updateStatus?: MachineUpdateState
  updateTargetVersion?: string
  updateError?: string
  instanceId: string
  capacity: number
  roots: string[]
  harnesses: Harness[]
  lastSeen: string
  online: boolean
  revoked: boolean
  caseLabels?: string[]
  caseExecutionVersion?: number
  resourceSync?: boolean
  accountSync?: boolean
  sessionConfig?: boolean
  sessionMcp?: boolean
  nativeFork?: boolean
  machineSettings?: boolean
  workspaceProbe?: boolean
  aibRuntime?: boolean
  cloudSkills?: boolean
  nodeStorage?: boolean
  storage?: NodeStorageReport
  storageRelay?: { connected: boolean }
  settingsVersion?: number
  resources?: MachineResources
  remoteRelay?: { connected: boolean; protocolVersion: 1 }
  clusterConfig?: ClusterMachineConfig
  clusterStatus?: ClusterMachineStatus
  k8sNodeConfig?: K8sNodeConfig
  k8sNodeStatus?: K8sNodeStatus
}

export type MachineResources = { cpuModel?: string; logicalCpuCount?: number; totalMemoryBytes?: number; availableMemoryBytes?: number; sampledAt: string }
export type MachineSettingsInput = { capacity: number; expectedVersion: number; expectedInstanceId: string }
export type MachineSettingsOperation = {
  id: string
  machineId: string
  instanceId: string
  status: 'pending' | 'succeeded' | 'failed' | 'expired'
  requestedCapacity: number
  createdAt: string
  expiresAt: string
  result?: { capacity: number; settingsVersion: number }
  error?: string
  errorCode?: string
}

export const sessionStatuses = ['opening', 'idle', 'running', 'waiting_permission', 'closing', 'closed', 'error', 'interrupted', 'disconnected'] as const
export type SessionStatus = typeof sessionStatuses[number]
export type SessionRole = '' | 'delegate' | 'superagent'
export type SessionShareScope = 'project' | 'public'
export type SessionShareAudience = 'all' | 'members'
export type SessionSharePermission = 'read' | 'write'
export type SessionShareContentMode = 'snapshot' | 'live'
export type SessionSharedAccess = {
  shareId: string
  permission: SessionSharePermission
  contentMode: SessionShareContentMode
  upToSequence?: number
}
export type SessionShare = {
  id: string
  sessionId: string
  projectId?: string
  ownerId: string
  scope: SessionShareScope
  audience?: SessionShareAudience
  memberIds?: string[]
  permission: SessionSharePermission
  contentMode: SessionShareContentMode
  upToSequence?: number
  permanent?: boolean
  expiresAt?: string
  unlimitedViews?: boolean
  maxViews?: number
  viewCount: number
  shareToken?: string
  createdAt: string
  revokedAt?: string
}
export type SessionShareInput = {
  scope: SessionShareScope
  audience?: SessionShareAudience
  memberIds?: string[]
  permission: SessionSharePermission
  contentMode: SessionShareContentMode
  upToSequence?: number
  permanent?: boolean
  expiresInSeconds?: number
  unlimitedViews?: boolean
  maxViews?: number
}
export type SessionViewerRole = 'owner' | 'write' | 'read'
export type PresenceViewer = {
  key: string
  userId?: string
  name: string
  avatar?: string
  isAnonymous?: boolean
  role: SessionViewerRole
  lastSeenAt: string
  focusSequence?: number
}
export type PublicShareOpenResult = PublicSharePollResult & {
  share: SessionShare
  viewToken: string
  me: PresenceViewer
}
export type PublicSharePollResult = {
  session: Session
  events: SessionEvent[]
  nextSequence: number
  hasEarlier?: boolean
  partialTurn?: boolean
  hasMore?: boolean
  viewers: PresenceViewer[]
}
export type SessionContextUsage = {
  usedTokens: number
  contextWindow?: number
  inputTokens?: number
  cachedTokens?: number
  outputTokens?: number
  totalTokens?: number
  updatedAt?: string
}
export type HandoffMode = 'handoff' | 'branch'
export type Session = {
  id: string
  ownerId?: string
  ownerName?: string
  shared?: boolean
  sharedAccess?: SessionSharedAccess
  projectId?: string
  modelId?: string
  configOptions?: Record<string, string>
  configState?: 'confirmed' | 'unknown'
  machineId: string
  harnessId: string
  cwd: string
  title: string
  status: SessionStatus
  nativeSessionId?: string
  capabilities: Capabilities
  createdAt: string
  updatedAt: string
  archivedAt?: string
  hibernated?: boolean
  platformArchived?: boolean
  archiveUpdatedAt?: string
  lastResultSequence?: number
  lastSequence?: number
  role?: SessionRole
  residentAgentId?: string
  residentManagement?: boolean
  residentManagementRestricted?: boolean
  accountFailureHold?: boolean
  residentEpoch?: number
  residentScope?: ResidentAgentScope
  queuedInboxCount?: number
  circuitBroken?: boolean
  caseId?: string
  caseAttempt?: number
  caseRole?: string
  parentSessionId?: string
  delegationDepth?: number
  routedCrossMachine?: boolean
  handoffFromSessionId?: string
  handoffUpToSequence?: number
  handoffMode?: HandoffMode
  nativeBranch?: boolean
  contextUsage?: SessionContextUsage
  workspaceId?: string
  workspaceName?: string
  workspaceKind?: WorkspaceKind
  workspaceOriginPath?: string
  workspaceBranch?: string
  worktree?: boolean
  worktreeBranch?: string
  autoApprove?: boolean
  error?: string
}

export type SessionEvent = {
  eventId: string
  sessionId: string
  sequence: number
  type: string
  text?: string
  data?: Record<string, unknown>
  createdAt: string
}

export type MessageAttachment = {
  assetId: string
  markdown?: { sourceEventId?: string; images: MessageAttachment[] }
  name?: string
  mediaType?: string
  size?: number
  previewable?: boolean
}
export type ComposerAttachmentItem = {
  localId: string
  /** The upload destination, independent of later changes to the draft's project. */
  projectId?: string
  name: string
  mediaType: string
  size: number
  previewUrl?: string
  status: 'uploading' | 'ready' | 'error'
  error?: string
  assetId?: string
  previewable?: boolean
  file?: File
}

export type MessageReferenceKind = 'session' | 'memory' | 'table' | 'device' | 'machine' | 'file' | 'drive_file'
export type ResourceReferenceKind = MessageReferenceKind
export type ResourceReference = { kind: ResourceReferenceKind; id: string; sublabel?: string }
export type MessageReference = {
  kind: MessageReferenceKind
  id: string
  label?: string
  sublabel?: string
}
export type InboxEventKind = 'user' | 'agent_message' | 'session_watch' | 'schedule' | 'connector'
export type InboxEventItem = {
  id?: string
  kind: InboxEventKind
  source?: string
  senderName?: string
  text?: string
  summary?: string
  references?: MessageReference[]
  attachments?: MessageAttachment[]
  createdAt?: string
}
export type DelegationStartedData = {
  childSessionId: string
  title: string
  machineId: string
  machineName: string
  harnessId: string
  modelId?: string
  cwd?: string
  routedCrossMachine?: boolean
  worktree?: boolean
  worktreeBranch?: string
}
export type ResourceActivityKind =
  | 'table'
  | 'memory'
  | 'script'
  | 'script_run'
  | 'file'
  | 'drive_file'
  | 'event'
  | 'channel_message'
  | 'session'
export type ResourceActivityAction =
  | 'created'
  | 'updated'
  | 'written'
  | 'ran'
  | 'uploaded'
  | 'sent'
  | 'deleted'
  | 'found'
export type ResourceActivityData = {
  resourceKind: ResourceActivityKind
  action: ResourceActivityAction
  resourceId: string
  title: string
  scope?: string
  projectId?: string
  meta?: Record<string, unknown>
}
export type HandoffFromData = {
  id: string
  title: string
  harnessId?: string
  upToSequence?: number
  mode?: HandoffMode
}
export type SessionInboxItem = {
  id: string
  attachments?: MessageAttachment[]
  scheduledOnly?: boolean
  kind: string
  text: string
  source?: string
  senderName?: string
  createdAt: string
}

export type SendMessageResult = {
  queuedAttachments?: MessageAttachment[]
  mode?: 'steer' | 'interrupt_and_send'
  commandId?: string
  queued?: boolean
  envelopeId?: string
}

type SessionOpenOptions = {
  harnessId: string
  mcpResourceIds?: string[]
  resumeSessionId?: string
  projectId?: string
  modelId?: string
  configOptions?: Record<string, string>
  handoffFromSessionId?: string
  handoffUpToSequence?: number
  handoffMode?: HandoffMode
  worktree?: boolean
  autoApprove?: boolean
  automationScopes?: string[]
  automationTargetScope?: 'personal' | 'project' | 'global'
}
export type OpenSession = SessionOpenOptions & { title: string } & (
  { machineId: string; cwd: string; workspaceId?: string } |
  { workspaceId: string; machineId?: string; cwd?: string }
)
export type CreateSessionInput = OpenSession
export type MessageInput = {
  text: string
  modelId?: string
  skillIds?: string[]
  cloudSkillIds?: string[]
  configOptions?: Record<string, string>
  references?: ResourceReference[]
  attachments?: MessageAttachment[]
  queueIfBusy?: boolean
  steer?: boolean
  autoApprove?: boolean
}
export type StartConversationInput = SessionOpenOptions & { machineId: string; cwd: string; workspaceId?: string; title?: string }
export type PermissionOption = { id: string; name: string; kind?: string }
export type PermissionRequest = { requestId: string; title: string; options: PermissionOption[]; details?: Record<string, unknown> }

export type User = { id: string; email: string; name: string; avatar?: string; isSiteAdmin?: boolean }
export type AuthUser = User
export type AuthStatus = { setupRequired: boolean; registration: 'invitation'; loginMethods: 'password'[] }
export type AuthResponse = { user: User; csrfToken: string }
export type BrowserSession = {
  id: string
  deviceName: string
  current: boolean
  createdAt: string
  lastActiveAt: string
  expiresAt: string
  rememberMe: boolean
}
export type AccountInput = { email: string; name: string; password: string; rememberMe?: boolean }
export type RegisterInput = AccountInput & { inviteToken: string }
export type ProjectRole = 'owner' | 'admin' | 'editor' | 'viewer'
export type InvitationRole = Exclude<ProjectRole, 'owner'>
export type RepoManifestSubrepo = { relPath: string; remoteUrl?: string; defaultBranch?: string }
export type RepoManifest = { primaryRemoteUrl?: string; defaultBranch?: string; subrepos?: RepoManifestSubrepo[] }
export type ProjectBoundDeviceMode = 'read_only' | 'ask' | 'allow'
export type ProjectBoundDevice = {
  deviceId: string
  ownerId?: string
  ownerName?: string
  mode: ProjectBoundDeviceMode
  addedAt?: string
  name?: string
  type?: import('./device-resource-contract').DeviceType
  endpoint?: string
  namespace?: string
}

export const residentAgentScopes = ['system', 'project', 'personal'] as const
export type ResidentAgentScope = (typeof residentAgentScopes)[number]

export const residentAgentRoleKinds = ['router', 'specialist', 'healer'] as const
export type ResidentAgentRoleKind = (typeof residentAgentRoleKinds)[number]

export const residentAgentRoleKindLabels: Record<ResidentAgentRoleKind, string> = {
  router: '路由分发',
  specialist: '领域专家',
  healer: '排障自愈',
}

export const residentAgentRoleKindShortLabels: Record<ResidentAgentRoleKind, string> = {
  router: '路由',
  specialist: '专家',
  healer: '自愈',
}

export type ResidentAgentBoundDevice = {
  deviceId: string
  mode: ProjectBoundDeviceMode
  addedAt?: string
  name?: string
  type?: import('./device-resource-contract').DeviceType
  endpoint?: string
  namespace?: string
}

export type ResidentMemoryAccess = {
  memoryLibraryBindings?: Array<{ libraryId: string; mode: 'read' | 'write' }>
  personalMemoryWrite?: boolean
}

export type ResidentAgent = ResidentMemoryAccess & {
  id: string
  scope: ResidentAgentScope
  projectId?: string
  ownerId: string
  parentAgentId?: string
  name: string
  description?: string
  roleKind: ResidentAgentRoleKind
  instructions?: string
  enabled: boolean
  sortOrder: number
  machineId?: string
  cwd?: string
  harnessId?: string
  modelId?: string
  configOptions?: Record<string, string>
  defaultWorktree?: boolean
  boundDevices?: ResidentAgentBoundDevice[]
  automationScopes?: string[]
  restrictedAutomation?: boolean
  epoch: number
  activeSessionId?: string
  activeSessionStatus?: string
  queuedInboxCount?: number
  circuitBroken?: boolean
  createdAt: string
  updatedAt: string
}

export type CreateResidentAgentInput = ResidentMemoryAccess & {
  bindSessionId?: string
  scope: ResidentAgentScope
  projectId?: string
  parentAgentId?: string
  name: string
  description?: string
  roleKind: ResidentAgentRoleKind
  instructions?: string
  enabled?: boolean
  sortOrder?: number
  machineId?: string
  cwd?: string
  harnessId?: string
  modelId?: string
  configOptions?: Record<string, string>
  defaultWorktree?: boolean
  boundDevices?: Array<{ deviceId: string; mode: ProjectBoundDeviceMode }>
  automationScopes?: string[]
  openSession?: boolean
}

export type UpdateResidentAgentInput = ResidentMemoryAccess & {
  parentAgentId?: string
  name?: string
  description?: string
  roleKind?: ResidentAgentRoleKind
  instructions?: string
  enabled?: boolean
  sortOrder?: number
  machineId?: string
  cwd?: string
  harnessId?: string
  modelId?: string
  configOptions?: Record<string, string>
  defaultWorktree?: boolean
  boundDevices?: Array<{ deviceId: string; mode: ProjectBoundDeviceMode }>
  automationScopes?: string[] | null
}

export type RolloverResidentAgentInput = {
  note?: string
  expectedEpoch?: number
}
export type ProjectLocationMode = '' | 'attached' | 'managed'
export type ProjectLocationSyncStatus = 'idle' | 'syncing' | 'ready' | 'failed'
export type ProjectTimer = {
  id: string
  executionMode: 'wake' | 'isolated' | 'child'
  context?: string
  lastSessionId?: string
  projectId: string
  targetKind: 'session' | 'resident_agent'
  targetId: string
  message: string
  status: 'active' | 'paused' | 'canceled' | 'completed' | 'disabled'
  cron?: string
  tz?: string
  at?: string
  nextFireAt?: string
  lastFiredAt?: string
  createdAt: string
  updatedAt: string
}

export type ProjectTimerAction = 'pause' | 'resume' | 'cancel'

export type Project = {
  id: string
  name: string
  description?: string
  isPersonal?: boolean
  defaultMachineId?: string
  defaultHarnessId?: string
  defaultModelId?: string
  defaultAutoApprove?: boolean
  defaultWorktree?: boolean
  gitPushPolicy?: GitPushPolicy
  superAgentSessionId?: string
  gitCredentialId?: string
  gitCredentialIds?: Record<string, string>
  repoManifest?: RepoManifest
  memoryLibraryIds?: string[]
  memoryLibraryWriteIds?: string[]
  accountPoolIds?: Record<string, string>
  ownerId: string
  createdAt: string
  updatedAt: string
  myRole: ProjectRole
}
export type Member = { user: User; role: ProjectRole; joinedAt: string }
export type ProjectMember = Member
export type ProjectLocation = {
  id: string
  projectId: string
  machineId: string
  machineName?: string
  machineOwnerId?: string
  machineOwnerName?: string
  cwd: string
  name?: string
  mode?: ProjectLocationMode
  gitRemoteFingerprint?: string
  syncStatus?: ProjectLocationSyncStatus
  lastSyncedAt?: string
  syncError?: string
  createdAt: string
}
export type ProjectLocationInput = {
  machineId: string
  cwd?: string
  name?: string
  mode?: 'attached' | 'managed'
  gitRemoteFingerprint?: string
}
export type ProjectTemplateId = 'blank' | 'software' | 'hardware' | 'research-ops'

export type CreateProjectInput = {
  name: string
  description?: string
  templateId?: ProjectTemplateId
  gitCredentialId?: string
  gitCredentialIds?: Record<string, string>
  gitPushPolicy?: GitPushPolicy
  repoManifest?: RepoManifest
  memoryLibraryIds?: string[]
  memoryLibraryWriteIds?: string[]
  initialLocations?: ProjectLocationInput[]
}
export type UpdateProjectInput = {
  name?: string
  description?: string
  defaultMachineId?: string
  defaultHarnessId?: string
  defaultModelId?: string
  defaultAutoApprove?: boolean
  defaultWorktree?: boolean
  gitPushPolicy?: GitPushPolicy
  superAgentSessionId?: string
  gitCredentialId?: string
  gitCredentialIds?: Record<string, string>
  repoManifest?: RepoManifest
  memoryLibraryIds?: string[]
  memoryLibraryWriteIds?: string[]
  boundDevices?: ProjectBoundDevice[]
  accountPoolIds?: Record<string, string>
}
export type ProjectPatchInput = UpdateProjectInput

export type GitDiffFile = {
  path: string
  status: string
  additions?: number
  deletions?: number
}
export type GitDiffResponse = {
  cwd: string
  isGitRepo: boolean
  branch?: string
  worktree?: boolean
  files: GitDiffFile[]
  diff: string
  truncated?: boolean
}
export type Invitation = {
  id: string
  projectId: string
  role: InvitationRole
  email?: string
  createdAt: string
  expiresAt?: string
  permanent?: boolean
  maxUses?: number
  unlimitedUses?: boolean
  usedCount: number
  inviteToken?: string
  usedAt?: string
  revokedAt?: string
}
export type ProjectInvitation = Invitation
export type InvitationInput = {
  role: InvitationRole
  email?: string
  permanent?: boolean
  expiresInSeconds?: number
  unlimitedUses?: boolean
  maxUses?: number
}
export type CreatedInvitation = { invitation: Invitation; inviteToken: string }
export type InvitationPreview = {
  project: { id: string; name: string }
  role: InvitationRole
  email?: string
  expiresAt?: string
  permanent?: boolean
  maxUses?: number
  unlimitedUses?: boolean
  usedCount?: number
}
export type ProjectDetail = {
  project: Project
  members: Member[]
  locations: ProjectLocation[]
  invitations?: Invitation[]
  boundDevices?: ProjectBoundDevice[]
  memoryLibraries?: import('./memory-contract').MemoryScopeInfo[]
}

export type WorkspaceProbeEntry = {
  name: string
  path: string
  isGitRepo?: boolean
  gitBranch?: string
  gitRemoteUrl?: string
  gitRemoteFingerprint?: string
  dirtyCount?: number
  hasAgentsMd?: boolean
  skillCount?: number
}
export type WorkspaceProbeSubrepo = {
  relPath: string
  gitBranch?: string
  gitRemoteUrl?: string
  dirtyCount?: number
}
export type WorkspaceProbeWorktree = { path: string; branch?: string }
export type WorkspaceProbeSkill = { name: string; path: string }
export type WorkspaceProbeDetail = {
  isGitRepo?: boolean
  gitBranch?: string
  gitRemoteUrl?: string
  gitRemoteFingerprint?: string
  dirtyCount?: number
  subrepos?: WorkspaceProbeSubrepo[]
  worktrees?: WorkspaceProbeWorktree[]
  localFiles?: {
    instructionFiles?: string[]
    skills?: WorkspaceProbeSkill[]
    mcpFiles?: string[]
  }
}
export type WorkspaceProbeResponse = {
  roots: string[]
  currentCwd?: string
  entries: WorkspaceProbeEntry[]
  workspace?: WorkspaceProbeDetail
}

export type WorkspaceFileEntry = {
  path: string
  isDir: boolean
}
export type WorkspaceFilesResponse = {
  cwd: string
  files: WorkspaceFileEntry[]
  truncated?: boolean
}

export type InspectKind = 'catalog' | 'native_sessions' | 'native_session' | 'account'
export type InspectRefreshPolicy = 'auto' | 'force'
export type InspectInput = {
  kind: InspectKind
  cwd: string
  projectId?: string
  cursor?: string
  nativeSessionId?: string
  limit?: number
  refreshPolicy?: InspectRefreshPolicy
  forceRefresh?: boolean
  modelId?: string
  sessionId?: string
  warmCluster?: boolean
}
export type InspectCapabilities = { models: boolean; skills: boolean; commands: boolean; nativeSessions: boolean; nativeHistory: boolean; modelSelection: boolean; account?: boolean }
export type NativeConfigOption = { id: string; name: string; category?: string; type: 'select'; currentValue: string; options: { value: string; name: string; description?: string }[] }
export type CatalogActivity = 'idle' | 'refreshing' | 'awaiting_worker' | 'awaiting_credentials' | 'failed'
export type CatalogErrorCode = 'auth_required' | 'startup_failed' | 'timeout' | 'unsupported' | 'model_unavailable'
export type CatalogStatus = {
  state: 'unloaded' | 'ready' | 'stale'
  activity?: CatalogActivity
  errorCode?: CatalogErrorCode
  revision?: number
  modelId?: string
  fetchedAt?: string
  lastAttemptAt?: string
  error?: string
}
export type Model = { id: string; name: string; description?: string; isDefault?: boolean; hidden?: boolean; configOptions?: NativeConfigOption[] }
export type HarnessModel = Model
export type Token = {
  id: string
  kind: 'skill' | 'command' | 'mention'
  prefix: string
  name: string
  description?: string
  insertText: string
  badge?: string
  source?: 'native' | 'cloud'
}
export type HarnessToken = Token
export type NativeSession = { id: string; title: string; cwd: string; updatedAt?: string }
export type NativeSessionDetail = NativeSession & { messages: { role: 'user' | 'assistant'; text: string }[] }
export type InspectResult = { kind: InspectKind; capabilities: InspectCapabilities; models?: Model[]; tokens?: Token[]; nativeSessions?: NativeSession[]; nativeSession?: NativeSessionDetail; nextCursor?: string; warnings?: string[]; configOptions?: NativeConfigOption[]; catalog?: CatalogStatus; harnessKey?: string; account?: import('./native-account-contract').NativeAccount }
export type Operation = { id: string; machineId: string; harnessId: string; projectId?: string; kind: InspectKind; status: 'pending' | 'succeeded' | 'failed' | 'expired' | 'cancelled'; createdAt: string; expiresAt: string; result?: InspectResult; error?: string }
