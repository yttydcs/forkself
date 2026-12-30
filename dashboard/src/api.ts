import type { MessageAttachment, ProjectTimer, ProjectTimerAction } from './types'
import { parsePreviewPlugin, parsePreviewPluginDetail, parsePreviewPlugins, PreviewPluginContractError } from './preview-plugin-contract'
import { parsePreviewSessionList, parsePreviewSessionResult, PreviewSessionContractError } from './preview-session-contract'
import type { CreatePreviewSessionInput, PreviewSession, UpdatePreviewSessionInput } from './preview-session-contract'
import {
  machineUpdateStates,
  nodeSelfUpdateModes,
  nodeUpdateChannels,
  nodeUpdateRolloutModes,
  residentAgentRoleKinds,
  residentAgentScopes,
  sessionStatuses,
} from './types'
import {
  KernelContractError,
  parseAutomationDraft,
  parseAutomationDraftDetail,
  parseAutomationDraftListResponse,
  parseAutomationInventory,
  parseAutomationReleaseListResponse,
  parseAutomationReleaseResult,
  parseAutomationSimulation,
  parseAutomationValidation,
  parseCaseActionResult,
  parseCaseCard,
  parseCaseDelegationResult,
  parseCaseDetailResponse,
  parseCaseEventsResponse,
  parseCaseInboxListResponse,
  parseCaseListResponse,
  parseCaseMergeBackResult,
  parseCaseTakeoverResult,
  parseVisibleProjectsResponse,
} from './kernel-contract'
import type {
  AutomationDiscoverKind,
  AutomationDraft,
  AutomationDraftDecisionInput,
  AutomationDraftDetail,
  AutomationDraftInput,
  AutomationDraftListResponse,
  AutomationDraftStatus,
  AutomationDryRunInput,
  AutomationInventory,
  AutomationReleaseListResponse,
  AutomationReleaseResult,
  AutomationRollbackInput,
  AutomationSimulation,
  AutomationValidation,
  Case,
  CaseActionResult,
  CaseDelegationInput,
  CaseDelegationResult,
  CaseDetailResponse,
  CaseEventsResponse,
  CaseInboxListResponse,
  CaseListResponse,
  CaseMergeBackResult,
  CaseTakeoverResult,
  CreateCaseInput,
  CreateChildCaseInput,
  DecideCaseInput,
  HandoffCaseInput,
  KernelScope,
  ListCasesParams,
  UpdateMachineCaseLabelsInput,
  VisibleProject,
} from './kernel-contract'
import { NativeAccountContractError, parseNativeAccountInspection } from './native-account-contract'
import { authTransactionId, openAuthSync } from './auth-sync'
import { parseAssetResponse, parseAssets, parseConfigurationDetail, parseConfigurationResponse, parseConfigurations, parseResourceDeleted, ResourceContractError } from './resource-contract'
import type { Asset, ConfigurationInput, LibraryLimits } from './resource-contract'
import {
  CloudSkillContractError,
  parseCloudSkillDetailResponse,
  parseCloudSkillsResponse,
  parseOfficialSkillsCheckResponse,
  parseParsedCloudSkillZip,
} from './cloud-skill-contract'
import type { CloudSkillDetail, CloudSkillLimits, CloudSkillSummary, CloudSkillWriteInput, OfficialSkillsCheckResult, OfficialSkillUpdate, ParsedCloudSkillZip } from './cloud-skill-contract'
import {
  parseGoogleOAuthAuthorizeResult,
  parseGoogleOAuthExchangeResult,
  parseMirrorPublication,
  parseNodeStorageReport,
  parseStorageDevice,
  parseStorageDirectoryListing,
  parseStorageDriverDescriptor,
  parseStorageEntry,
  parseStorageImplementation,
  parseStorageList,
  parseStorageOverview,
  parseStoragePolicy,
  parseStorageTextDocument,
  parseStorageVolume,
  storageContentUrl,
  StorageContractError,
} from './storage-contract'
import type {
  GoogleOAuthAuthorizeInput,
  GoogleOAuthExchangeInput,
  MirrorPublicationInput,
  RegisterDriveSkillInput,
  StorageDeviceInput,
  StorageImplementationInput,
  StoragePolicyInput,
  StorageScope,
  StorageUploadOptions,
  StorageVolumeInput,
} from './storage-contract'
import { parseConfigurationSyncState } from './configuration-sync-contract'
import type { ConfigurationSyncSelection } from './configuration-sync-contract'
import { ConfigurationVariablesContractError, parseConfigurationVariablesResponse } from './configuration-variables-contract'
import type { SaveConfigurationVariablesInput } from './configuration-variables-contract'
import { deviceTypes, isPluginAccountProvider, parseCredentialDetail, parseCredentialResponse, parseCredentialSecret, parseCredentials, parseDeviceDetail, parseDeviceResponse, parseDevices, parseSubscriptionDetail, parseSubscriptionResponse, parseSubscriptions } from './device-resource-contract'
import type { CredentialInput, DeviceInput, SubscriptionInput } from './device-resource-contract'
import {
  AccountSyncContractError,
  parseAccountPoolResponse,
  parseAccountPoolsResponse,
  parseAccountSyncBindings,
  parseAccountSyncClearResponse,
  parseAccountSyncOperationResponse,
  parseAccountSyncPushResponse,
  parseBindAccountPoolResponse,
} from './account-sync-contract'
import type {
  AccountPool,
  AccountSyncClearResponse,
  AccountSyncOperation,
  AccountSyncPullInput,
  AccountSyncPushInput,
  AccountSyncPushResponse,
  AccountSyncTarget,
  BindAccountPoolInput,
  BindAccountPoolResponse,
  CreateAccountPoolInput,
  MachineAccountBinding,
  UpdateAccountPoolInput,
} from './account-sync-contract'
import {
  MemoryContractError,
  parseAccountTokensResponse,
  parseCreatedMemoryToken,
  parseMemoryDeleteResponse,
  parseMemoryHistoryResponse,
  parseMemoryIndexResponse,
  parseMemoryItemResponse,
  parseMemoryItemsResponse,
  parseMemoryLibraryDeleteResponse,
  parseMemoryLibraryResponse,
  parseMemoryScopeInfo,
  parseMemoryScopesResponse,
  parseMemorySearchResponse,
  parseMemoryTokenResponse,
  parseMemoryTreeResponse,
} from './memory-contract'
import type {
  MemoryCreateInput,
  MemoryDeleteInput,
  MemoryIndexInput,
  MemoryLibrary,
  MemoryLibraryCreateInput,
  MemoryLibraryUpdateInput,
  MemoryListInput,
  MemoryRestoreInput,
  MemoryScopeInfo,
  MemorySearchInput,
  MemoryTokenCreateInput,
  MemoryTreeInput,
  MemoryUpdateInput,
} from './memory-contract'
import { parseSyncOperation } from './resource-sync-contract'
import {
  MessageContractError,
  parseChannelSendRecord,
  parseEmailActionConfirmResult,
  parseEmailActionPreview,
  parseEventDelivery,
  parseEventSource,
  parseEventSubscription,
  parseEventTrace,
  parseIdentityBinding,
  parseIdentityBindingChallenge,
  parseMessageBatchRun,
  parseMessageChannel,
  parseMessageInteraction,
  parseMessageRoute,
  parseMessageTopology,
  parseMessageWorkItem,
  parsePlatformEvent,
  parseRespondInteractionResult,
  parseStandardTableResult,
} from './message-contract'
import type {
  ChannelCreateInput,
  ChannelSendRecord,
  ChannelTestInput,
  ChannelUpdateInput,
  CreateEventSourceInput,
  CreateEventSubscriptionInput,
  CreateIdentityBindingChallengeInput,
  CreateIdentityBindingInput,
  CreateMessageRunInput,
  EmailActionConfirmResult,
  EmailActionPreview,
  EmitEventInput,
  EventDelivery,
  EventSource,
  EventSourcePermissions,
  EventSubscription,
  EventTraceResponse,
  IdentityBinding,
  IdentityBindingChallenge,
  InteractionListResponse,
  MessageBatchRun,
  MessageChannel,
  MessageRoute,
  MessageRouteInput,
  MessageScope,
  MessageTopologyResponse,
  MessageWorkItem,
  PlatformEvent,
  RespondInteractionInput,
  RespondInteractionResult,
  UpdateEventSourceInput,
  UpdateEventSubscriptionInput,
} from './message-contract'
import {
  ScriptContractError,
  parseScriptDetail,
  parseScriptDetailResponse,
  parseScriptRun,
  parseScriptRunLogsResponse,
  parseScriptSummary,
} from './script-contract'
import type {
  ScriptCreateInput,
  ScriptDetail,
  ScriptDetailResponse,
  ScriptRun,
  ScriptRunInput,
  ScriptRunLogsResponse,
  ScriptScope,
  ScriptSummary,
  ScriptUpdateInput,
} from './script-contract'
import {
  TableContractError,
  parsePublicTableShareOpenResult,
  parseTableColumn,
  parseTableDetailResponse,
  parseTablePresenceViewer,
  parseTableQueryResponse,
  parseTableRowDetailResponse,
  parseTableShare,
  parseTableSnapshot,
  parseTableSummary,
} from './table-contract'
import type {
  CreateTableInput,
  PublicTableShareOpenResult,
  TableColumn,
  TableColumnInput,
  TableDetailResponse,
  TablePresenceInput,
  TablePresenceViewer,
  TableQueryInput,
  TableQueryResponse,
  TableRowDetailResponse,
  TableRowPatchInput,
  TableScope,
  TableShare,
  TableShareInput,
  TableSnapshot,
  TableSummary,
  UpdateTableInput,
} from './table-contract'
import { parseModelPreferences } from './model-preference-contract'
import { MachineSettingsContractError, parseMachineResources, parseMachineSettingsOperation } from './machine-settings-contract'
import type { MachineSettingsInput, MachineSettingsOperation } from './types'
import { RemoteContractError, parseRemoteSettings, parseRemoteSessionResponse, parseRemoteSessions, parseRemoteDeleted, parseRemoteOperation, parseRemoteAttach, remoteObject, remoteInteger, remoteId, remoteTransportAllowed } from './remote-contract'
import type { RemoteBinding, RemoteOpenInput, RemoteQueryInput, RemoteActionInput } from './remote-contract'
import {
  WorkspaceContractError,
  gitPushPolicies,
  parseWorkspaceDeleteResponse,
  parseWorkspaceDiffResponse,
  parseWorkspaceMergeBackResult,
  parseWorkspaceResponse,
  parseWorkspacesResponse,
  workspaceKinds,
} from './workspace-contract'
import type {
  CreateWorkspaceInput,
  ListWorkspacesParams,
  MergeBackWorkspaceInput,
  UpdateWorkspaceInput,
  Workspace,
  WorkspaceDiffResponse,
  WorkspaceMergeBackResult,
} from './workspace-contract'
import type { AccountInput, AuthResponse, AuthStatus, AttachmentQuotaSettings, BrowserSession, Capabilities, CatalogActivity, CatalogErrorCode, CatalogStatus, ClusterMachineConfig, ClusterMachineStatus, ClusterWorkerSummary, CreateClusterMachineInput, CreateK8sNodeInput, CreatedInvitation, CreateProjectInput, CreateResidentAgentInput, CreateSessionInput, GitDiffFile, GitDiffResponse, HandoffMode, Harness, InspectCapabilities, InspectInput, InspectKind, InspectResult, Invitation, InvitationInput, InvitationPreview, InvitationRole, K8sNodeConfig, K8sNodeStatus, Machine, MachineKind, MachineUpdateState, Member, MessageInput, Model, NativeSession, NativeSessionDetail, NodeReleaseArtifact, NodeReleaseSummary, NodeReleasesResponse, NodeSelfUpdateMode, NodeUpdateSettings, OpenSession, Operation, PresenceViewer, Project, ProjectBoundDevice, ProjectBoundDeviceMode, ProjectDetail, ProjectLocation, ProjectLocationInput, ProjectLocationMode, ProjectLocationSyncStatus, PublicShareOpenResult, PublicSharePollResult, RegisterInput, RepoManifest, ResidentAgent, ResidentAgentBoundDevice, ResidentAgentScope, SaveSystemSettingsInput, SendMessageResult, Session, SessionInboxItem, SessionContextUsage, SessionEvent, SessionRole, SessionShare, SessionShareInput, SessionSharedAccess, StartConversationInput, SyncNodeReleaseInput, SystemSettings, Token, UpdateClusterMachineInput, UpdateK8sNodeInput, UpdateMachineInput, UpdateMachineResult, UpdateMachinesBatchInput, UpdateMachinesBatchItem, UpdateMachinesBatchResult, UpdateProjectInput, UpdateResidentAgentInput, User, WorkspaceFileEntry, WorkspaceFilesResponse, WorkspaceProbeDetail, WorkspaceProbeEntry, WorkspaceProbeResponse } from './types'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly code = 'CONNECTION_FAILED',
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export { storageContentUrl, storageMirrorUrl, storageWebdavUrl } from './storage-contract'

export function normalizeOrigin(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('请输入完整的 Controller 地址，例如 https://agents.example.com。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Controller 地址必须是 HTTP / HTTPS 根地址，不含账号、路径、查询参数或片段。')
  }
  return url.origin
}

export const zipIndexType = 'application/vnd.forkself.zip-index+json'

export function platformAssetUrl(origin: string, assetId: string, preview = false): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/api/v1/assets/${encodeURIComponent(assetId)}/content${preview ? '?preview=1' : ''}`
}

export function sessionAttachmentUrl(origin: string, sessionId: string, assetId: string, preview = false, viewToken?: string): string {
  const base = origin.replace(/\/+$/, '')
  const params = new URLSearchParams()
  if (preview) params.set('preview', '1')
  if (viewToken) params.set('viewToken', viewToken)
  const query = params.toString()
  return `${base}/api/v1/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(assetId)}${query ? `?${query}` : ''}`
}

export function publicShareAttachmentUrl(
  origin: string,
  assetId: string,
  input: { shareToken: string; viewToken: string; visitorId: string; preview?: boolean },
): string {
  const base = origin.replace(/\/+$/, '')
  const params = new URLSearchParams({
    shareToken: input.shareToken,
    viewToken: input.viewToken,
    visitorId: input.visitorId,
  })
  if (input.preview) params.set('preview', '1')
  return `${base}/api/v1/public-shares/attachments/${encodeURIComponent(assetId)}?${params.toString()}`
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(`Controller 返回的${label}格式不正确。`, 0, 'INVALID_RESPONSE')
  return value as Record<string, unknown>
}
function string(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new ApiError(`Controller 返回的${label}缺少文本字段。`, 0, 'INVALID_RESPONSE')
  return value
}
function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new ApiError(`Controller 返回的${label}状态不正确。`, 0, 'INVALID_RESPONSE')
  return value
}
function number(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new ApiError(`Controller 返回的${label}数值不正确。`, 0, 'INVALID_RESPONSE')
  return value
}
function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new ApiError(`Controller 返回的${label}列表不正确。`, 0, 'INVALID_RESPONSE')
  return value
}
function optionalString(value: unknown, label: string): string | undefined { return value === undefined ? undefined : string(value, label) }
export function parseCapabilities(value: unknown): Capabilities {
  const data = object(value, '能力')
  return { prompt: boolean(data.prompt, '对话'), interrupt: boolean(data.interrupt, '停止'), permissions: boolean(data.permissions, '审批'), resume: boolean(data.resume, '恢复'), steer: boolean(data.steer, '引导'), ...(data.inspect === undefined ? {} : { inspect: boolean(data.inspect, '查询') }), ...(data.fork === undefined ? {} : { fork: boolean(data.fork, '当前进度分支') }), ...(data.forkAt === undefined ? {} : { forkAt: boolean(data.forkAt, '指定位置分支') }) }
}
function parseHarness(value: unknown): Harness {
  const data = object(value, 'Harness')
  if (!['acp', 'codex-app-server', 'pi-rpc'].includes(String(data.protocol))) throw new ApiError('Controller 返回了不支持的 Harness 协议。', 0, 'INVALID_RESPONSE')
  const id = string(data.id, 'Harness ID')
  const accountProvider = optionalString(data.accountProvider, 'Harness 插件账号标识')
  if (accountProvider !== undefined && (!data.pluginVersion || data.protocol !== 'acp' || !isPluginAccountProvider(accountProvider, id))) {
    throw new ApiError('Controller 返回的 Harness 插件账号标识无效。', 0, 'INVALID_RESPONSE')
  }
  return {
    id,
    name: string(data.name, 'Harness 名称'),
    protocol: data.protocol as Harness['protocol'],
    ...(data.pluginVersion === undefined ? {} : { pluginVersion: identifier(data.pluginVersion, 'Harness 插件版本') }),
    ...(accountProvider === undefined ? {} : { accountProvider }),
    available: boolean(data.available, 'Harness 可用性'),
    reason: optionalString(data.reason, '不可用原因'),
    capabilities: parseCapabilities(data.capabilities),
    ...(data.catalogRevision === undefined ? {} : { catalogRevision: number(data.catalogRevision, '目录版本') }),
    ...(data.readinessRevision === undefined ? {} : { readinessRevision: number(data.readinessRevision, '就绪版本') }),
  }
}
function parseStringRecord(value: unknown, label: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(object(value, label)).map(([key, entry]) => [key, string(entry, label)]),
  )
}
function parseClusterMachineConfig(value: unknown): ClusterMachineConfig {
  const data = object(value, '集群配置')
  const rawPullPolicy = data.imagePullPolicy === undefined || data.imagePullPolicy === '' ? 'IfNotPresent' : data.imagePullPolicy
  const rawStorage = data.workspaceStorage === undefined || data.workspaceStorage === '' ? 'platform' : data.workspaceStorage
  const rawAccessMode = data.workspaceStorageAccessMode === undefined || data.workspaceStorageAccessMode === null || data.workspaceStorageAccessMode === ''
    ? undefined
    : oneOf(data.workspaceStorageAccessMode, ['rwo', 'rwx'] as const, 'PVC 访问模式')
  const existingPvcName = data.existingPvcName === undefined || data.existingPvcName === null || data.existingPvcName === ''
    ? undefined
    : string(data.existingPvcName, '已有 PVC 名称')
  const rawIdleTtl = data.idleTtlSeconds !== undefined ? data.idleTtlSeconds : data.idleTTLSeconds
  const idleTtlSeconds = rawIdleTtl === undefined ? 600 : number(rawIdleTtl, '空闲回收时长')
  const env = data.env === undefined || data.env === null
    ? undefined
    : parseStringRecord(data.env, '集群环境变量')
  const accountPoolIds = data.accountPoolIds === undefined || data.accountPoolIds === null
    ? undefined
    : parseStringRecord(data.accountPoolIds, '集群账号池')
  return {
    deviceResourceId: string(data.deviceResourceId, '关联 K8s 设备'),
    namespace: string(data.namespace, '集群 Namespace'),
    image: string(data.image, 'Worker 镜像'),
    imagePullPolicy: oneOf(rawPullPolicy, ['IfNotPresent', 'Always', 'Never'] as const, '镜像拉取策略'),
    controllerUrl: string(data.controllerUrl, 'Controller 回连地址'),
    ...(env === undefined ? {} : { env }),
    minReplicas: number(data.minReplicas, '最小副本数'),
    maxReplicas: number(data.maxReplicas, '最大副本数'),
    idleTtlSeconds,
    workspaceStorage: oneOf(rawStorage, ['platform', 'pvc'] as const, '工作区存储方式'),
    ...(rawAccessMode === undefined ? {} : { workspaceStorageAccessMode: rawAccessMode }),
    ...(existingPvcName === undefined ? {} : { existingPvcName }),
    storageClassName: optionalString(data.storageClassName, 'StorageClass'),
    ...(data.storageSizeGiB === undefined ? {} : { storageSizeGiB: number(data.storageSizeGiB, 'PVC 容量') }),
    ...(accountPoolIds === undefined ? {} : { accountPoolIds }),
  }
}
function parseK8sNodeConfig(value: unknown): K8sNodeConfig {
  const data = object(value, 'K8s 常用节点配置')
  const rawPullPolicy = data.imagePullPolicy === undefined || data.imagePullPolicy === '' ? 'IfNotPresent' : data.imagePullPolicy
  const env = data.env === undefined || data.env === null
    ? undefined
    : parseStringRecord(data.env, 'K8s 节点环境变量')
  return {
    deviceResourceId: string(data.deviceResourceId, '关联 K8s 设备'),
    namespace: string(data.namespace, '节点 Namespace'),
    image: string(data.image, '节点镜像'),
    imagePullPolicy: oneOf(rawPullPolicy, ['IfNotPresent', 'Always', 'Never'] as const, '镜像拉取策略'),
    controllerUrl: string(data.controllerUrl, 'Controller 回连地址'),
    capacity: data.capacity === undefined ? 6 : number(data.capacity, '节点并发上限'),
    storageClassName: optionalString(data.storageClassName, 'StorageClass'),
    storageSizeGiB: data.storageSizeGiB === undefined ? 20 : number(data.storageSizeGiB, 'PVC 容量'),
    ...(env === undefined ? {} : { env }),
    ...(data.generation === undefined ? {} : { generation: number(data.generation, '节点配置版本') }),
  }
}
function parseK8sNodeStatus(value: unknown): K8sNodeStatus {
  const data = object(value, 'K8s 常用节点状态')
  return {
    workloadName: string(data.workloadName, 'Deployment 名称'),
    phase: oneOf(data.phase, ['provisioning', 'ready', 'offline', 'revoked', 'error'] as const, 'K8s 节点状态'),
    relayConnected: data.relayConnected === undefined ? false : boolean(data.relayConnected, 'K8s 控制通道状态'),
    lastReconciledAt: optionalString(data.lastReconciledAt, '最近协调时间'),
    lastError: optionalString(data.lastError, 'K8s 节点错误'),
  }
}
function parseClusterWorkerSummary(value: unknown): ClusterWorkerSummary {
  const data = object(value, '集群 Worker')
  const boundAccounts = data.boundAccounts === undefined || data.boundAccounts === null
    ? undefined
    : parseStringRecord(data.boundAccounts, 'Worker 租用账号')
  return {
    workerId: string(data.workerId, 'Worker ID'),
    machineId: optionalString(data.machineId, 'Worker 机器 ID'),
    podName: string(data.podName, 'Pod 名称'),
    phase: oneOf(data.phase, ['provisioning', 'ready', 'busy', 'draining', 'error'] as const, 'Worker 状态'),
    online: boolean(data.online, 'Worker 在线状态'),
    activeSessionCount: data.activeSessionCount === undefined ? 0 : number(data.activeSessionCount, '活跃会话数'),
    ...(boundAccounts === undefined ? {} : { boundAccounts }),
    createdAt: string(data.createdAt, 'Worker 创建时间'),
    lastActiveAt: optionalString(data.lastActiveAt, 'Worker 最近活跃时间'),
    error: optionalString(data.error, 'Worker 错误'),
  }
}
function parseClusterMachineStatus(value: unknown): ClusterMachineStatus {
  const data = object(value, '集群状态')
  const workers = data.workers === undefined || data.workers === null
    ? []
    : array(data.workers, 'Worker 列表').map(parseClusterWorkerSummary)
  return {
    desiredReplicas: data.desiredReplicas === undefined ? 0 : number(data.desiredReplicas, '期望副本数'),
    readyReplicas: data.readyReplicas === undefined ? 0 : number(data.readyReplicas, '就绪副本数'),
    busyReplicas: data.busyReplicas === undefined ? 0 : number(data.busyReplicas, '忙碌副本数'),
    provisioningReplicas: data.provisioningReplicas === undefined ? 0 : number(data.provisioningReplicas, '拉起中副本数'),
    relayConnected: data.relayConnected === undefined ? false : boolean(data.relayConnected, '集群通道连接状态'),
    lastReconciledAt: optionalString(data.lastReconciledAt, '最近协调时间'),
    lastError: optionalString(data.lastError, '集群错误'),
    workers,
  }
}
export function parseMachine(value: unknown): Machine {
  const data = object(value, '机器')
  const relay = data.remoteRelay === undefined ? undefined : remoteObject(data.remoteRelay)
  if (relay && (relay.protocolVersion !== 1 || typeof relay.connected !== 'boolean')) throw new ApiError('远程执行能力无效。', 0, 'INVALID_RESPONSE')
  if (data.description !== undefined && (typeof data.description !== 'string' || Array.from(data.description).length > 1024)) throw new ApiError('机器描述无效。', 0, 'INVALID_RESPONSE')
  if (data.metadataVersion !== undefined && (!Number.isSafeInteger(data.metadataVersion) || Number(data.metadataVersion) < 0)) throw new ApiError('机器资料版本无效。', 0, 'INVALID_RESPONSE')
  const kind: MachineKind | undefined = data.kind === undefined || data.kind === ''
    ? undefined
    : oneOf(data.kind, ['node', 'kubernetes_cluster'] as const, '机器类型')
  const clusterConfig = data.clusterConfig === undefined || data.clusterConfig === null
    ? undefined
    : parseClusterMachineConfig(data.clusterConfig)
  const clusterStatus = data.clusterStatus === undefined || data.clusterStatus === null
    ? undefined
    : parseClusterMachineStatus(data.clusterStatus)
  const k8sNodeConfig = data.k8sNodeConfig === undefined || data.k8sNodeConfig === null
    ? undefined
    : parseK8sNodeConfig(data.k8sNodeConfig)
  const k8sNodeStatus = data.k8sNodeStatus === undefined || data.k8sNodeStatus === null
    ? undefined
    : parseK8sNodeStatus(data.k8sNodeStatus)
  const storageRelay = data.storageRelay == null ? undefined : object(data.storageRelay, '存储通道')
  const storage = data.storage == null ? undefined : storageContract(() => parseNodeStorageReport(data.storage))
  const nodeChannel = nonEmptyOptionalString(data.nodeChannel, '节点版本通道')
  const nodeCommit = nonEmptyOptionalString(data.nodeCommit, '节点 Commit')
  const buildTime = nonEmptyOptionalString(data.buildTime, '节点构建时间')
  const selfUpdateMode: NodeSelfUpdateMode | undefined = data.selfUpdateMode === undefined || data.selfUpdateMode === null || data.selfUpdateMode === ''
    ? undefined
    : oneOf(data.selfUpdateMode, nodeSelfUpdateModes, '节点自更新模式')
  const updateStatus: MachineUpdateState | undefined = data.updateStatus === undefined || data.updateStatus === null || data.updateStatus === ''
    ? undefined
    : oneOf(data.updateStatus, machineUpdateStates, '节点更新状态')
  const updateTargetVersion = nonEmptyOptionalString(data.updateTargetVersion, '节点目标版本')
  const updateError = nonEmptyOptionalString(data.updateError, '节点更新错误')
  const caseLabels = data.caseLabels === undefined || data.caseLabels === null
    ? undefined
    : array(data.caseLabels, '机器调度标签').map((item) => string(item, '调度标签'))
  const caseExecutionVersion = data.caseExecutionVersion === undefined || data.caseExecutionVersion === null
    ? undefined
    : number(data.caseExecutionVersion, '自动化执行协议版本')
  return {
    ...(relay ? { remoteRelay: { connected: relay.connected as boolean, protocolVersion: 1 as const } } : {}),
    ...(kind === undefined ? {} : { kind }),
    ...(clusterConfig === undefined ? {} : { clusterConfig }),
    ...(clusterStatus === undefined ? {} : { clusterStatus }),
    ...(k8sNodeConfig === undefined ? {} : { k8sNodeConfig }),
    ...(k8sNodeStatus === undefined ? {} : { k8sNodeStatus }),
    id: string(data.id, '机器 ID'),
    ownerId: optionalString(data.ownerId, '机器所属账户'),
    name: string(data.name, '机器名称'),
    ...(data.description === undefined ? {} : { description: data.description as string }),
    ...(data.metadataVersion === undefined ? {} : { metadataVersion: data.metadataVersion as number }),
    os: string(data.os, '操作系统'),
    arch: string(data.arch, '架构'),
    version: string(data.version, '版本'),
    ...(nodeChannel ? { nodeChannel } : {}),
    ...(nodeCommit ? { nodeCommit } : {}),
    ...(buildTime ? { buildTime } : {}),
    ...(selfUpdateMode === undefined ? {} : { selfUpdateMode }),
    ...(data.selfUpdate === undefined || data.selfUpdate === null ? {} : { selfUpdate: boolean(data.selfUpdate, '自更新能力') }),
    ...(updateStatus === undefined ? {} : { updateStatus }),
    ...(updateTargetVersion ? { updateTargetVersion } : {}),
    ...(updateError ? { updateError } : {}),
    instanceId: string(data.instanceId, '实例'),
    capacity: number(data.capacity, '容量'),
    roots: array(data.roots, '目录').map(item => string(item, '目录')),
    harnesses: array(data.harnesses, 'Harness').map(parseHarness),
    lastSeen: string(data.lastSeen, '心跳'),
    online: boolean(data.online, '在线'),
    revoked: boolean(data.revoked, '撤销'),
    ...(caseLabels === undefined ? {} : { caseLabels }),
    ...(caseExecutionVersion === undefined ? {} : { caseExecutionVersion }),
    ...(data.resourceSync === undefined ? {} : { resourceSync: boolean(data.resourceSync, '资源同步能力') }),
    ...(data.accountSync === undefined ? {} : { accountSync: boolean(data.accountSync, '账号同步能力') }),
    ...(data.sessionConfig === undefined ? {} : { sessionConfig: boolean(data.sessionConfig, '原生配置能力') }),
    ...(data.nativeFork === undefined ? {} : { nativeFork: boolean(data.nativeFork, '原生分支能力') }),
    ...(data.sessionMcp === undefined ? {} : { sessionMcp: boolean(data.sessionMcp, '会话 MCP 能力') }),
    ...(data.machineSettings === undefined ? {} : { machineSettings: boolean(data.machineSettings, '设备设置能力') }),
    ...(data.workspaceProbe === undefined ? {} : { workspaceProbe: boolean(data.workspaceProbe, '目录探测能力') }),
    ...(data.aibRuntime === undefined ? {} : { aibRuntime: boolean(data.aibRuntime, '协作运行时能力') }),
    ...(data.cloudSkills === undefined ? {} : { cloudSkills: boolean(data.cloudSkills, '云端 Skill 同步能力') }),
    ...(data.nodeStorage == null ? {} : { nodeStorage: boolean(data.nodeStorage, '节点存储能力') }),
    ...(storage === undefined ? {} : { storage }),
    ...(storageRelay === undefined ? {} : { storageRelay: { connected: boolean(storageRelay.connected, '存储通道连接状态') } }),
    ...(data.settingsVersion === undefined ? {} : { settingsVersion: number(data.settingsVersion, '设备设置版本') }),
    ...(data.resources === undefined ? {} : { resources: machineContract(() => parseMachineResources(data.resources)) }),
  }
}

export function parseNodeUpdateSettings(value: unknown): NodeUpdateSettings {
  const data = object(value, 'Node 更新设置')
  const rawChannel = data.channel === undefined || data.channel === null || data.channel === '' ? 'dev' : data.channel
  const rawRolloutMode = data.rolloutMode === undefined || data.rolloutMode === null || data.rolloutMode === '' ? 'manual' : data.rolloutMode
  const rawInterval = data.checkIntervalMinutes === undefined || data.checkIntervalMinutes === null
    ? 30
    : number(data.checkIntervalMinutes, '自动检查间隔')
  const checkIntervalMinutes = rawInterval === 0 ? 30 : rawInterval
  const lastCheckedAt = nonEmptyOptionalString(data.lastCheckedAt, '上次检查时间')
  const lastCheckError = nonEmptyOptionalString(data.lastCheckError, '上次检查错误')
  const latestAvailableVersion = nonEmptyOptionalString(data.latestAvailableVersion, '上游最新版本')
  return {
    channel: oneOf(rawChannel, nodeUpdateChannels, 'Node 版本通道'),
    targetVersion: data.targetVersion === undefined || data.targetVersion === null ? '' : string(data.targetVersion, '目标版本'),
    releaseSourceUrl: data.releaseSourceUrl === undefined || data.releaseSourceUrl === null ? '' : string(data.releaseSourceUrl, '上游发布源地址'),
    rolloutMode: oneOf(rawRolloutMode, nodeUpdateRolloutModes, '更新下发模式'),
    requireIdle: data.requireIdle === undefined || data.requireIdle === null ? true : boolean(data.requireIdle, '空闲保护开关'),
    defaultWorkerImage: data.defaultWorkerImage === undefined || data.defaultWorkerImage === null ? '' : string(data.defaultWorkerImage, '集群默认 Worker 镜像'),
    autoCheck: data.autoCheck === undefined || data.autoCheck === null ? false : boolean(data.autoCheck, '定时自动检查开关'),
    checkIntervalMinutes,
    autoSetTarget: data.autoSetTarget === undefined || data.autoSetTarget === null ? false : boolean(data.autoSetTarget, '自动设为目标版本开关'),
    ...(lastCheckedAt ? { lastCheckedAt } : {}),
    ...(lastCheckError ? { lastCheckError } : {}),
    ...(latestAvailableVersion ? { latestAvailableVersion } : {}),
  }
}

function parseAttachmentQuotaSettings(value: unknown): AttachmentQuotaSettings {
  const data = object(value, '附件配额设置')
  const maxAssetBytes = number(data.maxAssetBytes, '单个附件上限')
  const maxAccountBytes = number(data.maxAccountBytes, '每账号附件总容量')
  const maxAssets = number(data.maxAssets, '每账号附件数量')
  if (maxAssetBytes < 1) {
    throw new ApiError('Controller 返回的单个附件上限无效。', 0, 'INVALID_RESPONSE')
  }
  return { maxAssetBytes, maxAccountBytes, maxAssets }
}

export function parseSystemSettings(value: unknown): SystemSettings {
  const outer = object(value, '系统设置')
  const data = outer.settings !== undefined ? object(outer.settings, '系统设置') : outer
  const updatedAt = nonEmptyOptionalString(data.updatedAt, '系统设置更新时间')
  const attachmentQuota = data.attachmentQuota === undefined || data.attachmentQuota === null
    ? undefined
    : parseAttachmentQuotaSettings(data.attachmentQuota)
  return {
    version: data.version === undefined || data.version === null ? 0 : number(data.version, '系统设置版本'),
    ...(updatedAt ? { updatedAt } : {}),
    ...(attachmentQuota ? { attachmentQuota } : {}),
    nodeUpdate: data.nodeUpdate === undefined || data.nodeUpdate === null
      ? {
          channel: 'dev',
          targetVersion: '',
          releaseSourceUrl: '',
          rolloutMode: 'manual',
          requireIdle: true,
          defaultWorkerImage: '',
          autoCheck: false,
          checkIntervalMinutes: 30,
          autoSetTarget: false,
        }
      : parseNodeUpdateSettings(data.nodeUpdate),
  }
}

export function parseNodeReleaseArtifact(value: unknown): NodeReleaseArtifact {
  const data = object(value, '发布包构件')
  return {
    filename: string(data.filename, '发布包文件名'),
    size: number(data.size, '发布包大小'),
    sha256: string(data.sha256, '发布包 SHA-256'),
  }
}

export function parseNodeReleaseSummary(value: unknown): NodeReleaseSummary {
  const data = object(value, 'Node 发布包')
  const channel = nonEmptyOptionalString(data.channel, '发布通道')
  const commit = nonEmptyOptionalString(data.commit, '提交哈希')
  const builtAt = nonEmptyOptionalString(data.builtAt, '构建时间')
  const source = nonEmptyOptionalString(data.source, '来源')
  const rawArtifacts = data.artifacts === undefined || data.artifacts === null
    ? {}
    : object(data.artifacts, '发布包平台列表')
  const artifacts: Record<string, NodeReleaseArtifact> = {}
  for (const [platform, artifact] of Object.entries(rawArtifacts)) {
    artifacts[platform] = parseNodeReleaseArtifact(artifact)
  }
  return {
    version: identifier(data.version, '发布版本号'),
    ...(channel ? { channel } : {}),
    ...(commit ? { commit } : {}),
    ...(builtAt ? { builtAt } : {}),
    ...(source ? { source } : {}),
    artifacts,
  }
}

export function parseNodeReleasesResponse(value: unknown): NodeReleasesResponse {
  const data = object(value, '发布包列表')
  const rawReleases = data.releases === undefined || data.releases === null ? [] : array(data.releases, '发布包列表')
  return {
    releases: rawReleases.map(parseNodeReleaseSummary),
    targetVersion: data.targetVersion === undefined || data.targetVersion === null ? '' : string(data.targetVersion, '当前目标版本'),
  }
}

export function parseUpdateMachineResult(value: unknown): UpdateMachineResult {
  const data = object(value, '节点更新结果')
  const machine = data.machine === undefined || data.machine === null ? undefined : parseMachine(data.machine)
  const commandId = nonEmptyOptionalString(data.commandId, '命令 ID')
  const version = nonEmptyOptionalString(data.version ?? data.targetVersion, '目标版本')
  return {
    ok: data.ok === undefined ? true : boolean(data.ok, '更新结果'),
    ...(machine ? { machine } : {}),
    ...(commandId ? { commandId } : {}),
    ...(version ? { version } : {}),
  }
}

export function parseUpdateMachinesBatchResult(value: unknown): UpdateMachinesBatchResult {
  const data = object(value, '批量节点更新结果')
  const targetVersion = nonEmptyOptionalString(data.targetVersion ?? data.version, '目标版本')
  const rawQueued = data.queued ?? data.updated ?? data.dispatched ?? []
  const queued = rawQueued === null ? [] : array(rawQueued, '已排队节点').map(item => {
    if (typeof item === 'string') return item
    const entry = object(item, '排队节点')
    return identifier(entry.machineId ?? entry.id, '机器 ID')
  })
  const rawSkipped = data.skipped ?? []
  const skipped = rawSkipped === null ? [] : array(rawSkipped, '已跳过节点').map(item => {
    if (typeof item === 'string') return { machineId: item }
    const entry = object(item, '跳过节点')
    const reason = nonEmptyOptionalString(entry.reason ?? entry.message, '跳过原因')
    return {
      machineId: identifier(entry.machineId ?? entry.id, '机器 ID'),
      ...(reason ? { reason } : {}),
    }
  })
  const rawFailed = data.failed ?? []
  const failed = rawFailed === null ? [] : array(rawFailed, '失败节点').map(item => {
    const entry = object(item, '失败节点')
    const err = nonEmptyOptionalString(entry.error ?? entry.message, '失败原因')
    return {
      machineId: identifier(entry.machineId ?? entry.id, '机器 ID'),
      ...(err ? { error: err } : {}),
    }
  })
  const rawResults = data.results === undefined || data.results === null ? undefined : array(data.results, '更新明细').map((item): UpdateMachinesBatchItem => {
    const entry = object(item, '更新明细')
    const machineName = nonEmptyOptionalString(entry.machineName ?? entry.name, '机器名称')
    const status = nonEmptyOptionalString(entry.status, '状态')
    const commandId = nonEmptyOptionalString(entry.commandId, '命令 ID')
    const version = nonEmptyOptionalString(entry.version, '版本')
    const err = nonEmptyOptionalString(entry.error, '错误')
    return {
      machineId: identifier(entry.machineId ?? entry.id, '机器 ID'),
      ...(machineName ? { machineName } : {}),
      ...(status ? { status } : {}),
      ...(commandId ? { commandId } : {}),
      ...(version ? { version } : {}),
      ...(err ? { error: err } : {}),
    }
  })
  return {
    ...(targetVersion ? { targetVersion } : {}),
    queued,
    skipped,
    failed,
    ...(rawResults ? { results: rawResults } : {}),
  }
}
function machineContract<T>(parse: () => T): T {
  try { return parse() } catch (caught) { if (caught instanceof MachineSettingsContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
}
function parseSharedAccess(value: unknown): SessionSharedAccess {
  const data = object(value, '会话共享访问')
  return {
    shareId: identifier(data.shareId, '分享 ID'),
    permission: oneOf(data.permission, ['read', 'write'] as const, '分享权限'),
    contentMode: oneOf(data.contentMode, ['snapshot', 'live'] as const, '分享内容模式'),
    ...(data.upToSequence === undefined ? {} : { upToSequence: number(data.upToSequence, '快照序号') }),
  }
}
function parseSessionContextUsage(value: unknown): SessionContextUsage {
  const data = object(value, '上下文占用')
  const usedTokens = number(data.usedTokens, '已用 Token 数')
  const contextWindow = data.contextWindow === undefined || data.contextWindow === null ? undefined : number(data.contextWindow, '上下文窗口上限')
  const inputTokens = data.inputTokens === undefined || data.inputTokens === null ? undefined : number(data.inputTokens, '输入 Token 数')
  const cachedTokens = data.cachedTokens === undefined || data.cachedTokens === null ? undefined : number(data.cachedTokens, '缓存命中 Token 数')
  const outputTokens = data.outputTokens === undefined || data.outputTokens === null ? undefined : number(data.outputTokens, '输出 Token 数')
  const totalTokens = data.totalTokens === undefined || data.totalTokens === null ? undefined : number(data.totalTokens, '总 Token 数')
  const updatedAt = data.updatedAt === undefined || data.updatedAt === null ? undefined : string(data.updatedAt, '上下文更新时间')
  return {
    usedTokens,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(cachedTokens === undefined ? {} : { cachedTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}
export function parseSession(value: unknown): Session {
  const data = object(value, '会话')
  if (!sessionStatuses.includes(data.status as Session['status'])) throw new ApiError('Controller 返回了未知的会话状态。', 0, 'INVALID_RESPONSE')
  const lastSequence = data.lastSequence === undefined ? undefined : number(data.lastSequence, '消息序号')
  if (lastSequence !== undefined && (!Number.isSafeInteger(lastSequence) || lastSequence < 0)) throw new ApiError('Controller 返回了无效的消息序号。', 0, 'INVALID_RESPONSE')
  const lastResultSequence = data.lastResultSequence === undefined ? undefined : number(data.lastResultSequence, '结果序号')
  if (lastResultSequence !== undefined && (!Number.isSafeInteger(lastResultSequence) || lastResultSequence < 0)) throw new ApiError('Controller 返回了无效的结果序号。', 0, 'INVALID_RESPONSE')
  const role: SessionRole | undefined = data.role === undefined ? undefined : oneOf(data.role, ['', 'delegate', 'superagent'] as const, '会话角色')
  const accountFailureHold = data.accountFailureHold === undefined ? undefined : boolean(data.accountFailureHold, '账号暂停状态')
  const residentManagement = data.residentManagement === undefined ? undefined : boolean(data.residentManagement, '分身管理权限')
  const residentManagementRestricted = data.residentManagementRestricted === undefined ? undefined : boolean(data.residentManagementRestricted, '分身管理限制')
  const residentAgentId = data.residentAgentId === undefined || data.residentAgentId === null || data.residentAgentId === '' ? undefined : string(data.residentAgentId, '分身 ID')
  const residentEpoch = data.residentEpoch === undefined || data.residentEpoch === null ? undefined : number(data.residentEpoch, '分身对话序号')
  const residentScope = data.residentScope === undefined || data.residentScope === null || data.residentScope === '' ? undefined : oneOf(data.residentScope, residentAgentScopes, '分身作用域')
  const queuedInboxCount = data.queuedInboxCount === undefined ? undefined : number(data.queuedInboxCount, '排队消息数')
  const caseId = nonEmptyOptionalString(data.caseId, '关联事项 ID')
  const caseAttempt = data.caseAttempt === undefined || data.caseAttempt === null ? undefined : number(data.caseAttempt, '事项尝试轮次')
  const caseRole = nonEmptyOptionalString(data.caseRole, '事项执行角色')
  const delegationDepth = data.delegationDepth === undefined ? undefined : number(data.delegationDepth, '委派深度')
  const sharedAccess = data.sharedAccess === undefined || data.sharedAccess === null ? undefined : parseSharedAccess(data.sharedAccess)
  const nativeBranch = data.nativeBranch === undefined ? undefined : boolean(data.nativeBranch, '原生分支状态')
  const handoffUpToSequence = data.handoffUpToSequence === undefined || data.handoffUpToSequence === null ? undefined : number(data.handoffUpToSequence, '交接截断序号')
  const handoffMode: HandoffMode | undefined = data.handoffMode === undefined || data.handoffMode === null || data.handoffMode === ''
    ? undefined
    : oneOf(data.handoffMode, ['handoff', 'branch'] as const, '交接模式')
  const contextUsage = data.contextUsage === undefined || data.contextUsage === null ? undefined : parseSessionContextUsage(data.contextUsage)
  const workspaceId = nonEmptyOptionalString(data.workspaceId, '工作区 ID')
  const workspaceName = nonEmptyOptionalString(data.workspaceName, '工作区名称')
  const workspaceKind = data.workspaceKind === undefined || data.workspaceKind === null || data.workspaceKind === ''
    ? undefined
    : oneOf(data.workspaceKind, workspaceKinds, '工作区类型')
  const workspaceOriginPath = nonEmptyOptionalString(data.workspaceOriginPath, '工作区派生源路径')
  const workspaceBranch = nonEmptyOptionalString(data.workspaceBranch, '工作区分支')
  return { id: string(data.id, '会话 ID'), ownerId: optionalString(data.ownerId, '会话所属账户'), ownerName: optionalString(data.ownerName, '会话所属账户名称'), ...(data.shared === undefined ? {} : { shared: boolean(data.shared, '共享状态') }), ...(sharedAccess === undefined ? {} : { sharedAccess }), projectId: optionalString(data.projectId, '会话项目'), modelId: optionalString(data.modelId, '会话模型'), ...(data.configState === undefined ? {} : { configState: oneOf(data.configState, ['confirmed', 'unknown'] as const, '原生配置状态') }), ...(data.configOptions === undefined ? {} : { configOptions: Object.fromEntries(Object.entries(object(data.configOptions, '已确认设置')).map(([key, value]) => [key, string(value, '原生设置值')])) }), machineId: string(data.machineId, '机器 ID'), harnessId: string(data.harnessId, 'Harness ID'), cwd: string(data.cwd, '工作目录'), title: string(data.title, '会话标题'), status: data.status as Session['status'], nativeSessionId: optionalString(data.nativeSessionId, '原生会话 ID'), capabilities: parseCapabilities(data.capabilities), createdAt: string(data.createdAt, '创建时间'), updatedAt: string(data.updatedAt, '更新时间'), archivedAt: optionalString(data.archivedAt, '归档时间'), ...(data.hibernated === undefined ? {} : { hibernated: boolean(data.hibernated, '休眠状态') }), ...(data.platformArchived === undefined ? {} : { platformArchived: boolean(data.platformArchived, '平台归档状态') }), archiveUpdatedAt: optionalString(data.archiveUpdatedAt, '归档更新时间'), lastResultSequence, ...(lastSequence !== undefined ? { lastSequence } : {}), ...(role === undefined ? {} : { role }), ...(residentAgentId === undefined ? {} : { residentAgentId }), ...(accountFailureHold === undefined ? {} : { accountFailureHold }), ...(residentManagementRestricted === undefined ? {} : { residentManagementRestricted }), ...(residentManagement === undefined ? {} : { residentManagement }), ...(residentEpoch === undefined ? {} : { residentEpoch }), ...(residentScope === undefined ? {} : { residentScope }), ...(queuedInboxCount === undefined ? {} : { queuedInboxCount }), ...(data.circuitBroken === undefined ? {} : { circuitBroken: boolean(data.circuitBroken, '熔断状态') }), ...(caseId ? { caseId } : {}), ...(caseAttempt === undefined ? {} : { caseAttempt }), ...(caseRole === undefined ? {} : { caseRole }), parentSessionId: optionalString(data.parentSessionId, '父会话 ID'), ...(delegationDepth === undefined ? {} : { delegationDepth }), ...(data.routedCrossMachine === undefined ? {} : { routedCrossMachine: boolean(data.routedCrossMachine, '跨机路由状态') }), handoffFromSessionId: optionalString(data.handoffFromSessionId, '交接源会话 ID'), ...(handoffUpToSequence === undefined ? {} : { handoffUpToSequence }), ...(handoffMode === undefined ? {} : { handoffMode }), ...(nativeBranch === undefined ? {} : { nativeBranch }), ...(contextUsage === undefined ? {} : { contextUsage }), ...(workspaceId ? { workspaceId } : {}), ...(workspaceName ? { workspaceName } : {}), ...(workspaceKind ? { workspaceKind } : {}), ...(workspaceOriginPath ? { workspaceOriginPath } : {}), ...(workspaceBranch ? { workspaceBranch } : {}), ...(data.worktree === undefined ? {} : { worktree: boolean(data.worktree, 'Worktree 隔离') }), worktreeBranch: optionalString(data.worktreeBranch, 'Worktree 分支'), ...(data.autoApprove === undefined ? {} : { autoApprove: boolean(data.autoApprove, '跳过审批') }), error: optionalString(data.error, '会话错误') }
}
function parsePublicShareSession(value: unknown): Session {
  const data = object(value, '公开分享会话')
  if (!sessionStatuses.includes(data.status as Session['status'])) throw new ApiError('Controller 返回了未知的会话状态。', 0, 'INVALID_RESPONSE')
  return {
    id: string(data.id, '会话 ID'),
    ownerName: optionalString(data.ownerName, '创建者名称'),
    machineId: optionalString(data.machineId, '机器 ID') ?? '',
    harnessId: string(data.harnessId, 'Harness ID'),
    cwd: optionalString(data.cwd, '工作目录') ?? '',
    title: string(data.title, '会话标题'),
    status: data.status as Session['status'],
    modelId: optionalString(data.modelId, '会话模型'),
    capabilities: parseCapabilities(data.capabilities),
    createdAt: string(data.createdAt, '创建时间'),
    updatedAt: string(data.updatedAt, '更新时间'),
  }
}
function parseSessionShare(value: unknown): SessionShare {
  const data = object(value, '会话分享')
  return {
    id: identifier(data.id, '分享 ID'),
    sessionId: identifier(data.sessionId, '会话 ID'),
    projectId: optionalString(data.projectId, '项目 ID'),
    ownerId: optionalString(data.ownerId, '分享所有者') ?? '',
    scope: oneOf(data.scope, ['project', 'public'] as const, '分享范围'),
    ...(data.audience === undefined || data.audience === '' ? {} : { audience: oneOf(data.audience, ['all', 'members'] as const, '分享受众') }),
    ...(data.memberIds === undefined || data.memberIds === null ? {} : { memberIds: array(data.memberIds, '指定成员').map((item) => identifier(item, '成员 ID')) }),
    permission: oneOf(data.permission, ['read', 'write'] as const, '访问权限'),
    contentMode: oneOf(data.contentMode, ['snapshot', 'live'] as const, '内容模式'),
    ...(data.upToSequence === undefined ? {} : { upToSequence: number(data.upToSequence, '快照序号') }),
    ...(data.permanent === undefined ? {} : { permanent: boolean(data.permanent, '永久有效') }),
    ...(data.expiresAt === undefined || data.expiresAt === null ? {} : { expiresAt: string(data.expiresAt, '有效期') }),
    ...(data.unlimitedViews === undefined ? {} : { unlimitedViews: boolean(data.unlimitedViews, '无限次数') }),
    ...(data.maxViews === undefined ? {} : { maxViews: number(data.maxViews, '最大阅读次数') }),
    viewCount: data.viewCount === undefined ? 0 : number(data.viewCount, '已阅读次数'),
    shareToken: optionalString(data.shareToken, '分享令牌'),
    createdAt: string(data.createdAt, '创建时间'),
    ...(data.revokedAt === undefined || data.revokedAt === null ? {} : { revokedAt: string(data.revokedAt, '撤销时间') }),
  }
}
function parsePresenceViewer(value: unknown): PresenceViewer {
  const data = object(value, '在线查看者')
  return {
    key: identifier(data.key, '访客标识'),
    userId: optionalString(data.userId, '用户 ID'),
    name: string(data.name, '访客名称'),
    avatar: optionalString(data.avatar, '访客头像'),
    ...(data.isAnonymous === undefined ? {} : { isAnonymous: boolean(data.isAnonymous, '匿名标识') }),
    role: oneOf(data.role, ['owner', 'write', 'read'] as const, '访客角色'),
    lastSeenAt: string(data.lastSeenAt, '最近活跃时间'),
    ...(data.focusSequence === undefined || data.focusSequence === 0 ? {} : { focusSequence: number(data.focusSequence, '查看位置序号') }),
  }
}
export type RecentEventPage = { events: SessionEvent[]; nextSequence: number; hasEarlier: boolean; partialTurn: boolean; pendingRequestIds?: string[] }

export function parseEvent(value: unknown): SessionEvent {
  const data = object(value, '事件')
  return { eventId: string(data.eventId, '事件 ID'), sessionId: string(data.sessionId, '事件会话'), sequence: number(data.sequence, '事件序号'), type: string(data.type, '事件类型'), text: optionalString(data.text, '事件文本'), data: data.data === undefined ? undefined : object(data.data, '事件详情'), createdAt: string(data.createdAt, '事件时间') }
}

function oneOf<T extends string>(value: unknown, options: readonly T[], label: string): T {
  if (typeof value !== 'string' || !options.includes(value as T)) throw new ApiError(`Controller 返回了未知的${label}。`, 0, 'INVALID_RESPONSE')
  return value as T
}
function parseRecentPage(data: Record<string, unknown>, id: string, before?: number): RecentEventPage | null {
  // Older controllers ignore recent=1 and return a forward page starting at zero.
  if (data.hasEarlier === undefined && data.partialTurn === undefined) return null
  const events = array(data.events, '事件').map(parseEvent)
  const nextSequence = number(data.nextSequence, '事件游标')
  const hasEarlier = boolean(data.hasEarlier, '更早消息状态')
  const partialTurn = boolean(data.partialTurn, '消息截断状态')
  let previous = 0
  for (const event of events) {
    if (event.sessionId !== id || !Number.isSafeInteger(event.sequence) || event.sequence <= previous || (before !== undefined && event.sequence >= before)) {
      throw new ApiError('历史消息的会话或顺序不正确。', 0, 'INVALID_RESPONSE')
    }
    previous = event.sequence
  }
  if (nextSequence !== previous || (hasEarlier && !events.length) || (partialTurn && !hasEarlier)) {
    throw new ApiError('历史消息的分页信息不正确。', 0, 'INVALID_RESPONSE')
  }
  return { events, nextSequence, hasEarlier, partialTurn }
}

function parsePublicSharePage(data: Record<string, unknown>, before?: number): PublicSharePollResult {
  const session = parsePublicShareSession(data.session)
  const recent = parseRecentPage(data, session.id, before)
  if (before !== undefined && !recent) throw new ApiError('分享未返回有效的历史消息页。', 0, 'INVALID_RESPONSE')
  return {
    session,
    ...(recent ?? { events: array(data.events, '事件').map(parseEvent), nextSequence: number(data.nextSequence, '事件游标') }),
    ...(data.hasMore === undefined ? {} : { hasMore: boolean(data.hasMore, '后续消息状态') }),
    viewers: array(data.viewers, '在线查看者').map(parsePresenceViewer),
  }
}

function parseMessageReceipt(data: Record<string, unknown>, mode?: SendMessageResult['mode']): SendMessageResult {
  if (data.queued === true) {
    return {
      queued: true,
      envelopeId: identifier(data.envelopeId, '信箱 ID'),
      ...(data.commandId === undefined ? {} : { commandId: identifier(data.commandId, '命令 ID') }),
    }
  }
  return {
    ...(mode ? { mode } : {}),
    ...(mode && data.commandId === undefined ? {} : { commandId: identifier(data.commandId, '命令 ID') }),
    ...(data.queued === undefined ? {} : { queued: boolean(data.queued, '排队状态') }),
    ...(data.envelopeId === undefined ? {} : { envelopeId: identifier(data.envelopeId, '信箱 ID') }),
  }
}
function parseSessionInbox(value: unknown): SessionInboxItem[] {
  return array(object(value, '会话信箱').items, '排队消息').map((entry) => {
    const item = object(entry, '排队消息')
    return {
      id: identifier(item.id, '信箱 ID'),
      ...(item.attachments === undefined ? {} : { attachments: array(item.attachments, '排队附件').map(value => {
        const file = object(value, '排队附件')
        // Older envelopes from API clients may contain only the asset ID.
        if (!file.name || !file.mediaType) return { assetId: identifier(file.assetId, '附件 ID') }
        return parseSessionFile(file)
      }) }),
      ...(item.scheduledOnly === undefined ? {} : { scheduledOnly: boolean(item.scheduledOnly, '仅允许调度投递') }),
      kind: string(item.kind, '消息类型'),
      text: string(item.text, '消息内容'),
      source: optionalString(item.source, '消息来源'),
      senderName: optionalString(item.senderName, '发送者'),
      createdAt: string(item.createdAt, '创建时间'),
    }
  })
}

function identifier(value: unknown, label: string): string {
  const result = string(value, label)
  if (!result.trim()) throw new ApiError(`Controller 返回的${label}为空。`, 0, 'INVALID_RESPONSE')
  return result
}
function parseSessionFile(value: unknown): MessageAttachment {
  const data = object(value, '附件')
  return {
    assetId: identifier(data.assetId, '附件 ID'),
    name: identifier(data.name, '附件名称'),
    mediaType: identifier(data.mediaType, '附件类型'),
    size: number(data.size, '附件大小'),
    previewable: boolean(data.previewable, '附件预览'),
  }
}

function parseUser(value: unknown): User {
  const data = object(value, '账户')
  const avatar = optionalString(data.avatar, '账户头像')
  return {
    id: identifier(data.id, '账户 ID'), email: string(data.email, '邮箱'), name: string(data.name, '账户名称'),
    ...(avatar ? { avatar } : {}),
    ...(data.isSiteAdmin == null ? {} : { isSiteAdmin: boolean(data.isSiteAdmin, '站点管理员') }),
  }
}
function parseAuth(value: unknown): AuthResponse {
  const data = object(value, '登录状态')
  return { user: parseUser(data.user), csrfToken: identifier(data.csrfToken, 'CSRF 令牌') }
}
function browserSessionId(value: unknown): string {
  const id = identifier(value, '登录设备 ID')
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError('登录设备 ID 无效。', 0, 'INVALID_RESPONSE')
  return id
}
function parseBrowserSessions(value: unknown): BrowserSession[] {
  const timestamp = (input: unknown) => {
    const text = identifier(input, '登录设备时间')
    if (!Number.isFinite(Date.parse(text))) throw new ApiError('登录设备时间无效。', 0, 'INVALID_RESPONSE')
    return text
  }
  const sessions = array(object(value, '登录设备').sessions, '登录设备').map((entry) => {
    const item = object(entry, '登录设备')
    return {
      id: browserSessionId(item.id),
      deviceName: identifier(item.deviceName, '登录设备名称'),
      current: boolean(item.current, '当前设备'),
      createdAt: timestamp(item.createdAt),
      lastActiveAt: timestamp(item.lastActiveAt),
      expiresAt: timestamp(item.expiresAt),
      rememberMe: boolean(item.rememberMe, '保持登录'),
    }
  })
  if (new Set(sessions.map((item) => item.id)).size !== sessions.length || sessions.filter((item) => item.current).length !== 1) {
    throw new ApiError('无法区分当前设备与其他登录设备，请刷新后重试。', 0, 'INVALID_RESPONSE')
  }
  return sessions
}
function parseRepoManifest(value: unknown): RepoManifest {
  const data = object(value, '仓库清单')
  return {
    primaryRemoteUrl: optionalString(data.primaryRemoteUrl, '主仓库地址'),
    defaultBranch: optionalString(data.defaultBranch, '默认分支'),
    ...(data.subrepos === undefined ? {} : {
      subrepos: array(data.subrepos, '子仓库').map((item) => {
        const entry = object(item, '子仓库')
        return {
          relPath: string(entry.relPath, '子仓库路径'),
          remoteUrl: optionalString(entry.remoteUrl, '子仓库地址'),
          defaultBranch: optionalString(entry.defaultBranch, '子仓库分支'),
        }
      }),
    }),
  }
}
function parseBoundDevice(value: unknown): ProjectBoundDevice {
  const data = object(value, '项目绑定设备')
  const rawType = data.type === undefined ? undefined : oneOf(data.type, deviceTypes, '设备类型')
  return {
    deviceId: identifier(data.deviceId, '设备 ID'),
    ownerId: optionalString(data.ownerId, '设备所属账户'),
    ownerName: optionalString(data.ownerName, '设备所属账户名称'),
    mode: oneOf(data.mode, ['read_only', 'ask', 'allow'] as const, '设备权限'),
    addedAt: optionalString(data.addedAt, '绑定时间'),
    name: optionalString(data.name, '设备名称'),
    ...(rawType === undefined ? {} : { type: rawType }),
    endpoint: optionalString(data.endpoint, '设备端点'),
    namespace: optionalString(data.namespace, '设备命名空间'),
  }
}
function nonEmptyOptionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const text = string(value, label).trim()
  return text || undefined
}
function signedInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ApiError(`Controller 返回的${label}数值不正确。`, 0, 'INVALID_RESPONSE')
  return value
}
function parseResidentBoundDevice(value: unknown): ResidentAgentBoundDevice {
  const data = object(value, '分身绑定设备')
  const rawType = data.type === undefined || data.type === '' ? undefined : oneOf(data.type, deviceTypes, '设备类型')
  return {
    deviceId: identifier(data.deviceId, '设备 ID'),
    mode: oneOf(data.mode, ['read_only', 'ask', 'allow'] as const, '设备权限'),
    ...(nonEmptyOptionalString(data.addedAt, '绑定时间') ? { addedAt: nonEmptyOptionalString(data.addedAt, '绑定时间') } : {}),
    ...(nonEmptyOptionalString(data.name, '设备名称') ? { name: nonEmptyOptionalString(data.name, '设备名称') } : {}),
    ...(rawType === undefined ? {} : { type: rawType }),
    ...(nonEmptyOptionalString(data.endpoint, '设备端点') ? { endpoint: nonEmptyOptionalString(data.endpoint, '设备端点') } : {}),
    ...(nonEmptyOptionalString(data.namespace, '设备命名空间') ? { namespace: nonEmptyOptionalString(data.namespace, '设备命名空间') } : {}),
  }
}
export function parseResidentAgent(value: unknown): ResidentAgent {
  const data = object(value, '分身')
  const scope = oneOf(data.scope, residentAgentScopes, '分身范围')
  const roleKind = data.roleKind === undefined || data.roleKind === ''
    ? 'specialist'
    : oneOf(data.roleKind, residentAgentRoleKinds, '分身职责')
  const projectId = nonEmptyOptionalString(data.projectId, '项目 ID')
  const parentAgentId = nonEmptyOptionalString(data.parentAgentId, '上级分身 ID')
  const description = data.description === undefined || data.description === null ? undefined : string(data.description, '说明')
  const instructions = data.instructions === undefined || data.instructions === null ? undefined : string(data.instructions, '分身职责说明')
  const machineId = nonEmptyOptionalString(data.machineId, '机器 ID')
  const cwd = nonEmptyOptionalString(data.cwd, '工作目录')
  const harnessId = nonEmptyOptionalString(data.harnessId, 'Harness ID')
  const modelId = nonEmptyOptionalString(data.modelId, '模型 ID')
  const configOptions = data.configOptions === undefined || data.configOptions === null
    ? undefined
    : parseStringRecord(data.configOptions, '模型设置')
  const boundDevices = data.boundDevices === undefined || data.boundDevices === null
    ? undefined
    : array(data.boundDevices, '绑定设备列表').map(parseResidentBoundDevice)
  const automationScopes = data.automationScopes === undefined || data.automationScopes === null
    ? undefined
    : array(data.automationScopes, '自动化授权范围').map((entry) => string(entry, '自动化授权项').trim()).filter(Boolean)
  const activeSessionId = nonEmptyOptionalString(data.activeSessionId, '活跃会话 ID')
  const activeSessionStatus = nonEmptyOptionalString(data.activeSessionStatus, '活跃会话状态')
  return {
    id: identifier(data.id, '分身 ID'),
    ...(data.personalMemoryWrite === undefined ? {} : { personalMemoryWrite: boolean(data.personalMemoryWrite, '维护个人记忆') }),
    ...(data.memoryLibraryBindings == null ? {} : {
      memoryLibraryBindings: array(data.memoryLibraryBindings, '分身记忆库').map(value => {
        const binding = object(value, '分身记忆库绑定')
        return {
          libraryId: identifier(binding.libraryId, '记忆库 ID'),
          mode: oneOf(binding.mode, ['read', 'write'] as const, '记忆库权限'),
        }
      }),
    }),
    scope,
    ...(projectId ? { projectId } : {}),
    ownerId: optionalString(data.ownerId, '所有者 ID') ?? '',
    ...(parentAgentId ? { parentAgentId } : {}),
    name: string(data.name, '分身名称'),
    ...(description ? { description } : {}),
    roleKind,
    ...(instructions ? { instructions } : {}),
    enabled: data.enabled === undefined ? true : boolean(data.enabled, '启用状态'),
    sortOrder: data.sortOrder === undefined || data.sortOrder === null ? 0 : signedInteger(data.sortOrder, '排序权重'),
    ...(machineId ? { machineId } : {}),
    ...(cwd ? { cwd } : {}),
    ...(harnessId ? { harnessId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(configOptions && Object.keys(configOptions).length > 0 ? { configOptions } : {}),
    ...(data.defaultWorktree === undefined ? {} : { defaultWorktree: boolean(data.defaultWorktree, '默认 Worktree 隔离') }),
    ...(boundDevices && boundDevices.length > 0 ? { boundDevices } : {}),
    ...(automationScopes !== undefined ? { automationScopes } : {}),
    ...(data.restrictedAutomation === undefined ? {} : { restrictedAutomation: boolean(data.restrictedAutomation, '分身自动化权限限制') }),
    epoch: data.epoch === undefined || data.epoch === null ? 1 : number(data.epoch, '代次'),
    ...(activeSessionId ? { activeSessionId } : {}),
    ...(activeSessionStatus ? { activeSessionStatus } : {}),
    ...(data.queuedInboxCount === undefined || data.queuedInboxCount === null ? {} : { queuedInboxCount: number(data.queuedInboxCount, '排队消息数') }),
    ...(data.circuitBroken === undefined ? {} : { circuitBroken: boolean(data.circuitBroken, '熔断状态') }),
    createdAt: optionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: optionalString(data.updatedAt, '更新时间') ?? '',
  }
}
function parseProjectTimer(value: unknown, projectId: string): ProjectTimer {
  const timer = object(value, '定时任务')
  if (timer.projectId !== projectId) throw new ApiError('定时任务与请求的项目不一致。', 0, 'INVALID_RESPONSE')
  const timestamp = (value: unknown) => {
    const text = identifier(value, '定时任务时间')
    if (!Number.isFinite(Date.parse(text))) throw new ApiError('定时任务时间无效。', 0, 'INVALID_RESPONSE')
    return text
  }
  const cron = optionalString(timer.cron, '定时表达式')
  const at = timer.at === undefined ? undefined : timestamp(timer.at)
  if (Boolean(cron?.trim()) === Boolean(at)) throw new ApiError('定时任务的执行时间不明确。', 0, 'INVALID_RESPONSE')
  const executionMode = timer.executionMode === undefined
    ? 'wake'
    : oneOf(timer.executionMode, ['wake', 'isolated', 'child'] as const, '定时任务执行方式')
  const context = optionalString(timer.context, '定时任务交接材料')
  if ((executionMode === 'child') !== Boolean(context?.trim())) throw new ApiError('定时任务的交接材料与执行方式不一致。', 0, 'INVALID_RESPONSE')
  return {
    id: identifier(timer.id, '定时任务 ID'), projectId,
    executionMode, context,
    lastSessionId: timer.lastSessionId === undefined ? undefined : identifier(timer.lastSessionId, '上次执行会话'),
    targetKind: oneOf(timer.targetKind, ['session', 'resident_agent'] as const, '定时任务目标类型'),
    targetId: identifier(timer.targetId, '定时任务目标'),
    message: identifier(timer.message, '定时任务内容'),
    status: oneOf(timer.status, ['active', 'paused', 'canceled', 'completed', 'disabled'] as const, '定时任务状态'),
    cron, at, tz: optionalString(timer.tz, '定时任务时区'),
    nextFireAt: timer.nextFireAt === undefined ? undefined : timestamp(timer.nextFireAt),
    lastFiredAt: timer.lastFiredAt === undefined ? undefined : timestamp(timer.lastFiredAt),
    createdAt: timestamp(timer.createdAt), updatedAt: timestamp(timer.updatedAt),
  }
}

function parseProject(value: unknown): Project {
  const data = object(value, '项目')
  const memoryLibraryIds = data.memoryLibraryIds === undefined || data.memoryLibraryIds === null
    ? undefined
    : array(data.memoryLibraryIds, '关联记忆库').map((item) => identifier(item, '记忆库 ID'))
  const memoryLibraryWriteIds = data.memoryLibraryWriteIds == null
    ? undefined
    : array(data.memoryLibraryWriteIds, '可写记忆库').map((item) => identifier(item, '可写记忆库 ID'))
  const accountPoolIds = data.accountPoolIds === undefined || data.accountPoolIds === null
    ? undefined
    : Object.fromEntries(
        Object.entries(object(data.accountPoolIds, '项目账号池')).map(([provider, poolId]) => [
          provider,
          string(poolId, '账号池 ID'),
        ]),
      )
  const gitCredentialIds = data.gitCredentialIds === undefined || data.gitCredentialIds === null
    ? undefined
    : Object.fromEntries(
        Object.entries(object(data.gitCredentialIds, '按域名 Git 凭据')).map(([host, credId]) => [
          host,
          string(credId, 'Git 凭据 ID'),
        ]),
      )
  const gitPushPolicy = data.gitPushPolicy === undefined || data.gitPushPolicy === null || data.gitPushPolicy === ''
    ? undefined
    : oneOf(data.gitPushPolicy, gitPushPolicies, 'Git 推送策略')
  return {
    id: identifier(data.id, '项目 ID'),
    name: string(data.name, '项目名称'),
    description: optionalString(data.description, '项目说明'),
    ...(data.isPersonal === undefined ? {} : { isPersonal: boolean(data.isPersonal, '个人默认空间标识') }),
    defaultMachineId: optionalString(data.defaultMachineId, '默认机器'),
    defaultHarnessId: optionalString(data.defaultHarnessId, '默认 Harness'),
    defaultModelId: optionalString(data.defaultModelId, '默认模型'),
    ...(data.defaultAutoApprove === undefined ? {} : { defaultAutoApprove: boolean(data.defaultAutoApprove, '默认跳过审批') }),
    ...(data.defaultWorktree === undefined ? {} : { defaultWorktree: boolean(data.defaultWorktree, '默认启用 Worktree') }),
    ...(gitPushPolicy === undefined ? {} : { gitPushPolicy }),
    superAgentSessionId: optionalString(data.superAgentSessionId, '项目总控会话'),
    gitCredentialId: optionalString(data.gitCredentialId, 'Git 凭据'),
    ...(gitCredentialIds === undefined ? {} : { gitCredentialIds }),
    ...(data.repoManifest === undefined || data.repoManifest === null ? {} : { repoManifest: parseRepoManifest(data.repoManifest) }),
    ...(memoryLibraryIds === undefined ? {} : { memoryLibraryIds }),
    ...(memoryLibraryWriteIds === undefined ? {} : { memoryLibraryWriteIds }),
    ...(accountPoolIds === undefined ? {} : { accountPoolIds }),
    ownerId: identifier(data.ownerId, '项目所有者'),
    createdAt: string(data.createdAt, '创建时间'),
    updatedAt: string(data.updatedAt, '更新时间'),
    myRole: oneOf(data.myRole, ['owner', 'admin', 'editor', 'viewer'] as const, '项目角色'),
  }
}
function parseMember(value: unknown): Member {
  const data = object(value, '项目成员')
  return { user: parseUser(data.user), role: oneOf(data.role, ['owner', 'admin', 'editor', 'viewer'] as const, '成员角色'), joinedAt: string(data.joinedAt, '加入时间') }
}
function parseLocation(value: unknown): ProjectLocation {
  const data = object(value, '项目执行位置')
  const mode: ProjectLocationMode | undefined = data.mode === undefined ? undefined : oneOf(data.mode, ['', 'attached', 'managed'] as const, '目录模式')
  const syncStatus: ProjectLocationSyncStatus | undefined = data.syncStatus === undefined || data.syncStatus === ''
    ? undefined
    : oneOf(data.syncStatus, ['idle', 'syncing', 'ready', 'failed'] as const, '同步状态')
  return {
    id: identifier(data.id, '执行位置 ID'),
    projectId: identifier(data.projectId, '项目 ID'),
    machineId: identifier(data.machineId, '机器 ID'),
    machineName: optionalString(data.machineName, '机器名称'),
    machineOwnerId: optionalString(data.machineOwnerId, '机器所属账户'),
    machineOwnerName: optionalString(data.machineOwnerName, '机器所属账户名称'),
    cwd: string(data.cwd, '项目目录'),
    name: optionalString(data.name, '位置名称'),
    ...(mode === undefined ? {} : { mode }),
    gitRemoteFingerprint: optionalString(data.gitRemoteFingerprint, 'Git 远端指纹'),
    ...(syncStatus === undefined ? {} : { syncStatus }),
    lastSyncedAt: optionalString(data.lastSyncedAt, '最近同步时间'),
    syncError: optionalString(data.syncError, '同步错误'),
    createdAt: string(data.createdAt, '创建时间'),
  }
}
function parseGitDiffFile(value: unknown): GitDiffFile {
  const data = object(value, '变更文件')
  return {
    path: string(data.path, '文件路径'),
    status: string(data.status, '变更状态'),
    ...(data.additions === undefined ? {} : { additions: number(data.additions, '新增行数') }),
    ...(data.deletions === undefined ? {} : { deletions: number(data.deletions, '删除行数') }),
  }
}
export function parseGitDiffResponse(value: unknown): GitDiffResponse {
  const data = object(value, '代码变更')
  return {
    cwd: optionalString(data.cwd, '工作目录') ?? '',
    isGitRepo: boolean(data.isGitRepo, 'Git 仓库状态'),
    branch: optionalString(data.branch, 'Git 分支'),
    ...(data.worktree === undefined ? {} : { worktree: boolean(data.worktree, 'Worktree 状态') }),
    files: data.files === undefined || data.files === null ? [] : array(data.files, '变更文件列表').map(parseGitDiffFile),
    diff: data.diff === undefined ? '' : string(data.diff, '代码差异'),
    ...(data.truncated === undefined ? {} : { truncated: boolean(data.truncated, '截断标识') }),
  }
}
function parseWorkspaceProbeEntry(value: unknown): WorkspaceProbeEntry {
  const data = object(value, '目录项')
  return {
    name: string(data.name, '目录名'),
    path: string(data.path, '目录路径'),
    ...(data.isGitRepo === undefined ? {} : { isGitRepo: boolean(data.isGitRepo, 'Git 仓库标识') }),
    gitBranch: optionalString(data.gitBranch, 'Git 分支'),
    gitRemoteUrl: optionalString(data.gitRemoteUrl, 'Git 远端地址'),
    gitRemoteFingerprint: optionalString(data.gitRemoteFingerprint, 'Git 远端指纹'),
    ...(data.dirtyCount === undefined ? {} : { dirtyCount: number(data.dirtyCount, '未提交文件数') }),
    ...(data.hasAgentsMd === undefined ? {} : { hasAgentsMd: boolean(data.hasAgentsMd, 'AGENTS.md 标识') }),
    ...(data.skillCount === undefined ? {} : { skillCount: number(data.skillCount, '本地技能数') }),
  }
}
function parseWorkspaceProbeDetail(value: unknown): WorkspaceProbeDetail {
  const data = object(value, '工作区详情')
  const localFilesObj = data.localFiles === undefined || data.localFiles === null ? undefined : object(data.localFiles, '本地配置文件')
  return {
    ...(data.isGitRepo === undefined ? {} : { isGitRepo: boolean(data.isGitRepo, 'Git 仓库标识') }),
    gitBranch: optionalString(data.gitBranch, 'Git 分支'),
    gitRemoteUrl: optionalString(data.gitRemoteUrl, 'Git 远端地址'),
    gitRemoteFingerprint: optionalString(data.gitRemoteFingerprint, 'Git 远端指纹'),
    ...(data.dirtyCount === undefined ? {} : { dirtyCount: number(data.dirtyCount, '未提交文件数') }),
    ...(data.subrepos === undefined || data.subrepos === null ? {} : {
      subrepos: array(data.subrepos, '子仓库').map((item) => {
        const entry = object(item, '子仓库')
        return {
          relPath: string(entry.relPath, '子仓库路径'),
          gitBranch: optionalString(entry.gitBranch, '子仓库分支'),
          gitRemoteUrl: optionalString(entry.gitRemoteUrl, '子仓库远端'),
          ...(entry.dirtyCount === undefined ? {} : { dirtyCount: number(entry.dirtyCount, '子仓库未提交数') }),
        }
      }),
    }),
    ...(data.worktrees === undefined || data.worktrees === null ? {} : {
      worktrees: array(data.worktrees, 'Worktree 列表').map((item) => {
        const entry = object(item, 'Worktree')
        return { path: string(entry.path, 'Worktree 路径'), branch: optionalString(entry.branch, 'Worktree 分支') }
      }),
    }),
    ...(localFilesObj ? {
      localFiles: {
        ...(localFilesObj.instructionFiles === undefined || localFilesObj.instructionFiles === null ? {} : {
          instructionFiles: array(localFilesObj.instructionFiles, '规则文件').map((item) => string(item, '规则文件')),
        }),
        ...(localFilesObj.skills === undefined || localFilesObj.skills === null ? {} : {
          skills: array(localFilesObj.skills, '本地技能').map((item) => {
            const entry = object(item, '本地技能')
            return { name: string(entry.name, '技能名称'), path: string(entry.path, '技能路径') }
          }),
        }),
        ...(localFilesObj.mcpFiles === undefined || localFilesObj.mcpFiles === null ? {} : {
          mcpFiles: array(localFilesObj.mcpFiles, 'MCP 配置文件').map((item) => string(item, 'MCP 配置文件')),
        }),
      },
    } : {}),
  }
}
export function parseWorkspaceProbeResponse(value: unknown): WorkspaceProbeResponse {
  const data = object(value, '目录探测响应')
  return {
    roots: data.roots === undefined || data.roots === null ? [] : array(data.roots, '允许根目录').map((item) => string(item, '允许根目录')),
    currentCwd: optionalString(data.currentCwd, '当前目录'),
    entries: data.entries === undefined || data.entries === null ? [] : array(data.entries, '目录列表').map(parseWorkspaceProbeEntry),
    ...(data.workspace === undefined || data.workspace === null ? {} : { workspace: parseWorkspaceProbeDetail(data.workspace) }),
  }
}
function parseWorkspaceFileEntry(value: unknown): WorkspaceFileEntry {
  const data = object(value, '工作区文件项')
  return {
    path: string(data.path, '文件路径'),
    isDir: boolean(data.isDir, '目录标识'),
  }
}
export function parseWorkspaceFilesResponse(value: unknown): WorkspaceFilesResponse {
  const data = object(value, '工作区文件列表')
  return {
    cwd: optionalString(data.cwd, '工作目录') ?? '',
    files: data.files === undefined || data.files === null ? [] : array(data.files, '文件列表').map(parseWorkspaceFileEntry),
    ...(data.truncated === undefined ? {} : { truncated: boolean(data.truncated, '截断标识') }),
  }
}
function parseInvitation(value: unknown): Invitation {
  const data = object(value, '项目邀请')
  return {
    id: identifier(data.id, '邀请 ID'),
    projectId: identifier(data.projectId, '项目 ID'),
    role: oneOf(data.role, ['admin', 'editor', 'viewer'] as const, '邀请角色'),
    email: optionalString(data.email, '邀请邮箱'),
    createdAt: string(data.createdAt, '创建时间'),
    ...(data.expiresAt === undefined || data.expiresAt === null ? {} : { expiresAt: string(data.expiresAt, '有效期') }),
    ...(data.permanent === undefined ? {} : { permanent: boolean(data.permanent, '永久有效') }),
    ...(data.maxUses === undefined ? {} : { maxUses: number(data.maxUses, '最大使用次数') }),
    ...(data.unlimitedUses === undefined ? {} : { unlimitedUses: boolean(data.unlimitedUses, '无限次数') }),
    usedCount: data.usedCount === undefined ? 0 : number(data.usedCount, '已使用次数'),
    inviteToken: optionalString(data.inviteToken, '邀请凭据'),
    ...(data.usedAt === undefined || data.usedAt === null ? {} : { usedAt: string(data.usedAt, '使用时间') }),
    ...(data.revokedAt === undefined || data.revokedAt === null ? {} : { revokedAt: string(data.revokedAt, '撤销时间') }),
  }
}
function parseInspectCapabilities(value: unknown): InspectCapabilities {
  const data = object(value, 'Harness 查询能力')
  return { models: boolean(data.models, '模型列表'), skills: boolean(data.skills, 'Skill 列表'), commands: boolean(data.commands, '命令列表'), nativeSessions: boolean(data.nativeSessions, '原生会话列表'), nativeHistory: boolean(data.nativeHistory, '原生历史'), modelSelection: boolean(data.modelSelection, '模型选择'), ...(data.account === undefined ? {} : { account: boolean(data.account, '原生账号') }) }
}
function parseModel(value: unknown): Model {
  const data = object(value, '模型')
  return { id: identifier(data.id, '模型 ID'), name: string(data.name, '模型名称'), description: optionalString(data.description, '模型说明'), ...(data.isDefault === undefined ? {} : { isDefault: boolean(data.isDefault, '默认模型') }), ...(data.hidden === undefined ? {} : { hidden: boolean(data.hidden, '原生隐藏模型') }), ...(data.configOptions === undefined ? {} : { configOptions: array(data.configOptions, '模型原生设置').map(parseConfigOption) }) }
}
function parseConfigOption(value: unknown) {
  const data = object(value, '原生设置')
  return { id: identifier(data.id, '设置 ID'), name: string(data.name, '设置名称'), category: optionalString(data.category, '设置分类'), type: oneOf(data.type, ['select'] as const, '设置类型'), currentValue: string(data.currentValue, '当前设置'), options: array(data.options, '可选设置').map(value => { const option = object(value, '可选设置'); return { value: string(option.value, '设置值'), name: string(option.name, '设置名称'), description: optionalString(option.description, '设置说明') } }) }
}
const catalogActivities: readonly CatalogActivity[] = ['idle', 'refreshing', 'awaiting_worker', 'awaiting_credentials', 'failed']
const catalogErrorCodes: readonly CatalogErrorCode[] = ['auth_required', 'startup_failed', 'timeout', 'unsupported', 'model_unavailable']
function parseCatalog(value: unknown): CatalogStatus {
  const data = object(value, '目录状态')
  return {
    state: oneOf(data.state, ['unloaded', 'ready', 'stale'] as const, '目录状态'),
    ...(data.activity === undefined ? {} : { activity: oneOf(data.activity, catalogActivities, '目录活动状态') }),
    ...(data.errorCode === undefined ? {} : { errorCode: oneOf(data.errorCode, catalogErrorCodes, '目录错误码') }),
    ...(data.revision === undefined ? {} : { revision: number(data.revision, '目录版本') }),
    modelId: optionalString(data.modelId, '目录模型'),
    fetchedAt: optionalString(data.fetchedAt, '目录读取时间'),
    lastAttemptAt: optionalString(data.lastAttemptAt, '目录刷新时间'),
    error: optionalString(data.error, '目录刷新错误'),
  }
}
function parseToken(value: unknown): Token {
  const data = object(value, 'Harness 输入项')
  return { id: identifier(data.id, '输入项 ID'), kind: oneOf(data.kind, ['skill', 'command', 'mention'] as const, '输入项类型'), prefix: string(data.prefix, '输入前缀'), name: string(data.name, '输入项名称'), description: optionalString(data.description, '输入项说明'), insertText: string(data.insertText, '插入内容') }
}
function parseNativeSession(value: unknown): NativeSession {
  const data = object(value, '原生会话')
  return { id: identifier(data.id, '原生会话 ID'), title: string(data.title, '原生会话标题'), cwd: string(data.cwd, '原生会话目录'), updatedAt: optionalString(data.updatedAt, '更新时间') }
}
function parseNativeDetail(value: unknown): NativeSessionDetail {
  const data = object(value, '原生会话历史')
  return { id: identifier(data.id, '原生会话 ID'), title: string(data.title, '原生会话标题'), cwd: string(data.cwd, '原生会话目录'), updatedAt: optionalString(data.updatedAt, '更新时间'), messages: array(data.messages, '原生消息').map((entry) => { const message = object(entry, '原生消息'); return { role: oneOf(message.role, ['user', 'assistant'] as const, '原生消息角色'), text: string(message.text, '原生消息内容') } }) }
}
const inspectKinds: readonly InspectKind[] = ['catalog', 'native_sessions', 'native_session', 'account']
export function parseInspectResult(value: unknown): InspectResult {
  const data = object(value, 'Harness 查询结果')
  const kind = oneOf(data.kind, inspectKinds, '查询类型')
  const capabilities = parseInspectCapabilities(data.capabilities)
  let account
  try { account = parseNativeAccountInspection(data) }
  catch (error) { if (error instanceof NativeAccountContractError) throw new ApiError(error.message, 0, 'INVALID_RESPONSE'); throw error }
  return {
    kind, capabilities,
    ...(account === undefined ? {} : { account }),
    ...(data.models === undefined ? {} : { models: array(data.models, '模型').map(parseModel) }),
    ...(data.configOptions === undefined ? {} : { configOptions: array(data.configOptions, '原生设置').map(parseConfigOption) }),
    ...(data.catalog === undefined ? {} : { catalog: parseCatalog(data.catalog) }),
    ...(data.harnessKey === undefined ? {} : { harnessKey: identifier(data.harnessKey, 'Harness 身份') }),
    ...(data.tokens === undefined ? {} : { tokens: array(data.tokens, '输入项').map(parseToken) }),
    ...(data.nativeSessions === undefined ? {} : { nativeSessions: array(data.nativeSessions, '原生会话').map(parseNativeSession) }),
    ...(data.nativeSession === undefined ? {} : { nativeSession: parseNativeDetail(data.nativeSession) }),
    nextCursor: optionalString(data.nextCursor, '查询游标'),
    ...(data.warnings === undefined ? {} : { warnings: array(data.warnings, '查询提示').map((entry) => string(entry, '查询提示')) }),
  }
}
export function parseOperation(value: unknown): Operation {
  const data = object(value, '查询操作')
  const kind = oneOf(data.kind, inspectKinds, '查询类型')
  const result = data.result === undefined ? undefined : parseInspectResult(data.result)
  if (result && result.kind !== kind) throw new ApiError('查询结果类型与操作不一致。', 0, 'INVALID_RESPONSE')
  const status = oneOf(data.status, ['pending', 'succeeded', 'failed', 'expired', 'cancelled'] as const, '查询状态')
  if (status === 'succeeded' && !result) throw new ApiError('查询已完成，但缺少结果。', 0, 'INVALID_RESPONSE')
  return { id: identifier(data.id, '操作 ID'), machineId: identifier(data.machineId, '查询机器'), harnessId: identifier(data.harnessId, '查询 Harness'), projectId: optionalString(data.projectId, '查询项目'), kind, status, createdAt: string(data.createdAt, '查询时间'), expiresAt: string(data.expiresAt, '查询有效期'), result, error: optionalString(data.error, '查询错误') }
}

function cancelled(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('操作已取消。', 'AbortError')
}
function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelled(signal))
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(cancelled(signal)) }
    const timer = window.setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, milliseconds)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
function requestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const ASSET_TRANSFER_TIMEOUT_MS = 330_000

type RequestOptions = { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; public?: boolean; bearer?: string; sensitive?: boolean; credentials?: RequestCredentials; guardIdentity?: boolean; fingerprint?: string; accountTransition?: boolean; headers?: Record<string, string>; timeoutMs?: number; compressBody?: boolean; keepalive?: boolean; idempotencyKey?: string; allowStatuses?: readonly number[]; responseType?: 'blob' }

async function maybeGzipJsonBody(serialized: string): Promise<{ body: BodyInit; compressed: boolean }> {
  if (serialized.length < 32 * 1024 || typeof CompressionStream !== 'function' || typeof Response !== 'function') {
    return { body: serialized, compressed: false }
  }
  try {
    const stream = new Blob([serialized]).stream().pipeThrough(new CompressionStream('gzip'))
    const buffer = await new Response(stream).arrayBuffer()
    if (buffer.byteLength > 0 && buffer.byteLength < serialized.length) {
      return { body: new Uint8Array(buffer), compressed: true }
    }
  } catch {
    // Gracefully fall back to uncompressed JSON when CompressionStream is unavailable in the runtime.
  }
  return { body: serialized, compressed: false }
}

function storageContract<T>(parse: () => T): T {
  try { return parse() } catch (error) {
    if (error instanceof StorageContractError) throw new ApiError(error.message, 0, 'INVALID_RESPONSE')
    throw error
  }
}

function storageEntity<T>(key: string, parse: (value: unknown) => T): (value: unknown) => T {
  return value => {
    const data = object(value, '存储响应')
    return parse(Object.hasOwn(data, key) ? data[key] : data)
  }
}

function storageAcknowledged(value: unknown): void {
  const data = object(value, '存储操作结果')
  if (data.ok !== undefined && data.ok !== true) throw new ApiError('存储服务未确认操作成功。', 0, 'INVALID_RESPONSE')
}

function storageEndpoint(collection: string, id?: string, action?: string): string {
  if (id === '' || id === '.' || id === '..') throw new ApiError('存储标识无效。', 0, 'INVALID_INPUT')
  return `/storage/${collection}${id === undefined ? '' : `/${encodeURIComponent(id)}`}${action ? `/${action}` : ''}`
}

function storageQuery(params: Record<string, string>): string {
  return `?${new URLSearchParams(params)}`
}

function storageTransferError(status: number, body: string): ApiError {
  try {
    const data = object(JSON.parse(body) as unknown, '存储错误')
    const error = object(data.error, '存储错误详情')
    return new ApiError(string(error.message, '错误说明'), status, string(error.code, '错误代码'))
  } catch {
    return new ApiError(`存储请求失败（HTTP ${status}）。`, status, 'STORAGE_REQUEST_FAILED')
  }
}

async function uploadWithProgress(
  url: string, file: Blob, headers: Record<string, string>, signal: AbortSignal,
  onProgress: NonNullable<StorageUploadOptions['onProgress']>,
): Promise<{ status: number; body: string }> {
  const xhr = new XMLHttpRequest()
  const abort = () => xhr.abort()
  try {
    return await new Promise((resolve, reject) => {
      xhr.upload.addEventListener('progress', event => onProgress(event.loaded, event.lengthComputable ? event.total : file.size))
      xhr.addEventListener('load', () => resolve({ status: xhr.status, body: xhr.responseText }))
      xhr.addEventListener('error', () => reject(new ApiError('无法上传文件，请检查连接后重试。')))
      xhr.addEventListener('abort', () => reject(cancelled(signal)))
      xhr.open('PUT', url)
      xhr.withCredentials = true
      for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value)
      if (signal.aborted) { reject(cancelled(signal)); return }
      signal.addEventListener('abort', abort, { once: true })
      xhr.send(file)
    })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function uploadFormDataWithProgress(
  url: string,
  formData: FormData,
  headers: Record<string, string>,
  withCredentials: boolean,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ status: number; body: string; actor: string | null }> {
  const xhr = new XMLHttpRequest()
  const abort = () => xhr.abort()
  try {
    return await new Promise((resolve, reject) => {
      xhr.upload.addEventListener('progress', event => onProgress(event.loaded, event.lengthComputable ? event.total : 0))
      xhr.addEventListener('load', () => resolve({
        status: xhr.status,
        body: xhr.responseText,
        actor: xhr.getResponseHeader('X-ForkSelf-Actor-Id'),
      }))
      xhr.addEventListener('error', () => reject(new ApiError('无法上传发布包，请检查连接后重试。')))
      xhr.addEventListener('abort', () => reject(cancelled(signal)))
      xhr.open('POST', url)
      xhr.withCredentials = withCredentials
      for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value)
      if (signal.aborted) { reject(cancelled(signal)); return }
      signal.addEventListener('abort', abort, { once: true })
      xhr.send(formData)
    })
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export type AccountBoundary = { status: 'ready' | 'checking' | 'changed' | 'signed-out' | 'failed'; message: string }
export type StartConversationOptions = { signal?: AbortSignal; onCreated?: (session: Session) => void }
export class ConversationStartError extends ApiError {
  constructor(message: string, readonly session: Session | undefined, readonly cause: unknown, readonly phase: 'open' | 'message' = 'open') {
    super(message, cause instanceof ApiError ? cause.status : 0, cause instanceof ApiError ? cause.code : 'START_FAILED')
    this.name = 'ConversationStartError'
  }
}

import { parseCaseBoard, parseBoardDetail, parseBudget } from './case-board-contract'
import { applyLayoutDelta, parseLayoutSnapshot } from './workspace-layout'
import type { LayoutPatch, LayoutSnapshot } from './workspace-layout'
import { parseWorkOverview } from './work-overview-contract'
import { parseSessionGrants, SessionGrantContractError, type SessionGrantChange } from './session-grants-contract'
import {
  parseAttachmentReview, parseCreatedReviewInvite, parseReviewNote, reviewClientId, reviewId, reviewInviteInput, reviewNoteInput, reviewNoteText, reviewToken, ReviewContractError,
  type ReviewData, type ReviewGuest, type ReviewInvite, type ReviewInviteInput, type ReviewNote, type ReviewNoteInput, type ReviewOwner, type ReviewTarget,
} from './attachment-review-contract'
import { parseReplyNoteResult, parseReplyNotes, replyNoteInput, replySequence, type ReplyNoteInput, type ReplyReviewNote } from './reply-review-contract'
import { parseWorkUsage, UsageContractError, type UsageQuery } from './work-usage-contract'
import type { BudgetInput, CaseCommand, NewTask, NewWorkCase, TaskCommand, ReassignReview } from './case-board-contract'

function ownerReviewPath(target: ReviewOwner) {
  return `/sessions/${reviewId(target.sessionId)}/attachments/${reviewId(target.assetId)}/review`
}

// Reuse this target across polls, file reads and comments for one counted page view.
export function newReviewGuest(token: string): ReviewGuest {
  return { token, clientId: requestId() }
}

export class PlatformApi {
  readonly origin: string
  private token?: string
  private readonly legacy: boolean
  private readonly pending = new Map<string, string>()
  private readonly shareViewTokens = new Map<string, string>()
  private readonly tableShareViewTokens = new Map<string, string>()
  private readonly childShareParents = new Map<string, string>()
  // Weak keys keep retries stable without retaining large Base64 bodies in the pending map.
  private readonly assetAttempts = new WeakMap<object, string>()
  private readonly credentialAttempts = new WeakMap<object, string>()
  private csrfToken?: string
  private user?: User
  private revision = 0
  private readonly identityListeners = new Set<() => void>()
  private authBusy = false
  private requestFence = 0
  private boundary: AccountBoundary = { status: 'ready', message: '' }
  private stagedAuth?: AuthResponse
  private readonly boundaryListeners = new Set<() => void>()
  private readonly privateRequests = new Set<AbortController>()
  private readonly imageViews = new Map<string, { viewers: number; images: Map<string, string>; size: number }>()
  private readonly authTransactions = new Set<string>()
  private readonly authTransactionDeadlines = new Map<string, number>()
  private readonly settledTransactions = new Set<string>()
  private authSync?: ReturnType<typeof openAuthSync>
  private backgroundAccountCheck?: { identity: number; fence: number; controller: AbortController; promise: Promise<void> }
  private actorProbe?: { identity: number; fence: number; startedAt: number; controller: AbortController; waiters: number; promise: Promise<AuthResponse> }
  private serverSupportsActorHeader = false

  constructor(origin = window.location.origin, token?: string) {
    this.origin = normalizeOrigin(origin)
    if (token !== undefined && (!token.trim() || /[\r\n]/.test(token))) throw new Error('请输入有效的管理令牌。')
    this.token = token?.trim()
    this.legacy = token !== undefined
  }

  get identityVersion(): number { return this.revision }
  get identityKey(): string { return `${this.legacy ? 'legacy' : this.user?.id ?? 'anonymous'}:${this.revision}` }
  get currentUser(): User | undefined { return this.user }
  get hasLegacyCredential(): boolean { return Boolean(this.token) }
  get accountBoundary(): AccountBoundary { return this.boundary }
  get accountVerified(): boolean { return this.legacy || this.boundary.status === 'ready' }
  websocketUrl(path: string): string {
    const normalized = path.startsWith('/') ? path : `/${path}`
    const url = new URL(normalized, this.origin)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.hash = ''
    return url.href
  }
  getShareViewToken(sessionId: string): string | undefined {
    let current: string | undefined = sessionId
    const visited = new Set<string>()
    while (current && !visited.has(current)) {
      const token = this.shareViewTokens.get(current)
      if (token) return token
      visited.add(current)
      current = this.childShareParents.get(current)
    }
    return undefined
  }
  registerChildShareSession(childSessionId: string, parentSessionId: string): void {
    if (childSessionId && parentSessionId && childSessionId !== parentSessionId) {
      this.childShareParents.set(childSessionId, parentSessionId)
    }
  }
  clearShareViewToken(sessionId: string): void {
    this.shareViewTokens.delete(sessionId)
    this.childShareParents.delete(sessionId)
    for (const [childId, parentId] of this.childShareParents) {
      if (parentId === sessionId) this.childShareParents.delete(childId)
    }
  }
  getTableShareViewToken(tableId: string): string | undefined {
    return this.tableShareViewTokens.get(tableId)
  }
  setTableShareViewToken(tableId: string, viewToken: string): void {
    if (tableId && viewToken) this.tableShareViewTokens.set(tableId, viewToken)
  }
  clearTableShareViewToken(tableId: string): void {
    this.tableShareViewTokens.delete(tableId)
  }
  readonly subscribeIdentity = (listener: () => void): (() => void) => { this.identityListeners.add(listener); return () => { this.identityListeners.delete(listener) } }
  readonly subscribeAccountBoundary = (listener: () => void): (() => void) => {
    this.boundaryListeners.add(listener)
    if (!this.legacy && !this.authSync) this.authSync = openAuthSync(this.origin, message => {
      if (message.type === 'begin') {
        if (this.settledTransactions.has(message.transaction) || this.authTransactions.has(message.transaction)) return
        if (this.authTransactions.size >= 32) { this.suspendAccount('登录状态变更过于频繁，请稍后重新确认账户。'); return }
        this.authTransactions.add(message.transaction); this.authTransactionDeadlines.set(message.transaction, Date.now() + 20_000); this.suspendAccount('另一个窗口正在变更登录状态。')
      } else if (this.authTransactions.delete(message.transaction)) {
        this.authTransactionDeadlines.delete(message.transaction)
        this.settledTransactions.add(message.transaction)
        if (this.settledTransactions.size > 128) this.settledTransactions.delete(this.settledTransactions.values().next().value!)
        if (!this.authTransactions.size) void this.recheckAccount()
      }
    })
    return () => { this.boundaryListeners.delete(listener); if (!this.boundaryListeners.size) { this.authSync?.close(); this.authSync = undefined } }
  }
  private setBoundary(status: AccountBoundary['status'], message = '') {
    this.boundary = { status, message }
    for (const listener of this.boundaryListeners) listener()
  }
  private boundaryError() { return new ApiError('登录状态需要重新确认；本页编辑已保留。', 0, 'AUTH_RECHECK_REQUIRED') }
  private failActorCheck(error: unknown) {
    this.stagedAuth = undefined
    if (error instanceof ApiError && error.status === 401) {
      this.setBoundary('signed-out', '当前浏览器已退出登录。本页编辑仍保留。')
    } else {
      this.setBoundary('failed', '暂时无法确认当前账户，正在自动重试。')
    }
  }
  private suspendAccount(message: string) {
    this.requestFence++
    this.imageViews.clear()
    this.actorProbe?.controller.abort()
    this.actorProbe = undefined
    this.backgroundAccountCheck?.controller.abort()
    for (const controller of this.privateRequests) controller.abort(this.boundaryError())
    this.setBoundary('checking', message)
  }
  private assertRequestScope(identity: number, fence: number) {
    this.assertIdentity(identity)
    if (!this.accountVerified || this.requestFence !== fence) throw this.boundaryError()
  }
  private async probeCookieActor(signal?: AbortSignal): Promise<AuthResponse> {
    const response = await fetch(`${this.origin}/api/v1/auth/me`, { credentials: 'include', redirect: 'error', cache: 'no-store', signal })
    if (response.headers?.get('X-ForkSelf-Actor-Id')) this.serverSupportsActorHeader = true
    if (!response.ok) throw new ApiError('当前登录已失效，请重新确认账户。', response.status, 'AUTH_RECHECK_REQUIRED')
    return parseAuth(await response.json())
  }
  checkAccountInBackground(): Promise<void> {
    if (this.legacy || !this.user || !this.accountVerified || this.authTransactions.size) return Promise.resolve()
    const identity = this.revision, fence = this.requestFence, expectedUser = this.user.id
    const current = this.backgroundAccountCheck
    if (current?.identity === identity && current.fence === fence) return current.promise
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 15_000)
    // A same-actor focus check leaves the current UI and its in-flight work intact.
    const promise = (async () => {
      try { await this.verifyResponseActor(expectedUser, identity, fence, controller.signal) }
      catch {
        if (this.revision !== identity || this.requestFence !== fence || this.user?.id !== expectedUser || !this.accountVerified || this.authTransactions.size) return
        this.suspendAccount('无法确认当前登录账户。')
        this.failActorCheck(undefined)
      } finally {
        clearTimeout(timer)
        if (this.backgroundAccountCheck?.controller === controller) this.backgroundAccountCheck = undefined
      }
    })()
    this.backgroundAccountCheck = { identity, fence, controller, promise }
    return promise
  }
  async recheckAccount(retryExpiredTransition = false): Promise<void> {
    if (this.legacy || !this.user) return
    if (this.authTransactions.size) {
      if (!retryExpiredTransition || [...this.authTransactionDeadlines.values()].some(deadline => deadline > Date.now())) return
      this.authTransactions.clear(); this.authTransactionDeadlines.clear()
    }
    this.suspendAccount('正在确认当前登录账户…')
    const expected = this.requestFence
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 15_000)
    try {
      const auth = await this.probeCookieActor(controller.signal)
      if (this.requestFence !== expected || this.authTransactions.size) return
      if (auth.user.id === this.user?.id) {
        this.user = auth.user; this.csrfToken = auth.csrfToken; this.stagedAuth = undefined
        this.setBoundary('ready')
      } else { this.stagedAuth = auth; this.setBoundary('changed', '当前浏览器已登录其他账户。本页原有编辑仍保留。') }
    } catch (error) {
      if (this.requestFence !== expected || this.authTransactions.size) return
      this.failActorCheck(error)
    } finally { clearTimeout(timer) }
  }
  async acceptAccountChange(): Promise<void> {
    await this.recheckAccount()
    if (!['changed', 'signed-out'].includes(this.boundary.status) || this.authTransactions.size) return
    this.changeIdentity(this.stagedAuth, true)
    this.stagedAuth = undefined
    this.setBoundary('ready')
  }
  async confirmAccountActor(): Promise<boolean> {
    if (this.legacy) return true
    if (!this.user || !this.accountVerified) return false
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 15_000)
    try { await this.verifyResponseActor(this.user.id, this.revision, this.requestFence, controller.signal); return this.accountVerified }
    catch { return false }
    finally { clearTimeout(timer) }
  }
  private async verifyResponseActor(
    expectedUser: string,
    identity: number,
    fence: number,
    signal: AbortSignal,
    probeOptions?: { minStartedAt?: number; joinInFlight?: boolean },
  ) {
    this.assertRequestScope(identity, fence)
    let auth: AuthResponse
    try {
      if (signal.aborted) throw cancelled(signal)
      const existing = this.actorProbe
      const canJoin =
        existing !== undefined &&
        existing.identity === identity &&
        existing.fence === fence &&
        !existing.controller.signal.aborted &&
        (probeOptions?.joinInFlight === true ||
          (probeOptions?.minStartedAt !== undefined && existing.startedAt >= probeOptions.minStartedAt))
      let entry: NonNullable<PlatformApi['actorProbe']>
      if (canJoin) {
        entry = existing
        entry.waiters += 1
      } else {
        const startedAt = performance.now()
        const probeController = new AbortController()
        const sharedPromise = this.probeCookieActor(probeController.signal)
        entry = { identity, fence, startedAt, controller: probeController, waiters: 1, promise: sharedPromise }
        this.actorProbe = entry
        sharedPromise.then(
          () => { if (this.actorProbe === entry) this.actorProbe = undefined },
          () => { if (this.actorProbe === entry) this.actorProbe = undefined },
        )
      }
      auth = await new Promise<AuthResponse>((resolve, reject) => {
        let settled = false
        const release = (aborted: boolean) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          entry.waiters = Math.max(0, entry.waiters - 1)
          if (aborted && entry.waiters === 0) {
            if (this.actorProbe === entry) this.actorProbe = undefined
            entry.controller.abort(signal.reason)
          }
        }
        const onAbort = () => {
          release(true)
          reject(cancelled(signal))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        entry.promise.then(
          (value) => {
            release(false)
            resolve(value)
          },
          (err) => {
            release(false)
            reject(err)
          },
        )
      })
    }
    catch (error) {
      if (signal.aborted) throw cancelled(signal)
      this.assertRequestScope(identity, fence)
      this.suspendAccount('无法确认此响应所属的账户。')
      this.failActorCheck(error)
      throw this.boundaryError()
    }
    this.assertRequestScope(identity, fence)
    if (auth.user.id !== expectedUser) {
      this.suspendAccount('当前浏览器的登录账户已变化。')
      this.stagedAuth = auth
      this.setBoundary('changed', '当前浏览器已登录其他账户。本页原有编辑仍保留。')
      throw this.boundaryError()
    }
    this.csrfToken = auth.csrfToken
  }
  private beginAuthTransition() {
    const transaction = authTransactionId()
    this.authTransactions.add(transaction)
    this.authTransactionDeadlines.set(transaction, Date.now() + 20_000)
    this.suspendAccount('正在变更登录状态…')
    this.authSync?.send('begin', transaction)
    return transaction
  }
  private endAuthTransition(transaction: string, committed: boolean) {
    this.authTransactions.delete(transaction)
    this.authTransactionDeadlines.delete(transaction)
    this.settledTransactions.add(transaction)
    this.authSync?.send('settled', transaction)
    if (!this.authTransactions.size) {
      if (committed) this.setBoundary('ready')
      else if (this.user) void this.recheckAccount()
      else this.setBoundary('ready')
    }
  }

  private changeIdentity(auth?: AuthResponse, force = false) {
    const changed = force || this.user?.id !== auth?.user.id
    this.user = auth?.user
    this.csrfToken = auth?.csrfToken
    if (!changed) return
    this.pending.clear()
    this.imageViews.clear()
    this.shareViewTokens.clear()
    this.tableShareViewTokens.clear()
    this.childShareParents.clear()
    this.revision++
    for (const listener of this.identityListeners) listener()
  }
  private assertIdentity(expected: number) {
    if (expected !== this.revision) throw new ApiError('账户已变化，此次操作的旧结果已忽略。', 0, 'AUTH_CONTEXT_CHANGED')
  }

  private async request<T = unknown>(path: string, body?: unknown, signal?: AbortSignal, parse?: (value: unknown) => T, options: RequestOptions = {}): Promise<T> {
    if (signal?.aborted) throw cancelled(signal)
    if (this.legacy && !this.token && !options.public) throw new ApiError('已断开高级连接，请重新连接。', 401, 'UNAUTHORIZED')
    const expectedIdentity = this.revision
    const accountRequest = !this.legacy && !options.public && !options.accountTransition
    if (accountRequest && !this.accountVerified) throw this.boundaryError()
    const expectedFence = this.requestFence
    const expectedUser = this.user?.id
    const method = options.method ?? (body === undefined ? 'GET' : 'POST')
    const isMutation = method !== 'GET'
    const multipart = body instanceof FormData ? body : undefined
    const serialized = body === undefined || multipart ? undefined : JSON.stringify(body)
    const fingerprint = !isMutation || options.sensitive || multipart ? undefined : options.fingerprint ?? `${method} ${path}\n${serialized ?? ''}`
    const headers: Record<string, string> = { Accept: options.responseType === 'blob' ? '*/*' : 'application/json', ...(options.headers ?? {}) }
    if (!options.public && this.shareViewTokens.size > 0) {
      const match = path.match(/^\/sessions\/([^/?]+)/)
      if (match) {
        const shareViewToken = this.getShareViewToken(decodeURIComponent(match[1]))
        if (shareViewToken) headers['X-Share-View-Token'] = shareViewToken
      }
    }
    if (!options.public && this.tableShareViewTokens.size > 0) {
      const match = path.match(/^\/tables\/([^/?]+)/)
      if (match) {
        const shareViewToken = this.getTableShareViewToken(decodeURIComponent(match[1]))
        if (shareViewToken && !headers['X-Share-View-Token']) headers['X-Share-View-Token'] = shareViewToken
      }
    }
    const bearer = options.bearer ?? (options.public ? undefined : this.token)
    if (bearer) headers.Authorization = `Bearer ${bearer}`
    if (serialized !== undefined) headers['Content-Type'] = 'application/json'
    if (isMutation) {
      const id = options.idempotencyKey ?? (fingerprint === undefined ? requestId() : this.pending.get(fingerprint) ?? requestId())
      if (fingerprint !== undefined && !options.idempotencyKey) this.pending.set(fingerprint, id)
      headers['Idempotency-Key'] = id
      if (!this.legacy || options.public) headers['X-ForkSelf-Request'] = '1'
      if (!options.public && !this.legacy && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken
    }
    if (accountRequest && expectedUser) {
      headers['X-ForkSelf-Expected-Actor'] = expectedUser
    }
    const timeout = new AbortController()
    if (accountRequest) this.privateRequests.add(timeout)
    const abort = () => timeout.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const timer = window.setTimeout(() => timeout.abort(), options.timeoutMs ?? 15_000)
    try {
      if (accountRequest && isMutation && expectedUser && !this.serverSupportsActorHeader) {
        await this.verifyResponseActor(expectedUser, expectedIdentity, expectedFence, timeout.signal, { joinInFlight: true })
        if (this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken
      }
      let fetchBody: BodyInit | undefined = multipart ?? serialized
      if (serialized !== undefined && options.compressBody) {
        const prepared = await maybeGzipJsonBody(serialized)
        fetchBody = prepared.body
        if (prepared.compressed) headers['Content-Encoding'] = 'gzip'
      }
      // Leave room in the browser's 64 KiB keepalive budget for concurrent requests.
      const keepalive = options.keepalive && serialized !== undefined && new TextEncoder().encode(serialized).length <= 48 * 1024
      const response = await fetch(`${this.origin}/api/v1${path}`, { method, headers, body: fetchBody, signal: timeout.signal, credentials: options.credentials ?? (this.legacy ? 'omit' : 'include'), redirect: 'error', cache: 'no-store', ...(keepalive && { keepalive }) })
      const responseArrivedAt = performance.now()
      const responseActor = response.headers?.get('X-ForkSelf-Actor-Id') ?? null
      if (responseActor) this.serverSupportsActorHeader = true
      if (signal?.aborted) throw cancelled(signal)
      if (options.guardIdentity !== false) this.assertIdentity(expectedIdentity)
      if (accountRequest) this.assertRequestScope(expectedIdentity, expectedFence)
      // A resource-specific 401 does not prove that the browser cookie expired.
      if (response.status === 401 && accountRequest && expectedUser) {
        await this.verifyResponseActor(expectedUser, expectedIdentity, expectedFence, timeout.signal, { minStartedAt: responseArrivedAt })
      }
      let data: unknown
      if (response.ok && options.responseType === 'blob') data = await response.blob()
      else {
        try { data = await response.json() } catch { throw new ApiError('服务未返回有效 JSON，请检查反向代理配置。', response.status, 'INVALID_RESPONSE') }
      }
      if (signal?.aborted) throw cancelled(signal)
      if (options.guardIdentity !== false) this.assertIdentity(expectedIdentity)
      if (accountRequest) this.assertRequestScope(expectedIdentity, expectedFence)
      if (!response.ok) {
        if (fingerprint !== undefined && response.status >= 400 && response.status < 500 && response.status !== 408) this.pending.delete(fingerprint)
        const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
        const nestedErr = obj && obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
          ? (obj.error as Record<string, unknown>)
          : null
        const topLevelCode = typeof obj?.code === 'string' && obj.code.trim() ? obj.code.trim() : undefined
        const maybeCode = typeof nestedErr?.code === 'string' ? nestedErr.code : topLevelCode
        if (response.status === 409 && maybeCode === 'AUTH_ACTOR_MISMATCH' && accountRequest && expectedUser) {
          void this.recheckAccount()
          throw this.boundaryError()
        }
        const hasGenericErrorEnvelope = Boolean(nestedErr) || Boolean(topLevelCode)
        const hasBusinessOutcome = Boolean(obj && typeof obj.outcome === 'string' && obj.outcome.trim())
        const statusAllowed = Boolean(options.allowStatuses?.includes(response.status)) && !hasGenericErrorEnvelope && hasBusinessOutcome
        if (!statusAllowed) {
          if (nestedErr) {
            const errorCode = string(nestedErr.code, '错误代码')
            const details = nestedErr.details
            const fields = Object.fromEntries(Object.entries(nestedErr).filter(([key]) => !['code', 'message', 'details'].includes(key)))
            const extraDetails = {
              ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
              ...fields,
            }
            throw new ApiError(
              string(nestedErr.message, '错误说明'),
              response.status,
              errorCode,
              Object.keys(extraDetails).length > 0 ? extraDetails : undefined,
            )
          }
          if (obj && topLevelCode && typeof obj.message === 'string') {
            const extraDetails = Object.fromEntries(Object.entries(obj).filter(([key]) => key !== 'code' && key !== 'message'))
            throw new ApiError(
              obj.message,
              response.status,
              topLevelCode,
              Object.keys(extraDetails).length > 0 ? extraDetails : undefined,
            )
          }
          const error = object(object(data, '错误').error, '错误详情')
          const errorCode = string(error.code, '错误代码')
          throw new ApiError(string(error.message, '错误说明'), response.status, errorCode)
        }
      }
      if (accountRequest && expectedUser) {
        if (responseActor) {
          if (responseActor !== expectedUser) {
            void this.recheckAccount()
            throw this.boundaryError()
          }
        } else if (!isMutation) {
          await this.verifyResponseActor(expectedUser, expectedIdentity, expectedFence, timeout.signal, { minStartedAt: responseArrivedAt })
        }
      }
      const result = parse ? parse(data) : data as T
      if (fingerprint !== undefined) this.pending.delete(fingerprint)
      return result
    } catch (error) {
      if (error instanceof ResourceContractError || error instanceof MemoryContractError || error instanceof RemoteContractError || error instanceof ConfigurationVariablesContractError || error instanceof StorageContractError || error instanceof WorkspaceContractError || error instanceof KernelContractError || error instanceof UsageContractError || error instanceof SessionGrantContractError || error instanceof ReviewContractError || error instanceof PreviewPluginContractError || error instanceof PreviewSessionContractError) throw new ApiError(error.message, 0, 'INVALID_RESPONSE')
      if (error instanceof ApiError || signal?.aborted) throw error
      throw new ApiError('无法连接服务。请检查网络或稍后重试。')
    } finally {
      clearTimeout(timer)
      this.privateRequests.delete(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async authStatus(signal?: AbortSignal): Promise<AuthStatus> {
    return this.request('/auth/status', undefined, signal, (value) => {
      const data = object(value, '账户入口')
      return { setupRequired: boolean(data.setupRequired, '初始设置'), registration: oneOf(data.registration, ['invitation'] as const, '注册方式'), loginMethods: array(data.loginMethods, '登录方式').map((method) => oneOf(method, ['password'] as const, '登录方式')) }
    }, { public: true })
  }
  async reportActivity(): Promise<void> {
    if (this.legacy || !this.user || !this.accountVerified || this.authTransactions.size) return
    await this.request('/auth/activity', {}, undefined, value => {
      if (object(value, '登录续期').ok !== true) throw new ApiError('服务未确认登录续期。', 0, 'INVALID_RESPONSE')
    }, { sensitive: true })
  }
  async me(signal?: AbortSignal): Promise<AuthResponse> {
    if (this.user && !this.legacy) {
      await this.recheckAccount()
      if (!this.accountVerified) throw this.boundaryError()
      return { user: this.user, csrfToken: this.csrfToken! }
    }
    const expected = this.revision
    try {
      const auth = await this.request('/auth/me', undefined, signal, parseAuth, { public: true, credentials: 'include' })
      this.assertIdentity(expected)
      this.changeIdentity(auth)
      this.setBoundary('ready')
      return auth
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && expected === this.revision) this.changeIdentity()
      throw error
    }
  }
  private async authenticate(path: string, input: unknown, bearer?: string): Promise<AuthResponse> {
    if (this.authBusy) throw new ApiError('另一个账户操作正在进行，请稍候。', 409, 'AUTH_BUSY')
    this.authBusy = true
    const expected = this.revision
    const transaction = this.beginAuthTransition()
    let committed = false
    try {
      const auth = await this.request(path, input, undefined, parseAuth, { public: true, sensitive: true, bearer, credentials: 'include' })
      this.assertIdentity(expected)
      this.changeIdentity(auth, true)
      committed = true
      return auth
    } finally { this.authBusy = false; this.endAuthTransition(transaction, committed) }
  }
  async login(email: string, password: string, rememberMe?: boolean): Promise<AuthResponse> { return this.authenticate('/auth/login', { email, password, rememberMe }) }
  async bootstrap(input: AccountInput, ownerProof: string): Promise<AuthResponse> {
    if (!ownerProof.trim() || /[\r\n]/.test(ownerProof)) throw new ApiError('请输入有效的初始管理凭据。', 400, 'INVALID_BOOTSTRAP_PROOF')
    return this.authenticate('/auth/bootstrap', input, ownerProof.trim())
  }
  async register(input: RegisterInput): Promise<AuthResponse> { return this.authenticate('/auth/register', input) }
  async updateAvatar(avatar: string, signal?: AbortSignal): Promise<User> {
    if (this.legacy || !this.user) throw new ApiError('请使用本地账户登录后更换头像。', 403, 'ACCOUNT_REQUIRED')
    const expectedUserId = this.user.id
    const auth = await this.request('/auth/avatar', { avatar }, signal, parseAuth, { sensitive: true })
    if (auth.user.id !== expectedUserId) throw new ApiError('账户已变化，请重试。', 0, 'AUTH_CONTEXT_CHANGED')
    this.user = auth.user
    this.csrfToken = auth.csrfToken
    return auth.user
  }
  async browserSessions(signal?: AbortSignal): Promise<BrowserSession[]> {
    if (this.legacy || !this.user) throw new ApiError('请登录后查看登录设备。', 403, 'ACCOUNT_REQUIRED')
    return this.request('/auth/sessions', undefined, signal, parseBrowserSessions, { sensitive: true })
  }
  async revokeBrowserSession(id: string, signal?: AbortSignal): Promise<void> {
    if (this.legacy || !this.user) throw new ApiError('请登录后管理登录设备。', 403, 'ACCOUNT_REQUIRED')
    return this.request(`/auth/sessions/${browserSessionId(id)}`, undefined, signal, (value) => {
      if (object(value, '设备退出结果').ok !== true) throw new ApiError('服务未确认该设备退出，请刷新设备列表。', 0, 'INVALID_RESPONSE')
    }, { method: 'DELETE', sensitive: true })
  }
  async logout(): Promise<void> {
    if (this.authBusy) throw new ApiError('账户操作正在进行，请稍候再退出。', 409, 'AUTH_BUSY')
    if (this.legacy) { this.token = undefined; this.changeIdentity(undefined, true); return }
    this.authBusy = true
    const transaction = this.beginAuthTransition()
    let committed = false
    try {
      await this.request('/auth/logout', {}, undefined, (value) => { if (object(value, '退出结果').ok !== true) throw new ApiError('服务未确认退出。', 0, 'INVALID_RESPONSE') }, { sensitive: true, accountTransition: true })
      this.changeIdentity(undefined, true)
      committed = true
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { this.changeIdentity(undefined, true); committed = true; return }
      throw error
    } finally { this.authBusy = false; this.endAuthTransition(transaction, committed) }
  }

  async machines(signal?: AbortSignal): Promise<Machine[]> { return array(object(await this.request('/machines', undefined, signal), '机器响应').machines, '机器').map(parseMachine) }
  async createClusterMachine(input: CreateClusterMachineInput, signal?: AbortSignal): Promise<{ machine: Machine }> {
    return this.request('/machines/clusters', input, signal, value => {
      const data = object(value, '创建集群机器响应')
      return { machine: parseMachine(data.machine ?? data) }
    })
  }
  async updateClusterMachine(id: string, input: UpdateClusterMachineInput, signal?: AbortSignal): Promise<{ machine: Machine }> {
    const result = await this.request(`/machines/${encodeURIComponent(id)}/cluster-config`, input, signal, value => {
      const data = object(value, '更新集群配置响应')
      return { machine: parseMachine(data.machine ?? data) }
    }, { method: 'PATCH' })
    if (result.machine.id !== id) throw new ApiError('集群机器更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async reconcileClusterMachine(id: string, signal?: AbortSignal): Promise<{ machine: Machine }> {
    const result = await this.request(`/machines/${encodeURIComponent(id)}/reconcile`, {}, signal, value => {
      const data = object(value, '集群扩缩容响应')
      return { machine: parseMachine(data.machine ?? data) }
    })
    if (result.machine.id !== id) throw new ApiError('集群协调结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async createK8sNodeMachine(input: CreateK8sNodeInput, signal?: AbortSignal): Promise<{ machine: Machine }> {
    return this.request('/machines/k8s-nodes', input, signal, value => {
      const data = object(value, '创建 K8s 常用节点响应')
      return { machine: parseMachine(data.machine ?? data) }
    })
  }
  async updateK8sNodeMachine(id: string, input: UpdateK8sNodeInput, signal?: AbortSignal): Promise<{ machine: Machine }> {
    const result = await this.request(`/machines/${encodeURIComponent(id)}/k8s-node`, input, signal, value => {
      const data = object(value, '更新 K8s 常用节点响应')
      return { machine: parseMachine(data.machine ?? data) }
    }, { method: 'PATCH' })
    if (result.machine.id !== id) throw new ApiError('K8s 常用节点更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async deleteK8sNodeMachine(id: string, deleteStorage = false, signal?: AbortSignal): Promise<{ ok: boolean; machine: Machine }> {
    return this.request(`/machines/${encodeURIComponent(id)}/k8s-node/delete`, { deleteStorage }, signal, value => {
      const data = object(value, '移除 K8s 常用节点响应')
      return { ok: boolean(data.ok ?? true, '移除状态'), machine: parseMachine(data.machine ?? data) }
    })
  }
  async updateMachineMetadata(id: string, input: { description?: string; expectedVersion: number }, signal?: AbortSignal): Promise<Machine> {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || (input.description !== undefined && (typeof input.description !== 'string' || Array.from(input.description).length > 1024))) throw new ApiError('机器描述或资料版本无效。', 400, 'INVALID_MACHINE_METADATA')
    return this.request(`/machines/${encodeURIComponent(id)}/metadata`, input, signal, value => {
      const machine = parseMachine(object(value, '机器资料响应').machine)
      if (machine.id !== id || (machine.metadataVersion ?? 0) < input.expectedVersion) throw new ApiError('机器资料响应与当前机器或版本不一致。', 0, 'INVALID_RESPONSE')
      return machine
    })
  }
  async updateMachineSettings(id: string, input: MachineSettingsInput, signal?: AbortSignal): Promise<MachineSettingsOperation> {
    if (this.hasLegacyCredential || !this.currentUser || !this.accountVerified) throw new ApiError('请使用设备所有者账户登录后修改并发上限。', 403, 'ACCOUNT_REQUIRED')
    if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 256 || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || typeof input.expectedInstanceId !== 'string' || !input.expectedInstanceId.trim()) throw new ApiError('并发上限须为 1 到 256 的整数，并携带当前设备版本与实例。', 400, 'INVALID_MACHINE_SETTINGS')
    return this.request(`/machines/${encodeURIComponent(id)}/settings`, input, signal, value => {
      const operation = machineContract(() => parseMachineSettingsOperation(value))
      if (operation.machineId !== id || operation.instanceId !== input.expectedInstanceId || operation.requestedCapacity !== input.capacity || operation.result && operation.result.settingsVersion < input.expectedVersion) throw new ApiError('设备设置响应与当前请求不一致。', 0, 'INVALID_RESPONSE')
      return operation
    })
  }
  async machineSettingsOperation(id: string, signal?: AbortSignal): Promise<MachineSettingsOperation> {
    if (this.hasLegacyCredential || !this.currentUser || !this.accountVerified) throw new ApiError('请使用设备所有者账户登录后读取设置请求。', 403, 'ACCOUNT_REQUIRED')
    return this.request(`/machine-settings/operations/${encodeURIComponent(id)}`, undefined, signal, value => {
      const operation = machineContract(() => parseMachineSettingsOperation(value))
      if (operation.id !== id) throw new ApiError('设备设置结果与当前请求不一致。', 0, 'INVALID_RESPONSE')
      return operation
    })
  }
  async sessionGrants(signal?: AbortSignal) {
    if (this.legacy || !this.user) throw new ApiError('请登录后查看会话权限。', 403, 'ACCOUNT_REQUIRED')
    return this.request('/session-grants', undefined, signal, parseSessionGrants, { sensitive: true })
  }
  async setSessionGrant({ kind, id, capability, mode }: SessionGrantChange): Promise<void> {
    if (this.legacy || !this.user) throw new ApiError('请登录后管理会话权限。', 403, 'ACCOUNT_REQUIRED')
    await this.request('/session-grants', { kind, id, capability, mode }, undefined, value => {
      if (object(value, '会话授权结果').ok !== true) throw new ApiError('服务未确认权限变更，请刷新权限清单。', 0, 'INVALID_RESPONSE')
    }, { method: 'PUT', sensitive: true })
  }
  previewPlugins(signal?: AbortSignal) {
    return this.request('/preview-plugins', undefined, signal, parsePreviewPlugins)
  }
  previewPlugin(id: string, signal?: AbortSignal) {
    return this.request('/preview-plugins/' + encodeURIComponent(id), undefined, signal, parsePreviewPluginDetail)
  }
  inspectPreviewPlugin(file: Blob, signal?: AbortSignal) {
    const body = new FormData()
    body.set('file', file, 'preview.fsplugin.zip')
    return this.request('/preview-plugins/inspect', body, signal, parsePreviewPluginDetail)
  }
  installPreviewPlugin(file: Blob, sha256: string, expectedSha256?: string) {
    const body = new FormData()
    body.set('file', file, 'preview.fsplugin.zip')
    body.set('sha256', sha256)
    if (expectedSha256) body.set('expectedSha256', expectedSha256)
    return this.request('/preview-plugins', body, undefined, parsePreviewPlugin)
  }
  setPreviewPluginEnabled(id: string, sha256: string, enabled: boolean) {
    return this.request('/preview-plugins/' + encodeURIComponent(id), { enabled, sha256 }, undefined, parsePreviewPlugin, { method: 'PATCH' })
  }
  removePreviewPlugin(id: string, sha256: string) {
    return this.request('/preview-plugins/' + encodeURIComponent(id) + '?sha256=' + encodeURIComponent(sha256),
      undefined, undefined, value => {
        if (object(value, '卸载插件').ok !== true) throw new PreviewPluginContractError()
      }, { method: 'DELETE' })
  }
  async previewSessions(signal?: AbortSignal): Promise<PreviewSession[]> {
    return this.request('/preview-sessions', undefined, signal, parsePreviewSessionList)
  }
  async createPreviewSession(input: CreatePreviewSessionInput, signal?: AbortSignal): Promise<PreviewSession> {
    return this.request('/preview-sessions', input, signal, parsePreviewSessionResult)
  }
  async syncPreviewSession(id: string, signal?: AbortSignal): Promise<PreviewSession> {
    return this.request('/preview-sessions/' + encodeURIComponent(id) + '/sync', {}, signal, parsePreviewSessionResult, { timeoutMs: 65_000 })
  }
  async updatePreviewSession(id: string, input: UpdatePreviewSessionInput, signal?: AbortSignal): Promise<PreviewSession> {
    return this.request('/preview-sessions/' + encodeURIComponent(id), input, signal, parsePreviewSessionResult, { method: 'PATCH' })
  }
  async deletePreviewSession(id: string, signal?: AbortSignal): Promise<void> {
    return this.request('/preview-sessions/' + encodeURIComponent(id), undefined, signal, value => {
      if (object(value, '删除预览会话').ok !== true) throw new ApiError('服务未确认删除预览会话。', 0, 'INVALID_RESPONSE')
    }, { method: 'DELETE' })
  }
  async systemSettings(signal?: AbortSignal): Promise<{ settings: SystemSettings }> {
    return this.request('/system-settings', undefined, signal, value => ({ settings: parseSystemSettings(value) }))
  }
  async saveSystemSettings(input: SaveSystemSettingsInput, signal?: AbortSignal): Promise<{ settings: SystemSettings }> {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      throw new ApiError('系统设置版本无效。', 400, 'INVALID_SYSTEM_SETTINGS')
    }
    const { nodeUpdate, attachmentQuota } = input
    const body: SaveSystemSettingsInput = {
      expectedVersion: input.expectedVersion,
      nodeUpdate: {
        channel: nodeUpdate.channel,
        targetVersion: nodeUpdate.targetVersion,
        releaseSourceUrl: nodeUpdate.releaseSourceUrl,
        rolloutMode: nodeUpdate.rolloutMode,
        requireIdle: nodeUpdate.requireIdle,
        defaultWorkerImage: nodeUpdate.defaultWorkerImage,
        autoCheck: nodeUpdate.autoCheck,
        checkIntervalMinutes: nodeUpdate.checkIntervalMinutes,
        autoSetTarget: nodeUpdate.autoSetTarget,
      },
      ...(attachmentQuota
        ? {
            attachmentQuota: {
              maxAssetBytes: attachmentQuota.maxAssetBytes,
              maxAccountBytes: attachmentQuota.maxAccountBytes,
              maxAssets: attachmentQuota.maxAssets,
            },
          }
        : {}),
    }
    return this.request('/system-settings', body, signal, value => ({ settings: parseSystemSettings(value) }), { method: 'PUT' })
  }
  async nodeReleases(signal?: AbortSignal): Promise<NodeReleasesResponse> {
    return this.request('/node-releases', undefined, signal, parseNodeReleasesResponse)
  }
  async uploadNodeRelease(
    formData: FormData,
    options?: { signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void },
  ): Promise<{ release: NodeReleaseSummary }> {
    const signal = options?.signal
    if (signal?.aborted) throw cancelled(signal)
    if (this.legacy && !this.token) throw new ApiError('已断开高级连接，请重新连接。', 401, 'UNAUTHORIZED')
    const expectedIdentity = this.revision
    const accountRequest = !this.legacy
    if (accountRequest && !this.accountVerified) throw this.boundaryError()
    const expectedFence = this.requestFence
    const expectedUser = this.user?.id
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Idempotency-Key': requestId(),
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (!this.legacy) headers['X-ForkSelf-Request'] = '1'
    if (!this.legacy && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken
    if (accountRequest && expectedUser) headers['X-ForkSelf-Expected-Actor'] = expectedUser
    const timeout = new AbortController()
    if (accountRequest) this.privateRequests.add(timeout)
    const abort = () => timeout.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const timer = window.setTimeout(() => timeout.abort(), 300_000)
    try {
      if (accountRequest && expectedUser && !this.serverSupportsActorHeader) {
        await this.verifyResponseActor(expectedUser, expectedIdentity, expectedFence, timeout.signal, { joinInFlight: true })
        if (this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken
      }
      const url = `${this.origin}/api/v1/node-releases/upload`
      let status: number
      let rawBody: string
      let responseActor: string | null = null
      if (options?.onProgress && typeof XMLHttpRequest === 'function') {
        const uploaded = await uploadFormDataWithProgress(url, formData, headers, !this.legacy, timeout.signal, options.onProgress)
        status = uploaded.status
        rawBody = uploaded.body
        responseActor = uploaded.actor
      } else {
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: formData,
          signal: timeout.signal,
          credentials: this.legacy ? 'omit' : 'include',
          redirect: 'error',
          cache: 'no-store',
        })
        status = response.status
        responseActor = response.headers?.get('X-ForkSelf-Actor-Id') ?? null
        rawBody = await response.text()
      }
      if (responseActor) this.serverSupportsActorHeader = true
      if (signal?.aborted) throw cancelled(signal)
      this.assertIdentity(expectedIdentity)
      if (accountRequest) this.assertRequestScope(expectedIdentity, expectedFence)
      if (status === 401 && accountRequest && expectedUser) {
        await this.verifyResponseActor(expectedUser, expectedIdentity, expectedFence, timeout.signal)
      }
      let data: unknown
      try {
        data = JSON.parse(rawBody)
      } catch {
        if (status < 200 || status >= 300) throw new ApiError(`上传发布包失败（HTTP ${status}）。`, status, 'UPLOAD_FAILED')
        throw new ApiError('服务未返回有效 JSON，请检查反向代理配置。', status, 'INVALID_RESPONSE')
      }
      if (status < 200 || status >= 300) {
        const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
        const nestedErr = obj && obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
          ? (obj.error as Record<string, unknown>)
          : null
        const maybeCode = typeof nestedErr?.code === 'string' ? nestedErr.code : (typeof obj?.code === 'string' ? obj.code : undefined)
        if (status === 409 && maybeCode === 'AUTH_ACTOR_MISMATCH' && accountRequest && expectedUser) {
          void this.recheckAccount()
          throw this.boundaryError()
        }
        if (nestedErr) {
          throw new ApiError(string(nestedErr.message, '错误说明'), status, string(nestedErr.code, '错误代码'))
        }
        if (obj && typeof obj.message === 'string') {
          throw new ApiError(obj.message, status, maybeCode ?? 'UPLOAD_FAILED')
        }
        throw new ApiError(`上传发布包失败（HTTP ${status}）。`, status, 'UPLOAD_FAILED')
      }
      if (accountRequest && expectedUser && responseActor && responseActor !== expectedUser) {
        void this.recheckAccount()
        throw this.boundaryError()
      }
      const parsed = object(data, '上传发布包响应')
      return { release: parseNodeReleaseSummary(parsed.release ?? parsed) }
    } catch (error) {
      if (error instanceof ApiError || signal?.aborted) throw error
      throw new ApiError('无法上传发布包，请检查网络或稍后重试。')
    } finally {
      clearTimeout(timer)
      this.privateRequests.delete(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }
  async syncNodeRelease(input: SyncNodeReleaseInput = {}, signal?: AbortSignal): Promise<{ release: NodeReleaseSummary }> {
    return this.request('/node-releases/sync', input, signal, value => {
      const data = object(value, '同步发布包响应')
      return { release: parseNodeReleaseSummary(data.release ?? data) }
    }, { timeoutMs: 120_000 })
  }
  async deleteNodeRelease(version: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    const trimmed = version.trim()
    if (!trimmed) throw new ApiError('请指定要删除的版本号。', 400, 'INVALID_RELEASE_VERSION')
    return this.request(`/node-releases/${encodeURIComponent(trimmed)}`, undefined, signal, value => {
      const data = object(value, '删除发布包响应')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    }, { method: 'DELETE' })
  }
  async updateMachine(id: string, input: UpdateMachineInput = {}, signal?: AbortSignal): Promise<UpdateMachineResult> {
    return this.request(`/machines/${encodeURIComponent(id)}/update`, input, signal, parseUpdateMachineResult)
  }
  async updateMachinesBatch(input: UpdateMachinesBatchInput = {}, signal?: AbortSignal): Promise<UpdateMachinesBatchResult> {
    return this.request('/machines/update-batch', input, signal, parseUpdateMachinesBatchResult)
  }
  private remoteAccount() {
    if (this.legacy || !this.currentUser || !this.accountVerified) throw new ApiError('请使用资源所有者账户登录。', 403, 'ACCOUNT_REQUIRED')
    if (!remoteTransportAllowed(this.origin)) throw new ApiError('远程连接需要 HTTPS，请通过安全地址访问平台。', 403, 'TLS_REQUIRED')
  }
  private remoteBinding(input: RemoteBinding) {
    this.remoteAccount()
    try { remoteInteger(input.expectedDeviceVersion, 1); remoteInteger(input.expectedSettingsVersion); remoteId(input.executorMachineId); remoteId(input.expectedInstanceId) } catch { throw new ApiError('设备或执行机器的版本无效，请重新读取。', 400, 'INVALID_REMOTE_CONTEXT') }
  }
  async remoteSettings(id: string, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/device-resources/${encodeURIComponent(id)}/remote-settings`, undefined, signal, value => { const result = parseRemoteSettings(value); if (result.deviceId !== id) throw new RemoteContractError(); return result }) }
  async saveRemoteSettings(id: string, input: { executorMachineId: string; expectedVersion: number; expectedDeviceVersion: number }, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/device-resources/${encodeURIComponent(id)}/remote-settings`, input, signal, value => { const result = parseRemoteSettings(value); if (result.deviceId !== id) throw new RemoteContractError(); return result }) }
  async trustRemoteHost(id: string, input: { challengeId: string; expectedSettingsVersion: number; expectedDeviceVersion: number }, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/device-resources/${encodeURIComponent(id)}/ssh-trust`, input, signal, parseRemoteSettings) }
  async remoteSessions(deviceId?: string, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/remote-sessions${deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : ''}`, undefined, signal, value => { const result = parseRemoteSessions(value); if (deviceId && result.some(item => item.deviceId !== deviceId)) throw new RemoteContractError(); return result }) }
  async remoteSession(id: string, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/remote-sessions/${encodeURIComponent(id)}`, undefined, signal, value => { const result = parseRemoteSessionResponse(value); if (result.id !== id) throw new RemoteContractError(); return result }) }
  async openRemoteSession(id: string, input: RemoteOpenInput, signal?: AbortSignal) { this.remoteBinding(input); return this.request(`/device-resources/${encodeURIComponent(id)}/remote-sessions`, input, signal, value => { const result = parseRemoteSessionResponse(value); if (result.deviceId !== id || result.kind !== input.kind || result.executorMachineId !== input.executorMachineId || result.instanceId !== input.expectedInstanceId) throw new RemoteContractError(); return result }) }
  async closeRemoteSession(id: string, epoch: number, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/remote-sessions/${encodeURIComponent(id)}/close`, { expectedEpoch: epoch }, signal, value => { const result = parseRemoteSessionResponse(value); if (result.id !== id || result.epoch !== epoch) throw new RemoteContractError(); return result }) }
  async deleteRemoteSession(id: string, epoch: number, signal?: AbortSignal) { this.remoteAccount(); remoteId(id); remoteInteger(epoch, 1); return this.request(`/remote-sessions/${encodeURIComponent(id)}/delete`, { expectedEpoch: epoch }, signal, value => { const result = parseRemoteDeleted(value); if (result.id !== id || result.epoch !== epoch) throw new RemoteContractError(); return result }) }
  async attachRemoteSession(id: string, epoch: number, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/remote-sessions/${encodeURIComponent(id)}/attach`, { expectedEpoch: epoch }, signal, value => { const result = parseRemoteAttach(value); if (result.epoch !== epoch || Date.parse(result.expiresAt) <= Date.now()) throw new RemoteContractError('连接票据已过期，请重新连接视图。'); return result }, { sensitive: true }) }
  async queryKubernetes(id: string, input: RemoteQueryInput, signal?: AbortSignal) { this.remoteBinding(input); return this.request(`/device-resources/${encodeURIComponent(id)}/kubernetes/query`, input, signal, value => { const result = parseRemoteOperation(value); if (result.deviceId !== id) throw new RemoteContractError(); return result }) }
  async actKubernetes(id: string, input: RemoteActionInput, signal?: AbortSignal) { this.remoteBinding(input); if (!input.target.resourceVersion || !['Deployment', 'StatefulSet', 'DaemonSet'].includes(input.target.kind) || input.action === 'scale' && (!['Deployment', 'StatefulSet'].includes(input.target.kind) || !Number.isInteger(input.replicas) || input.replicas! < 0 || input.replicas! > 1000 || input.replicas === 0 && input.confirmScaleToZero !== true)) throw new ApiError('请确认资源类型、当前版本和副本数。缩为 0 需要明确确认。', 400, 'INVALID_REMOTE_ACTION'); return this.request(`/device-resources/${encodeURIComponent(id)}/kubernetes/actions`, input, signal, value => { const result = parseRemoteOperation(value); if (result.deviceId !== id) throw new RemoteContractError(); return result }) }
  async remoteOperation(id: string, signal?: AbortSignal) { this.remoteAccount(); return this.request(`/remote-operations/${encodeURIComponent(id)}`, undefined, signal, value => { const result = parseRemoteOperation(value); if (result.id !== id) throw new RemoteContractError(); return result }) }
  async assets(signal?: AbortSignal): Promise<{ assets: Asset[]; limits: LibraryLimits }>
  async assets(projectId?: string, signal?: AbortSignal): Promise<{ assets: Asset[]; limits: LibraryLimits }>
  async assets(projectIdOrSignal?: string | AbortSignal, signal?: AbortSignal) {
    const resolvedProjectId = typeof projectIdOrSignal === 'string' && projectIdOrSignal.trim() ? projectIdOrSignal.trim() : undefined
    const resolvedSignal = typeof projectIdOrSignal === 'string' || projectIdOrSignal === undefined ? signal : projectIdOrSignal
    const path = resolvedProjectId ? `/assets?projectId=${encodeURIComponent(resolvedProjectId)}` : '/assets'
    return this.request(path, undefined, resolvedSignal, parseAssets)
  }
  async getAsset(id: string, signal?: AbortSignal) {
    return this.request(`/assets/${encodeURIComponent(id)}`, undefined, signal, value => {
      const asset = parseAssetResponse(value)
      if (asset.id !== id) throw new ApiError('Controller 返回的资源与请求不匹配。', 0, 'INVALID_RESPONSE')
      return asset
    })
  }
  async createAsset(input: { name: string; contentBase64: string; sessionId?: string; projectId?: string }, signal?: AbortSignal) {
    const attempt = this.assetAttempts.get(input) ?? requestId()
    this.assetAttempts.set(input, attempt)
    return this.request('/assets', input, signal, parseAssetResponse, { fingerprint: `asset-upload:${attempt}`, timeoutMs: ASSET_TRANSFER_TIMEOUT_MS })
  }
  async uploadAsset(input: { name: string; contentBase64: string; sessionId?: string; projectId?: string }, signal?: AbortSignal) {
    return this.createAsset(input, signal)
  }
  async renameAsset(id: string, name: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/assets/${encodeURIComponent(id)}`, { name, expectedVersion }, signal, parseAssetResponse) }
  async deleteAsset(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/assets/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted) }
  private cloudSkillContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof CloudSkillContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async cloudSkills(signal?: AbortSignal): Promise<{ skills: CloudSkillSummary[]; limits: CloudSkillLimits }> {
    return this.request('/cloud-skills', undefined, signal, value => this.cloudSkillContract(() => parseCloudSkillsResponse(value)))
  }
  async cloudSkill(id: string, signal?: AbortSignal): Promise<CloudSkillDetail> {
    const result = await this.request(`/cloud-skills/${encodeURIComponent(id)}`, undefined, signal, value => this.cloudSkillContract(() => parseCloudSkillDetailResponse(value)))
    if (result.id !== id) throw new ApiError('云端 Skill 与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async createCloudSkill(input: CloudSkillWriteInput, signal?: AbortSignal): Promise<CloudSkillDetail> {
    return this.request('/cloud-skills', input, signal, value => this.cloudSkillContract(() => parseCloudSkillDetailResponse(value)))
  }
  async updateCloudSkill(id: string, input: CloudSkillWriteInput & { expectedVersion: number }, signal?: AbortSignal): Promise<CloudSkillDetail> {
    const result = await this.request(`/cloud-skills/${encodeURIComponent(id)}`, input, signal, value => this.cloudSkillContract(() => parseCloudSkillDetailResponse(value)))
    if (result.id !== id) throw new ApiError('云端 Skill 更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async deleteCloudSkill(id: string, expectedVersion: number, signal?: AbortSignal): Promise<void> {
    return this.request(`/cloud-skills/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted)
  }
  async parseCloudSkillZip(zipBase64: string, signal?: AbortSignal): Promise<ParsedCloudSkillZip> {
    return this.request('/cloud-skills/parse-zip', { zipBase64 }, signal, value => this.cloudSkillContract(() => parseParsedCloudSkillZip(value)))
  }
  async exportCloudSkillZip(id: string, signal?: AbortSignal): Promise<Blob> {
    return this.resourceBlob(`/cloud-skills/${encodeURIComponent(id)}/export`, signal)
  }
  async checkOfficialSkills(signal?: AbortSignal): Promise<OfficialSkillsCheckResult> {
    return this.request('/cloud-skills/official/check', {}, signal, value => this.cloudSkillContract(() => parseOfficialSkillsCheckResponse(value)))
  }
  async updateOfficialSkill(
    id: string,
    input: OfficialSkillUpdate & { expectedVersion?: number },
    signal?: AbortSignal,
  ): Promise<CloudSkillDetail> {
    const result = await this.request(`/cloud-skills/${encodeURIComponent(id)}/official`, input, signal, value => this.cloudSkillContract(() => parseCloudSkillDetailResponse(value)))
    if (result.id !== id || (input.action === 'follow' && (result.scope !== 'personal' || !result.official?.protected))) {
      throw new ApiError('官方 Skill 更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
    }
    return result
  }
  async storageDrivers(signal?: AbortSignal) {
    return this.request('/storage/drivers', undefined, signal, value => parseStorageList(value, 'drivers', parseStorageDriverDescriptor))
  }
  async storageOverview(signal?: AbortSignal) {
    return this.request('/storage/overview', undefined, signal, parseStorageOverview)
  }
  async storageDevices(scope?: StorageScope, signal?: AbortSignal) {
    return this.request(`/storage/devices${scope ? storageQuery({ scope }) : ''}`, undefined, signal, value => parseStorageList(value, 'devices', parseStorageDevice))
  }
  async createStorageDevice(input: StorageDeviceInput) {
    return this.request('/storage/devices', input, undefined, storageEntity('device', parseStorageDevice), { sensitive: true })
  }
  async updateStorageDevice(id: string, input: Partial<StorageDeviceInput>) {
    return this.request(storageEndpoint('devices', id), input, undefined, storageEntity('device', parseStorageDevice), { sensitive: true })
  }
  async deleteStorageDevice(id: string) {
    return this.request(storageEndpoint('devices', id, 'delete'), {}, undefined, storageAcknowledged)
  }
  async testStorageDevice(id: string) {
    return this.request(storageEndpoint('devices', id, 'test'), {}, undefined, storageEntity('device', parseStorageDevice))
  }
  async googleDriveAuthorizeUrl(input: GoogleOAuthAuthorizeInput) {
    return this.request('/storage/oauth/google/authorize-url', input, undefined, parseGoogleOAuthAuthorizeResult)
  }
  async googleDriveExchangeCode(input: GoogleOAuthExchangeInput) {
    return this.request('/storage/oauth/google/exchange', input, undefined, parseGoogleOAuthExchangeResult, { sensitive: true })
  }
  async storagePolicies(scope?: StorageScope, signal?: AbortSignal) {
    return this.request(`/storage/policies${scope ? storageQuery({ scope }) : ''}`, undefined, signal, value => parseStorageList(value, 'policies', parseStoragePolicy))
  }
  async createStoragePolicy(input: StoragePolicyInput) {
    return this.request('/storage/policies', input, undefined, storageEntity('policy', parseStoragePolicy))
  }
  async updateStoragePolicy(id: string, input: Partial<StoragePolicyInput>) {
    return this.request(storageEndpoint('policies', id), input, undefined, storageEntity('policy', parseStoragePolicy))
  }
  async deleteStoragePolicy(id: string) {
    return this.request(storageEndpoint('policies', id, 'delete'), {}, undefined, storageAcknowledged)
  }
  async syncStoragePolicy(id: string) {
    return this.request(storageEndpoint('policies', id, 'sync'), {}, undefined, storageAcknowledged)
  }
  async storageImplementations(scope?: StorageScope, signal?: AbortSignal) {
    return this.request(`/storage/implementations${scope ? storageQuery({ scope }) : ''}`, undefined, signal, value => parseStorageList(value, 'implementations', parseStorageImplementation))
  }
  async createStorageImplementation(input: StorageImplementationInput) {
    return this.request('/storage/implementations', input, undefined, storageEntity('implementation', parseStorageImplementation))
  }
  async updateStorageImplementation(id: string, input: Partial<StorageImplementationInput>) {
    return this.request(storageEndpoint('implementations', id), input, undefined, storageEntity('implementation', parseStorageImplementation))
  }
  async deleteStorageImplementation(id: string) {
    return this.request(storageEndpoint('implementations', id, 'delete'), {}, undefined, storageAcknowledged)
  }
  async storageVolumes(signal?: AbortSignal) {
    return this.request('/storage/volumes', undefined, signal, value => parseStorageList(value, 'volumes', parseStorageVolume))
  }
  async createStorageVolume(input: StorageVolumeInput) {
    return this.request('/storage/volumes', input, undefined, storageEntity('volume', parseStorageVolume))
  }
  async updateStorageVolume(id: string, input: Partial<StorageVolumeInput>) {
    return this.request(storageEndpoint('volumes', id), input, undefined, storageEntity('volume', parseStorageVolume))
  }
  async deleteStorageVolume(id: string) {
    return this.request(storageEndpoint('volumes', id, 'delete'), {}, undefined, storageAcknowledged)
  }
  async storageEntries(volumeId: string, path: string, signal?: AbortSignal) {
    return this.request(`${storageEndpoint('volumes', volumeId, 'entries')}${storageQuery({ path })}`, undefined, signal, parseStorageDirectoryListing)
  }
  async storageMkdir(volumeId: string, path: string) {
    return this.request(storageEndpoint('volumes', volumeId, 'mkdir'), { path }, undefined, storageAcknowledged)
  }
  async uploadStorageFile(volumeId: string, path: string, file: Blob, options: StorageUploadOptions = {}) {
    const route = storageEndpoint('volumes', volumeId, 'upload')
    const url = `${this.origin}/api/v1${route}${storageQuery({ path, overwrite: String(options.overwrite ?? false) })}`
    return this.storageTransfer(options.signal, true, async signal => {
      const headers = this.storageTransferHeaders({ Accept: 'application/json', 'Content-Type': file.type || 'application/octet-stream' })
      if (!this.legacy) headers['X-ForkSelf-Request'] = '1'
      if (this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken
      let result: { status: number; body: string }
      if (options.onProgress) {
        result = await uploadWithProgress(url, file, headers, signal, options.onProgress)
      } else {
        const response = await fetch(url, { method: 'PUT', body: file, headers, signal, credentials: 'include', redirect: 'error' })
        result = { status: response.status, body: await response.text() }
      }
      if (result.status < 200 || result.status >= 300) throw storageTransferError(result.status, result.body)
      if (!result.body.trim()) return undefined
      let value: unknown
      try { value = JSON.parse(result.body) } catch { throw new ApiError('存储服务未返回有效的上传结果。', result.status, 'INVALID_RESPONSE') }
      storageAcknowledged(value)
      const data = object(value, '上传结果')
      return data.entry === undefined ? undefined : parseStorageEntry(data.entry)
    })
  }
  async storageContentBlob(volumeId: string, path: string, signal?: AbortSignal): Promise<Blob> {
    const url = storageContentUrl(this.origin, volumeId, path)
    return this.storageTransfer(signal, false, async signal => {
      // Some devices redirect reads to a signed content URL.
      const response = await fetch(url, { signal, credentials: 'include', headers: this.storageTransferHeaders(), cache: 'no-store', redirect: 'follow' })
      if (!response.ok && response.redirected) {
        throw new ApiError(`存储设备下载失败（HTTP ${response.status}）。`, response.status, 'STORAGE_REDIRECT_FAILED')
      }
      if (!response.ok) throw storageTransferError(response.status, await response.text())
      return response.blob()
    })
  }
  async storageReadText(volumeId: string, path: string, signal?: AbortSignal) {
    return this.request(`${storageEndpoint('volumes', volumeId, 'text')}${storageQuery({ path })}`, undefined, signal, parseStorageTextDocument)
  }
  async storageWriteText(volumeId: string, input: { path: string; content: string; expectedEtag?: string }) {
    return this.request(storageEndpoint('volumes', volumeId, 'text'), input, undefined, value => parseStorageEntry(object(value, '写入结果').entry), { method: 'PUT', sensitive: true })
  }
  async storageMove(volumeId: string, input: { fromPath: string; toPath: string; copy?: boolean; overwrite?: boolean }) {
    return this.request(storageEndpoint('volumes', volumeId, 'move'), input, undefined, storageAcknowledged)
  }
  async storageDelete(volumeId: string, path: string, recursive?: boolean) {
    return this.request(storageEndpoint('volumes', volumeId, 'delete'), { path, recursive }, undefined, storageAcknowledged)
  }
  async storageMirrors(signal?: AbortSignal) {
    return this.request('/storage/mirrors', undefined, signal, value => parseStorageList(value, 'mirrors', parseMirrorPublication))
  }
  async createStorageMirror(input: MirrorPublicationInput) {
    return this.request('/storage/mirrors', input, undefined, storageEntity('mirror', parseMirrorPublication))
  }
  async updateStorageMirror(id: string, input: Partial<MirrorPublicationInput>) {
    return this.request(storageEndpoint('mirrors', id), input, undefined, storageEntity('mirror', parseMirrorPublication))
  }
  async deleteStorageMirror(id: string) {
    return this.request(storageEndpoint('mirrors', id, 'delete'), {}, undefined, storageAcknowledged)
  }
  async registerStorageSkill(volumeId: string, input: RegisterDriveSkillInput) {
    return this.request(storageEndpoint('volumes', volumeId, 'register-skill'), input, undefined,
      value => this.cloudSkillContract(() => parseCloudSkillDetailResponse(value)))
  }

  private storageTransferHeaders(headers: Record<string, string> = {}): Record<string, string> {
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    return headers
  }

  private async storageTransfer<T>(
    signal: AbortSignal | undefined, write: boolean, transfer: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) throw cancelled(signal)
    if (this.legacy && !this.token) throw new ApiError('已断开高级连接，请重新连接。', 401, 'UNAUTHORIZED')
    const identity = this.revision
    const fence = this.requestFence
    const userId = this.user?.id
    this.assertRequestScope(identity, fence)
    const controller = new AbortController()
    const abort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    if (!this.legacy) this.privateRequests.add(controller)
    try {
      if (write && userId) await this.verifyResponseActor(userId, identity, fence, controller.signal)
      if (controller.signal.aborted) throw cancelled(controller.signal)
      const result = await transfer(controller.signal)
      if (controller.signal.aborted) throw cancelled(controller.signal)
      this.assertRequestScope(identity, fence)
      if (!write && userId) await this.verifyResponseActor(userId, identity, fence, controller.signal)
      if (controller.signal.aborted) throw cancelled(controller.signal)
      return result
    } catch (error) {
      if (controller.signal.aborted) throw cancelled(controller.signal)
      this.assertRequestScope(identity, fence)
      if (error instanceof ApiError && error.status === 401 && error.code !== 'STORAGE_REDIRECT_FAILED' && userId) {
        await this.verifyResponseActor(userId, identity, fence, controller.signal)
      }
      if (error instanceof StorageContractError) throw new ApiError(error.message, 0, 'INVALID_RESPONSE')
      if (error instanceof ApiError) throw error
      throw new ApiError(write ? '无法上传文件，请检查连接后重试。' : '无法下载文件，请检查连接后重试。')
    } finally {
      this.privateRequests.delete(controller)
      signal?.removeEventListener('abort', abort)
    }
  }
  async configurations(signal?: AbortSignal) { return this.request('/configurations', undefined, signal, parseConfigurations) }
  async deviceResources(signal?: AbortSignal) { return this.request('/device-resources', undefined, signal, parseDevices) }
  async deviceResource(id: string, signal?: AbortSignal) { const result = await this.request(`/device-resources/${encodeURIComponent(id)}`, undefined, signal, parseDeviceDetail); if (result.id !== id) throw new ApiError('设备资料与请求不一致。', 0, 'INVALID_RESPONSE'); return result }
  async createDeviceResource(input: DeviceInput, signal?: AbortSignal) { return this.request('/device-resources', input, signal, parseDeviceResponse) }
  async updateDeviceResource(id: string, input: DeviceInput & { expectedVersion: number }, signal?: AbortSignal) { return this.request(`/device-resources/${encodeURIComponent(id)}`, input, signal, parseDeviceResponse) }
  async deleteDeviceResource(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/device-resources/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted) }
  async credentials(signal?: AbortSignal) { return this.request('/credentials', undefined, signal, parseCredentials) }
  async credential(id: string, signal?: AbortSignal) { const result = await this.request(`/credentials/${encodeURIComponent(id)}`, undefined, signal, parseCredentialDetail); if (result.id !== id) throw new ApiError('连接凭据与请求不一致。', 0, 'INVALID_RESPONSE'); return result }
  async saveCredential(id: string | null, input: CredentialInput, expectedVersion?: number, signal?: AbortSignal) {
    const attempt = this.credentialAttempts.get(input) ?? requestId()
    this.credentialAttempts.set(input, attempt)
    return this.request(id ? `/credentials/${encodeURIComponent(id)}` : '/credentials', { ...input, ...(id ? { expectedVersion } : {}) }, signal, parseCredentialResponse, { fingerprint: `credential-write:${attempt}` })
  }
  async revealCredential(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/credentials/${encodeURIComponent(id)}/reveal`, { expectedVersion }, signal, parseCredentialSecret, { sensitive: true }) }
  async deleteCredential(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/credentials/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted) }
  async subscriptionAccounts(signal?: AbortSignal) { return this.request('/subscription-accounts', undefined, signal, parseSubscriptions) }
  async subscriptionAccount(id: string, signal?: AbortSignal) { const result = await this.request(`/subscription-accounts/${encodeURIComponent(id)}`, undefined, signal, parseSubscriptionDetail); if (result.id !== id) throw new ApiError('订阅档案与请求不一致。', 0, 'INVALID_RESPONSE'); return result }
  async createSubscriptionAccount(input: SubscriptionInput, signal?: AbortSignal) { return this.request('/subscription-accounts', input, signal, parseSubscriptionResponse, { sensitive: Boolean(input.credentialInput) }) }
  async updateSubscriptionAccount(id: string, input: SubscriptionInput & { expectedVersion: number }, signal?: AbortSignal) { return this.request(`/subscription-accounts/${encodeURIComponent(id)}`, input, signal, parseSubscriptionResponse, { sensitive: Boolean(input.credentialInput) }) }
  async deleteSubscriptionAccount(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/subscription-accounts/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted) }
  async refreshSubscriptionAccountQuota(id: string, signal?: AbortSignal) { return this.request(`/subscription-accounts/${encodeURIComponent(id)}/refresh-quota`, {}, signal, parseSubscriptionResponse) }
  private accountSyncContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof AccountSyncContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async accountSyncBindings(signal?: AbortSignal): Promise<MachineAccountBinding[]> {
    return this.request('/account-sync/bindings', undefined, signal, value => this.accountSyncContract(() => parseAccountSyncBindings(value)))
  }
  async accountSyncInspect(input: AccountSyncTarget, signal?: AbortSignal): Promise<AccountSyncOperation> {
    return this.request('/account-sync/inspect', input, signal, value => this.accountSyncContract(() => parseAccountSyncOperationResponse(value)))
  }
  async accountSyncPull(input: AccountSyncPullInput, signal?: AbortSignal): Promise<AccountSyncOperation> {
    return this.request('/account-sync/pull', input, signal, value => this.accountSyncContract(() => parseAccountSyncOperationResponse(value)))
  }
  async accountSyncPush(input: AccountSyncPushInput, signal?: AbortSignal): Promise<AccountSyncPushResponse> {
    return this.request('/account-sync/push', input, signal, value => this.accountSyncContract(() => parseAccountSyncPushResponse(value)))
  }
  async accountSyncRollback(input: AccountSyncTarget & { backupId?: string }, signal?: AbortSignal): Promise<AccountSyncOperation> {
    return this.request('/account-sync/rollback', input, signal, value => this.accountSyncContract(() => parseAccountSyncOperationResponse(value)))
  }
  async accountSyncClear(input: AccountSyncTarget & { unbindOnly?: boolean }, signal?: AbortSignal): Promise<AccountSyncClearResponse> {
    return this.request('/account-sync/clear', input, signal, value => this.accountSyncContract(() => parseAccountSyncClearResponse(value)))
  }
  async accountSyncOperation(id: string, signal?: AbortSignal): Promise<AccountSyncOperation> {
    const operation = await this.request(`/account-sync/operations/${encodeURIComponent(id)}`, undefined, signal, value => this.accountSyncContract(() => parseAccountSyncOperationResponse(value)))
    if (operation.id !== id) throw new ApiError('账号同步操作与请求不一致。', 0, 'INVALID_RESPONSE')
    return operation
  }
  async waitAccountSyncOperation(initial: AccountSyncOperation, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<AccountSyncOperation> {
    const expected = this.revision
    const deadline = Date.now() + (options.timeoutMs ?? 45_000)
    let current = initial
    while (current.status === 'pending') {
      if (Date.now() >= deadline) throw new ApiError('账号同步等待超时，请稍后刷新查看结果。', 408, 'ACCOUNT_SYNC_TIMEOUT')
      await delay(300, options.signal)
      this.assertIdentity(expected)
      current = await this.accountSyncOperation(current.id, options.signal)
    }
    this.assertIdentity(expected)
    return current
  }
  async accountPools(signal?: AbortSignal): Promise<{ accountPools: AccountPool[] }> {
    return this.request('/account-pools', undefined, signal, value => this.accountSyncContract(() => parseAccountPoolsResponse(value)))
  }
  async createAccountPool(input: CreateAccountPoolInput, signal?: AbortSignal): Promise<{ accountPool: AccountPool }> {
    return this.request('/account-pools', input, signal, value => this.accountSyncContract(() => parseAccountPoolResponse(value)))
  }
  async updateAccountPool(id: string, input: UpdateAccountPoolInput, signal?: AbortSignal): Promise<{ accountPool: AccountPool }> {
    const result = await this.request(
      `/account-pools/${encodeURIComponent(id)}`,
      input,
      signal,
      value => this.accountSyncContract(() => parseAccountPoolResponse(value)),
      { method: 'PATCH' },
    )
    if (result.accountPool.id !== id) throw new ApiError('账号池更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async deleteAccountPool(id: string, expectedVersion: number, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/account-pools/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, value => {
      const data = object(value, '删除账号池结果')
      if (data.ok !== true) throw new ApiError('服务未确认删除账号池。', 0, 'INVALID_RESPONSE')
      return { ok: true }
    })
  }
  async resetAccountPoolMemberHealth(poolId: string, accountId: string, signal?: AbortSignal): Promise<{ accountPool: AccountPool }> {
    const result = await this.request(
      `/account-pools/${encodeURIComponent(poolId)}/members/${encodeURIComponent(accountId)}/reset-health`,
      {},
      signal,
      value => this.accountSyncContract(() => parseAccountPoolResponse(value)),
    )
    if (result.accountPool.id !== poolId) throw new ApiError('账号池状态重置结果与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async bindAccountPool(input: BindAccountPoolInput, signal?: AbortSignal): Promise<BindAccountPoolResponse> {
    return this.request('/account-pools/bind', input, signal, value => this.accountSyncContract(() => parseBindAccountPoolResponse(value)))
  }
  async modelPreferences(signal?: AbortSignal) { return this.request('/preferences/model-pins', undefined, signal, parseModelPreferences) }
  async updateModelPreferences(expectedVersion: number, modelPins: Record<string, string[]>, signal?: AbortSignal) { return this.request('/preferences/model-pins', { expectedVersion, modelPins }, signal, parseModelPreferences) }
  async configuration(id: string, signal?: AbortSignal) { return this.request(`/configurations/${encodeURIComponent(id)}`, undefined, signal, parseConfigurationDetail) }
  async createConfiguration(input: ConfigurationInput, signal?: AbortSignal) { return this.request('/configurations', input, signal, parseConfigurationResponse) }
  async updateConfiguration(id: string, input: ConfigurationInput & { expectedVersion: number }, signal?: AbortSignal) { return this.request(`/configurations/${encodeURIComponent(id)}`, input, signal, parseConfigurationResponse) }
  async configurationSyncPolicy(id: string, signal?: AbortSignal) { const result = await this.request(`/configurations/${encodeURIComponent(id)}/sync-policy`, undefined, signal, parseConfigurationSyncState); if (result.policy.resourceId !== id) throw new ApiError('同步设置与请求的配置不一致。', 0, 'INVALID_RESPONSE'); return result }
  async saveConfigurationSyncPolicy(id: string, input: ConfigurationSyncSelection & { expectedVersion: number }, signal?: AbortSignal) { const result = await this.request(`/configurations/${encodeURIComponent(id)}/sync-policy`, input, signal, parseConfigurationSyncState); if (result.policy.resourceId !== id) throw new ApiError('同步设置与请求的配置不一致。', 0, 'INVALID_RESPONSE'); return result }
  async configurationVariables(signal?: AbortSignal) { return this.request('/configuration-variables', undefined, signal, parseConfigurationVariablesResponse) }
  async saveConfigurationVariables(input: SaveConfigurationVariablesInput, signal?: AbortSignal) { return this.request('/configuration-variables', input, signal, parseConfigurationVariablesResponse, { sensitive: true }) }
  async deleteConfiguration(id: string, expectedVersion: number, signal?: AbortSignal) { return this.request(`/configurations/${encodeURIComponent(id)}/delete`, { expectedVersion }, signal, parseResourceDeleted) }
  async assetContent(id: string, preview = false, signal?: AbortSignal) { return this.resourceBlob(`/assets/${encodeURIComponent(id)}/content${preview ? '?preview=1' : ''}`, signal, ASSET_TRANSFER_TIMEOUT_MS) }
  async exportConfiguration(id: string, signal?: AbortSignal) { return this.resourceBlob(`/configurations/${encodeURIComponent(id)}/export`, signal) }
  async resourceSyncTargets(input: { machineId: string; harnessId: string }, signal?: AbortSignal) { return this.request('/resource-sync/targets', input, signal, parseSyncOperation) }
  async resourceSyncPreview(input: { resourceId: string; expectedVersion: number; machineId: string; harnessId: string; targetId: string; scope: 'user' }, signal?: AbortSignal) { return this.request('/resource-sync/preview', input, signal, parseSyncOperation) }
  async resourceSyncApply(previewId: string, signal?: AbortSignal) { return this.request('/resource-sync/apply', { previewId }, signal, parseSyncOperation) }
  async resourceSyncRollback(operationId: string, signal?: AbortSignal) { return this.request('/resource-sync/rollback', { operationId }, signal, parseSyncOperation) }
  async resourceSyncOperation(id: string, signal?: AbortSignal) { const operation = await this.request(`/resource-sync/operations/${encodeURIComponent(id)}`, undefined, signal, parseSyncOperation); if (operation.id !== id) throw new ApiError('同步操作与请求不一致。', 0, 'INVALID_RESPONSE'); return operation }

  private memoryQuery(input: MemoryListInput | MemoryIndexInput | MemoryTreeInput): string {
    const params = new URLSearchParams()
    if ('scope' in input && input.scope) params.set('scope', input.scope)
    if (input.projectId) params.set('projectId', input.projectId)
    if (input.libraryId) params.set('libraryId', input.libraryId)
    if ('status' in input && input.status) params.set('status', input.status)
    if ('rootId' in input && input.rootId) params.set('rootId', input.rootId)
    if ('depth' in input && input.depth !== undefined) params.set('depth', String(input.depth))
    if (input.tag) params.set('tag', input.tag)
    if ('limit' in input && input.limit !== undefined) params.set('limit', String(input.limit))
    if ('offset' in input && input.offset !== undefined) params.set('offset', String(input.offset))
    if ('budgetBytes' in input && input.budgetBytes !== undefined) params.set('budgetBytes', String(input.budgetBytes))
    if ('includeGlobal' in input && input.includeGlobal !== undefined) params.set('includeGlobal', input.includeGlobal ? '1' : '0')
    if ('includeHeadings' in input && input.includeHeadings !== undefined) params.set('includeHeadings', input.includeHeadings ? '1' : '0')
    const query = params.toString()
    return query ? `?${query}` : ''
  }
  async memoryScopes(signal?: AbortSignal) { return this.request('/memory/scopes', undefined, signal, parseMemoryScopesResponse) }
  async createMemoryLibrary(input: MemoryLibraryCreateInput, signal?: AbortSignal): Promise<{ library: MemoryLibrary; scope?: MemoryScopeInfo }> {
    return this.request('/memory/libraries', input, signal, parseMemoryLibraryResponse)
  }
  async updateMemoryLibrary(id: string, input: MemoryLibraryUpdateInput, signal?: AbortSignal): Promise<{ library: MemoryLibrary }> {
    const result = await this.request(`/memory/libraries/${encodeURIComponent(id)}`, input, signal, parseMemoryLibraryResponse)
    if (result.library.id !== id) throw new ApiError('返回的记忆库与请求不一致。', 0, 'INVALID_RESPONSE')
    return { library: result.library }
  }
  async deleteMemoryLibrary(id: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/memory/libraries/${encodeURIComponent(id)}/delete`, {}, signal, parseMemoryLibraryDeleteResponse)
  }
  async memoryItems(input: MemoryListInput = {}, signal?: AbortSignal) { return this.request(`/memory/items${this.memoryQuery(input)}`, undefined, signal, parseMemoryItemsResponse) }
  async memoryIndex(input: MemoryIndexInput = {}, signal?: AbortSignal) { return this.request('/memory/index' + this.memoryQuery(input), undefined, signal, parseMemoryIndexResponse) }
  async memoryTree(input: MemoryTreeInput = {}, signal?: AbortSignal) { return this.request('/memory/tree' + this.memoryQuery(input), undefined, signal, parseMemoryTreeResponse) }
  async memorySearch(input: MemorySearchInput, signal?: AbortSignal) { return this.request('/memory/search', input, signal, parseMemorySearchResponse) }
  async memoryItem(id: string, signal?: AbortSignal, options?: { includeSources?: boolean }) {
    const query = options?.includeSources ? '?includeSources=true' : ''
    const result = await this.request(`/memory/items/${encodeURIComponent(id)}${query}`, undefined, signal, parseMemoryItemResponse)
    if (result.item.id !== id) throw new ApiError('返回的记忆与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async createMemoryItem(input: MemoryCreateInput, signal?: AbortSignal) { return this.request('/memory/items', input, signal, parseMemoryItemResponse) }
  async updateMemoryItem(id: string, input: MemoryUpdateInput, signal?: AbortSignal) {
    const result = await this.request(`/memory/items/${encodeURIComponent(id)}`, input, signal, parseMemoryItemResponse)
    if (result.item.id !== id) throw new ApiError('返回的记忆与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async memoryHistory(id: string, signal?: AbortSignal) { return this.request(`/memory/items/${encodeURIComponent(id)}/history`, undefined, signal, parseMemoryHistoryResponse) }
  async restoreMemoryItem(id: string, input: MemoryRestoreInput, signal?: AbortSignal) {
    const result = await this.request(`/memory/items/${encodeURIComponent(id)}/restore`, input, signal, parseMemoryItemResponse)
    if (result.item.id !== id) throw new ApiError('返回的记忆与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async deleteMemoryItem(id: string, input: MemoryDeleteInput, signal?: AbortSignal) {
    const result = await this.request(`/memory/items/${encodeURIComponent(id)}/delete`, input, signal, parseMemoryDeleteResponse)
    if (result.item && result.item.id !== id) throw new ApiError('返回的记忆与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async accountTokens(signal?: AbortSignal) { return this.request('/account/tokens', undefined, signal, parseAccountTokensResponse) }
  async createAccountToken(input: MemoryTokenCreateInput, signal?: AbortSignal) { return this.request('/account/tokens', input, signal, parseCreatedMemoryToken) }
  async revokeAccountToken(id: string, signal?: AbortSignal) {
    const result = await this.request(`/account/tokens/${encodeURIComponent(id)}/revoke`, {}, signal, parseMemoryTokenResponse)
    if (result.token.id !== id) throw new ApiError('返回的令牌与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async memoryTokens(signal?: AbortSignal) { return this.accountTokens(signal) }
  async createMemoryToken(input: MemoryTokenCreateInput, signal?: AbortSignal) { return this.createAccountToken(input, signal) }
  async revokeMemoryToken(id: string, signal?: AbortSignal) { return this.revokeAccountToken(id, signal) }
  private async resourceBlob(path: string, signal?: AbortSignal, timeoutMs = 30_000): Promise<Blob> {
    if (this.legacy || !this.user) throw new ApiError('请使用账户登录后访问个人资源。', 403, 'ACCOUNT_REQUIRED')
    if (signal?.aborted) throw cancelled(signal)
    const expected = this.revision
    const fence = this.requestFence
    if (!this.accountVerified) throw this.boundaryError()
    const expectedUser = this.user!.id
    const timeout = new AbortController()
    this.privateRequests.add(timeout)
    const abort = () => timeout.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const timer = window.setTimeout(() => timeout.abort(), timeoutMs)
    try {
      const response = await fetch(`${this.origin}/api/v1${path}`, { credentials: 'include', redirect: 'error', cache: 'no-store', signal: timeout.signal })
      this.assertRequestScope(expected, fence)
      if (!response.ok) {
        if (response.status === 401) await this.verifyResponseActor(expectedUser, expected, fence, timeout.signal)
        let value: unknown
        try { value = await response.json() } catch { throw new ApiError('资源服务未返回有效错误，请重试。', response.status, 'INVALID_RESPONSE') }
        const error = object(object(value, '资源错误').error, '资源错误详情')
        throw new ApiError(string(error.message, '资源错误说明'), response.status, string(error.code, '资源错误代码'))
      }
      const result = await response.blob()
      await this.verifyResponseActor(expectedUser, expected, fence, timeout.signal)
      if (signal?.aborted) throw cancelled(signal)
      return result
    } catch (error) {
      if (error instanceof ApiError || signal?.aborted) throw error
      throw new ApiError('无法下载资源，请检查连接后重试。')
    } finally { clearTimeout(timer); this.privateRequests.delete(timeout); signal?.removeEventListener('abort', abort) }
  }
  async sessions(signal?: AbortSignal): Promise<Session[]> { return array(object(await this.request('/sessions', undefined, signal), '会话响应').sessions, '会话').map(parseSession) }
  async session(id: string, signal?: AbortSignal): Promise<Session> {
    const result = await this.request(`/sessions/${encodeURIComponent(id)}`, undefined, signal, parseSession)
    if (result.id !== id) throw new ApiError('返回的会话与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async enroll(name: string): Promise<{ enrollmentToken: string; expiresAt: string }> {
    return this.request('/enrollment-tokens', { name, expiresInSeconds: 900 }, undefined, (value) => {
      const data = object(value, '接入令牌')
      return { enrollmentToken: string(data.enrollmentToken, '接入令牌'), expiresAt: string(data.expiresAt, '有效期') }
    })
  }
  async open(input: OpenSession, signal?: AbortSignal): Promise<Session> { return this.request('/sessions', input, signal, parseSession) }
  async createSession(input: CreateSessionInput, signal?: AbortSignal): Promise<Session> { return this.open(input, signal) }
  private workspaceContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof WorkspaceContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async listWorkspaces(params: ListWorkspacesParams = {}, signal?: AbortSignal): Promise<Workspace[]> {
    const query = new URLSearchParams()
    if (params.projectId !== undefined && params.projectId.trim()) query.set('projectId', params.projectId.trim())
    if (params.machineId !== undefined && params.machineId.trim()) query.set('machineId', params.machineId.trim())
    const suffix = query.toString() ? `?${query.toString()}` : ''
    const result = await this.request(`/workspaces${suffix}`, undefined, signal, (value) => this.workspaceContract(() => parseWorkspacesResponse(value)))
    return result.workspaces
  }
  async createWorkspace(input: CreateWorkspaceInput, signal?: AbortSignal): Promise<Workspace> {
    if (!input.name.trim()) throw new ApiError('请填写工作区名称。', 400, 'INVALID_WORKSPACE_INPUT')
    if (input.kind === 'main' && !input.machineId.trim()) throw new ApiError('请选择目标执行机器。', 400, 'INVALID_WORKSPACE_INPUT')
    if (input.kind === 'branch' && !input.parentWorkspaceId.trim()) throw new ApiError('请选择派生源工作区。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      '/workspaces',
      input,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceResponse(value)),
      { timeoutMs: 70_000 },
    )
    return result.workspace
  }
  async ensurePersonalWorkspace(machineId: string, signal?: AbortSignal): Promise<Workspace> {
    const trimmed = machineId.trim()
    if (!trimmed) throw new ApiError('请选择执行机器。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      '/workspaces/ensure-personal',
      { machineId: trimmed },
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceResponse(value)),
      { timeoutMs: 70_000 },
    )
    if (result.workspace.machineId !== trimmed) throw new ApiError('返回的个人工作区与目标机器不一致。', 0, 'INVALID_RESPONSE')
    return result.workspace
  }
  async getWorkspace(id: string, signal?: AbortSignal): Promise<Workspace> {
    const trimmed = id.trim()
    if (!trimmed) throw new ApiError('工作区标识无效。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      `/workspaces/${encodeURIComponent(trimmed)}`,
      undefined,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceResponse(value)),
    )
    if (result.workspace.id !== trimmed) throw new ApiError('返回的工作区与请求不一致。', 0, 'INVALID_RESPONSE')
    return result.workspace
  }
  async updateWorkspace(id: string, input: UpdateWorkspaceInput, signal?: AbortSignal): Promise<Workspace> {
    const trimmed = id.trim()
    if (!trimmed) throw new ApiError('工作区标识无效。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      `/workspaces/${encodeURIComponent(trimmed)}`,
      input,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceResponse(value)),
      { method: 'PATCH' },
    )
    if (result.workspace.id !== trimmed) throw new ApiError('更新后的工作区与请求不一致。', 0, 'INVALID_RESPONSE')
    return result.workspace
  }
  async deleteWorkspace(id: string, force = false, signal?: AbortSignal): Promise<{ deleted: boolean; id: string }> {
    const trimmed = id.trim()
    if (!trimmed) throw new ApiError('工作区标识无效。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      `/workspaces/${encodeURIComponent(trimmed)}?force=${force ? 'true' : 'false'}`,
      undefined,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceDeleteResponse(value)),
      { method: 'DELETE', timeoutMs: 70_000 },
    )
    if (!result.deleted || result.id !== trimmed) throw new ApiError('服务未确认删除该工作区。', 0, 'INVALID_RESPONSE')
    return result
  }
  async getWorkspaceDiff(id: string, signal?: AbortSignal): Promise<WorkspaceDiffResponse> {
    const trimmed = id.trim()
    if (!trimmed) throw new ApiError('工作区标识无效。', 400, 'INVALID_WORKSPACE_INPUT')
    const result = await this.request(
      `/workspaces/${encodeURIComponent(trimmed)}/diff`,
      undefined,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceDiffResponse(value)),
      { timeoutMs: 70_000 },
    )
    if (result.workspaceId !== trimmed) throw new ApiError('返回的工作区变更与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async mergeBackWorkspace(id: string, input: MergeBackWorkspaceInput = {}, signal?: AbortSignal): Promise<WorkspaceMergeBackResult> {
    const trimmed = id.trim()
    if (!trimmed) throw new ApiError('工作区标识无效。', 400, 'INVALID_WORKSPACE_INPUT')
    return this.request(
      `/workspaces/${encodeURIComponent(trimmed)}/merge-back`,
      input,
      signal,
      (value) => this.workspaceContract(() => parseWorkspaceMergeBackResult(value)),
      { timeoutMs: 70_000 },
    )
  }
  async renameSession(id: string, title: string, signal?: AbortSignal): Promise<Session> {
    const result = await this.request(`/sessions/${encodeURIComponent(id)}/rename`, { title }, signal, parseSession)
    if (result.id !== id) throw new ApiError('返回的会话与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async archiveSession(id: string, signal?: AbortSignal, options: { closeIfIdle?: boolean } = {}): Promise<Session> {
    const expected = this.revision
    const input = options.closeIfIdle ? { closeIfIdle: true } : {}
    let result = await this.request(`/sessions/${encodeURIComponent(id)}/archive`, input, signal, parseSession)
    if (result.id !== id) throw new ApiError('返回的会话与请求不一致。', 0, 'INVALID_RESPONSE')
    if (options.closeIfIdle) {
      // A closed status event may precede the Node's acknowledgement. Only archivedAt confirms the archive.
      for (const ms of [200, 400, 800, 1600]) {
        if (result.archivedAt || (result.status !== 'closing' && result.status !== 'closed')) break
        await delay(ms, signal)
        this.assertIdentity(expected)
        result = await this.session(id, signal)
      }
      if (result.status === 'closing' || result.status === 'closed') return result
    }
    if (!result.archivedAt) throw new ApiError(result.error || '会话状态已变化，未完成归档。请检查后重试。', 409, 'ARCHIVE_NOT_CONFIRMED')
    return result
  }
  async unarchiveSession(id: string, signal?: AbortSignal): Promise<Session> {
    const result = await this.request(`/sessions/${encodeURIComponent(id)}/unarchive`, {}, signal, parseSession)
    if (result.id !== id) throw new ApiError('返回的会话与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async deleteSession(id: string, signal?: AbortSignal): Promise<{ deleted: boolean; id: string }> {
    const result = await this.request(
      `/sessions/${encodeURIComponent(id)}`,
      undefined,
      signal,
      (value) => {
        const data = object(value, '删除会话结果')
        return { deleted: boolean(data.deleted, '删除状态'), id: string(data.id, '会话 ID') }
      },
      { method: 'DELETE' },
    )
    if (!result.deleted || result.id !== id) throw new ApiError('服务未确认删除该会话。', 0, 'INVALID_RESPONSE')
    return result
  }
  async purgeArchivedSessions(
    input: { projectId?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ deletedIds: string[]; deletedCount: number; skippedCount: number }> {
    return this.request('/sessions/archived/purge', input, signal, (value) => {
      const data = object(value, '清空已归档会话结果')
      return {
        deletedIds: array(data.deletedIds, '已删除会话列表').map((item) => string(item, '会话 ID')),
        deletedCount: number(data.deletedCount, '已删除数量'),
        skippedCount: number(data.skippedCount, '已跳过数量'),
      }
    })
  }
  async setSessionAutoApprove(id: string, autoApprove: boolean, signal?: AbortSignal): Promise<Session> {
    const result = await this.request(
      `/sessions/${encodeURIComponent(id)}/auto-approve`,
      { autoApprove },
      signal,
      (value) => {
        const data = object(value, '跳过审批结果')
        return parseSession(data.session !== undefined ? data.session : data)
      },
    )
    if (result.id !== id) throw new ApiError('返回的会话与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async probeMachineWorkspace(machineId: string, input: { cwd?: string; projectId?: string } = {}, signal?: AbortSignal): Promise<WorkspaceProbeResponse> {
    return this.request(`/machines/${encodeURIComponent(machineId)}/workspace-probe`, input, signal, parseWorkspaceProbeResponse)
  }
  async workspaceFiles(
    machineId: string,
    input: { cwd?: string; projectId?: string; query?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<WorkspaceFilesResponse> {
    return this.request(`/machines/${encodeURIComponent(machineId)}/workspace-files`, input, signal, parseWorkspaceFilesResponse)
  }
  async getSessionAttachment(sessionId: string, assetId: string, signal?: AbortSignal): Promise<MessageAttachment> {
    const path = `/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(assetId)}?metadata=1`
    return this.request(path, undefined, signal, (value) => {
      const data = object(value, '附件响应')
      const file = parseSessionFile(data.attachment)
      if (file.assetId !== assetId) throw new ApiError('Controller 返回的附件与请求不匹配。', 0, 'INVALID_RESPONSE')
      if (data.markdown) {
        const info = object(data.markdown, '文档图片')
        file.markdown = {
          sourceEventId: optionalString(info.sourceEventId, '来源消息'),
          images: array(info.images, '文档图片').map(parseSessionFile),
        }
      }
      return file
    })
  }
  private reviewEndpoint(target: ReviewTarget): { path: string; options: RequestOptions } {
    if (!('token' in target)) return { path: ownerReviewPath(target), options: {} }
    const token = reviewToken(target.token)
    const project = token.startsWith('arptok_')
    if (project && (this.legacy || !this.currentUser)) throw new ApiError('请登录项目成员账户查看文件。', 401, 'ACCOUNT_REQUIRED')
    return {
      path: '/attachment-reviews',
      options: {
        sensitive: true,
        ...(!project && { public: true, credentials: 'omit', guardIdentity: false }),
        headers: { 'X-Share-View-Token': token, 'X-ForkSelf-Client': reviewClientId(target.clientId) },
      },
    }
  }
  async getAttachmentReview(target: ReviewTarget, signal?: AbortSignal): Promise<ReviewData> {
    const { path, options } = this.reviewEndpoint(target)
    return this.request('token' in target ? `${path}/view` : path, undefined, signal,
      value => parseAttachmentReview(value, target, parseSessionFile), options)
  }
  async reviewContent(target: ReviewTarget, signal?: AbortSignal, mode: 'preview' | 'archive' | 'office' = 'preview'): Promise<Blob> {
    const { path, options } = this.reviewEndpoint(target)
    const archive = mode === 'archive'
    const content = await this.request<Blob>(`${path}/content${mode === 'office' ? '' : '?preview=1'}`, undefined, signal, undefined, {
      ...options, responseType: 'blob', timeoutMs: 30_000,
      headers: archive ? { ...options.headers, Accept: zipIndexType } : options.headers,
    })
    if (archive && content.type.split(';', 1)[0].trim().toLowerCase() !== zipIndexType) {
      throw new ApiError('压缩包目录的返回类型无效。', 0, 'INVALID_RESPONSE')
    }
    return content
  }
  async addReviewNote(target: ReviewTarget, input: ReviewNoteInput, signal?: AbortSignal): Promise<ReviewNote> {
    const { path, options } = this.reviewEndpoint(target)
    return this.request(`${path}/notes`, reviewNoteInput(input, options.public === true), signal,
      value => parseReviewNote(object(value, '标注响应').note), options)
  }
  async resolveReviewNote(target: ReviewOwner, noteId: string, resolved: boolean, signal?: AbortSignal): Promise<ReviewNote> {
    if (typeof resolved !== 'boolean') throw new ReviewContractError('标注处理状态无效。')
    return this.request(`${ownerReviewPath(target)}/notes/${reviewId(noteId)}/resolve`, { resolved }, signal, value => {
      const note = parseReviewNote(object(value, '标注响应').note)
      if (note.id !== noteId || note.resolved !== resolved) throw new ReviewContractError('标注处理结果与请求不一致。')
      return note
    })
  }
  async editReviewNote(target: ReviewOwner, noteId: string, text: string, expectedText: string, signal?: AbortSignal): Promise<ReviewNote> {
    const body = { text: reviewNoteText(text), expectedText: reviewNoteText(expectedText) }
    return this.request(`${ownerReviewPath(target)}/notes/${reviewId(noteId)}/edit`, body, signal, value => {
      const note = parseReviewNote(object(value, '标注响应').note)
      if (note.id !== noteId || note.text !== body.text) throw new ReviewContractError('标注修改结果与请求不一致。')
      return note
    })
  }
  async deleteReviewNote(target: ReviewOwner, noteId: string, expectedText: string, signal?: AbortSignal): Promise<void> {
    return this.deleteNoteAt(`${ownerReviewPath(target)}/notes/${reviewId(noteId)}`, expectedText, signal)
  }
  private deleteNoteAt(path: string, expectedText: string, signal?: AbortSignal): Promise<void> {
    const body = { expectedText: reviewNoteText(expectedText) }
    return this.request(`${path}/delete`, body, signal, value => {
      if (object(value, '标注响应').ok !== true) throw new ReviewContractError('标注未删除。')
    })
  }
  async createReviewInvite(
    target: ReviewOwner, input: ReviewInviteInput, signal?: AbortSignal,
  ): Promise<{ invite: ReviewInvite; token: string }> {
    const body = reviewInviteInput(input)
    return this.request(`${ownerReviewPath(target)}/invites`, body, signal, value => parseCreatedReviewInvite(value, body))
  }
  async revokeReviewInvite(target: ReviewOwner, inviteId: string, signal?: AbortSignal): Promise<void> {
    return this.request(`${ownerReviewPath(target)}/invites/${reviewId(inviteId)}/revoke`, {}, signal, value => {
      if (object(value, '标注邀请响应').revoked !== true) throw new ReviewContractError('标注邀请未撤销。')
    })
  }
  private replyReviewPath(sessionId: string) {
    const id = reviewId(sessionId)
    if (this.legacy) throw new ApiError('请使用会话所有者账户登录。', 403, 'ACCOUNT_REQUIRED')
    if (this.getShareViewToken(id)) throw new ApiError('分享视图无法访问回复标注。', 403, 'SHARE_READ_ONLY')
    return `/sessions/${id}/reply-reviews`
  }
  private replyNotesPath(sessionId: string, sequence: number) {
    return `${this.replyReviewPath(sessionId)}/${replySequence(sequence)}/notes`
  }
  async replyNotes(sessionId: string, signal?: AbortSignal): Promise<ReplyReviewNote[]> {
    return this.request(this.replyReviewPath(sessionId), undefined, signal, parseReplyNotes)
  }
  async createReplyNote(sessionId: string, sequence: number, input: ReplyNoteInput, signal?: AbortSignal): Promise<ReplyReviewNote> {
    const body = replyNoteInput(input)
    return this.request(this.replyNotesPath(sessionId, sequence), body, signal,
      value => parseReplyNoteResult(value, { sequence, ...body }))
  }
  async editReplyNote(
    sessionId: string, sequence: number, id: string, text: string, expectedText: string, signal?: AbortSignal,
  ): Promise<ReplyReviewNote> {
    const body = { text: reviewNoteText(text), expectedText: reviewNoteText(expectedText) }
    return this.request(`${this.replyNotesPath(sessionId, sequence)}/${reviewId(id)}/edit`, body, signal,
      value => parseReplyNoteResult(value, { sequence, id, text: body.text }))
  }
  async resolveReplyNote(sessionId: string, sequence: number, id: string, resolved: boolean, signal?: AbortSignal): Promise<ReplyReviewNote> {
    if (typeof resolved !== 'boolean') throw new ReviewContractError('标注处理状态无效。')
    return this.request(`${this.replyNotesPath(sessionId, sequence)}/${reviewId(id)}/resolve`, { resolved }, signal,
      value => parseReplyNoteResult(value, { sequence, id, resolved }))
  }
  async deleteReplyNote(sessionId: string, sequence: number, id: string, expectedText: string, signal?: AbortSignal): Promise<void> {
    return this.deleteNoteAt(`${this.replyNotesPath(sessionId, sequence)}/${reviewId(id)}`, expectedText, signal)
  }
  // Splitting a pane re-mounts the conversation in the same commit. Keep a
  // bounded set of private previews only for the lifetime of its viewers.
  retainSessionImages(sessionId: string) {
    const view = this.imageViews.get(sessionId) ?? { viewers: 0, images: new Map<string, string>(), size: 0 }
    view.viewers++
    this.imageViews.set(sessionId, view)
    return () => {
      view.viewers--
      queueMicrotask(() => {
        if (!view.viewers && this.imageViews.get(sessionId) === view) this.imageViews.delete(sessionId)
      })
    }
  }
  async previewSessionImage(sessionId: string, sourceEventId: string, name: string, markdownAssetId: string | undefined, signal: AbortSignal): Promise<string> {
    const path = `/sessions/${encodeURIComponent(sessionId)}/attachments/fetch`
    if (signal.aborted) throw cancelled(signal)
    if (this.getShareViewToken(sessionId)) throw new ApiError('分享视图无法从设备加载图片。', 403, 'SHARE_READ_ONLY')
    const view = this.imageViews.get(sessionId)
    const key = JSON.stringify([sourceEventId, markdownAssetId, name])
    const saved = view?.images.get(key)
    if (saved) return saved
    const url = await this.request(path, { sourceEventId, name, markdownAssetId, inlinePreview: true }, signal, (value) => {
      const data = object(value, '图片响应')
      const file = parseSessionFile(data.image ?? data.attachment)
      if (file.name !== name || !file.previewable || !/^image\/(?:png|jpeg|gif|webp)$/.test(file.mediaType ?? '')) {
        throw new ApiError('设备返回的图片与请求不匹配。', 0, 'INVALID_RESPONSE')
      }
      if (!data.image) return sessionAttachmentUrl(this.origin, sessionId, file.assetId, true)
      const content = string(object(data.image, '图片').contentBase64, '图片内容')
      if (!file.size || file.size > 16 << 20 || content.length !== Math.ceil(file.size / 3) * 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(content)) {
        throw new ApiError('设备返回的图片内容无效。', 0, 'INVALID_RESPONSE')
      }
      return `data:${file.mediaType};base64,${content}`
    }, { timeoutMs: 55_000, sensitive: true })
    if (view?.viewers && view === this.imageViews.get(sessionId) && !view.images.has(key) &&
        view.images.size < 64 && view.size + url.length <= 24 * 1024 * 1024) {
      view.images.set(key, url)
      view.size += url.length
    }
    return url
  }
  async fetchSessionAttachment(sessionId: string, sourceEventId: string, name: string, markdownAssetId?: string, signal?: AbortSignal): Promise<MessageAttachment> {
    const path = `/sessions/${encodeURIComponent(sessionId)}/attachments/fetch`
    return this.request(path, { sourceEventId, name, markdownAssetId }, signal, (value) => {
      const file = parseSessionFile(object(value, '附件响应').attachment)
      if (file.name !== name) throw new ApiError('设备返回的文件与请求不匹配。', 0, 'INVALID_RESPONSE')
      return file
    }, { timeoutMs: 55_000 })
  }
  async sendMessage(id: string, input: MessageInput, signal?: AbortSignal): Promise<SendMessageResult> {
    return this.request(`/sessions/${encodeURIComponent(id)}/messages`, input, signal, (value) => {
      const data = object(value, '操作结果')
      const mode = data.mode === undefined ? undefined : oneOf(data.mode, ['steer', 'interrupt_and_send'] as const, '发送模式')
      return parseMessageReceipt(data, mode)
    }).catch((error: unknown) => {
      if (input.attachments?.length && error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND') {
        if (error.message === 'The attachment was not found.') {
          throw new ApiError('附件已不可用，请移除后重新添加。', error.status, error.code)
        }
        // The Controller deliberately uses the same 404 for inaccessible resources.
        if (error.message === 'The requested resource does not exist.') {
          throw new ApiError('消息未发送。请检查附件和引用的访问权限，或移除附件后在当前对话重新添加。', error.status, error.code)
        }
      }
      throw error
    })
  }
  async listSessionInbox(id: string, signal?: AbortSignal) {
    return this.request(`/sessions/${encodeURIComponent(id)}/inbox`, undefined, signal, parseSessionInbox)
  }
  async reorderSessionInbox(id: string, envelopeIds: string[], signal?: AbortSignal) {
    return this.request(`/sessions/${encodeURIComponent(id)}/inbox/order`, { envelopeIds }, signal, parseSessionInbox, { method: 'PUT' })
  }
  async steerSessionInbox(id: string, envelopeId: string, signal?: AbortSignal) {
    return this.request(`/sessions/${encodeURIComponent(id)}/inbox/${encodeURIComponent(envelopeId)}/steer`, {}, signal, (value) => {
      const data = object(value, '引导发送结果')
      if (data.ok !== true) throw new ApiError('服务未确认引导发送。', 0, 'INVALID_RESPONSE')
      return {
        ok: true as const,
        mode: oneOf(data.mode, ['steer', 'interrupt_and_send', 'deliver'] as const, '发送模式'),
        ...(data.commandId === undefined ? {} : { commandId: identifier(data.commandId, '命令 ID') }),
      }
    })
  }
  async cancelInboxItem(sessionId: string, envelopeId: string, signal?: AbortSignal): Promise<void> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/inbox/${encodeURIComponent(envelopeId)}`, {}, signal, (value) => {
      const data = object(value, '撤回排队消息结果')
      if (data.ok === false || data.cancelled === false) throw new ApiError('服务未确认撤回排队消息。', 0, 'INVALID_RESPONSE')
    }, { method: 'DELETE' })
  }
  async action(id: string, action: 'messages' | 'interrupt' | 'permissions' | 'close', input: object = {}, signal?: AbortSignal): Promise<void> {
    if (action === 'messages') {
      await this.sendMessage(id, input as MessageInput, signal)
      return
    }
    return this.request(`/sessions/${encodeURIComponent(id)}/${action}`, input, signal, (value) => {
      const data = object(value, '操作结果')
      if (data.commandId !== undefined) {
        identifier(data.commandId, '命令 ID')
        return
      }
      if (data.ok === true) return
      throw new ApiError('Controller 返回的操作结果缺少命令 ID。', 0, 'INVALID_RESPONSE')
    })
  }
  async startConversation(input: StartConversationInput, message: string | MessageInput, options: StartConversationOptions = {}): Promise<Session> {
    const content: MessageInput = typeof message === 'string' ? { text: message } : message
    if (!content.text.trim() && !content.attachments?.length) throw new ApiError('请先输入消息。', 400, 'EMPTY_MESSAGE')
    const expected = this.revision
    let created: Session | undefined
    let latest: Session | undefined
    let phase: ConversationStartError['phase'] = 'open'
    try {
      const attachmentFallback = content.attachments?.length ? `附件：${content.attachments[0].name?.trim() || '图片'}` : '新对话'
      const title = input.title?.trim() || (content.text.trim() ? Array.from(content.text.trim().split(/\r?\n/)[0]).slice(0, 64).join('') : attachmentFallback)
      created = await this.open({ ...input, title }, options.signal)
      latest = created
      this.assertIdentity(expected)
      options.onCreated?.(created)
      // Allow the Node's maximum 180-second startup budget plus delivery/poll
      // grace before treating the first message as unsent.
      const deadline = Date.now() + 210_000
      let current = created
      while (current.status === 'opening') {
        if (Date.now() >= deadline) throw new ApiError('会话仍在启动。草稿已保留，可在此会话中继续。', 408, 'SESSION_OPEN_TIMEOUT')
        await delay(250, options.signal)
        this.assertIdentity(expected)
        current = await this.session(created.id, options.signal)
        latest = current
      }
      this.assertIdentity(expected)
      if (current.status !== 'idle' || !current.capabilities.prompt) throw new ApiError(current.error || '会话尚不能发送消息。请检查执行环境后在此会话继续。', 409, 'SESSION_NOT_READY')
      phase = 'message'
      await this.action(created.id, 'messages', { ...content, ...(content.modelId || !input.modelId ? {} : { modelId: input.modelId }), ...(content.autoApprove === undefined && input.autoApprove !== undefined ? { autoApprove: input.autoApprove } : {}) }, options.signal)
      return current
    } catch (error) {
      if (!created) throw error
      throw new ConversationStartError(error instanceof Error ? error.message : '首条消息未能提交，草稿已保留。', latest ?? created, error, phase)
    }
  }
  async revoke(id: string): Promise<void> { return this.request(`/machines/${encodeURIComponent(id)}/revoke`, {}, undefined, (value) => { if (object(value, '撤销结果').ok !== true) throw new ApiError('机器撤销未被服务确认。', 0, 'INVALID_RESPONSE') }) }
  async recentEvents(id: string, before?: number, signal?: AbortSignal): Promise<RecentEventPage | null> {
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new ApiError('无效的历史消息游标。', 0, 'INVALID_REQUEST')
    const suffix = before === undefined ? '' : `&before=${before}`
    const data = object(await this.request(`/sessions/${encodeURIComponent(id)}/events?recent=1${suffix}`, undefined, signal), '最近消息响应')
    const page = parseRecentPage(data, id, before)
    if (!page) return null
    const pendingRequestIds = data.pendingRequestIds === undefined ? undefined : array(data.pendingRequestIds, '待处理请求').map(id => string(id, '请求 ID'))
    return { ...page, ...(pendingRequestIds?.length ? { pendingRequestIds } : {}) }
  }

  async events(id: string, after: number, signal?: AbortSignal): Promise<{ events: SessionEvent[]; nextSequence: number }> {
    const data = object(await this.request(`/sessions/${encodeURIComponent(id)}/events?after=${after}`, undefined, signal), '事件响应')
    const events = array(data.events, '事件').map(parseEvent)
    const nextSequence = number(data.nextSequence, '事件游标')
    if (nextSequence < after || events.some((event) => event.sessionId !== id || event.sequence > nextSequence)) throw new ApiError('会话事件游标或所属会话不正确。', 0, 'INVALID_RESPONSE')
    return { events, nextSequence }
  }

  async projects(signal?: AbortSignal): Promise<Project[]> { return array(object(await this.request('/projects', undefined, signal), '项目响应').projects, '项目').map(parseProject) }
  async createProject(input: CreateProjectInput): Promise<Project> { return this.request('/projects', input, undefined, parseProject) }
  async updateProject(projectId: string, patch: UpdateProjectInput, signal?: AbortSignal): Promise<Project> {
    return this.request(`/projects/${encodeURIComponent(projectId)}`, patch, signal, (value) => {
      const data = object(value, '项目更新结果')
      const updated = parseProject(data.project ?? data)
      if (updated.id !== projectId) throw new ApiError('项目更新结果与请求不一致。', 0, 'INVALID_RESPONSE')
      return updated
    }, { method: 'PATCH' })
  }
  async patchProject(projectId: string, patch: UpdateProjectInput, signal?: AbortSignal): Promise<Project> {
    return this.updateProject(projectId, patch, signal)
  }
  async deleteProject(projectId: string, input: { confirmName: string }, signal?: AbortSignal): Promise<void> {
    await this.request(`/projects/${encodeURIComponent(projectId)}/delete`, input, signal)
  }
  async projectTimers(projectId: string, signal?: AbortSignal): Promise<ProjectTimer[]> {
    const scope = projectId ? `/projects/${encodeURIComponent(projectId)}` : '/my'
    const data = object(await this.request(`${scope}/timers`, undefined, signal), '定时任务列表')
    return array(data.timers, '定时任务列表').map(value => parseProjectTimer(value, projectId))
  }
  async changeProjectTimer(projectId: string, timerId: string, action: ProjectTimerAction, signal?: AbortSignal): Promise<ProjectTimer> {
    const scope = projectId ? `/projects/${encodeURIComponent(projectId)}` : '/my'
    const data = object(await this.request(`${scope}/timers/${encodeURIComponent(timerId)}/${action}`, {}, signal), '定时任务更新')
    const timer = parseProjectTimer(data.timer, projectId)
    if (timer.id !== timerId) throw new ApiError('定时任务与请求不一致。', 0, 'INVALID_RESPONSE')
    return timer
  }
  async project(id: string, signal?: AbortSignal): Promise<ProjectDetail> {
    const data = object(await this.request(`/projects/${encodeURIComponent(id)}`, undefined, signal), '项目详情')
    const project = parseProject(data.project)
    if (project.id !== id) throw new ApiError('项目详情与请求不一致。', 0, 'INVALID_RESPONSE')
    const members = array(data.members, '项目成员').map(parseMember)
    const locations = array(data.locations, '项目位置').map(parseLocation)
    const invitations = data.invitations === undefined ? undefined : array(data.invitations, '项目邀请').map(parseInvitation)
    const boundDevices = data.boundDevices === undefined || data.boundDevices === null ? undefined : array(data.boundDevices, '项目绑定设备').map(parseBoundDevice)
    const memoryLibraries = data.memoryLibraries === undefined || data.memoryLibraries === null ? undefined : array(data.memoryLibraries, '项目记忆库').map(parseMemoryScopeInfo)
    if (locations.some((location) => location.projectId !== id) || invitations?.some((invitation) => invitation.projectId !== id)) throw new ApiError('项目资源归属不正确。', 0, 'INVALID_RESPONSE')
    return {
      project,
      members,
      locations,
      invitations,
      ...(boundDevices === undefined ? {} : { boundDevices }),
      ...(memoryLibraries === undefined ? {} : { memoryLibraries }),
    }
  }
  async addProjectLocation(id: string, input: ProjectLocationInput): Promise<ProjectLocation> { return this.request(`/projects/${encodeURIComponent(id)}/locations`, input, undefined, parseLocation) }
  async removeProjectLocation(id: string, locationId: string): Promise<void> { return this.ok(`/projects/${encodeURIComponent(id)}/locations/${encodeURIComponent(locationId)}/remove`) }
  async syncProjectLocation(projectId: string, locationId: string, signal?: AbortSignal): Promise<{ location?: ProjectLocation; commandId?: string; ok?: boolean }> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(locationId)}/sync`, {}, signal, (value) => {
      const data = object(value, '仓库同步结果')
      const location = data.location !== undefined
        ? parseLocation(data.location)
        : (typeof data.id === 'string' && typeof data.projectId === 'string' ? parseLocation(data) : undefined)
      return {
        ...(location ? { location } : {}),
        ...(data.commandId === undefined ? {} : { commandId: identifier(data.commandId, '命令 ID') }),
        ...(data.ok === undefined ? {} : { ok: boolean(data.ok, '同步状态') }),
      }
    })
  }
  async getSessionDiff(sessionId: string, signal?: AbortSignal): Promise<GitDiffResponse> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/diff`, {}, signal, parseGitDiffResponse)
  }
  async getProjectLocationDiff(projectId: string, locationId: string, signal?: AbortSignal): Promise<GitDiffResponse> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(locationId)}/diff`, {}, signal, parseGitDiffResponse)
  }
  async cleanupSessionWorktree(sessionId: string, force?: boolean, signal?: AbortSignal): Promise<{ ok: boolean; commandId?: string }> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/worktree/cleanup`, force ? { force: true } : {}, signal, (value) => {
      const data = object(value, '清理 Worktree 结果')
      if (data.ok === false) {
        const reason = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : '服务未确认 Worktree 清理。'
        throw new ApiError(reason, 409, 'WORKTREE_CLEANUP_REJECTED')
      }
      if (data.commandId !== undefined) {
        return {
          ok: data.ok === undefined ? true : boolean(data.ok, '清理结果'),
          commandId: identifier(data.commandId, '命令 ID'),
        }
      }
      if (data.ok === true) return { ok: true }
      throw new ApiError('服务未确认 Worktree 清理。', 0, 'INVALID_RESPONSE')
    })
  }
  async createInvitation(id: string, input: InvitationInput): Promise<CreatedInvitation> {
    return this.request(`/projects/${encodeURIComponent(id)}/invitations`, input, undefined, (value) => { const data = object(value, '邀请创建结果'); return { invitation: parseInvitation(data.invitation), inviteToken: identifier(data.inviteToken, '邀请凭据') } })
  }
  async revokeInvitation(id: string, invitationId: string): Promise<void> { return this.ok(`/projects/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}/revoke`) }
  async updateProjectMemberRole(projectId: string, userId: string, role: InvitationRole): Promise<void> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, { role }, undefined, (value) => {
      if (object(value, '成员角色更新结果').ok !== true) throw new ApiError('服务未确认角色更新。', 0, 'INVALID_RESPONSE')
    }, { method: 'PATCH' })
  }
  async removeProjectMember(id: string, userId: string): Promise<void> { return this.ok(`/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/remove`) }
  async removeMember(projectId: string, userId: string): Promise<void> { return this.removeProjectMember(projectId, userId) }
  async bindProjectDevice(projectId: string, input: { deviceId: string; mode: ProjectBoundDeviceMode }): Promise<ProjectBoundDevice> {
    return this.request(`/projects/${encodeURIComponent(projectId)}/bound-devices`, input, undefined, (value) => {
      const data = object(value, '项目绑定设备结果')
      return parseBoundDevice(data.binding ?? data)
    })
  }
  async removeProjectBoundDevice(projectId: string, deviceId: string): Promise<void> {
    return this.ok(`/projects/${encodeURIComponent(projectId)}/bound-devices/${encodeURIComponent(deviceId)}/remove`)
  }
  async listSessionShares(sessionId: string, signal?: AbortSignal): Promise<SessionShare[]> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/shares`, undefined, signal, (value) =>
      array(object(value, '会话分享列表').shares, '会话分享').map(parseSessionShare),
    )
  }
  async createSessionShare(sessionId: string, input: SessionShareInput, signal?: AbortSignal): Promise<SessionShare> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/shares`, input, signal, (value) =>
      parseSessionShare(object(value, '创建分享结果').share),
    )
  }
  async revokeSessionShare(sessionId: string, shareId: string): Promise<void> {
    return this.ok(`/sessions/${encodeURIComponent(sessionId)}/shares/${encodeURIComponent(shareId)}/revoke`)
  }
  async openSharedSession(sessionId: string, signal?: AbortSignal): Promise<{ ok: boolean; viewToken: string }> {
    const result = await this.request(`/sessions/${encodeURIComponent(sessionId)}/open-share`, {}, signal, (value) => {
      const data = object(value, '打开共享会话结果')
      return { ok: boolean(data.ok, '打开状态'), viewToken: string(data.viewToken, '查看票据') }
    }, { sensitive: true })
    if (result.viewToken && result.viewToken !== 'owner') {
      this.shareViewTokens.set(sessionId, result.viewToken)
    }
    return result
  }
  async sessionPresence(sessionId: string, input: { tabId?: string; leave?: boolean; focusSequence?: number }, signal?: AbortSignal): Promise<{ viewers: PresenceViewer[] }> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/presence`, input, signal, (value) => {
      const data = object(value, '在线查看状态')
      return { viewers: array(data.viewers, '在线查看者').map(parsePresenceViewer) }
    }, { sensitive: true })
  }
  async openPublicShare(
    input: { shareToken: string; visitorId: string; visitorName?: string; tabId?: string; focusSequence?: number },
    signal?: AbortSignal,
  ): Promise<PublicShareOpenResult> {
    return this.request('/public-shares/open?recent=1', input, signal, (value) => {
      const data = object(value, '公开分享内容')
      return {
        share: parseSessionShare(data.share),
        ...parsePublicSharePage(data),
        viewToken: identifier(data.viewToken, '查看票据'),
        me: parsePresenceViewer(data.me),
      }
    }, { public: true, sensitive: true, credentials: 'include', guardIdentity: false })
  }
  async pollPublicShare(
    input: { shareToken: string; viewToken: string; afterSequence?: number; beforeSequence?: number; visitorId: string; visitorName?: string; tabId?: string; leave?: boolean; focusSequence?: number },
    signal?: AbortSignal,
  ): Promise<PublicSharePollResult> {
    return this.request('/public-shares/poll', input, signal, (value) => {
      return parsePublicSharePage(object(value, '公开分享同步结果'), input.beforeSequence)
    }, { public: true, sensitive: true, credentials: 'include', guardIdentity: false })
  }
  async sendPublicShareMessage(
    input: { shareToken: string; viewToken: string; text: string; visitorId: string; visitorName?: string; queueIfBusy?: boolean },
    signal?: AbortSignal,
  ): Promise<SendMessageResult> {
    return this.request('/public-shares/messages', input, signal, (value) => {
      const data = object(value, '操作结果')
      if (data.ok !== undefined && data.ok !== true) throw new ApiError('服务未确认分享消息。', 0, 'INVALID_RESPONSE')
      // Public shares acknowledge inbox delivery before a command exists.
      if (data.delivery !== undefined) {
        if (data.ok !== true || data.delivery !== 'queued' || (data.queued !== undefined && data.queued !== true)) {
          throw new ApiError('分享消息的投递状态无效。', 0, 'INVALID_RESPONSE')
        }
        return parseMessageReceipt({ ...data, queued: true })
      }
      return parseMessageReceipt(data)
    }, { public: true, credentials: 'include', guardIdentity: false })
  }
  private tableContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof TableContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async tables(params: { scope?: TableScope; projectId?: string } = {}, signal?: AbortSignal): Promise<{ tables: TableSummary[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/tables${suffix}`, undefined, signal, (value) => this.tableContract(() => {
      const data = object(value, '数据表格列表')
      const list = data.tables === undefined || data.tables === null ? [] : array(data.tables, '数据表格列表').map(parseTableSummary)
      return { tables: list }
    }))
  }
  async createTable(input: CreateTableInput, signal?: AbortSignal): Promise<{ table: TableSummary }> {
    return this.request('/tables', input, signal, (value) => this.tableContract(() => ({
      table: parseTableSummary(object(value, '新建数据表格结果').table),
    })))
  }
  async table(id: string, signal?: AbortSignal): Promise<TableDetailResponse> {
    return this.request(`/tables/${encodeURIComponent(id)}`, undefined, signal, (value) => this.tableContract(() => parseTableDetailResponse(value)))
  }
  async updateTable(id: string, input: UpdateTableInput, signal?: AbortSignal): Promise<{ table: TableSummary }> {
    return this.request(`/tables/${encodeURIComponent(id)}`, input, signal, (value) => this.tableContract(() => ({
      table: parseTableSummary(object(value, '更新表格结果').table),
    })))
  }
  async deleteTable(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/tables/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除表格结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async createTableColumn(tableId: string, input: TableColumnInput, signal?: AbortSignal): Promise<{ table: TableSummary; column?: TableColumn; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/columns`, input, signal, (value) => this.tableContract(() => {
      const data = object(value, '新建列结果')
      const table = parseTableSummary(data.table)
      return {
        table,
        ...(data.column === undefined ? {} : { column: parseTableColumn(data.column) }),
        revision: data.revision === undefined ? table.revision : number(data.revision, '修订号'),
      }
    }))
  }
  async updateTableColumn(tableId: string, colId: string, input: TableColumnInput, signal?: AbortSignal): Promise<{ table: TableSummary; column?: TableColumn; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/columns/${encodeURIComponent(colId)}`, input, signal, (value) => this.tableContract(() => {
      const data = object(value, '更新列结果')
      const table = parseTableSummary(data.table)
      return {
        table,
        ...(data.column === undefined ? {} : { column: parseTableColumn(data.column) }),
        revision: data.revision === undefined ? table.revision : number(data.revision, '修订号'),
      }
    }))
  }
  async deleteTableColumn(tableId: string, colId: string, signal?: AbortSignal): Promise<{ table: TableSummary; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/columns/${encodeURIComponent(colId)}/delete`, {}, signal, (value) => this.tableContract(() => {
      const data = object(value, '删除列结果')
      const table = parseTableSummary(data.table)
      return {
        table,
        revision: data.revision === undefined ? table.revision : number(data.revision, '修订号'),
      }
    }))
  }
  async queryTableRows(tableId: string, input: TableQueryInput = {}, signal?: AbortSignal): Promise<TableQueryResponse> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/query`, input, signal, (value) => this.tableContract(() => parseTableQueryResponse(value)))
  }
  async tableRow(
    tableId: string,
    rowId: string,
    signal?: AbortSignal,
    options?: { relLimit?: number; relOffset?: number },
  ): Promise<TableRowDetailResponse> {
    const query = new URLSearchParams()
    if (options?.relLimit !== undefined) query.set('relLimit', String(options.relLimit))
    if (options?.relOffset !== undefined) query.set('relOffset', String(options.relOffset))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(
      `/tables/${encodeURIComponent(tableId)}/rows/${encodeURIComponent(rowId)}${suffix}`,
      undefined,
      signal,
      (value) => this.tableContract(() => parseTableRowDetailResponse(value)),
    )
  }
  async appendTableRows(
    tableId: string,
    rows: Array<Record<string, unknown> | { cells: Record<string, unknown> }>,
    signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ inserted: number; rowIds: string[]; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/rows/append`, { rows }, signal, (value) => {
      const data = object(value, '新增行结果')
      return {
        inserted: number(data.inserted, '新增行数'),
        rowIds: data.rowIds === undefined || data.rowIds === null ? [] : array(data.rowIds, '新增行 ID').map((id) => identifier(id, '行 ID')),
        revision: number(data.revision, '修订号'),
      }
    }, { sensitive: true, timeoutMs: 120_000, compressBody: true, ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}) })
  }
  async upsertTableRows(
    tableId: string,
    input: { keyColumn?: string; rows: Array<Record<string, unknown> | { cells: Record<string, unknown> }> },
    signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ inserted: number; updated: number; rowIds: string[]; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/rows/upsert`, input, signal, (value) => {
      const data = object(value, '批量更新插入结果')
      return {
        inserted: number(data.inserted, '新增行数'),
        updated: number(data.updated, '更新行数'),
        rowIds: data.rowIds === undefined || data.rowIds === null ? [] : array(data.rowIds, '受影响行 ID').map((id) => identifier(id, '行 ID')),
        revision: number(data.revision, '修订号'),
      }
    }, { sensitive: true, timeoutMs: 120_000, compressBody: true, ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}) })
  }
  async patchTableRows(tableId: string, patches: TableRowPatchInput[], signal?: AbortSignal): Promise<{ updated: number; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/rows/patch`, { patches }, signal, (value) => {
      const data = object(value, '更新行结果')
      return {
        updated: number(data.updated, '更新行数'),
        revision: number(data.revision, '修订号'),
      }
    })
  }
  async deleteTableRows(tableId: string, rowIds: string[], signal?: AbortSignal): Promise<{ deleted: number; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/rows/delete`, { rowIds }, signal, (value) => {
      const data = object(value, '删除行结果')
      return {
        deleted: number(data.deleted, '删除行数'),
        revision: number(data.revision, '修订号'),
      }
    })
  }
  async listTableShares(tableId: string, signal?: AbortSignal): Promise<TableShare[]> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/shares`, undefined, signal, (value) => this.tableContract(() => {
      const data = object(value, '表格分享列表')
      return data.shares === undefined || data.shares === null ? [] : array(data.shares, '表格分享列表').map(parseTableShare)
    }))
  }
  async createTableShare(tableId: string, input: TableShareInput, signal?: AbortSignal): Promise<{ share: TableShare; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/shares`, input, signal, (value) => this.tableContract(() => {
      const data = object(value, '创建表格分享结果')
      return {
        share: parseTableShare(data.share),
        revision: data.revision === undefined ? 0 : number(data.revision, '修订号'),
      }
    }))
  }
  async revokeTableShare(tableId: string, shareId: string, signal?: AbortSignal): Promise<{ share: TableShare; revision: number }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/shares/${encodeURIComponent(shareId)}/revoke`, {}, signal, (value) => this.tableContract(() => {
      const data = object(value, '撤销表格分享结果')
      return {
        share: parseTableShare(data.share),
        revision: data.revision === undefined ? 0 : number(data.revision, '修订号'),
      }
    }))
  }
  async openSharedTable(tableId: string, shareId?: string, signal?: AbortSignal): Promise<{ share: TableShare; viewToken: string }> {
    const result = await this.request(
      `/tables/${encodeURIComponent(tableId)}/open-share`,
      shareId ? { shareId } : {},
      signal,
      (value) => this.tableContract(() => {
        const data = object(value, '打开共享表格结果')
        return {
          share: parseTableShare(data.share),
          viewToken: identifier(data.viewToken, '查看票据'),
        }
      }),
      { sensitive: true },
    )
    if (result.viewToken) this.tableShareViewTokens.set(tableId, result.viewToken)
    return result
  }
  async listTableSnapshots(tableId: string, signal?: AbortSignal): Promise<TableSnapshot[]> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/snapshots`, undefined, signal, (value) => this.tableContract(() => {
      const data = object(value, '表格快照列表')
      return data.snapshots === undefined || data.snapshots === null ? [] : array(data.snapshots, '表格快照列表').map(parseTableSnapshot)
    }))
  }
  async createTableSnapshot(tableId: string, name: string, signal?: AbortSignal): Promise<TableSnapshot> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/snapshots`, { name }, signal, (value) => this.tableContract(() => {
      const data = object(value, '创建表格快照结果')
      return parseTableSnapshot(data.snapshot ?? data)
    }))
  }
  async getTablePresence(tableId: string, signal?: AbortSignal): Promise<{ viewers: TablePresenceViewer[] }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/presence`, undefined, signal, (value) => this.tableContract(() => {
      const data = object(value, '表格在线状态')
      return { viewers: data.viewers === undefined || data.viewers === null ? [] : array(data.viewers, '在线查看者').map(parseTablePresenceViewer) }
    }), { sensitive: true })
  }
  async postTablePresence(tableId: string, input: TablePresenceInput, signal?: AbortSignal): Promise<{ viewers: TablePresenceViewer[] }> {
    return this.request(`/tables/${encodeURIComponent(tableId)}/presence`, input, signal, (value) => this.tableContract(() => {
      const data = object(value, '表格在线状态')
      return { viewers: data.viewers === undefined || data.viewers === null ? [] : array(data.viewers, '在线查看者').map(parseTablePresenceViewer) }
    }), { sensitive: true })
  }
  async openPublicTableShare(
    shareToken: string,
    input: { visitorId: string; visitorName?: string },
    signal?: AbortSignal,
  ): Promise<PublicTableShareOpenResult> {
    return this.request(
      `/public-table-shares/${encodeURIComponent(shareToken)}/open`,
      input,
      signal,
      (value) => this.tableContract(() => parsePublicTableShareOpenResult(value)),
      { public: true, sensitive: true, credentials: 'include', guardIdentity: false },
    )
  }
  async queryPublicTableShare(
    shareToken: string,
    input: { visitorId: string; visitorName?: string; viewToken: string } & TableQueryInput,
    signal?: AbortSignal,
  ): Promise<TableQueryResponse> {
    return this.request(
      `/public-table-shares/${encodeURIComponent(shareToken)}/query`,
      input,
      signal,
      (value) => this.tableContract(() => parseTableQueryResponse(value)),
      { public: true, sensitive: true, credentials: 'include', guardIdentity: false, headers: { 'X-Share-View-Token': input.viewToken } },
    )
  }
  async appendPublicTableShareRows(
    shareToken: string,
    input: { visitorId: string; visitorName?: string; viewToken: string; rows: Array<Record<string, unknown> | { cells: Record<string, unknown> }> },
    signal?: AbortSignal,
    options?: { idempotencyKey?: string },
  ): Promise<{ inserted: number; rowIds: string[]; revision: number }> {
    return this.request(
      `/public-table-shares/${encodeURIComponent(shareToken)}/rows/append`,
      input,
      signal,
      (value) => {
        const data = object(value, '新增行结果')
        return {
          inserted: number(data.inserted, '新增行数'),
          rowIds: data.rowIds === undefined || data.rowIds === null ? [] : array(data.rowIds, '新增行 ID').map((id) => identifier(id, '行 ID')),
          revision: number(data.revision, '修订号'),
        }
      },
      { public: true, sensitive: true, credentials: 'include', guardIdentity: false, timeoutMs: 120_000, compressBody: true, ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}), headers: { 'X-Share-View-Token': input.viewToken } },
    )
  }
  async patchPublicTableShareRows(
    shareToken: string,
    input: { visitorId: string; visitorName?: string; viewToken: string; patches: TableRowPatchInput[] },
    signal?: AbortSignal,
  ): Promise<{ updated: number; revision: number }> {
    return this.request(
      `/public-table-shares/${encodeURIComponent(shareToken)}/rows/patch`,
      input,
      signal,
      (value) => {
        const data = object(value, '更新行结果')
        return {
          updated: number(data.updated, '更新行数'),
          revision: number(data.revision, '修订号'),
        }
      },
      { public: true, sensitive: true, credentials: 'include', guardIdentity: false, timeoutMs: 120_000, headers: { 'X-Share-View-Token': input.viewToken } },
    )
  }
  async publicTableSharePresence(
    shareToken: string,
    input: { visitorId: string; visitorName?: string; viewToken: string } & TablePresenceInput,
    signal?: AbortSignal,
  ): Promise<{ viewers: TablePresenceViewer[] }> {
    return this.request(
      `/public-table-shares/${encodeURIComponent(shareToken)}/presence`,
      input,
      signal,
      (value) => this.tableContract(() => {
        const data = object(value, '公开表格在线状态')
        return { viewers: data.viewers === undefined || data.viewers === null ? [] : array(data.viewers, '在线查看者').map(parseTablePresenceViewer) }
      }),
      { public: true, sensitive: true, credentials: 'include', guardIdentity: false, headers: { 'X-Share-View-Token': input.viewToken } },
    )
  }
  private scriptContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof ScriptContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async scripts(params: { scope?: ScriptScope; projectId?: string } = {}, signal?: AbortSignal): Promise<{ scripts: ScriptSummary[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/scripts${suffix}`, undefined, signal, (value) => this.scriptContract(() => {
      const data = object(value, '脚本列表')
      const list = data.scripts === undefined || data.scripts === null ? [] : array(data.scripts, '脚本列表').map(parseScriptSummary)
      return { scripts: list }
    }))
  }
  async createScript(input: ScriptCreateInput, signal?: AbortSignal): Promise<{ script: ScriptDetail }> {
    return this.request('/scripts', input, signal, (value) => this.scriptContract(() => ({
      script: parseScriptDetail(object(value, '新建脚本结果').script),
    })))
  }
  async script(id: string, signal?: AbortSignal): Promise<ScriptDetailResponse> {
    return this.request(`/scripts/${encodeURIComponent(id)}`, undefined, signal, (value) => this.scriptContract(() => parseScriptDetailResponse(value)))
  }
  async updateScript(id: string, input: ScriptUpdateInput, signal?: AbortSignal): Promise<{ script: ScriptDetail }> {
    return this.request(`/scripts/${encodeURIComponent(id)}`, input, signal, (value) => this.scriptContract(() => ({
      script: parseScriptDetail(object(value, '更新脚本结果').script),
    })))
  }
  async deleteScript(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/scripts/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除脚本结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async runScript(id: string, input: ScriptRunInput = {}, signal?: AbortSignal): Promise<{ run: ScriptRun }> {
    return this.request(`/scripts/${encodeURIComponent(id)}/run`, input, signal, (value) => this.scriptContract(() => ({
      run: parseScriptRun(object(value, '执行脚本结果').run),
    })))
  }
  async scriptRuns(scriptId: string, params: { limit?: number } = {}, signal?: AbortSignal): Promise<{ runs: ScriptRun[] }> {
    const query = new URLSearchParams()
    query.set('limit', String(params.limit ?? 50))
    return this.request(`/scripts/${encodeURIComponent(scriptId)}/runs?${query.toString()}`, undefined, signal, (value) => this.scriptContract(() => {
      const data = object(value, '脚本运行记录')
      const runs = data.runs === undefined || data.runs === null ? [] : array(data.runs, '运行记录').map(parseScriptRun)
      return { runs }
    }))
  }
  async listScriptRuns(params: { projectId?: string; limit?: number } = {}, signal?: AbortSignal): Promise<{ runs: ScriptRun[] }> {
    const query = new URLSearchParams()
    if (params.projectId) query.set('projectId', params.projectId)
    query.set('limit', String(params.limit ?? 50))
    return this.request(`/script-runs?${query.toString()}`, undefined, signal, (value) => this.scriptContract(() => {
      const data = object(value, '项目运行记录')
      const runs = data.runs === undefined || data.runs === null ? [] : array(data.runs, '运行记录').map(parseScriptRun)
      return { runs }
    }))
  }
  async scriptRun(runId: string, signal?: AbortSignal): Promise<{ run: ScriptRun }> {
    return this.request(`/script-runs/${encodeURIComponent(runId)}`, undefined, signal, (value) => this.scriptContract(() => {
      const data = object(value, '脚本运行详情')
      return { run: parseScriptRun(data.run ?? data) }
    }))
  }
  async scriptRunLogs(runId: string, afterSeq = 0, signal?: AbortSignal): Promise<ScriptRunLogsResponse> {
    const query = new URLSearchParams()
    query.set('afterSeq', String(Math.max(0, afterSeq)))
    return this.request(`/script-runs/${encodeURIComponent(runId)}/logs?${query.toString()}`, undefined, signal, (value) => this.scriptContract(() => parseScriptRunLogsResponse(value)))
  }
  async cancelScriptRun(runId: string, signal?: AbortSignal): Promise<{ run: ScriptRun }> {
    return this.request(`/script-runs/${encodeURIComponent(runId)}/cancel`, {}, signal, (value) => this.scriptContract(() => {
      const data = object(value, '取消运行结果')
      return { run: parseScriptRun(data.run ?? data) }
    }))
  }
  private messageContract<T>(parse: () => T): T {
    try { return parse() } catch (caught) { if (caught instanceof MessageContractError) throw new ApiError(caught.message, 0, 'INVALID_RESPONSE'); throw caught }
  }
  async eventSources(params: { scope?: MessageScope; projectId?: string } = {}, signal?: AbortSignal): Promise<{ sources: EventSource[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/event-sources${suffix}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '事件源列表')
      const raw = data.sources ?? data.eventSources ?? []
      return { sources: raw === null ? [] : array(raw, '事件源列表').map(parseEventSource) }
    }))
  }
  async createEventSource(input: CreateEventSourceInput, signal?: AbortSignal): Promise<{ source: EventSource }> {
    return this.request('/event-sources', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建事件源结果')
      return { source: parseEventSource(data.source ?? data.eventSource ?? data) }
    }))
  }
  async eventSource(id: string, signal?: AbortSignal): Promise<{ source: EventSource; permissions: EventSourcePermissions; subscriptions?: EventSubscription[] }> {
    return this.request(`/event-sources/${encodeURIComponent(id)}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '事件源详情')
      const permsObj = data.permissions && typeof data.permissions === 'object' && !Array.isArray(data.permissions)
        ? (data.permissions as Record<string, unknown>)
        : undefined
      const permissions: EventSourcePermissions = permsObj
        ? { canEdit: Boolean(permsObj.canEdit), canEmit: Boolean(permsObj.canEmit) }
        : { canEdit: true, canEmit: true }
      const rawSubs = data.subscriptions === undefined || data.subscriptions === null
        ? undefined
        : array(data.subscriptions, '订阅列表').map(parseEventSubscription)
      return {
        source: parseEventSource(data.source ?? data.eventSource ?? data),
        permissions,
        ...(rawSubs ? { subscriptions: rawSubs } : {}),
      }
    }))
  }
  async updateEventSource(id: string, input: UpdateEventSourceInput, signal?: AbortSignal): Promise<{ source: EventSource }> {
    return this.request(`/event-sources/${encodeURIComponent(id)}`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '更新事件源结果')
      return { source: parseEventSource(data.source ?? data.eventSource ?? data) }
    }))
  }
  async deleteEventSource(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/event-sources/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除事件源结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async emitEvent(sourceId: string, input: EmitEventInput, signal?: AbortSignal): Promise<{ event: PlatformEvent }> {
    return this.request(`/event-sources/${encodeURIComponent(sourceId)}/emit`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '发送事件结果')
      return { event: parsePlatformEvent(data.event ?? data) }
    }))
  }
  async createStandardMessageTable(sourceId: string, signal?: AbortSignal): Promise<{ table: TableSummary; subscription: EventSubscription }> {
    return this.request(`/event-sources/${encodeURIComponent(sourceId)}/create-standard-table`, {}, signal, (value) => this.messageContract(() => parseStandardTableResult(value)))
  }
  async eventSubscriptions(sourceId: string, signal?: AbortSignal): Promise<{ subscriptions: EventSubscription[] }> {
    return this.request(`/event-sources/${encodeURIComponent(sourceId)}/subscriptions`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '订阅列表')
      const raw = data.subscriptions ?? []
      return { subscriptions: raw === null ? [] : array(raw, '订阅列表').map(parseEventSubscription) }
    }))
  }
  async createEventSubscription(sourceId: string, input: CreateEventSubscriptionInput, signal?: AbortSignal): Promise<{ subscription: EventSubscription }> {
    return this.request(`/event-sources/${encodeURIComponent(sourceId)}/subscriptions`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建订阅结果')
      return { subscription: parseEventSubscription(data.subscription ?? data) }
    }))
  }
  async updateEventSubscription(subId: string, input: UpdateEventSubscriptionInput, signal?: AbortSignal): Promise<{ subscription: EventSubscription }> {
    return this.request(`/event-subscriptions/${encodeURIComponent(subId)}`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '更新订阅结果')
      return { subscription: parseEventSubscription(data.subscription ?? data) }
    }))
  }
  async deleteEventSubscription(subId: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/event-subscriptions/${encodeURIComponent(subId)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除订阅结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async sourceEvents(sourceId: string, params: { limit?: number } = {}, signal?: AbortSignal): Promise<{ events: PlatformEvent[] }> {
    const query = new URLSearchParams()
    query.set('limit', String(params.limit ?? 50))
    return this.request(`/event-sources/${encodeURIComponent(sourceId)}/events?${query.toString()}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '事件流')
      const raw = data.events ?? []
      return { events: raw === null ? [] : array(raw, '事件流').map(parsePlatformEvent) }
    }))
  }
  async eventDetail(eventId: string, signal?: AbortSignal): Promise<{ event: PlatformEvent; deliveries: EventDelivery[] }> {
    return this.request(`/events/${encodeURIComponent(eventId)}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '事件详情')
      const deliveries = data.deliveries === undefined || data.deliveries === null ? [] : array(data.deliveries, '投递记录').map(parseEventDelivery)
      return { event: parsePlatformEvent(data.event ?? data), deliveries }
    }))
  }
  async eventDeliveries(params: { eventId?: string; subscriptionId?: string; limit?: number } = {}, signal?: AbortSignal): Promise<{ deliveries: EventDelivery[] }> {
    const query = new URLSearchParams()
    if (params.eventId) query.set('eventId', params.eventId)
    if (params.subscriptionId) query.set('subscriptionId', params.subscriptionId)
    query.set('limit', String(params.limit ?? 50))
    return this.request(`/event-deliveries?${query.toString()}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '投递列表')
      const raw = data.deliveries ?? []
      return { deliveries: raw === null ? [] : array(raw, '投递列表').map(parseEventDelivery) }
    }))
  }
  async replayEventDelivery(deliveryId: string, signal?: AbortSignal): Promise<{ delivery: EventDelivery }> {
    return this.request(`/event-deliveries/${encodeURIComponent(deliveryId)}/replay`, {}, signal, (value) => this.messageContract(() => {
      const data = object(value, '重试投递结果')
      return { delivery: parseEventDelivery(data.delivery ?? data) }
    }))
  }
  async channels(params: { scope?: MessageScope; projectId?: string } = {}, signal?: AbortSignal): Promise<{ channels: MessageChannel[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/channels${suffix}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '收发渠道列表')
      const raw = data.channels ?? []
      return { channels: raw === null ? [] : array(raw, '收发渠道列表').map(parseMessageChannel) }
    }))
  }
  async createChannel(input: ChannelCreateInput, signal?: AbortSignal): Promise<{ channel: MessageChannel }> {
    return this.request('/channels', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建渠道结果')
      return { channel: parseMessageChannel(data.channel ?? data) }
    }))
  }
  async channel(id: string, signal?: AbortSignal): Promise<{ channel: MessageChannel; permissions: { canEdit: boolean; canSend: boolean } }> {
    return this.request(`/channels/${encodeURIComponent(id)}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '渠道详情')
      const permsObj = data.permissions && typeof data.permissions === 'object' && !Array.isArray(data.permissions)
        ? (data.permissions as Record<string, unknown>)
        : undefined
      return {
        channel: parseMessageChannel(data.channel ?? data),
        permissions: permsObj ? { canEdit: Boolean(permsObj.canEdit), canSend: Boolean(permsObj.canSend) } : { canEdit: true, canSend: true },
      }
    }))
  }
  async updateChannel(id: string, input: ChannelUpdateInput, signal?: AbortSignal): Promise<{ channel: MessageChannel }> {
    return this.request(`/channels/${encodeURIComponent(id)}`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '更新渠道结果')
      return { channel: parseMessageChannel(data.channel ?? data) }
    }))
  }
  async deleteChannel(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/channels/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除渠道结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async testChannel(id: string, input: ChannelTestInput = {}, signal?: AbortSignal): Promise<{ ok: boolean; message?: string }> {
    return this.request(`/channels/${encodeURIComponent(id)}/test`, input, signal, (value) => {
      const data = object(value, '测试渠道结果')
      return {
        ok: data.ok === undefined ? true : boolean(data.ok, '测试状态'),
        message: optionalString(data.message, '结果说明'),
      }
    })
  }
  async sendChannelMessage(id: string, input: { text: string; to?: string; subject?: string }, signal?: AbortSignal): Promise<{ ok: boolean; messageId?: string }> {
    return this.request(`/channels/${encodeURIComponent(id)}/send`, input, signal, (value) => {
      const data = object(value, '发送消息结果')
      return {
        ok: data.ok === undefined ? true : boolean(data.ok, '发送状态'),
        messageId: optionalString(data.messageId, '消息 ID'),
      }
    })
  }
  async listChannelSends(id: string, params: { limit?: number } = {}, signal?: AbortSignal): Promise<{ sends: ChannelSendRecord[] }> {
    const query = new URLSearchParams()
    query.set('limit', String(params.limit ?? 50))
    return this.request(`/channels/${encodeURIComponent(id)}/sends?${query.toString()}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '渠道发送历史')
      const raw = data.sends ?? []
      return { sends: raw === null ? [] : array(raw, '渠道发送历史').map(parseChannelSendRecord) }
    }))
  }
  async listMessageRoutes(params: { scope?: MessageScope; projectId?: string } = {}, signal?: AbortSignal): Promise<{ routes: MessageRoute[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/messages/routes${suffix}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '消息路由列表')
      const raw = data.routes ?? []
      return { routes: raw === null ? [] : array(raw, '消息路由列表').map(parseMessageRoute) }
    }))
  }
  async createMessageRoute(input: MessageRouteInput, signal?: AbortSignal): Promise<{ route: MessageRoute }> {
    return this.request('/messages/routes', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建消息路由结果')
      return { route: parseMessageRoute(data.route ?? data) }
    }))
  }
  async getMessageRoute(id: string, signal?: AbortSignal): Promise<{ route: MessageRoute; permissions: { canEdit: boolean } }> {
    return this.request(`/messages/routes/${encodeURIComponent(id)}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '消息路由详情')
      const permsObj = data.permissions && typeof data.permissions === 'object' && !Array.isArray(data.permissions)
        ? (data.permissions as Record<string, unknown>)
        : undefined
      return {
        route: parseMessageRoute(data.route ?? data),
        permissions: permsObj ? { canEdit: Boolean(permsObj.canEdit) } : { canEdit: true },
      }
    }))
  }
  async updateMessageRoute(id: string, input: MessageRouteInput, signal?: AbortSignal): Promise<{ route: MessageRoute }> {
    return this.request(`/messages/routes/${encodeURIComponent(id)}`, input, signal, (value) => this.messageContract(() => {
      const data = object(value, '更新消息路由结果')
      return { route: parseMessageRoute(data.route ?? data) }
    }))
  }
  async deleteMessageRoute(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/messages/routes/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除消息路由结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async getMessageTopology(params: { scope?: MessageScope; projectId?: string } = {}, signal?: AbortSignal): Promise<MessageTopologyResponse> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/messages/topology${suffix}`, undefined, signal, (value) => this.messageContract(() => parseMessageTopology(value)))
  }
  async getMessageEventTrace(eventId: string, signal?: AbortSignal): Promise<EventTraceResponse> {
    return this.request(`/messages/events/${encodeURIComponent(eventId)}/trace`, undefined, signal, (value) => this.messageContract(() => parseEventTrace(value)))
  }
  async questionSessions(signal?: AbortSignal): Promise<string[]> {
    return this.request('/messages/interactions?questionsOnly=1&sessionIndex=1', undefined, signal, (value) => {
      const data = object(value, '待决策会话')
      return array(data.sessionIds ?? [], '会话列表').map(id => string(id, '会话 ID'))
    })
  }
  async listMessageInteractions(
    params: { status?: 'open' | 'resolved' | 'all'; scope?: MessageScope; projectId?: string; limit?: number;
      sessionId?: string; questionsOnly?: boolean; humanOnly?: boolean; before?: string } = {},
    signal?: AbortSignal,
  ): Promise<InteractionListResponse> {
    const query = new URLSearchParams()
    if (params.status) query.set('status', params.status)
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    if (params.sessionId) query.set('sessionId', params.sessionId)
    if (params.questionsOnly) query.set('questionsOnly', '1')
    if (params.humanOnly) query.set('humanOnly', '1')
    if (params.before) query.set('before', params.before)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/messages/interactions${suffix}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '待处理交互列表')
      const raw = data.interactions ?? []
      const interactions = raw === null ? [] : array(raw, '待处理交互列表').map(parseMessageInteraction)
      const openCount = typeof data.openCount === 'number' && Number.isFinite(data.openCount)
        ? data.openCount
        : interactions.filter((item) => item.status === 'open').length
      return { openCount, interactions, ...(typeof data.humanCount === 'number' ? { humanCount: data.humanCount } : {}) }
    }))
  }
  async respondMessageInteraction(
    id: string,
    input: RespondInteractionInput,
    signal?: AbortSignal,
  ): Promise<RespondInteractionResult> {
    return this.request(
      `/messages/interactions/${encodeURIComponent(id)}/respond`,
      {
        ...('optionId' in input ? { optionId: input.optionId }
          : 'questionAnswers' in input ? { questionAnswers: input.questionAnswers }
            : { answerText: input.answerText }),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        via: input.via ?? 'web',
      },
      signal,
      (value) => this.messageContract(() => parseRespondInteractionResult(value)),
      {
        allowStatuses: [409],
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      },
    )
  }
  async createIdentityBindingChallenge(
    input: CreateIdentityBindingChallengeInput,
    signal?: AbortSignal,
  ): Promise<{ challenge: IdentityBindingChallenge }> {
    return this.request('/messages/identity-bindings/challenge', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '身份绑定验证码挑战')
      return { challenge: parseIdentityBindingChallenge(data.challenge ?? data) }
    }))
  }
  async listIdentityBindings(signal?: AbortSignal): Promise<{ bindings: IdentityBinding[] }> {
    return this.request('/messages/identity-bindings', undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '外部身份绑定列表')
      const raw = data.bindings ?? []
      return { bindings: raw === null ? [] : array(raw, '外部身份绑定列表').map(parseIdentityBinding) }
    }))
  }
  async createIdentityBinding(input: CreateIdentityBindingInput, signal?: AbortSignal): Promise<{ binding: IdentityBinding }> {
    return this.request('/messages/identity-bindings', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建外部身份绑定结果')
      return { binding: parseIdentityBinding(data.binding ?? data) }
    }))
  }
  async deleteIdentityBinding(id: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/messages/identity-bindings/${encodeURIComponent(id)}/delete`, {}, signal, (value) => {
      const data = object(value, '删除外部身份绑定结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '删除状态') }
    })
  }
  async listMessageRuns(
    params: { scope?: MessageScope; projectId?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<{ runs: MessageBatchRun[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/messages/runs${suffix}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '批量运行列表')
      const raw = data.runs ?? []
      return { runs: raw === null ? [] : array(raw, '批量运行列表').map(parseMessageBatchRun) }
    }))
  }
  async createMessageRun(input: CreateMessageRunInput, signal?: AbortSignal): Promise<{ run: MessageBatchRun }> {
    return this.request('/messages/runs', input, signal, (value) => this.messageContract(() => {
      const data = object(value, '新建批量运行结果')
      return { run: parseMessageBatchRun(data.run ?? data) }
    }))
  }
  async getMessageRun(id: string, signal?: AbortSignal): Promise<{ run: MessageBatchRun; items: MessageWorkItem[] }> {
    return this.request(`/messages/runs/${encodeURIComponent(id)}`, undefined, signal, (value) => this.messageContract(() => {
      const data = object(value, '批量运行详情')
      const rawItems = data.items ?? []
      return {
        run: parseMessageBatchRun(data.run ?? data),
        items: rawItems === null ? [] : array(rawItems, '批量执行项').map(parseMessageWorkItem),
      }
    }))
  }
  async pauseMessageRun(id: string, signal?: AbortSignal): Promise<{ run: MessageBatchRun }> {
    return this.request(`/messages/runs/${encodeURIComponent(id)}/pause`, {}, signal, (value) => this.messageContract(() => {
      const data = object(value, '暂停批量运行结果')
      return { run: parseMessageBatchRun(data.run ?? data) }
    }))
  }
  async resumeMessageRun(id: string, signal?: AbortSignal): Promise<{ run: MessageBatchRun }> {
    return this.request(`/messages/runs/${encodeURIComponent(id)}/resume`, {}, signal, (value) => this.messageContract(() => {
      const data = object(value, '恢复批量运行结果')
      return { run: parseMessageBatchRun(data.run ?? data) }
    }))
  }
  async cancelMessageRun(id: string, signal?: AbortSignal): Promise<{ run: MessageBatchRun }> {
    return this.request(`/messages/runs/${encodeURIComponent(id)}/cancel`, {}, signal, (value) => this.messageContract(() => {
      const data = object(value, '取消批量运行结果')
      return { run: parseMessageBatchRun(data.run ?? data) }
    }))
  }
  async retryFailedMessageRun(id: string, signal?: AbortSignal): Promise<{ run: MessageBatchRun; retried: number }> {
    return this.request(`/messages/runs/${encodeURIComponent(id)}/retry-failed`, {}, signal, (value) => this.messageContract(() => {
      const data = object(value, '重试失败项结果')
      return {
        run: parseMessageBatchRun(data.run ?? data),
        retried: typeof data.retried === 'number' && Number.isFinite(data.retried) ? data.retried : 0,
      }
    }))
  }
  async previewEmailAction(token: string, signal?: AbortSignal): Promise<EmailActionPreview> {
    return this.request(
      `/messages/email-actions/${encodeURIComponent(token)}`,
      undefined,
      signal,
      (value) => this.messageContract(() => parseEmailActionPreview(value)),
      { public: true, credentials: 'include', guardIdentity: false },
    )
  }
  async confirmEmailAction(token: string, signal?: AbortSignal): Promise<EmailActionConfirmResult> {
    return this.request(
      `/messages/email-actions/${encodeURIComponent(token)}`,
      {},
      signal,
      (value) => this.messageContract(() => parseEmailActionConfirmResult(value)),
      { public: true, credentials: 'include', guardIdentity: false, allowStatuses: [409] },
    )
  }
  async listResidentAgents(
    params: { scope?: ResidentAgentScope; projectId?: string } = {},
    signal?: AbortSignal,
  ): Promise<{ agents: ResidentAgent[] }> {
    const query = new URLSearchParams()
    if (params.scope) query.set('scope', params.scope)
    if (params.projectId) query.set('projectId', params.projectId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/resident-agents${suffix}`, undefined, signal, (value) => {
      const data = object(value, '分身列表')
      const raw = data.agents ?? []
      return { agents: raw === null ? [] : array(raw, '分身列表').map(parseResidentAgent) }
    })
  }
  async setResidentManagement(sessionId: string, enabled: boolean, signal?: AbortSignal): Promise<Session> {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/resident-management`, { enabled }, signal, (value) => {
      const session = parseSession(object(value, '分身管理权限').session)
      if (session.id !== sessionId || Boolean(session.residentManagement) !== enabled) {
        throw new ApiError('Controller 返回的会话或分身管理权限与请求不一致。', 0, 'INVALID_RESPONSE')
      }
      return session
    })
  }
  async createResidentAgent(
    input: CreateResidentAgentInput,
    signal?: AbortSignal,
  ): Promise<{ agent: ResidentAgent; session?: Session }> {
    return this.request('/resident-agents', input, signal, (value) => {
      const data = object(value, '创建分身结果')
      return {
        agent: parseResidentAgent(data.agent ?? data),
        ...(data.session === undefined || data.session === null ? {} : { session: parseSession(data.session) }),
      }
    })
  }
  async updateResidentAgent(
    id: string,
    input: UpdateResidentAgentInput,
    signal?: AbortSignal,
  ): Promise<{ agent: ResidentAgent }> {
    return this.request(`/resident-agents/${encodeURIComponent(id)}`, input, signal, (value) => {
      const data = object(value, '更新分身结果')
      return { agent: parseResidentAgent(data.agent ?? data) }
    }, { method: 'PATCH' })
  }
  async ensureResidentAgentSession(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ agent: ResidentAgent; session: Session }> {
    return this.request(`/resident-agents/${encodeURIComponent(id)}/ensure-session`, {}, signal, (value) => {
      const data = object(value, '打开分身会话结果')
      return {
        agent: parseResidentAgent(data.agent),
        session: parseSession(data.session),
      }
    })
  }
  async rolloverResidentAgent(
    id: string,
    note?: string,
    expectedEpoch?: number,
    signal?: AbortSignal,
  ): Promise<{ agent: ResidentAgent; session: Session; previousSessionId?: string }> {
    const body: Record<string, unknown> = {}
    if (note?.trim()) body.note = note.trim()
    if (expectedEpoch !== undefined) body.expectedEpoch = expectedEpoch
    return this.request(
      `/resident-agents/${encodeURIComponent(id)}/rollover`,
      body,
      signal,
      (value) => {
        const data = object(value, '分身交接结果')
        const previousSessionId = nonEmptyOptionalString(data.previousSessionId, '上次对话 ID')
        return {
          agent: parseResidentAgent(data.agent),
          session: parseSession(data.session),
          ...(previousSessionId ? { previousSessionId } : {}),
        }
      },
    )
  }
  async deleteResidentAgent(id: string, archiveSession = true, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request(`/resident-agents/${encodeURIComponent(id)}/delete`, { archiveSession }, signal, (value) => {
      const data = object(value, '移除分身结果')
      return { ok: data.ok === undefined ? true : boolean(data.ok, '移除状态') }
    })
  }
  getWorkspaceLayout(base?: LayoutSnapshot, signal?: AbortSignal): Promise<LayoutSnapshot> {
    const query = base ? '?since=' + base.revision + '&sidebar=1' : '?sidebar=1'
    return this.request('/workspace-layout' + query, undefined, signal,
      raw => base ? applyLayoutDelta(base, raw) : parseLayoutSnapshot(raw))
  }
  saveWorkspaceLayout(patch: LayoutPatch, signal?: AbortSignal): Promise<number> {
    return this.request('/workspace-layout', patch, signal, raw => {
      const revision = number(object(raw, '工作区布局').revision, '布局版本')
      if (!Number.isSafeInteger(revision) || revision !== patch.revision + 1) {
        throw new ApiError('工作区布局版本无效。', 0, 'INVALID_RESPONSE')
      }
      return revision
    }, { sensitive: true, keepalive: true })
  }
  getWorkOverview(since: Date, signal?: AbortSignal) {
    return this.request(`/work-overview?since=${encodeURIComponent(since.toISOString())}`, undefined, signal, parseWorkOverview)
  }
  getWorkUsage(query: UsageQuery, signal?: AbortSignal) {
    const { projectId, view, since, until, limit, offset, caseId } = query
    const params = new URLSearchParams({ projectId, view, since, until, limit: String(limit), offset: String(offset) })
    if (caseId) params.set('caseId', caseId)
    // Token order is the default. The HTTP credential guard rejects "token" in a URL query.
    if (query.sort === 'duration') params.set('sort', query.sort)
    return this.request(`/usage?${params}`, undefined, signal, value => parseWorkUsage(value, query))
  }
  getCaseBoard(projectId: string, signal?: AbortSignal, options?: { includeRecent: boolean }) {
    const query = options?.includeRecent ? '?include=recent' : ''
    return this.request(`/projects/${encodeURIComponent(projectId)}/case-board${query}`, undefined, signal, value => parseCaseBoard(value, projectId))
  }
  setSessionBudget(projectId: string, input: BudgetInput, signal?: AbortSignal) {
    return this.request(`/projects/${encodeURIComponent(projectId)}/session-budget`, input, signal, parseBudget)
  }
  createWorkCase(input: NewWorkCase, signal?: AbortSignal) {
    return this.request('/work-cases', input, signal, parseBoardDetail)
  }
  getWorkCase(id: string, signal?: AbortSignal) {
    return this.request(`/work-cases/${encodeURIComponent(id)}`, undefined, signal, parseBoardDetail)
  }
  manageWorkCase(id: string, input: CaseCommand, signal?: AbortSignal) {
    return this.request(`/work-cases/${encodeURIComponent(id)}/manage`, input, signal, parseBoardDetail)
  }
  createWorkTask(id: string, input: NewTask, signal?: AbortSignal) {
    return this.request(`/work-cases/${encodeURIComponent(id)}/tasks`, input, signal, parseBoardDetail)
  }
  manageWorkTask(id: string, taskId: string, input: TaskCommand, signal?: AbortSignal) {
    return this.request(`/work-cases/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/manage`, input, signal, parseBoardDetail)
  }
  reassignWorkReview(id: string, reviewId: string, input: ReassignReview, signal?: AbortSignal) {
    return this.request(`/work-cases/${encodeURIComponent(id)}/reviews/${encodeURIComponent(reviewId)}/reassign`, input, signal, parseBoardDetail)
  }
  async listCases(params: ListCasesParams, signal?: AbortSignal): Promise<CaseListResponse> {
    const query = new URLSearchParams()
    query.set('scope', params.scope)
    if (params.scopeId) query.set('scopeId', params.scopeId)
    if (params.status) query.set('status', params.status)
    if (params.allLevels) query.set('allLevels', 'true')
    if (params.parentCaseId) query.set('parentCaseId', params.parentCaseId)
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.request(`/cases?${query.toString()}`, undefined, signal, parseCaseListResponse)
  }
  async getCase(id: string, signal?: AbortSignal): Promise<CaseDetailResponse> {
    return this.request(`/cases/${encodeURIComponent(id)}`, undefined, signal, parseCaseDetailResponse)
  }
  async listCaseEvents(
    id: string,
    params: { afterSeq?: number; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<CaseEventsResponse> {
    const query = new URLSearchParams()
    if (params.afterSeq !== undefined) query.set('afterSeq', String(params.afterSeq))
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/cases/${encodeURIComponent(id)}/events${suffix}`, undefined, signal, parseCaseEventsResponse)
  }
  async createCase(input: CreateCaseInput, signal?: AbortSignal): Promise<Case> {
    return this.request('/cases', input, signal, parseCaseCard)
  }
  async handoffCase(input: HandoffCaseInput, signal?: AbortSignal): Promise<Case> {
    return this.request('/cases/handoff', input, signal, parseCaseCard)
  }
  async dismissCaseProposal(sessionId: string, proposalId: string, signal?: AbortSignal) {
    return this.request(`/sessions/${encodeURIComponent(sessionId)}/case-proposals/${encodeURIComponent(proposalId)}/dismiss`, {}, signal, (value) => {
      const result = object(value, '取消事项提案')
      if (result.ok !== true || result.status !== 'dismissed' || result.proposalId !== proposalId) {
        throw new Error('取消事项提案的响应与请求不匹配')
      }
      return { ok: true, proposalId, status: 'dismissed' } as const
    })
  }
  async createChildCase(parentCaseId: string, input: CreateChildCaseInput, signal?: AbortSignal): Promise<Case> {
    return this.request(`/cases/${encodeURIComponent(parentCaseId)}/children`, input, signal, parseCaseCard)
  }
  async decideCase(id: string, input: DecideCaseInput, signal?: AbortSignal): Promise<CaseActionResult> {
    return this.request(`/cases/${encodeURIComponent(id)}/decide`, input, signal, parseCaseActionResult)
  }
  async retryCase(id: string, reason: string, signal?: AbortSignal): Promise<CaseActionResult> {
    return this.request(`/cases/${encodeURIComponent(id)}/retry`, { reason }, signal, parseCaseActionResult)
  }
  async cancelCase(id: string, reason: string, signal?: AbortSignal): Promise<CaseActionResult> {
    return this.request(`/cases/${encodeURIComponent(id)}/cancel`, { reason }, signal, parseCaseActionResult)
  }
  async takeoverCase(id: string, signal?: AbortSignal): Promise<CaseTakeoverResult> {
    return this.request(`/cases/${encodeURIComponent(id)}/takeover`, {}, signal, parseCaseTakeoverResult)
  }
  async mergeBackCase(caseId: string, strategy?: 'ff' | 'merge', signal?: AbortSignal): Promise<CaseMergeBackResult> {
    return this.request(
      `/cases/${encodeURIComponent(caseId)}/merge-back`,
      strategy ? { strategy } : {},
      signal,
      parseCaseMergeBackResult,
    )
  }
  async discoverAutomation(
    params: { scope: KernelScope; scopeId?: string; kind: AutomationDiscoverKind; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<AutomationInventory> {
    const query = new URLSearchParams()
    query.set('scope', params.scope)
    if (params.scopeId) query.set('scopeId', params.scopeId)
    query.set('kind', params.kind)
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.request(`/automation/discover?${query.toString()}`, undefined, signal, parseAutomationInventory)
  }
  async validateAutomation(input: AutomationDraftInput, signal?: AbortSignal): Promise<AutomationValidation> {
    return this.request('/automation/validate', input, signal, parseAutomationValidation)
  }
  async dryRunAutomation(input: AutomationDryRunInput, signal?: AbortSignal): Promise<AutomationSimulation> {
    return this.request('/automation/dry-run', input, signal, parseAutomationSimulation)
  }
  async applyAutomation(input: AutomationDraftInput, signal?: AbortSignal): Promise<AutomationDraft> {
    return this.request('/automation/apply', input, signal, parseAutomationDraft)
  }
  async listAutomationDrafts(
    params: { scope: KernelScope; scopeId?: string; status?: AutomationDraftStatus | ''; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<AutomationDraftListResponse> {
    const query = new URLSearchParams()
    query.set('scope', params.scope)
    if (params.scopeId) query.set('scopeId', params.scopeId)
    if (params.status) query.set('status', params.status)
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.request(`/automation/drafts?${query.toString()}`, undefined, signal, parseAutomationDraftListResponse)
  }
  async getAutomationDraft(id: string, signal?: AbortSignal): Promise<AutomationDraftDetail> {
    return this.request(`/automation/drafts/${encodeURIComponent(id)}`, undefined, signal, parseAutomationDraftDetail)
  }
  async decideAutomationDraft(
    id: string,
    input: AutomationDraftDecisionInput,
    signal?: AbortSignal,
  ): Promise<AutomationReleaseResult> {
    return this.request(`/automation/drafts/${encodeURIComponent(id)}/decision`, input, signal, parseAutomationReleaseResult)
  }
  async listAutomationReleases(
    params: { scope: KernelScope; scopeId?: string; cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<AutomationReleaseListResponse> {
    const query = new URLSearchParams()
    query.set('scope', params.scope)
    if (params.scopeId) query.set('scopeId', params.scopeId)
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    return this.request(`/automation/releases?${query.toString()}`, undefined, signal, parseAutomationReleaseListResponse)
  }
  async rollbackAutomation(input: AutomationRollbackInput, signal?: AbortSignal): Promise<AutomationReleaseResult> {
    return this.request('/automation/rollback', input, signal, parseAutomationReleaseResult)
  }
  async listMyProjects(query = '', signal?: AbortSignal): Promise<{ items: VisibleProject[] }> {
    const search = query.trim() ? `?query=${encodeURIComponent(query.trim())}` : ''
    return this.request(`/my/projects${search}`, undefined, signal, parseVisibleProjectsResponse)
  }
  async delegateCase(input: CaseDelegationInput, signal?: AbortSignal): Promise<CaseDelegationResult> {
    return this.request('/my/case-delegations', input, signal, parseCaseDelegationResult)
  }
  async listMyCaseInbox(
    params: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<CaseInboxListResponse> {
    const query = new URLSearchParams()
    if (params.cursor) query.set('cursor', params.cursor)
    if (params.limit !== undefined) query.set('limit', String(params.limit))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return this.request(`/my/case-inbox${suffix}`, undefined, signal, parseCaseInboxListResponse)
  }
  async markCaseInboxRead(caseId: string, seq: number, signal?: AbortSignal): Promise<{ caseId: string }> {
    return this.request(`/my/case-inbox/${encodeURIComponent(caseId)}/read`, { seq }, signal, (value) => {
      const data = object(value, '已读标记结果')
      return { caseId: identifier(data.caseId, '事项标识') }
    })
  }
  async updateMachineCaseLabels(
    machineId: string,
    input: UpdateMachineCaseLabelsInput,
    signal?: AbortSignal,
  ): Promise<Machine> {
    return this.request(
      `/machines/${encodeURIComponent(machineId)}/case-labels`,
      input,
      signal,
      (value) => parseMachine(object(value, '机器调度标签结果').machine),
      { method: 'PATCH' },
    )
  }
  private async ok(path: string): Promise<void> { return this.request(path, {}, undefined, (value) => { if (object(value, '操作结果').ok !== true) throw new ApiError('服务未确认操作。', 0, 'INVALID_RESPONSE') }) }
  async previewInvitation(inviteToken: string, signal?: AbortSignal): Promise<InvitationPreview> {
    return this.request('/invitations/preview', { inviteToken }, signal, (value) => {
      const data = object(value, '邀请预览'), project = object(data.project, '受邀项目')
      return {
        project: { id: identifier(project.id, '项目 ID'), name: string(project.name, '项目名称') },
        role: oneOf(data.role, ['admin', 'editor', 'viewer'] as const, '邀请角色'),
        email: optionalString(data.email, '邀请邮箱'),
        ...(data.expiresAt === undefined || data.expiresAt === null ? {} : { expiresAt: string(data.expiresAt, '邀请有效期') }),
        ...(data.permanent === undefined ? {} : { permanent: boolean(data.permanent, '永久有效') }),
        ...(data.maxUses === undefined ? {} : { maxUses: number(data.maxUses, '最大使用次数') }),
        ...(data.unlimitedUses === undefined ? {} : { unlimitedUses: boolean(data.unlimitedUses, '无限次数') }),
        ...(data.usedCount === undefined ? {} : { usedCount: number(data.usedCount, '已使用次数') }),
      }
    }, { public: true, sensitive: true })
  }
  async acceptInvitation(inviteToken: string): Promise<Project> { return this.request('/invitations/accept', { inviteToken }, undefined, (value) => parseProject(object(value, '接受邀请结果').project)) }

  async inspect(machineId: string, harnessId: string, input: InspectInput, signal?: AbortSignal): Promise<Operation> {
    const result = await this.request(`/machines/${encodeURIComponent(machineId)}/harnesses/${encodeURIComponent(harnessId)}/inspect`, input, signal, (value) => parseOperation(object(value, '查询提交结果').operation))
    if (result.machineId !== machineId || result.harnessId !== harnessId || result.kind !== input.kind || result.projectId !== input.projectId) throw new ApiError('查询操作与所选执行环境不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async operation(id: string, signal?: AbortSignal): Promise<Operation> {
    const result = await this.request(`/operations/${encodeURIComponent(id)}`, undefined, signal, (value) => parseOperation(object(value, '查询操作结果').operation))
    if (result.id !== id) throw new ApiError('返回的查询操作与请求不一致。', 0, 'INVALID_RESPONSE')
    return result
  }
  async cancelInspection(id: string): Promise<boolean> { return this.request(`/operations/${encodeURIComponent(id)}/cancel`, {}, undefined, value => { const data = object(value, '取消查询'); if (data.ok !== true) throw new ApiError('服务未确认取消请求。', 0, 'INVALID_RESPONSE'); return boolean(data.cancelled, '取消结果') }) }
  async inspectAndWait(machineId: string, harnessId: string, input: InspectInput, options: { signal?: AbortSignal; onCreated?: (operation: Operation) => void } = {}): Promise<InspectResult> {
    const expected = this.revision
    const defaultDeadline = Date.now() + (input.refreshPolicy === 'force' || input.forceRefresh ? 220_000 : 65_000)
    const admissionDeadline = Date.now() + 10_000
    let current: Operation
    let backoff = 350
    for (;;) {
      this.assertIdentity(expected)
      try {
        current = await this.inspect(machineId, harnessId, input, options.signal)
        break
      } catch (error) {
        // A cancelled view leaves its accepted Node job to finish. Wait for that
        // explicit queue refusal; never replay an ambiguous transport failure.
        if (!(error instanceof ApiError) || error.status !== 429 || error.code !== 'INSPECTION_BUSY' || Date.now() >= admissionDeadline) throw error
        await delay(Math.min(backoff, admissionDeadline - Date.now()), options.signal)
        backoff = Math.min(backoff * 2, 2000)
      }
    }
    options.onCreated?.(current)
    const createdExpiresAt = Date.parse(current.expiresAt)
    let deadline = Number.isFinite(createdExpiresAt)
      ? Math.max(defaultDeadline, createdExpiresAt + 5_000)
      : defaultDeadline
    while (current.status === 'pending') {
      if (Date.now() >= deadline) throw new ApiError('查询等待超时，请稍后重试。', 408, 'INSPECT_TIMEOUT')
      await delay(350, options.signal)
      this.assertIdentity(expected)
      current = await this.operation(current.id, options.signal)
      if (current.machineId !== machineId || current.harnessId !== harnessId || current.kind !== input.kind || current.projectId !== input.projectId) throw new ApiError('查询结果与所选执行环境不一致。', 0, 'INVALID_RESPONSE')
      const updatedExpiresAt = Date.parse(current.expiresAt)
      if (Number.isFinite(updatedExpiresAt)) {
        deadline = Math.max(deadline, updatedExpiresAt + 5_000)
      }
    }
    this.assertIdentity(expected)
    if (current.status === 'cancelled') throw new ApiError('已取消刷新请求。', 409, 'INSPECT_CANCELLED')
    if (current.status === 'expired') throw new ApiError(current.error || '查询已过期，请重新查询。', 410, 'INSPECT_EXPIRED')
    if (current.status !== 'succeeded' || !current.result) throw new ApiError(current.error || 'Harness 查询失败。', 422, 'INSPECT_FAILED')
    if (input.kind === 'native_session' && current.result.nativeSession?.id !== input.nativeSessionId) throw new ApiError('原生历史与请求的会话不一致。', 0, 'INVALID_RESPONSE')
    return current.result
  }
}
