import { createContractValidators } from './shared/contract-validators'
import type { TableSummary } from './table-contract'
import { parseTableSummary } from './table-contract'

export const messageScopes = ['system', 'project', 'personal'] as const
export type MessageScope = (typeof messageScopes)[number]

export const eventSeverities = ['warning', 'error', 'critical'] as const
export type EventSeverity = (typeof eventSeverities)[number]

export const eventSeverityLabels: Record<EventSeverity, string> = {
  warning: '预警',
  error: '故障',
  critical: '严重',
}

export const eventSourceKinds = ['custom', 'channel', 'system'] as const
export type EventSourceKind = (typeof eventSourceKinds)[number]

export const eventSourceKindLabels: Record<EventSourceKind, string> = {
  custom: '自定义主题',
  channel: '渠道入站',
  system: '系统事件',
}

export const eventTargetKinds = ['session', 'script', 'table', 'channel'] as const
export type EventTargetKind = (typeof eventTargetKinds)[number]

export const eventTargetKindLabels: Record<EventTargetKind, string> = {
  session: '唤醒会话',
  script: '执行脚本',
  table: '存入数据表格',
  channel: '转发到发送渠道',
}

export type EventTableWriteMode = 'append' | 'upsert'

export type EventTableColumnMapping = {
  columnId: string
  jsonPath: string
  relationKeyColumn?: string
}

export type EventFilterConfig = {
  keyword?: string
  fieldPath?: string
  equalsValue?: string
  equals?: unknown
}

export type EventSource = {
  id: string
  scope: MessageScope
  projectId?: string
  ownerId: string
  name: string
  description: string
  kind: EventSourceKind
  channelId?: string
  channelName?: string
  channelProvider?: ChannelProvider
  subscriptionCount: number
  eventCount: number
  lastEventAt?: string
  createdAt: string
  updatedAt: string
}

export type EventSourcePermissions = {
  canEdit: boolean
  canEmit: boolean
}

export type EventSubscription = {
  id: string
  sourceId: string
  name?: string
  enabled: boolean
  targetKind: EventTargetKind
  targetId: string
  targetName?: string
  filter?: EventFilterConfig
  tableMode?: EventTableWriteMode
  upsertKeyColumn?: string
  columnMappings?: EventTableColumnMapping[]
  messageTemplate?: string
  to?: string
  status?: 'active' | 'paused_auth'
  createdAt: string
  updatedAt?: string
}

export type CreateEventSourceInput = {
  scope: MessageScope
  projectId?: string
  name: string
  description?: string
}

export type UpdateEventSourceInput = {
  name?: string
  description?: string
}

export type EmitEventInput = {
  summary: string
  sender?: string
  eventType?: string
  severity?: EventSeverity
  payload?: unknown
}

export type CreateEventSubscriptionInput = {
  name?: string
  enabled?: boolean
  targetKind: EventTargetKind
  targetId: string
  filter?: EventFilterConfig
  tableMode?: EventTableWriteMode
  upsertKeyColumn?: string
  columnMappings?: EventTableColumnMapping[]
  messageTemplate?: string
  targetConfig?: { to: string }
}

export type UpdateEventSubscriptionInput = {
  name?: string
  enabled?: boolean
  filter?: EventFilterConfig
  tableMode?: EventTableWriteMode
  upsertKeyColumn?: string
  columnMappings?: EventTableColumnMapping[]
  messageTemplate?: string
}

export type PlatformEvent = {
  id: string
  sourceId: string
  sourceName?: string
  eventType?: string
  severity?: EventSeverity | ''
  summary: string
  sender?: string
  payload: unknown
  hopCount: number
  circuitBroken: boolean
  schemaVersion?: number
  subjectKind?: string
  subjectId?: string
  causationId?: string
  rootEventId?: string
  createdAt: string
}

export const eventDeliveryStatuses = ['pending', 'running', 'succeeded', 'failed', 'paused_auth', 'skipped'] as const
export type EventDeliveryStatus = (typeof eventDeliveryStatuses)[number]

export const eventDeliveryStatusLabels: Record<EventDeliveryStatus, string> = {
  pending: '待投递',
  running: '投递中',
  succeeded: '成功',
  failed: '失败',
  paused_auth: '授权暂停',
  skipped: '已跳过',
}

export type DeliveryLane = 'realtime' | 'bulk'

export type EventDelivery = {
  id: string
  eventId: string
  subscriptionId: string
  targetKind: EventTargetKind | DeliveryTargetKind
  targetId: string
  targetName?: string
  status: EventDeliveryStatus
  attempts: number
  error?: string
  lane?: DeliveryLane
  priority?: number
  routeId?: string
  routeTargetId?: string
  interactionId?: string
  createdAt: string
  updatedAt?: string
  finishedAt?: string
}

export type ChannelCapabilities = {
  receive: boolean
  send: boolean
  cardCallback: boolean
  updateCard: boolean
}

export type ChannelCapabilityPreferences = Partial<ChannelCapabilities>

export const channelProviders = ['webhook', 'feishu', 'dingtalk', 'email'] as const
export type ChannelProvider = (typeof channelProviders)[number]

export const channelProviderLabels: Record<ChannelProvider, string> = {
  webhook: 'HTTP Webhook',
  feishu: '飞书机器人',
  dingtalk: '钉钉机器人',
  email: '邮箱 (IMAP / SMTP)',
}

export const channelProviderDescriptions: Record<ChannelProvider, string> = {
  webhook: '接收外部 Webhook 回调，或向外发送 HTTP 通知',
  feishu: '通过飞书机器人收发消息，支持卡片审批与长连接',
  dingtalk: '通过钉钉机器人收发消息，支持长连接免公网接入',
  email: '通过邮箱自动收取来信，并发送邮件通知',
}

export type ChannelConnectionStatus = 'connected' | 'connecting' | 'disconnected' | 'error' | 'idle'

export const channelConnectionStatusLabels: Record<ChannelConnectionStatus, string> = {
  connected: '已连接',
  connecting: '连接中',
  disconnected: '未连接',
  error: '连接异常',
  idle: '待机',
}

export type ChannelConfig = {
  // Webhook
  webhookUrl?: string
  secret?: string
  hasSecret?: boolean
  signatureHeader?: string
  // Feishu & DingTalk
  streamMode?: boolean
  appId?: string
  appSecret?: string
  hasAppSecret?: boolean
  botWebhookUrl?: string
  botSecret?: string
  hasBotSecret?: boolean
  // Email
  imapHost?: string
  imapPort?: number
  imapUser?: string
  imapPassword?: string
  hasImapPassword?: boolean
  imapTls?: boolean
  smtpHost?: string
  smtpPort?: number
  smtpUser?: string
  smtpPassword?: string
  hasSmtpPassword?: boolean
  smtpFrom?: string
  defaultTo?: string
}

export type MessageChannel = {
  id: string
  scope: MessageScope
  projectId?: string
  ownerId: string
  name: string
  description: string
  provider: ChannelProvider
  inboundEnabled: boolean
  outboundEnabled: boolean
  /** Read-only live effective availability computed by Controller */
  capabilities?: ChannelCapabilities
  /** Optional explicit user enable/disable preferences */
  capabilityPreferences?: ChannelCapabilityPreferences
  exclusiveInbound?: boolean
  eventSourceId?: string
  webhookPath?: string
  config: ChannelConfig
  status: ChannelConnectionStatus
  connected: boolean
  lastReceivedAt?: string
  lastSentAt?: string
  lastError?: string
  version: number
  createdAt: string
  updatedAt: string
}

export type ChannelCreateInput = {
  scope: MessageScope
  projectId?: string
  name: string
  description?: string
  provider: ChannelProvider
  inboundEnabled: boolean
  outboundEnabled: boolean
  capabilityPreferences?: ChannelCapabilityPreferences
  exclusiveInbound?: boolean
  config?: ChannelConfig
}

export type ChannelUpdateInput = {
  expectedVersion?: number
  name?: string
  description?: string
  inboundEnabled?: boolean
  outboundEnabled?: boolean
  capabilityPreferences?: ChannelCapabilityPreferences
  exclusiveInbound?: boolean
  config?: ChannelConfig
}

export type ChannelTestInput = {
  text?: string
  to?: string
  subject?: string
}

// ============================================================================
// Unified Message Flow (M1 + M2 + M3) Contracts
// ============================================================================

export const routeDeliveryClasses = ['notification', 'interaction', 'bulk', 'conversation'] as const
export type RouteDeliveryClass = (typeof routeDeliveryClasses)[number]

export const routeDeliveryClassLabels: Record<RouteDeliveryClass, string> = {
  notification: '通知推送',
  interaction: '交互审批',
  bulk: '批量执行',
  conversation: '双向会话',
}

export const routeSourceKinds = [
  'event_source',
  'session',
  'project_sessions',
  'my_case_interactions',
  'resident_agent',
  'personal_health',
  'system_health',
  'project_health',
  'machine',
  'device',
  'table',
  'script',
] as const
export type RouteSourceKind = (typeof routeSourceKinds)[number]

export const routeSourceKindLabels: Record<RouteSourceKind, string> = {
  event_source: '事件源',
  session: '指定会话',
  project_sessions: '项目全部会话',
  my_case_interactions: '我的 Case 待处理',
  resident_agent: '分身',
  personal_health: '个人健康与报错',
  system_health: '系统健康与报错',
  project_health: '项目健康与报错',
  machine: '机器节点状态',
  device: '连接设备状态',
  table: '数据表格',
  script: '托管脚本',
}

export function routeSourceLabel(kind: RouteSourceKind, scope: MessageScope) {
  return scope === 'personal' && kind === 'project_sessions' ? '个人全部会话' : routeSourceKindLabels[kind]
}

export const routeEmitterModes = ['stream', 'change', 'schedule', 'batch', 'lifecycle', 'inbound'] as const
export type RouteEmitterMode = (typeof routeEmitterModes)[number]

export const routeEmitterModeLabels: Record<RouteEmitterMode, string> = {
  stream: '实时流',
  lifecycle: '状态变化',
  change: '数据变更',
  schedule: '定时触发',
  batch: '批量展开',
  inbound: '外部接入',
}

export const routeTargetKinds = ['in_app', 'case_owner', 'project_coordinator', 'channel', 'resident_agent', 'session', 'script', 'table'] as const
export type RouteTargetKind = (typeof routeTargetKinds)[number]

export const routeTargetKindLabels: Record<RouteTargetKind, string> = {
  in_app: '站内待处理',
  case_owner: '当前 Case 负责人',
  project_coordinator: '项目总控会话',
  channel: '收发渠道',
  resident_agent: '分身',
  session: '唤醒会话',
  script: '执行脚本',
  table: '写入数据表格',
}

export const deliveryTargetKinds = [...routeTargetKinds, 'case'] as const
export type DeliveryTargetKind = (typeof deliveryTargetKinds)[number]

export const deliveryTargetKindLabels: Record<DeliveryTargetKind, string> = {
  ...routeTargetKindLabels,
  case: '事项',
}

export type RouteConsumeMode = 'any' | 'all'
export type RouteTimeoutAction = 'keep_waiting' | 'escalate' | 'deny' | 'cancel_turn'

export const routeTimeoutActionLabels: Record<RouteTimeoutAction, string> = {
  keep_waiting: '持续等待',
  escalate: '超时升级',
  deny: '超时拒绝',
  cancel_turn: '取消当前回合',
}

export type RoutePolicy = {
  autoReply?: boolean
  consumeMode?: RouteConsumeMode
  delaySessionSeconds?: number
  delayExternalSeconds?: number
  cooldownSeconds?: number
  onTimeout?: RouteTimeoutAction
}

export type MessageRouteSource = {
  id: string
  routeId: string
  sourceKind: RouteSourceKind
  sourceRef: string
  sourceName?: string
  emitterMode: RouteEmitterMode
  eventTypes: string[]
  severities?: EventSeverity[]
  filter?: EventFilterConfig
  createdAt: string
}

export type MessageRouteTarget = {
  id: string
  routeId: string
  targetKind: RouteTargetKind
  targetId: string
  targetName?: string
  enabled: boolean
  status: 'active' | 'paused_auth'
  messageTemplate?: string
  to?: string
  tableMode?: EventTableWriteMode
  upsertKeyColumn?: string
  columnMappings?: EventTableColumnMapping[]
  targetConfig?: Record<string, unknown>
  rawPayloadColId?: string
  createdAt: string
  updatedAt: string
}

export type MessageRoute = {
  id: string
  scope: MessageScope
  projectId?: string
  ownerId: string
  name: string
  description: string
  deliveryClass: RouteDeliveryClass
  enabled: boolean
  policy: RoutePolicy
  version: number
  managedByAgentId?: string
  managedModeVersion?: number
  sources: MessageRouteSource[]
  targets: MessageRouteTarget[]
  createdAt: string
  updatedAt: string
}

export type MessageRouteSourceInput = {
  sourceKind: RouteSourceKind
  sourceRef: string
  emitterMode?: RouteEmitterMode
  eventTypes?: string[]
  severities?: EventSeverity[]
  filter?: EventFilterConfig
}

export type MessageRouteTargetInput = {
  id?: string
  targetKind: RouteTargetKind
  targetId: string
  enabled?: boolean
  messageTemplate?: string
  to?: string
  tableMode?: EventTableWriteMode
  upsertKeyColumn?: string
  columnMappings?: EventTableColumnMapping[]
  targetConfig?: Record<string, unknown>
}

export type MessageRouteInput = {
  scope?: MessageScope
  projectId?: string
  name: string
  description?: string
  deliveryClass: RouteDeliveryClass
  enabled?: boolean
  expectedVersion?: number
  policy?: RoutePolicy
  sources: MessageRouteSourceInput[]
  targets: MessageRouteTargetInput[]
}

export type LegacyTopologyEdge = {
  subscriptionId: string
  sourceId: string
  sourceName: string
  targetKind: EventTargetKind
  targetId: string
  targetName: string
  enabled: boolean
  status: 'active' | 'paused_auth'
}

export type MessageTopologyResponse = {
  routes: MessageRoute[]
  legacyEdges: LegacyTopologyEdge[]
}

export const interactionStatuses = ['open', 'resolved', 'expired', 'canceled', 'superseded'] as const
export type InteractionStatus = (typeof interactionStatuses)[number]

export const interactionStatusLabels: Record<InteractionStatus, string> = {
  open: '待处理',
  resolved: '已处理',
  expired: '已过期',
  canceled: '已取消',
  superseded: '已被覆盖',
}

export const interactionViaLabels: Record<string, string> = {
  case_owner: 'Case 负责人',
  project_coordinator: '项目总控',
  web: '网页',
  feishu: '飞书',
  dingtalk: '钉钉',
  email: '邮件',
  runtime: '运行时',
  system: '系统',
}

export type InteractionOption = {
  id: string
  name: string
  kind?: string
  externalAllowed: boolean
}

export type InteractionResolution = {
  optionId?: string
  answerText?: string
  actorUserId?: string
  actorName?: string
  via: 'web' | 'feishu' | 'email' | 'runtime' | 'system' | string
  commandId?: string
  resolvedAt: string
}

export type MessageInteraction = {
  id: string
  scope: MessageScope
  projectId?: string
  ownerId: string
  subjectKind: string
  subjectId: string
  subjectName?: string
  requestRef?: string
  workCaseId?: string
  caseStage?: 'parent_session' | 'case_owner' | 'project_coordinator' | 'human'
  harnessQuestion?: boolean
  configurationRequest?: boolean
  escalationReason?: string
  title: string
  summary: string
  details: Record<string, unknown>
  options: InteractionOption[]
  status: InteractionStatus
  resolution?: InteractionResolution
  version: number
  canRespond: boolean
  expiresAt?: string | null
  createdAt: string
  updatedAt: string
}

export type InteractionListResponse = {
  openCount: number
  humanCount?: number
  interactions: MessageInteraction[]
}

export function isConfigurationRequest(item: Pick<MessageInteraction, 'requestRef' | 'configurationRequest'>) {
  return item.configurationRequest === true || item.requestRef?.startsWith('cfg_') === true
}

export type QuestionReply = { answerText: string } | { questionAnswers: string[][] }
export type InteractionReply = QuestionReply | { optionId: string }

export type RespondInteractionInput = InteractionReply & {
  idempotencyKey?: string
  via?: 'web'
}

export const respondInteractionOutcomes = ['won', 'lost_race', 'expired', 'forbidden', 'invalid'] as const
export type RespondInteractionOutcome = (typeof respondInteractionOutcomes)[number]

export type RespondInteractionResult = {
  interaction: MessageInteraction
  outcome: RespondInteractionOutcome
  commandId?: string
  replayed?: boolean
  detail?: string
}

export type ChannelSendRecord = {
  id: string
  channelId: string
  channelName?: string
  deliveryId?: string
  interactionId?: string
  op: 'send' | 'update' | 'reply'
  providerMessageId?: string
  contentVersion: number
  recipientRef?: string
  status: 'succeeded' | 'failed'
  lastError?: string
  createdAt: string
}

export type EventTraceResponse = {
  rootEventId: string
  events: PlatformEvent[]
  deliveries: EventDelivery[]
  interactions: MessageInteraction[]
  sends: ChannelSendRecord[]
}

export const identityBindingProviders = ['feishu', 'dingtalk', 'email'] as const
export type IdentityBindingProvider = (typeof identityBindingProviders)[number]

export type IdentityBinding = {
  id: string
  provider: IdentityBindingProvider
  appId?: string
  externalId: string
  displayName?: string
  userId: string
  verifiedVia: 'manual' | 'bot_code' | 'oauth' | string
  verifiedAt?: string
  createdAt: string
}

export type CreateIdentityBindingInput = {
  provider: IdentityBindingProvider
  channelId?: string
  appId?: string
  externalId: string
  displayName?: string
}

export type IdentityBindingChallenge = {
  id: string
  code: string
  provider: IdentityBindingProvider
  appId?: string
  channelId?: string
  expiresAt: string
}

export type CreateIdentityBindingChallengeInput = {
  provider: 'feishu'
  channelId: string
}

export const batchRunSourceKinds = ['table_view', 'manual_items', 'file_dir'] as const
export type BatchRunSourceKind = (typeof batchRunSourceKinds)[number]

export const batchRunSourceKindLabels: Record<BatchRunSourceKind, string> = {
  table_view: '数据表格视图',
  manual_items: '手动条目列表',
  file_dir: '文件目录',
}

export const batchRunStatuses = ['running', 'paused', 'completed', 'completed_with_errors', 'canceled'] as const
export type BatchRunStatus = (typeof batchRunStatuses)[number]

export const batchRunStatusLabels: Record<BatchRunStatus, string> = {
  running: '运行中',
  paused: '已暂停',
  completed: '已完成',
  completed_with_errors: '部分失败',
  canceled: '已取消',
}

export const batchWorkItemStatuses = ['pending', 'running', 'succeeded', 'failed', 'canceled', 'conflict'] as const
export type BatchWorkItemStatus = (typeof batchWorkItemStatuses)[number]

export const batchWorkItemStatusLabels: Record<BatchWorkItemStatus, string> = {
  pending: '等待中',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  canceled: '已取消',
  conflict: '冲突',
}

export const batchWritebackStatuses = ['none', 'succeeded', 'failed', 'conflict'] as const
export type BatchWritebackStatus = (typeof batchWritebackStatuses)[number]

export const batchWritebackStatusLabels: Record<BatchWritebackStatus, string> = {
  none: '无回写',
  succeeded: '已回写',
  failed: '回写失败',
  conflict: '写回冲突',
}

export type BatchWritebackConfig = {
  enabled: boolean
  statusColumnId?: string
  outputColumnId?: string
  errorColumnId?: string
}

export type MessageBatchRun = {
  id: string
  scope: MessageScope
  projectId?: string
  ownerId: string
  name: string
  sourceKind: BatchRunSourceKind
  sourceRef?: string
  sourceName?: string
  targetKind: 'script' | string
  targetId: string
  targetName?: string
  status: BatchRunStatus
  maxConcurrency: number
  totalItems: number
  pendingItems: number
  runningItems: number
  succeededItems: number
  failedItems: number
  conflictItems: number
  canceledItems: number
  writebackConfig?: BatchWritebackConfig
  summaryRouteId?: string
  createdAt: string
  updatedAt: string
  finishedAt?: string | null
}

export type MessageWorkItem = {
  id: string
  runId: string
  itemKey: string
  status: BatchWorkItemStatus
  attempts: number
  inputSnapshot?: unknown
  resultRef?: string
  outputSummary?: string
  writebackStatus: BatchWritebackStatus
  lastError?: string
  createdAt: string
  updatedAt: string
}

export type CreateMessageRunInput = {
  scope: MessageScope
  projectId?: string
  name: string
  sourceKind: 'table_view' | 'manual_items'
  sourceRef?: string
  sourceConfig?: {
    viewId?: string
    rowIds?: string[]
    limit?: number
  }
  manualItems?: Array<{ itemKey: string; input: Record<string, unknown> }>
  targetKind: 'script'
  targetId: string
  maxConcurrency?: number
  writebackConfig?: BatchWritebackConfig
  summaryRouteId?: string
}

export type EmailActionPreview = {
  interaction: MessageInteraction
  optionId: string
  optionName: string
  expiresAt?: string | null
  canConfirm: boolean
}

export type EmailActionConfirmResult = {
  interaction: MessageInteraction
  outcome: RespondInteractionOutcome
  detail?: string
}

export const messageSubViews = ['overview', 'inbox', 'routes', 'sources', 'channels', 'runs'] as const
export type MessageSubView = (typeof messageSubViews)[number]

export type MessageSelection = {
  view: MessageSubView
  routeId?: string
  sourceId?: string
  channelId?: string
  runId?: string
  prefillTableId?: string
}

export function parseMessageSelectionFromSearch(search: string): MessageSelection | null {
  const params = new URLSearchParams(search)
  const rawView = params.get('msgView')?.trim()
  if (!rawView || !(messageSubViews as readonly string[]).includes(rawView)) return null
  const view = rawView as MessageSubView
  const routeId = params.get('routeId')?.trim() || undefined
  const sourceId = params.get('sourceId')?.trim() || undefined
  const channelId = params.get('channelId')?.trim() || undefined
  const runId = params.get('runId')?.trim() || undefined
  return {
    view,
    ...(view === 'routes' && routeId ? { routeId } : {}),
    ...(view === 'sources' && sourceId ? { sourceId } : {}),
    ...(view === 'channels' && channelId ? { channelId } : {}),
    ...(view === 'runs' && runId ? { runId } : {}),
  }
}

export function applyMessageSelectionToUrl(selection: MessageSelection | null) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return
  try {
    const url = new URL(window.location.href)
    url.searchParams.delete('msgView')
    url.searchParams.delete('routeId')
    url.searchParams.delete('sourceId')
    url.searchParams.delete('channelId')
    url.searchParams.delete('runId')
    if (selection) {
      url.searchParams.set('msgView', selection.view)
      if (selection.view === 'routes' && selection.routeId) url.searchParams.set('routeId', selection.routeId)
      if (selection.view === 'sources' && selection.sourceId) url.searchParams.set('sourceId', selection.sourceId)
      if (selection.view === 'channels' && selection.channelId) url.searchParams.set('channelId', selection.channelId)
      if (selection.view === 'runs' && selection.runId) url.searchParams.set('runId', selection.runId)
    }
    const next = `${url.pathname}${url.search}${url.hash}`
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (next !== current) {
      window.history.replaceState(null, '', next)
    }
  } catch {
    // Ignore history restrictions in non-standard test environments.
  }
}

export function parseEmailActionTokenFromLocation(pathname: string, search: string): string | null {
  const pathMatch = pathname.match(/^\/email-action\/([^/?#]+)/)
  if (pathMatch?.[1]) {
    try {
      return decodeURIComponent(pathMatch[1]).trim() || null
    } catch {
      return pathMatch[1].trim() || null
    }
  }
  const token = new URLSearchParams(search).get('emailActionToken')?.trim()
  return token || null
}

export class MessageContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MessageContractError'
  }
}

const {
  asObject,
  asString,
  asOptionalString,
  asIdentifier,
  asNumber,
  asArray,
} = createContractValidators((message) => new MessageContractError(message))

function parseProvider(value: unknown): ChannelProvider {
  const raw = asString(value, '渠道类型').trim().toLowerCase()
  if ((channelProviders as readonly string[]).includes(raw)) return raw as ChannelProvider
  throw new MessageContractError(`不支持的渠道类型：${raw}`)
}

function parseTargetKind(value: unknown): EventTargetKind {
  const raw = asString(value, '目标类型').trim().toLowerCase()
  if (raw === 'datatable' || raw === 'data_table') return 'table'
  if ((eventTargetKinds as readonly string[]).includes(raw)) return raw as EventTargetKind
  throw new MessageContractError(`不支持的订阅目标类型：${raw}`)
}

function parseMessageScope(value: unknown, label: string): MessageScope {
  const scopeRaw = asString(value ?? 'personal', '范围').trim().toLowerCase()
  if ((messageScopes as readonly string[]).includes(scopeRaw)) return scopeRaw as MessageScope
  throw new MessageContractError(`${label}范围无效。`)
}

function parseOptionalSeverity(value: unknown): EventSeverity | '' | undefined {
  if (value === undefined || value === null) return undefined
  const raw = asString(value, '严重度').trim().toLowerCase()
  if (raw === '') return ''
  if ((eventSeverities as readonly string[]).includes(raw)) return raw as EventSeverity
  return undefined
}

export function parseEventSource(value: unknown): EventSource {
  const data = asObject(value, '事件源')
  const scope = parseMessageScope(data.scope, '事件源')
  const kindRaw = asString(data.kind ?? (data.channelId ? 'channel' : 'custom'), '事件源类型')
  const kind: EventSourceKind = (eventSourceKinds as readonly string[]).includes(kindRaw) ? (kindRaw as EventSourceKind) : 'custom'
  const rawProvider = asOptionalString(data.channelProvider, '渠道类型')
  return {
    id: asIdentifier(data.id, '事件源 ID'),
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '事件源名称'),
    description: data.description === undefined || data.description === null ? '' : asString(data.description, '事件源说明'),
    kind,
    ...(asOptionalString(data.channelId, '渠道 ID') ? { channelId: asOptionalString(data.channelId, '渠道 ID') } : {}),
    ...(asOptionalString(data.channelName, '渠道名称') ? { channelName: asOptionalString(data.channelName, '渠道名称') } : {}),
    ...(rawProvider && (channelProviders as readonly string[]).includes(rawProvider)
      ? { channelProvider: rawProvider as ChannelProvider }
      : {}),
    subscriptionCount: data.subscriptionCount === undefined ? 0 : asNumber(data.subscriptionCount, '订阅数'),
    eventCount: data.eventCount === undefined ? 0 : asNumber(data.eventCount, '事件数'),
    ...(asOptionalString(data.lastEventAt, '最近事件时间') ? { lastEventAt: asOptionalString(data.lastEventAt, '最近事件时间') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseEventSubscription(value: unknown): EventSubscription {
  const data = asObject(value, '事件订阅')
  const filterObj = data.filter && typeof data.filter === 'object' && !Array.isArray(data.filter)
    ? (data.filter as Record<string, unknown>)
    : undefined
  const filter: EventFilterConfig | undefined = filterObj
    ? {
        ...(asOptionalString(filterObj.keyword, '关键词') ? { keyword: asOptionalString(filterObj.keyword, '关键词') } : {}),
        ...(asOptionalString(filterObj.fieldPath, '字段路径') ? { fieldPath: asOptionalString(filterObj.fieldPath, '字段路径') } : {}),
        ...(asOptionalString(filterObj.equalsValue, '匹配值') ? { equalsValue: asOptionalString(filterObj.equalsValue, '匹配值') } : {}),
      }
    : undefined
  const rawMappings = data.columnMappings === undefined || data.columnMappings === null
    ? undefined
    : asArray(data.columnMappings, '列映射').map((entry) => {
        const obj = asObject(entry, '列映射项')
        return {
          columnId: asIdentifier(obj.columnId, '列 ID'),
          jsonPath: asString(obj.jsonPath ?? '', 'JSON 路径'),
          ...(asOptionalString(obj.relationKeyColumn, '关联键列') ? { relationKeyColumn: asOptionalString(obj.relationKeyColumn, '关联键列') } : {}),
        }
      })
  const rawTableMode = asOptionalString(data.tableMode, '表格写入模式')
  const tableMode: EventTableWriteMode | undefined = rawTableMode === 'upsert' ? 'upsert' : rawTableMode === 'append' ? 'append' : undefined
  const statusRaw = asOptionalString(data.status, '订阅状态')
  const to = asOptionalString(data.to, '接收目标')
  return {
    id: asIdentifier(data.id, '订阅 ID'),
    sourceId: asIdentifier(data.sourceId, '事件源 ID'),
    ...(asOptionalString(data.name, '订阅名称') ? { name: asOptionalString(data.name, '订阅名称') } : {}),
    enabled: data.enabled === undefined ? true : Boolean(data.enabled),
    targetKind: parseTargetKind(data.targetKind ?? data.kind),
    targetId: asIdentifier(data.targetId, '目标 ID'),
    ...(asOptionalString(data.targetName, '目标名称') ? { targetName: asOptionalString(data.targetName, '目标名称') } : {}),
    ...(filter && (filter.keyword || filter.fieldPath || filter.equalsValue) ? { filter } : {}),
    ...(tableMode ? { tableMode } : {}),
    ...(asOptionalString(data.upsertKeyColumn, '唯一键列') ? { upsertKeyColumn: asOptionalString(data.upsertKeyColumn, '唯一键列') } : {}),
    ...(rawMappings ? { columnMappings: rawMappings } : {}),
    ...(asOptionalString(data.messageTemplate, '消息模板') ? { messageTemplate: asOptionalString(data.messageTemplate, '消息模板') } : {}),
    ...(to ? { to } : {}),
    ...(statusRaw === 'paused_auth' ? { status: 'paused_auth' as const } : { status: 'active' as const }),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    ...(asOptionalString(data.updatedAt, '更新时间') ? { updatedAt: asOptionalString(data.updatedAt, '更新时间') } : {}),
  }
}

export function parsePlatformEvent(value: unknown): PlatformEvent {
  const data = asObject(value, '平台事件')
  const severity = parseOptionalSeverity(data.severity)
  return {
    id: asIdentifier(data.id, '事件 ID'),
    sourceId: asOptionalString(data.sourceId, '事件源 ID') ?? '',
    ...(asOptionalString(data.sourceName, '事件源名称') ? { sourceName: asOptionalString(data.sourceName, '事件源名称') } : {}),
    ...(asOptionalString(data.eventType, '事件类型') ? { eventType: asOptionalString(data.eventType, '事件类型') } : {}),
    ...(severity !== undefined ? { severity } : {}),
    summary: asOptionalString(data.summary, '事件摘要') ?? '（无摘要）',
    ...(asOptionalString(data.sender, '发送者') ? { sender: asOptionalString(data.sender, '发送者') } : {}),
    payload: data.payload === undefined ? {} : data.payload,
    hopCount: data.hopCount === undefined ? 0 : asNumber(data.hopCount, '传播跳数'),
    circuitBroken: Boolean(data.circuitBroken),
    ...(typeof data.schemaVersion === 'number' && Number.isFinite(data.schemaVersion) ? { schemaVersion: data.schemaVersion } : {}),
    ...(asOptionalString(data.subjectKind, '主体类型') ? { subjectKind: asOptionalString(data.subjectKind, '主体类型') } : {}),
    ...(asOptionalString(data.subjectId, '主体 ID') ? { subjectId: asOptionalString(data.subjectId, '主体 ID') } : {}),
    ...(asOptionalString(data.causationId, '因果事件 ID') ? { causationId: asOptionalString(data.causationId, '因果事件 ID') } : {}),
    ...(asOptionalString(data.rootEventId, '根事件 ID') ? { rootEventId: asOptionalString(data.rootEventId, '根事件 ID') } : {}),
    createdAt: asOptionalString(data.createdAt, '触发时间') ?? '',
  }
}

function parseRouteTargetKind(value: unknown): RouteTargetKind {
  const raw = asString(value, '目标类型').trim().toLowerCase()
  if (raw === 'datatable' || raw === 'data_table') return 'table'
  if ((routeTargetKinds as readonly string[]).includes(raw)) return raw as RouteTargetKind
  throw new MessageContractError(`不支持的目标类型：${raw}`)
}

function parseDeliveryTargetKind(value: unknown): DeliveryTargetKind {
  const raw = asString(value, '目标类型').trim().toLowerCase()
  if (raw === 'datatable' || raw === 'data_table') return 'table'
  if ((deliveryTargetKinds as readonly string[]).includes(raw)) return raw as DeliveryTargetKind
  throw new MessageContractError(`不支持的目标类型：${raw}`)
}

export function parseEventDelivery(value: unknown): EventDelivery {
  const data = asObject(value, '事件投递记录')
  const rawStatus = asString(data.status ?? 'pending', '投递状态').trim().toLowerCase()
  const status: EventDeliveryStatus = (eventDeliveryStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as EventDeliveryStatus)
    : 'pending'
  const rawLane = asOptionalString(data.lane, '投递通道')
  const lane: DeliveryLane | undefined = rawLane === 'bulk' ? 'bulk' : rawLane === 'realtime' ? 'realtime' : undefined
  return {
    id: asIdentifier(data.id, '投递 ID'),
    eventId: asIdentifier(data.eventId, '事件 ID'),
    subscriptionId: asOptionalString(data.subscriptionId, '订阅 ID') ?? '',
    targetKind: parseDeliveryTargetKind(data.targetKind ?? 'session'),
    targetId: asIdentifier(data.targetId, '目标 ID'),
    ...(asOptionalString(data.targetName, '目标名称') ? { targetName: asOptionalString(data.targetName, '目标名称') } : {}),
    status,
    attempts: data.attempts === undefined ? 1 : asNumber(data.attempts, '尝试次数'),
    ...(asOptionalString(data.error ?? data.errorMessage, '错误信息')
      ? { error: asOptionalString(data.error ?? data.errorMessage, '错误信息') }
      : {}),
    ...(lane ? { lane } : {}),
    ...(typeof data.priority === 'number' && Number.isFinite(data.priority) ? { priority: data.priority } : {}),
    ...(asOptionalString(data.routeId, '路由 ID') ? { routeId: asOptionalString(data.routeId, '路由 ID') } : {}),
    ...(asOptionalString(data.routeTargetId, '路由目标 ID') ? { routeTargetId: asOptionalString(data.routeTargetId, '路由目标 ID') } : {}),
    ...(asOptionalString(data.interactionId, '交互 ID') ? { interactionId: asOptionalString(data.interactionId, '交互 ID') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    ...(asOptionalString(data.updatedAt, '更新时间') ? { updatedAt: asOptionalString(data.updatedAt, '更新时间') } : {}),
    ...(asOptionalString(data.finishedAt, '完成时间') ? { finishedAt: asOptionalString(data.finishedAt, '完成时间') } : {}),
  }
}

export function parseChannelConfig(value: unknown): ChannelConfig {
  if (value === undefined || value === null) return {}
  const data = asObject(value, '渠道配置')
  const port = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  return {
    ...(asOptionalString(data.webhookUrl, 'Webhook 地址') ? { webhookUrl: asOptionalString(data.webhookUrl, 'Webhook 地址') } : {}),
    ...(asOptionalString(data.secret, '密钥') ? { secret: asOptionalString(data.secret, '密钥') } : {}),
    ...(data.hasSecret === undefined ? {} : { hasSecret: Boolean(data.hasSecret) }),
    ...(asOptionalString(data.signatureHeader, '签名请求头') ? { signatureHeader: asOptionalString(data.signatureHeader, '签名请求头') } : {}),
    ...(data.streamMode === undefined ? {} : { streamMode: Boolean(data.streamMode) }),
    ...(asOptionalString(data.appId, 'App ID') ? { appId: asOptionalString(data.appId, 'App ID') } : {}),
    ...(asOptionalString(data.appSecret, 'App Secret') ? { appSecret: asOptionalString(data.appSecret, 'App Secret') } : {}),
    ...(data.hasAppSecret === undefined ? {} : { hasAppSecret: Boolean(data.hasAppSecret) }),
    ...(asOptionalString(data.botWebhookUrl, '群机器人 Webhook') ? { botWebhookUrl: asOptionalString(data.botWebhookUrl, '群机器人 Webhook') } : {}),
    ...(asOptionalString(data.botSecret, '群机器人签名密钥') ? { botSecret: asOptionalString(data.botSecret, '群机器人签名密钥') } : {}),
    ...(data.hasBotSecret === undefined ? {} : { hasBotSecret: Boolean(data.hasBotSecret) }),
    ...(asOptionalString(data.imapHost, 'IMAP 主机') ? { imapHost: asOptionalString(data.imapHost, 'IMAP 主机') } : {}),
    ...(port(data.imapPort) !== undefined ? { imapPort: port(data.imapPort) } : {}),
    ...(asOptionalString(data.imapUser, 'IMAP 用户名') ? { imapUser: asOptionalString(data.imapUser, 'IMAP 用户名') } : {}),
    ...(asOptionalString(data.imapPassword, 'IMAP 密码') ? { imapPassword: asOptionalString(data.imapPassword, 'IMAP 密码') } : {}),
    ...(data.hasImapPassword === undefined ? {} : { hasImapPassword: Boolean(data.hasImapPassword) }),
    ...(data.imapTls === undefined ? {} : { imapTls: Boolean(data.imapTls) }),
    ...(asOptionalString(data.smtpHost, 'SMTP 主机') ? { smtpHost: asOptionalString(data.smtpHost, 'SMTP 主机') } : {}),
    ...(port(data.smtpPort) !== undefined ? { smtpPort: port(data.smtpPort) } : {}),
    ...(asOptionalString(data.smtpUser, 'SMTP 用户名') ? { smtpUser: asOptionalString(data.smtpUser, 'SMTP 用户名') } : {}),
    ...(asOptionalString(data.smtpPassword, 'SMTP 密码') ? { smtpPassword: asOptionalString(data.smtpPassword, 'SMTP 密码') } : {}),
    ...(data.hasSmtpPassword === undefined ? {} : { hasSmtpPassword: Boolean(data.hasSmtpPassword) }),
    ...(asOptionalString(data.smtpFrom, '发件人邮箱') ? { smtpFrom: asOptionalString(data.smtpFrom, '发件人邮箱') } : {}),
    ...(asOptionalString(data.defaultTo, '默认收件人') ? { defaultTo: asOptionalString(data.defaultTo, '默认收件人') } : {}),
  }
}

export function parseChannelCapabilities(value: unknown): ChannelCapabilities | undefined {
  if (value === undefined || value === null) return undefined
  const data = asObject(value, '渠道能力')
  return {
    receive: Boolean(data.receive),
    send: Boolean(data.send),
    cardCallback: Boolean(data.cardCallback),
    updateCard: Boolean(data.updateCard),
  }
}

export function parseChannelCapabilityPreferences(value: unknown): ChannelCapabilityPreferences | undefined {
  if (value === undefined || value === null) return undefined
  const data = asObject(value, '渠道能力偏好')
  const prefs: ChannelCapabilityPreferences = {}
  if (data.receive !== undefined) prefs.receive = Boolean(data.receive)
  if (data.send !== undefined) prefs.send = Boolean(data.send)
  if (data.cardCallback !== undefined) prefs.cardCallback = Boolean(data.cardCallback)
  if (data.updateCard !== undefined) prefs.updateCard = Boolean(data.updateCard)
  return Object.keys(prefs).length > 0 ? prefs : undefined
}

export function parseMessageChannel(value: unknown): MessageChannel {
  const data = asObject(value, '收发渠道')
  const scope = parseMessageScope(data.scope, '渠道')
  const id = asIdentifier(data.id, '渠道 ID')
  const connected = Boolean(data.connected || data.status === 'connected')
  const rawStatus = asOptionalString(data.status, '连接状态') ?? (connected ? 'connected' : 'idle')
  const status: ChannelConnectionStatus = ['connected', 'connecting', 'disconnected', 'error', 'idle'].includes(rawStatus)
    ? (rawStatus as ChannelConnectionStatus)
    : 'idle'
  const capabilities = parseChannelCapabilities(data.capabilities)
  const capabilityPreferences = parseChannelCapabilityPreferences(data.capabilityPreferences)
  return {
    id,
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '渠道名称'),
    description: data.description === undefined || data.description === null ? '' : asString(data.description, '渠道说明'),
    provider: parseProvider(data.provider),
    inboundEnabled: Boolean(data.inboundEnabled),
    outboundEnabled: Boolean(data.outboundEnabled),
    ...(capabilities ? { capabilities } : {}),
    ...(capabilityPreferences ? { capabilityPreferences } : {}),
    ...(data.exclusiveInbound === undefined ? {} : { exclusiveInbound: Boolean(data.exclusiveInbound) }),
    ...(asOptionalString(data.eventSourceId, '绑定事件源') ? { eventSourceId: asOptionalString(data.eventSourceId, '绑定事件源') } : {}),
    webhookPath: asOptionalString(data.webhookPath, 'Webhook 路径') ?? `/api/v1/hooks/${encodeURIComponent(id)}`,
    config: parseChannelConfig(data.config),
    status,
    connected,
    ...(asOptionalString(data.lastReceivedAt, '最近接收时间') ? { lastReceivedAt: asOptionalString(data.lastReceivedAt, '最近接收时间') } : {}),
    ...(asOptionalString(data.lastSentAt, '最近发送时间') ? { lastSentAt: asOptionalString(data.lastSentAt, '最近发送时间') } : {}),
    ...(asOptionalString(data.lastError, '最近错误') ? { lastError: asOptionalString(data.lastError, '最近错误') } : {}),
    version: data.version === undefined ? 1 : asNumber(data.version, '版本'),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseStandardTableResult(value: unknown): { table: TableSummary; subscription: EventSubscription } {
  const data = asObject(value, '标准消息表结果')
  return {
    table: parseTableSummary(data.table),
    subscription: parseEventSubscription(data.subscription),
  }
}

export function parseRoutePolicy(value: unknown): RoutePolicy {
  if (value === undefined || value === null) return {}
  const data = asObject(value, '路由策略')
  const rawConsume = asOptionalString(data.consumeMode, '消费模式')
  const consumeMode: RouteConsumeMode | undefined = rawConsume === 'all' ? 'all' : rawConsume === 'any' ? 'any' : undefined
  const rawTimeout = asOptionalString(data.onTimeout, '超时动作')
  const onTimeout: RouteTimeoutAction | undefined =
    rawTimeout === 'keep_waiting' || rawTimeout === 'escalate' || rawTimeout === 'deny' || rawTimeout === 'cancel_turn'
      ? rawTimeout
      : undefined
  return {
    ...(data.autoReply === true ? { autoReply: true } : {}),
    ...(consumeMode ? { consumeMode } : {}),
    ...(typeof data.delaySessionSeconds === 'number' && Number.isFinite(data.delaySessionSeconds)
      ? { delaySessionSeconds: data.delaySessionSeconds }
      : {}),
    ...(typeof data.delayExternalSeconds === 'number' && Number.isFinite(data.delayExternalSeconds)
      ? { delayExternalSeconds: data.delayExternalSeconds }
      : {}),
    ...(typeof data.cooldownSeconds === 'number' && Number.isFinite(data.cooldownSeconds) && data.cooldownSeconds >= 0
      ? { cooldownSeconds: Math.min(86400, Math.trunc(data.cooldownSeconds)) }
      : {}),
    ...(onTimeout ? { onTimeout } : {}),
  }
}

export function parseMessageRouteSource(value: unknown): MessageRouteSource {
  const data = asObject(value, '路由消息源')
  const rawKind = asString(data.sourceKind ?? 'event_source', '消息源类型').trim().toLowerCase()
  const sourceKind: RouteSourceKind = (routeSourceKinds as readonly string[]).includes(rawKind)
    ? (rawKind as RouteSourceKind)
    : 'event_source'
  const rawMode = asString(data.emitterMode ?? 'stream', '发射模式').trim().toLowerCase()
  const emitterMode: RouteEmitterMode = (routeEmitterModes as readonly string[]).includes(rawMode)
    ? (rawMode as RouteEmitterMode)
    : 'stream'
  const eventTypes = data.eventTypes === undefined || data.eventTypes === null
    ? []
    : asArray(data.eventTypes, '事件类型列表').map((entry) => asString(entry, '事件类型'))
  const severities = data.severities === undefined || data.severities === null
    ? undefined
    : [...new Set(
        asArray(data.severities, '严重度列表')
          .map((entry) => asString(entry, '严重度').trim().toLowerCase())
          .filter((entry): entry is EventSeverity => (eventSeverities as readonly string[]).includes(entry)),
      )]
  const filterObj = data.filter && typeof data.filter === 'object' && !Array.isArray(data.filter)
    ? (data.filter as Record<string, unknown>)
    : undefined
  const filter: EventFilterConfig | undefined = filterObj
    ? {
        ...(asOptionalString(filterObj.keyword, '关键词') ? { keyword: asOptionalString(filterObj.keyword, '关键词') } : {}),
        ...(asOptionalString(filterObj.fieldPath, '字段路径') ? { fieldPath: asOptionalString(filterObj.fieldPath, '字段路径') } : {}),
        ...(asOptionalString(filterObj.equalsValue, '匹配值') ? { equalsValue: asOptionalString(filterObj.equalsValue, '匹配值') } : {}),
        ...(filterObj.equals !== undefined ? { equals: filterObj.equals } : {}),
      }
    : undefined
  const hasFilter = Boolean(filter && (filter.keyword || filter.fieldPath || filter.equalsValue || filter.equals !== undefined))
  return {
    id: asOptionalString(data.id, '路由源 ID') ?? `${sourceKind}:${asOptionalString(data.sourceRef, '源标识') ?? ''}`,
    routeId: asOptionalString(data.routeId, '路由 ID') ?? '',
    sourceKind,
    sourceRef: asString(data.sourceRef ?? '', '源标识'),
    ...(asOptionalString(data.sourceName, '源名称') ? { sourceName: asOptionalString(data.sourceName, '源名称') } : {}),
    emitterMode,
    eventTypes,
    ...(severities && severities.length > 0 ? { severities } : {}),
    ...(hasFilter && filter ? { filter } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
  }
}

export function parseMessageRouteTarget(value: unknown): MessageRouteTarget {
  const data = asObject(value, '路由目标')
  const targetKind = parseRouteTargetKind(data.targetKind ?? 'in_app')
  const rawTableMode = asOptionalString(data.tableMode, '表格写入模式')
  const tableMode: EventTableWriteMode | undefined = rawTableMode === 'upsert' ? 'upsert' : rawTableMode === 'append' ? 'append' : undefined
  const statusRaw = asOptionalString(data.status, '目标状态')
  const rawMappings = data.columnMappings === undefined || data.columnMappings === null
    ? undefined
    : asArray(data.columnMappings, '列映射').map((entry) => {
        const obj = asObject(entry, '列映射项')
        return {
          columnId: asIdentifier(obj.columnId, '列 ID'),
          jsonPath: asString(obj.jsonPath ?? '', 'JSON 路径'),
          ...(asOptionalString(obj.relationKeyColumn, '关联键列') ? { relationKeyColumn: asOptionalString(obj.relationKeyColumn, '关联键列') } : {}),
        }
      })
  const rawTargetConfig =
    data.targetConfig && typeof data.targetConfig === 'object' && !Array.isArray(data.targetConfig)
      ? ({ ...(data.targetConfig as Record<string, unknown>) })
      : undefined
  const configRawPayloadColId = rawTargetConfig
    ? asOptionalString(rawTargetConfig.rawPayloadColId, '原始载荷列')
    : undefined
  const topRawPayloadColId = asOptionalString(data.rawPayloadColId, '原始载荷列')
  const rawPayloadColId = configRawPayloadColId ?? topRawPayloadColId
  const targetConfig =
    rawTargetConfig || rawPayloadColId
      ? { ...(rawTargetConfig ?? {}), ...(rawPayloadColId ? { rawPayloadColId } : {}) }
      : undefined
  return {
    id: asOptionalString(data.id, '路由目标 ID') ?? `${targetKind}:${asOptionalString(data.targetId, '目标 ID') ?? ''}`,
    routeId: asOptionalString(data.routeId, '路由 ID') ?? '',
    targetKind,
    targetId: asString(data.targetId ?? '', '目标 ID'),
    ...(asOptionalString(data.targetName, '目标名称') ? { targetName: asOptionalString(data.targetName, '目标名称') } : {}),
    enabled: data.enabled === undefined ? true : Boolean(data.enabled),
    status: statusRaw === 'paused_auth' ? 'paused_auth' : 'active',
    ...(asOptionalString(data.messageTemplate, '消息模板') ? { messageTemplate: asOptionalString(data.messageTemplate, '消息模板') } : {}),
    ...(asOptionalString(data.to, '接收目标') ? { to: asOptionalString(data.to, '接收目标') } : {}),
    ...(tableMode ? { tableMode } : {}),
    ...(asOptionalString(data.upsertKeyColumn, '唯一键列') ? { upsertKeyColumn: asOptionalString(data.upsertKeyColumn, '唯一键列') } : {}),
    ...(rawMappings ? { columnMappings: rawMappings } : {}),
    ...(targetConfig ? { targetConfig } : {}),
    ...(rawPayloadColId ? { rawPayloadColId } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseMessageRoute(value: unknown): MessageRoute {
  const data = asObject(value, '消息路由')
  const scope = parseMessageScope(data.scope, '路由')
  const rawClass = asString(data.deliveryClass ?? 'notification', '投递类别').trim().toLowerCase()
  const deliveryClass: RouteDeliveryClass = (routeDeliveryClasses as readonly string[]).includes(rawClass)
    ? (rawClass as RouteDeliveryClass)
    : 'notification'
  const sources = data.sources === undefined || data.sources === null
    ? []
    : asArray(data.sources, '路由源列表').map(parseMessageRouteSource)
  const targets = data.targets === undefined || data.targets === null
    ? []
    : asArray(data.targets, '路由目标列表').map(parseMessageRouteTarget)
  const managedByAgentId = asOptionalString(data.managedByAgentId, '托管分身 ID')
  const managedModeVersion =
    typeof data.managedModeVersion === 'number' && Number.isFinite(data.managedModeVersion) && data.managedModeVersion > 0
      ? Math.trunc(data.managedModeVersion)
      : undefined
  return {
    id: asIdentifier(data.id, '路由 ID'),
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '路由名称'),
    description: data.description === undefined || data.description === null ? '' : asString(data.description, '路由说明'),
    deliveryClass,
    enabled: data.enabled === undefined ? true : Boolean(data.enabled),
    policy: parseRoutePolicy(data.policy),
    version: data.version === undefined ? 1 : asNumber(data.version, '版本'),
    ...(managedByAgentId ? { managedByAgentId } : {}),
    ...(managedModeVersion !== undefined ? { managedModeVersion } : {}),
    sources,
    targets,
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseLegacyTopologyEdge(value: unknown): LegacyTopologyEdge {
  const data = asObject(value, '旧直连边')
  const statusRaw = asOptionalString(data.status, '状态')
  return {
    subscriptionId: asIdentifier(data.subscriptionId, '订阅 ID'),
    sourceId: asIdentifier(data.sourceId, '事件源 ID'),
    sourceName: asOptionalString(data.sourceName, '源名称') ?? asIdentifier(data.sourceId, '事件源 ID'),
    targetKind: parseTargetKind(data.targetKind ?? 'channel'),
    targetId: asIdentifier(data.targetId, '目标 ID'),
    targetName: asOptionalString(data.targetName, '目标名称') ?? asIdentifier(data.targetId, '目标 ID'),
    enabled: data.enabled === undefined ? true : Boolean(data.enabled),
    status: statusRaw === 'paused_auth' ? 'paused_auth' : 'active',
  }
}

export function parseMessageTopology(value: unknown): MessageTopologyResponse {
  const data = asObject(value, '消息拓扑')
  return {
    routes: data.routes === undefined || data.routes === null ? [] : asArray(data.routes, '路由列表').map(parseMessageRoute),
    legacyEdges: data.legacyEdges === undefined || data.legacyEdges === null
      ? []
      : asArray(data.legacyEdges, '旧直连边列表').map(parseLegacyTopologyEdge),
  }
}

export function parseMessageInteraction(value: unknown): MessageInteraction {
  const data = asObject(value, '待处理交互')
  const requestRef = asOptionalString(data.requestRef, '请求标识')
  const configurationRequest = data.configurationRequest === true
  const configuration = isConfigurationRequest({ requestRef, configurationRequest })
  const caseStage = asOptionalString(data.caseStage, 'Case 处理阶段')
  if (caseStage !== undefined && caseStage !== 'parent_session' && caseStage !== 'case_owner' && caseStage !== 'project_coordinator' && caseStage !== 'human') {
    throw new MessageContractError('无法识别 Case 处理阶段。')
  }
  const escalationReason = asOptionalString(data.escalationReason, '上报原因')
  const scopeRaw = asString(data.scope ?? 'personal', '范围').trim().toLowerCase()
  const scope: MessageScope = (messageScopes as readonly string[]).includes(scopeRaw) ? (scopeRaw as MessageScope) : 'personal'
  const rawStatus = asString(data.status ?? 'open', '交互状态').trim().toLowerCase()
  const status: InteractionStatus = (interactionStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as InteractionStatus)
    : 'open'
  const options: InteractionOption[] = data.options === undefined || data.options === null
    ? []
    : asArray(data.options, '交互选项').map((entry) => {
        const obj = asObject(entry, '选项')
        return {
          id: asIdentifier(obj.id, '选项 ID'),
          name: asString(obj.name ?? (configuration ? '' : obj.id), '选项名称'),
          ...(asOptionalString(obj.kind, '选项类型') ? { kind: asOptionalString(obj.kind, '选项类型') } : {}),
          externalAllowed: configuration ? obj.externalAllowed !== false : obj.externalAllowed === undefined || Boolean(obj.externalAllowed),
        }
      })
  const resObj = data.resolution && typeof data.resolution === 'object' && !Array.isArray(data.resolution)
    ? (data.resolution as Record<string, unknown>)
    : undefined
  const resOptionId = resObj ? asOptionalString(resObj.optionId, '决议选项') : undefined
  const resAnswerText = resObj ? asOptionalString(resObj.answerText, '回复内容') : undefined
  const resolution: InteractionResolution | undefined = resObj && (resOptionId || resAnswerText)
    ? {
        ...(resOptionId ? { optionId: resOptionId } : {}),
        ...(resAnswerText ? { answerText: resAnswerText } : {}),
        ...(asOptionalString(resObj.actorUserId, '决议人 ID') ? { actorUserId: asOptionalString(resObj.actorUserId, '决议人 ID') } : {}),
        ...(asOptionalString(resObj.actorName, '决议人') ? { actorName: asOptionalString(resObj.actorName, '决议人') } : {}),
        via: asOptionalString(resObj.via, '决议渠道') ?? 'web',
        ...(asOptionalString(resObj.commandId, '命令 ID') ? { commandId: asOptionalString(resObj.commandId, '命令 ID') } : {}),
        resolvedAt: asOptionalString(resObj.resolvedAt, '决议时间') ?? '',
      }
    : undefined
  const details = data.details && typeof data.details === 'object' && !Array.isArray(data.details)
    ? (data.details as Record<string, unknown>)
    : {}
  return {
    id: asIdentifier(data.id, '交互 ID'),
    ...(caseStage ? { caseStage } : {}),
    ...(data.harnessQuestion === true ? { harnessQuestion: true } : {}),
    ...(data.configurationRequest === undefined ? {} : { configurationRequest }),
    ...(escalationReason ? { escalationReason } : {}),
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    subjectKind: asOptionalString(data.subjectKind, '主体类型') ?? 'session',
    subjectId: asOptionalString(data.subjectId, '主体 ID') ?? '',
    ...(asOptionalString(data.subjectName, '主体名称') ? { subjectName: asOptionalString(data.subjectName, '主体名称') } : {}),
    ...(requestRef ? { requestRef } : {}),
    ...(asOptionalString(data.workCaseId, '关联 Case') ? { workCaseId: asIdentifier(data.workCaseId, '关联 Case') } : {}),
    title: asOptionalString(data.title, '标题') ?? '待处理请求',
    summary: asOptionalString(data.summary, '摘要') ?? '',
    details,
    options,
    status,
    ...(resolution ? { resolution } : {}),
    version: data.version === undefined ? 1 : asNumber(data.version, '版本'),
    // A privilege decision must never inherit permissive defaults from older interaction payloads.
    canRespond: configuration
      ? data.canRespond === true && data.status === 'open' && data.subjectKind === 'session' && Boolean(data.title)
        && (data.scope === 'personal' || data.scope === 'project') && !data.resolution
      : data.canRespond === undefined ? status === 'open' : Boolean(data.canRespond),
    expiresAt: data.expiresAt === null ? null : asOptionalString(data.expiresAt, '过期时间'),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

function parseRespondOutcome(value: unknown): RespondInteractionOutcome {
  if (typeof value !== 'string') throw new MessageContractError('响应结果 outcome 缺失或格式无效。')
  const normalized = value.trim().toLowerCase()
  if ((respondInteractionOutcomes as readonly string[]).includes(normalized)) {
    return normalized as RespondInteractionOutcome
  }
  throw new MessageContractError(`不支持的响应结果 outcome：${value}`)
}

export function parseRespondInteractionResult(value: unknown): RespondInteractionResult {
  const data = asObject(value, '交互响应结果')
  const outcome = parseRespondOutcome(data.outcome)
  return {
    interaction: parseMessageInteraction(data.interaction),
    outcome,
    ...(asOptionalString(data.commandId, '命令 ID') ? { commandId: asOptionalString(data.commandId, '命令 ID') } : {}),
    ...(data.replayed === undefined ? {} : { replayed: Boolean(data.replayed) }),
    ...(asOptionalString(data.detail, '说明') ? { detail: asOptionalString(data.detail, '说明') } : {}),
  }
}

export function parseChannelSendRecord(value: unknown): ChannelSendRecord {
  const data = asObject(value, '渠道发送记录')
  const rawOp = asString(data.op ?? 'send', '操作').trim().toLowerCase()
  const op: 'send' | 'update' | 'reply' = rawOp === 'update' ? 'update' : rawOp === 'reply' ? 'reply' : 'send'
  const rawStatus = asString(data.status ?? 'succeeded', '发送状态').trim().toLowerCase()
  return {
    id: asIdentifier(data.id, '发送记录 ID'),
    channelId: asIdentifier(data.channelId, '渠道 ID'),
    ...(asOptionalString(data.channelName, '渠道名称') ? { channelName: asOptionalString(data.channelName, '渠道名称') } : {}),
    ...(asOptionalString(data.deliveryId, '投递 ID') ? { deliveryId: asOptionalString(data.deliveryId, '投递 ID') } : {}),
    ...(asOptionalString(data.interactionId, '交互 ID') ? { interactionId: asOptionalString(data.interactionId, '交互 ID') } : {}),
    op,
    ...(asOptionalString(data.providerMessageId, '外部消息 ID') ? { providerMessageId: asOptionalString(data.providerMessageId, '外部消息 ID') } : {}),
    contentVersion: data.contentVersion === undefined ? 1 : asNumber(data.contentVersion, '内容版本'),
    ...(asOptionalString(data.recipientRef, '接收对象') ? { recipientRef: asOptionalString(data.recipientRef, '接收对象') } : {}),
    status: rawStatus === 'failed' ? 'failed' : 'succeeded',
    ...(asOptionalString(data.lastError, '错误信息') ? { lastError: asOptionalString(data.lastError, '错误信息') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
  }
}

export function parseEventTrace(value: unknown): EventTraceResponse {
  const data = asObject(value, '事件链路追踪')
  return {
    rootEventId: asOptionalString(data.rootEventId, '根事件 ID') ?? '',
    events: data.events === undefined || data.events === null ? [] : asArray(data.events, '事件列表').map(parsePlatformEvent),
    deliveries: data.deliveries === undefined || data.deliveries === null ? [] : asArray(data.deliveries, '投递列表').map(parseEventDelivery),
    interactions: data.interactions === undefined || data.interactions === null ? [] : asArray(data.interactions, '交互列表').map(parseMessageInteraction),
    sends: data.sends === undefined || data.sends === null ? [] : asArray(data.sends, '渠道发送列表').map(parseChannelSendRecord),
  }
}

export function parseIdentityBinding(value: unknown): IdentityBinding {
  const data = asObject(value, '外部身份绑定')
  const rawProvider = asString(data.provider, '渠道类型').trim().toLowerCase()
  if (!(identityBindingProviders as readonly string[]).includes(rawProvider)) {
    throw new MessageContractError(`不支持的身份绑定渠道：${rawProvider}`)
  }
  return {
    id: asIdentifier(data.id, '绑定 ID'),
    provider: rawProvider as IdentityBindingProvider,
    ...(asOptionalString(data.appId, 'App ID') ? { appId: asOptionalString(data.appId, 'App ID') } : {}),
    externalId: asIdentifier(data.externalId, '外部身份 ID'),
    ...(asOptionalString(data.displayName, '显示名称') ? { displayName: asOptionalString(data.displayName, '显示名称') } : {}),
    userId: asOptionalString(data.userId, '用户 ID') ?? '',
    verifiedVia: asOptionalString(data.verifiedVia, '验证方式') ?? 'manual',
    ...(asOptionalString(data.verifiedAt, '验证时间') ? { verifiedAt: asOptionalString(data.verifiedAt, '验证时间') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
  }
}

export function parseIdentityBindingChallenge(value: unknown): IdentityBindingChallenge {
  const data = asObject(value, '身份绑定验证码挑战')
  const rawProvider = asString(data.provider ?? 'feishu', '渠道类型').trim().toLowerCase()
  if (!(identityBindingProviders as readonly string[]).includes(rawProvider)) {
    throw new MessageContractError(`不支持的身份绑定渠道：${rawProvider}`)
  }
  return {
    id: asIdentifier(data.id, '挑战 ID'),
    code: asIdentifier(data.code, '验证码'),
    provider: rawProvider as IdentityBindingProvider,
    ...(asOptionalString(data.appId, 'App ID') ? { appId: asOptionalString(data.appId, 'App ID') } : {}),
    ...(asOptionalString(data.channelId, '渠道 ID') ? { channelId: asOptionalString(data.channelId, '渠道 ID') } : {}),
    expiresAt: asOptionalString(data.expiresAt, '过期时间') ?? '',
  }
}

export function parseMessageBatchRun(value: unknown): MessageBatchRun {
  const data = asObject(value, '批量运行')
  const scopeRaw = asString(data.scope ?? 'personal', '范围').trim().toLowerCase()
  const scope: MessageScope = (messageScopes as readonly string[]).includes(scopeRaw) ? (scopeRaw as MessageScope) : 'personal'
  const rawSourceKind = asString(data.sourceKind ?? 'manual_items', '来源类型').trim().toLowerCase()
  const sourceKind: BatchRunSourceKind = (batchRunSourceKinds as readonly string[]).includes(rawSourceKind)
    ? (rawSourceKind as BatchRunSourceKind)
    : 'manual_items'
  const rawStatus = asString(data.status ?? 'running', '运行状态').trim().toLowerCase()
  const status: BatchRunStatus = (batchRunStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as BatchRunStatus)
    : 'running'
  const wbObj = data.writebackConfig && typeof data.writebackConfig === 'object' && !Array.isArray(data.writebackConfig)
    ? (data.writebackConfig as Record<string, unknown>)
    : undefined
  const writebackConfig: BatchWritebackConfig | undefined = wbObj
    ? {
        enabled: Boolean(wbObj.enabled),
        ...(asOptionalString(wbObj.statusColumnId, '状态列') ? { statusColumnId: asOptionalString(wbObj.statusColumnId, '状态列') } : {}),
        ...(asOptionalString(wbObj.outputColumnId, '输出列') ? { outputColumnId: asOptionalString(wbObj.outputColumnId, '输出列') } : {}),
        ...(asOptionalString(wbObj.errorColumnId, '错误列') ? { errorColumnId: asOptionalString(wbObj.errorColumnId, '错误列') } : {}),
      }
    : undefined
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  return {
    id: asIdentifier(data.id, '批量运行 ID'),
    scope,
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '批量运行名称'),
    sourceKind,
    ...(asOptionalString(data.sourceRef, '来源标识') ? { sourceRef: asOptionalString(data.sourceRef, '来源标识') } : {}),
    ...(asOptionalString(data.sourceName, '来源名称') ? { sourceName: asOptionalString(data.sourceName, '来源名称') } : {}),
    targetKind: asOptionalString(data.targetKind, '执行目标类型') ?? 'script',
    targetId: asOptionalString(data.targetId, '执行目标 ID') ?? '',
    ...(asOptionalString(data.targetName, '执行目标名称') ? { targetName: asOptionalString(data.targetName, '执行目标名称') } : {}),
    status,
    maxConcurrency: typeof data.maxConcurrency === 'number' && Number.isFinite(data.maxConcurrency) ? data.maxConcurrency : 1,
    totalItems: count(data.totalItems),
    pendingItems: count(data.pendingItems),
    runningItems: count(data.runningItems),
    succeededItems: count(data.succeededItems),
    failedItems: count(data.failedItems),
    conflictItems: count(data.conflictItems),
    canceledItems: count(data.canceledItems),
    ...(writebackConfig ? { writebackConfig } : {}),
    ...(asOptionalString(data.summaryRouteId, '汇总路由') ? { summaryRouteId: asOptionalString(data.summaryRouteId, '汇总路由') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
    finishedAt: data.finishedAt === null ? null : asOptionalString(data.finishedAt, '完成时间'),
  }
}

export function parseMessageWorkItem(value: unknown): MessageWorkItem {
  const data = asObject(value, '批量执行项')
  const rawStatus = asString(data.status ?? 'pending', '执行项状态').trim().toLowerCase()
  const status: BatchWorkItemStatus = (batchWorkItemStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as BatchWorkItemStatus)
    : 'pending'
  const rawWb = asString(data.writebackStatus ?? 'none', '回写状态').trim().toLowerCase()
  const writebackStatus: BatchWritebackStatus = (batchWritebackStatuses as readonly string[]).includes(rawWb)
    ? (rawWb as BatchWritebackStatus)
    : 'none'
  return {
    id: asIdentifier(data.id, '执行项 ID'),
    runId: asIdentifier(data.runId, '批量运行 ID'),
    itemKey: asString(data.itemKey ?? data.id, '条目键'),
    status,
    attempts: typeof data.attempts === 'number' && Number.isFinite(data.attempts) ? data.attempts : 0,
    ...(data.inputSnapshot === undefined ? {} : { inputSnapshot: data.inputSnapshot }),
    ...(asOptionalString(data.resultRef, '结果引用') ? { resultRef: asOptionalString(data.resultRef, '结果引用') } : {}),
    ...(asOptionalString(data.outputSummary, '输出摘要') ? { outputSummary: asOptionalString(data.outputSummary, '输出摘要') } : {}),
    writebackStatus,
    ...(asOptionalString(data.lastError, '错误信息') ? { lastError: asOptionalString(data.lastError, '错误信息') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
  }
}

export function parseEmailActionPreview(value: unknown): EmailActionPreview {
  const data = asObject(value, '邮件操作预览')
  return {
    interaction: parseMessageInteraction(data.interaction),
    optionId: asIdentifier(data.optionId, '选项 ID'),
    optionName: asString(data.optionName ?? data.optionId, '选项名称'),
    expiresAt: data.expiresAt === null ? null : asOptionalString(data.expiresAt, '过期时间'),
    canConfirm: data.canConfirm === undefined ? true : Boolean(data.canConfirm),
  }
}

export function parseEmailActionConfirmResult(value: unknown): EmailActionConfirmResult {
  const data = asObject(value, '邮件操作确认结果')
  const outcome = parseRespondOutcome(data.outcome)
  return {
    interaction: parseMessageInteraction(data.interaction),
    outcome,
    ...(asOptionalString(data.detail, '说明') ? { detail: asOptionalString(data.detail, '说明') } : {}),
  }
}

export function buildChannelHookUrl(origin: string, channel: Pick<MessageChannel, 'id' | 'webhookPath'>): string {
  const base = origin.replace(/\/+$/, '')
  const path = channel.webhookPath || `/api/v1/hooks/${encodeURIComponent(channel.id)}`
  return `${base}${path.startsWith('/') ? path : `/${path}`}`
}
