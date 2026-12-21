import { createContractValidators } from './shared/contract-validators'

export const kernelScopes = ['personal', 'project', 'system'] as const
export type KernelScope = (typeof kernelScopes)[number]

export const kernelScopeLabels: Record<KernelScope, string> = {
  personal: '个人空间',
  project: '项目空间',
  system: '系统全局',
}

export type ScopeRef = {
  scope: KernelScope
  id?: string
}

export type VersionedRef = {
  id: string
  version: number
}

export type ActorRef = {
  kind: string
  id: string
}

export type ExecutionRef = {
  caseId: string
  nodeId: string
  machineId: string
  instanceId: string
  externalId: string
  attempt: number
  leaseEpoch: number
}

export const caseStatuses = [
  'queued',
  'running',
  'waiting_human',
  'waiting_decision',
  'waiting_dependencies',
  'observing',
  'blocked',
  'succeeded',
  'failed',
  'canceled',
] as const
export type CaseStatus = (typeof caseStatuses)[number]

export const caseStatusLabels: Record<CaseStatus, string> = {
  queued: '排队中',
  running: '执行中',
  waiting_human: '待确认',
  waiting_decision: '待确认',
  waiting_dependencies: '等待依赖',
  observing: '观察中',
  blocked: '已阻塞',
  succeeded: '已完成',
  failed: '已失败',
  canceled: '已取消',
}

export const terminalCaseStatuses: readonly CaseStatus[] = ['succeeded', 'failed', 'canceled']

export function isTerminalCaseStatus(status: CaseStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'canceled'
}

export const caseQueueReasonLabels: Record<string, string> = {
  no_capacity: '暂无空闲执行容量',
  no_eligible_machine: '暂无满足条件的在线机器',
  no_eligible_account: '暂无可用账号额度',
  resource_busy: '等待独占资源释放',
  awaiting_parent_merge: '等待父事项汇流合并',
  wake_budget: '已达每小时唤醒预算上限',
  human_takeover: '已转交人工接管',
  loop_limit: '已达最大循环轮次上限',
  route_coalesce: '等待聚合窗口唤醒',
  waiting_route_wake: '等待路由聚合唤醒',
  route: '等待路由聚合唤醒',
  waiting_children: '等待子事项完成',
  children: '等待子事项完成',
  no_children: '尚未创建子事项，需人工确认',
  child_failed: '存在子事项执行失败，需人工处理',
  dependencies: '等待前置依赖完成',
  merge_conflict: '自动解冲突已达上限，转人工处理',
  missing_acceptance: '缺少验收确认，已暂停',
  stopping: '正在停止执行',
}

export function caseQueueReasonLabel(reason?: string): string {
  if (!reason) return ''
  const trimmed = reason.trim()
  if (!trimmed) return ''
  if (trimmed in caseQueueReasonLabels) return caseQueueReasonLabels[trimmed]
  if (trimmed.startsWith('queued:')) {
    const sub = trimmed.slice('queued:'.length)
    if (sub in caseQueueReasonLabels) return caseQueueReasonLabels[sub]
  }
  return trimmed
}

export type ProtocolNode = { id: string; kind: string; mode?: string; next?: Record<string, string> }

export type CaseCard = {
  protocolNodes?: ProtocolNode[]
  dependsOn?: string[]
  childCount?: number
  id: string
  title: string
  scope: ScopeRef
  status: CaseStatus
  nodeId: string
  attempt: number
  queueReason: string
  parentCaseId?: string
  lastSeq: number
  updatedAt: string
  sourceSessionId?: string
  integrationBranch?: string
  candidateCommit?: string
  mergedBackCommit?: string
  mergedBackBranch?: string
}

export type Case = CaseCard

export type DecisionEvidence = {
  seq: number
  kind: string
  label: string
  value: unknown
}

export type DecisionOption = {
  id: string
  label: string
  description: string
}

export type DecisionPacket = {
  id: string
  caseId: string
  attempt: number
  nodeId: string
  expectedSeq: number
  reason: string
  facts: DecisionEvidence[]
  options: DecisionOption[]
  status: string
}

export type CaseNodeMetrics = {
  caseId: string
  durationMs: number
  active: boolean
  attempt: number
  loops: number
  maxLoops: number
  sessionCount: number
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  totalTokens: number
}

export type CaseTreeMetrics = {
  self: CaseNodeMetrics
  tree: CaseNodeMetrics
  byCase?: Record<string, CaseNodeMetrics>
}

export type CaseDetailResponse = {
  protocolNodes?: ProtocolNode[]
  case: CaseCard
  protocolId: string
  protocolHash: string
  configVersion: number
  children: CaseCard[]
  dependsOn: string[]
  decisionPacket?: DecisionPacket
  integrationBranch?: string
  candidateCommit?: string
  mergedBackCommit?: string
  mergedBackBranch?: string
  metrics?: CaseTreeMetrics
}

export type CaseFact = {
  kind: string
  nodeId: string
  executionRef?: ExecutionRef
  subjectCommit?: string
  values: Record<string, unknown>
}

export type CaseClaimFinding = {
  path: string
  line?: number
  message: string
}

export type CaseClaim = {
  summary: string
  candidateCommit?: string
  findings?: CaseClaimFinding[]
}

export type CaseEvent = {
  caseId: string
  seq: number
  attempt: number
  leaseEpoch?: number
  type: string
  idempotencyKey: string
  payloadHash: string
  actor: ActorRef
  payload: unknown
  recordedAt: string
}

export type CaseEventsResponse = {
  items: CaseEvent[]
  nextAfterSeq: number
}

export type CaseListResponse = {
  items: CaseCard[]
  nextCursor: string
}

export type ListCasesParams = {
  allLevels?: boolean
  scope: KernelScope
  scopeId?: string
  status?: CaseStatus | string
  parentCaseId?: string
  cursor?: string
  limit?: number
}

export type CreateCaseInput = {
  scope: ScopeRef
  protocolId: string
  title: string
  objective: string
  workspaceId?: string
  overrides?: Record<string, Record<string, unknown>>
}

export type HandoffChildPlan = {
  key: string
  title: string
  objective: string
  protocolId: string
  dependsOn?: string[]
  children?: HandoffChildPlan[]
}

export type HandoffCaseInput = {
  proposalId?: string
  children?: HandoffChildPlan[]
  scope: ScopeRef
  protocolId: string
  title: string
  objective: string
  sessionId: string
  workspaceId?: string
  overrides?: Record<string, Record<string, unknown>>
}

export type CreateChildCaseInput = {
  childKey: string
  protocolId: string
  title: string
  objective: string
  dependsOn: string[]
  overrides?: Record<string, Record<string, unknown>>
}

export type DecideCaseInput = {
  packetId: string
  expectedSeq: number
  optionId: string
  comment?: string
}

export type CaseActionResult = {
  caseId: string
  seq: number
  status: CaseStatus
}

export type CaseTakeoverResult = CaseActionResult & {
  workspaceId?: string
  branch?: string
  candidate?: string
}

export type CaseMergeBackResult = {
  merged: boolean
  alreadyMerged?: boolean
  caseId?: string
  workspaceId?: string
  branch?: string
  targetBranch?: string
  beforeHead?: string
  headCommit?: string
  candidateCommit?: string
  strategy?: string
}

export const automationDiscoverKinds = [
  'machines',
  'harnesses',
  'models',
  'accountPools',
  'scripts',
  'skills',
  'mcp',
  'knowledge',
  'tables',
  'storage',
  'channels',
  'profiles',
  'protocols',
  'routes',
  'projects',
] as const
export type AutomationDiscoverKind = (typeof automationDiscoverKinds)[number]

export const automationDiscoverKindLabels: Record<AutomationDiscoverKind, string> = {
  machines: '机器节点',
  harnesses: '执行引擎',
  models: '可用模型',
  accountPools: '账号池',
  scripts: '托管脚本',
  skills: '技能',
  mcp: '扩展工具',
  knowledge: '知识库',
  tables: '数据表格',
  storage: '文件存储',
  channels: '消息渠道',
  profiles: '岗位模板',
  protocols: '自动化协议',
  routes: '触发路由',
  projects: '项目列表',
}

export type AutomationInventoryItem = {
  id: string
  name: string
  version?: number
  attributes: Record<string, unknown>
}

export type ProtocolAutonomy = 'L0' | 'L1' | 'L2'

export const protocolAutonomyLabels: Record<ProtocolAutonomy, string> = {
  L0: 'L0 · 只读自动',
  L1: 'L1 · 需人工审批',
  L2: 'L2 · 自主执行',
}

export type ProtocolDiscoverAttributes = {
  autonomy?: string
  requiresWorkspace?: boolean
}

export type ScriptDiscoverAttributes = {
  casePurpose?: '' | 'read_only' | 'isolated_write' | 'scoped_write'
  caseMetrics: string[]
  execMode?: string
  runtime?: string
}

export type MachineDiscoverAttributes = {
  caseLabels: string[]
  os?: string
  harnesses: string[]
  online?: boolean
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    let text = ''
    if (typeof item === 'string') {
      text = item.trim()
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const candidate = (item as Record<string, unknown>).id ?? (item as Record<string, unknown>).name
      if (typeof candidate === 'string') text = candidate.trim()
    }
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

export function extractProtocolAttributes(attrs?: Record<string, unknown>): ProtocolDiscoverAttributes {
  if (!attrs) return {}
  const autonomy = typeof attrs.autonomy === 'string' && attrs.autonomy.trim() ? attrs.autonomy.trim() : undefined
  const requiresWorkspace = typeof attrs.requiresWorkspace === 'boolean' ? attrs.requiresWorkspace : undefined
  return {
    ...(autonomy ? { autonomy } : {}),
    ...(requiresWorkspace !== undefined ? { requiresWorkspace } : {}),
  }
}

export function extractScriptAttributes(attrs?: Record<string, unknown>): ScriptDiscoverAttributes {
  if (!attrs) return { caseMetrics: [] }
  const rawPurpose = typeof attrs.casePurpose === 'string' ? attrs.casePurpose.trim() : ''
  const casePurpose =
    rawPurpose === 'read_only' || rawPurpose === 'isolated_write' || rawPurpose === 'scoped_write'
      ? rawPurpose
      : rawPurpose === ''
        ? ''
        : undefined
  const caseMetrics = readStringList(attrs.caseMetrics)
  const execMode = typeof attrs.execMode === 'string' && attrs.execMode.trim() ? attrs.execMode.trim() : undefined
  const runtime = typeof attrs.runtime === 'string' && attrs.runtime.trim() ? attrs.runtime.trim() : undefined
  return {
    ...(casePurpose !== undefined ? { casePurpose } : {}),
    caseMetrics,
    ...(execMode ? { execMode } : {}),
    ...(runtime ? { runtime } : {}),
  }
}

export function extractMachineAttributes(attrs?: Record<string, unknown>): MachineDiscoverAttributes {
  if (!attrs) return { caseLabels: [], harnesses: [] }
  const caseLabels = readStringList(attrs.caseLabels)
  const os = typeof attrs.os === 'string' && attrs.os.trim() ? attrs.os.trim() : undefined
  const harnesses = readStringList(attrs.harnesses)
  const online = typeof attrs.online === 'boolean' ? attrs.online : undefined
  return {
    caseLabels,
    ...(os ? { os } : {}),
    harnesses,
    ...(online !== undefined ? { online } : {}),
  }
}

export type AutomationInventory = {
  scope: ScopeRef
  configVersion: number
  items: AutomationInventoryItem[]
  nextCursor: string
  disabledKinds: string[]
}

export type AutomationRepoImport = {
  workspaceId: string
  commit: string
  path: string
}

export type AutomationChangeSet = {
  profiles?: Record<string, unknown>[]
  protocols?: Record<string, unknown>[]
  routes?: Record<string, unknown>[]
  repoImports?: AutomationRepoImport[]
  remove?: {
    profiles?: string[]
    protocols?: string[]
    routes?: string[]
  }
}

export type AutomationDraftInput = {
  scope: ScopeRef
  baseVersion: number
  changes: AutomationChangeSet
}

export type AutomationSummaryCard = {
  changes: string[]
  triggers: string[]
  effects: string[]
}

export type AutomationIssue = {
  path: string
  code: string
  message: string
}

export type AutomationValidation = {
  valid: boolean
  candidateHash: string
  issues: AutomationIssue[]
  summary: AutomationSummaryCard
}

export type AutomationDryRunHistory = {
  sourceId: string
  from: string
  to: string
}

export type AutomationDryRunTrigger = {
  eventId: string
  eventType: string
  recordedAt: string
  sourceId: string
  subjectId?: string
  originRef?: string
  severity: string
}

export type AutomationDryRunOutcome = {
  nodeId: string
  visit: number
  kind: string
  value: unknown
}

export type AutomationDryRunInput = {
  scope: ScopeRef
  baseVersion: number
  changes: AutomationChangeSet
  history?: AutomationDryRunHistory
  simulation?: { events: AutomationDryRunTrigger[] }
  outcomes?: AutomationDryRunOutcome[]
}

export type AutomationTraceEntry = {
  caseId: string
  nodeId: string
  kind: string
  provenance: string
  recordedAt: string
}

export type AutomationSimulation = {
  candidateHash: string
  matched: number
  created: number
  merged: number
  trace: AutomationTraceEntry[]
  stops: AutomationTraceEntry[]
  simulated: boolean
}

export const automationDraftStatuses = ['pending', 'approved', 'rejected'] as const
export type AutomationDraftStatus = (typeof automationDraftStatuses)[number]

export const automationDraftStatusLabels: Record<AutomationDraftStatus, string> = {
  pending: '待审批',
  approved: '已批准发布',
  rejected: '已拒绝',
}

export type AutomationDraft = {
  draftId: string
  baseVersion: number
  candidateHash: string
  status: AutomationDraftStatus
  summaryCard: AutomationSummaryCard
}

export type AutomationDraftDetail = AutomationDraft & {
  candidate: Record<string, unknown>
}

export type AutomationDraftListResponse = {
  items: AutomationDraft[]
  nextCursor: string
}

export type AutomationDraftDecisionInput = {
  candidateHash: string
  expectedVersion: number
  optionId: 'approve' | 'reject'
}

export type AutomationManifest = {
  profiles: Record<string, number>
  protocols: Record<string, number>
  routes: Record<string, Record<string, unknown>>
}

export type AutomationReleaseRecord = {
  version: number
  rollbackOf?: number | null
  approvedBy: string
  recordedAt: string
  manifest: AutomationManifest
}

export type AutomationReleaseListResponse = {
  items: AutomationReleaseRecord[]
  nextCursor: string
}

export type AutomationReleaseResult = {
  version: number
  rollbackOf?: number | null
  candidateHash: string
}

export type AutomationRollbackInput = {
  scope: ScopeRef
  expectedVersion: number
  targetVersion: number
}

export type VisibleProject = {
  projectId: string
  name: string
  writable: boolean
}

export type CaseDelegationInput = {
  projectId: string
  protocolId: string
  title: string
  objective: string
  workspaceId?: string
}

export type CaseDelegationResult = {
  caseId: string
  projectId: string
  inboxRef: string
}

export type CaseInboxEntry = {
  caseId: string
  lastSeq: number
  readSeq: number
  case: CaseCard
}

export type CaseInboxListResponse = {
  items: CaseInboxEntry[]
  nextCursor: string
}

export type UpdateMachineCaseLabelsInput = {
  expectedVersion: number
  caseLabels: string[]
}

export const residentAutomationScopes = ['project_delegate', 'automation_config'] as const
export type ResidentAutomationScope = (typeof residentAutomationScopes)[number]

export const residentAutomationScopeLabels: Record<ResidentAutomationScope, string> = {
  project_delegate: '允许查询项目、转交需求及委派后台事项',
  automation_config: '允许起草与预演自动化配置',
}

export class KernelContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KernelContractError'
  }
}

const {
  asObject,
  asString,
  asOptionalString,
  asIdentifier,
  asSafeInteger,
  asNonNegativeInt,
  asBoolean,
  asArray,
  asOneOf,
} = createContractValidators((message) => new KernelContractError(message))

function asStringArray(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return []
  return asArray(value, label).map((item) => asString(item, label))
}

function asPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined || value === null) return {}
  return asObject(value, label)
}

export function parseScopeRef(value: unknown): ScopeRef {
  const data = asObject(value, '作用域')
  const scope = asOneOf(data.scope, kernelScopes, '作用域类型')
  const id = asOptionalString(data.id, '作用域标识')
  return id ? { scope, id } : { scope }
}

function protocolFields(data: Record<string, unknown>) {
  if (data.protocolNodes == null) return {}
  const protocolNodes = asArray(data.protocolNodes, '协议节点').map((value) => {
    const node = asObject(value, '协议节点')
    const mode = asOptionalString(node.mode, '节点模式')
    return {
      id: asIdentifier(node.id, '节点 ID'),
      kind: asString(node.kind, '节点类型'),
      ...(mode ? { mode } : {}),
      ...(node.next == null ? {} : {
        next: Object.fromEntries(Object.entries(asObject(node.next, '后继节点')).map(([key, id]) => [key, asString(id, '后继节点 ID')])),
      }),
    }
  })
  return { protocolNodes }
}

export function parseProposalRequest(value: unknown): Omit<HandoffCaseInput, 'sessionId'> {
  function fields(data: Record<string, unknown>) {
    return {
      title: asString(data.title, '事项标题'),
      objective: asString(data.objective, '事项目标'),
      protocolId: asIdentifier(data.protocolId, '协议 ID'),
      ...(data.children == null ? {} : { children: asArray(data.children, '子事项').map(child) }),
    }
  }
  function child(value: unknown): HandoffChildPlan {
    const data = asObject(value, '子事项')
    return {
      ...fields(data),
      key: asIdentifier(data.key, '里程碑标识'),
      ...(data.dependsOn == null ? {} : { dependsOn: asStringArray(data.dependsOn, '里程碑依赖') }),
    }
  }
  const data = asObject(value, '事项提案')
  const workspaceId = asOptionalString(data.workspaceId, '工作区')
  return { ...fields(data), scope: parseScopeRef(data.scope), ...(workspaceId ? { workspaceId } : {}) }
}

export function parseCaseCard(value: unknown): CaseCard {
  const data = asObject(value, '事项卡片')
  const parentCaseId = asOptionalString(data.parentCaseId, '父事项标识')
  const sourceSessionId = asOptionalString(data.sourceSessionId, '来源会话标识')
  const integrationBranch = asOptionalString(data.integrationBranch, '集成分支')
  const candidateCommit =
    asOptionalString(data.candidateCommit, '候选提交') ?? asOptionalString(data.candidate, '候选提交')
  const mergedBackCommit = asOptionalString(data.mergedBackCommit, '已合回提交')
  const mergedBackBranch = asOptionalString(data.mergedBackBranch, '已合回分支')
  return {
    id: asIdentifier(data.id, '事项标识'),
    title: asString(data.title, '事项标题'),
    scope: parseScopeRef(data.scope),
    status: asOneOf(data.status, caseStatuses, '事项状态'),
    nodeId: asOptionalString(data.nodeId, '当前节点') ?? '',
    attempt: data.attempt === undefined || data.attempt === null ? 1 : asNonNegativeInt(data.attempt, '执行轮次'),
    queueReason: asOptionalString(data.queueReason, '排队原因') ?? '',
    ...protocolFields(data),
    ...(data.dependsOn == null ? {} : { dependsOn: asStringArray(data.dependsOn, '事项依赖') }),
    ...(data.childCount == null ? {} : { childCount: asNonNegativeInt(data.childCount, '子事项数量') }),
    ...(parentCaseId ? { parentCaseId } : {}),
    lastSeq: data.lastSeq === undefined || data.lastSeq === null ? 0 : asNonNegativeInt(data.lastSeq, '最新序号'),
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
    ...(sourceSessionId ? { sourceSessionId } : {}),
    ...(integrationBranch ? { integrationBranch } : {}),
    ...(candidateCommit ? { candidateCommit } : {}),
    ...(mergedBackCommit ? { mergedBackCommit } : {}),
    ...(mergedBackBranch ? { mergedBackBranch } : {}),
  }
}

export function parseCaseListResponse(value: unknown): CaseListResponse {
  const data = asObject(value, '事项列表')
  const rawItems = data.items === undefined || data.items === null ? [] : asArray(data.items, '事项条目')
  return {
    items: rawItems.map(parseCaseCard),
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
  }
}

export function parseDecisionPacket(value: unknown): DecisionPacket {
  const data = asObject(value, '人工决策包')
  const facts = data.facts === undefined || data.facts === null
    ? []
    : asArray(data.facts, '受信事实列表').map((entry) => {
        const item = asObject(entry, '受信事实')
        return {
          seq: asNonNegativeInt(item.seq, '事实序号'),
          kind: asString(item.kind, '事实类型'),
          label: asString(item.label, '事实说明'),
          value: item.value,
        }
      })
  const options = data.options === undefined || data.options === null
    ? []
    : asArray(data.options, '决策选项列表').map((entry) => {
        const item = asObject(entry, '决策选项')
        return {
          id: asIdentifier(item.id, '选项标识'),
          label: asString(item.label, '选项名称'),
          description: asOptionalString(item.description, '选项说明') ?? '',
        }
      })
  return {
    id: asIdentifier(data.id, '决策包标识'),
    caseId: asIdentifier(data.caseId, '事项标识'),
    attempt: asNonNegativeInt(data.attempt, '轮次'),
    nodeId: asOptionalString(data.nodeId, '节点标识') ?? '',
    expectedSeq: asNonNegativeInt(data.expectedSeq, '期望序号'),
    reason: asOptionalString(data.reason, '决策原因') ?? '',
    facts,
    options,
    status: asOptionalString(data.status, '决策状态') ?? 'pending',
  }
}

function parseCaseNodeMetrics(value: unknown): CaseNodeMetrics {
  const data = asObject(value, '事项指标')
  return {
    caseId: asIdentifier(data.caseId, '事项标识'),
    durationMs: data.durationMs === undefined || data.durationMs === null ? 0 : asNonNegativeInt(data.durationMs, '事项耗时'),
    active: typeof data.active === 'boolean' ? data.active : false,
    attempt: data.attempt === undefined || data.attempt === null ? 1 : asNonNegativeInt(data.attempt, '执行轮次'),
    loops: data.loops === undefined || data.loops === null ? 0 : asNonNegativeInt(data.loops, '重试次数'),
    maxLoops: data.maxLoops === undefined || data.maxLoops === null ? 0 : asNonNegativeInt(data.maxLoops, '重试上限'),
    sessionCount: data.sessionCount === undefined || data.sessionCount === null ? 0 : asNonNegativeInt(data.sessionCount, '会话数'),
    inputTokens: data.inputTokens === undefined || data.inputTokens === null ? 0 : asNonNegativeInt(data.inputTokens, '输入 Token'),
    cachedTokens: data.cachedTokens === undefined || data.cachedTokens === null ? 0 : asNonNegativeInt(data.cachedTokens, '缓存 Token'),
    outputTokens: data.outputTokens === undefined || data.outputTokens === null ? 0 : asNonNegativeInt(data.outputTokens, '输出 Token'),
    totalTokens: data.totalTokens === undefined || data.totalTokens === null ? 0 : asNonNegativeInt(data.totalTokens, '总 Token'),
  }
}

function parseCaseTreeMetrics(value: unknown): CaseTreeMetrics {
  const data = asObject(value, '事项树指标')
  const byCaseRaw = data.byCase === undefined || data.byCase === null ? {} : asObject(data.byCase, '子项指标映射')
  const byCase: Record<string, CaseNodeMetrics> = {}
  for (const [key, entry] of Object.entries(byCaseRaw)) {
    byCase[key] = parseCaseNodeMetrics(entry)
  }
  return {
    self: parseCaseNodeMetrics(data.self),
    tree: parseCaseNodeMetrics(data.tree),
    byCase,
  }
}

export function parseCaseDetailResponse(value: unknown): CaseDetailResponse {
  const data = asObject(value, '事项详情')
  const childrenRaw = data.children === undefined || data.children === null ? [] : asArray(data.children, '子事项列表')
  const dependsOn = asStringArray(data.dependsOn, '依赖列表')
  const integrationBranch = asOptionalString(data.integrationBranch, '集成分支')
  const candidateCommit =
    asOptionalString(data.candidateCommit, '候选提交') ?? asOptionalString(data.candidate, '候选提交')
  const mergedBackCommit = asOptionalString(data.mergedBackCommit, '合回提交')
  const mergedBackBranch = asOptionalString(data.mergedBackBranch, '合回分支')
  return {
    ...protocolFields(data),
    case: parseCaseCard(data.case),
    protocolId: asString(data.protocolId, '协议标识'),
    protocolHash: asOptionalString(data.protocolHash, '协议摘要') ?? '',
    configVersion: data.configVersion === undefined || data.configVersion === null ? 0 : asNonNegativeInt(data.configVersion, '配置版本'),
    children: childrenRaw.map(parseCaseCard),
    dependsOn,
    ...(data.decisionPacket === undefined || data.decisionPacket === null ? {} : { decisionPacket: parseDecisionPacket(data.decisionPacket) }),
    ...(integrationBranch ? { integrationBranch } : {}),
    ...(candidateCommit ? { candidateCommit } : {}),
    ...(mergedBackCommit ? { mergedBackCommit } : {}),
    ...(mergedBackBranch ? { mergedBackBranch } : {}),
    ...(data.metrics === undefined || data.metrics === null ? {} : { metrics: parseCaseTreeMetrics(data.metrics) }),
  }
}

export function parseCaseEvent(value: unknown): CaseEvent {
  const data = asObject(value, '事项事件')
  const actorObj = data.actor === undefined || data.actor === null ? {} : asObject(data.actor, '执行主体')
  const leaseEpoch = data.leaseEpoch === undefined || data.leaseEpoch === null
    ? undefined
    : asNonNegativeInt(data.leaseEpoch, '租约代次')
  return {
    caseId: asIdentifier(data.caseId, '事项标识'),
    seq: asNonNegativeInt(data.seq, '事件序号'),
    attempt: data.attempt === undefined || data.attempt === null ? 1 : asNonNegativeInt(data.attempt, '执行轮次'),
    ...(leaseEpoch === undefined ? {} : { leaseEpoch }),
    type: asString(data.type, '事件类型'),
    idempotencyKey: asOptionalString(data.idempotencyKey, '幂等键') ?? '',
    payloadHash: asOptionalString(data.payloadHash, '载荷摘要') ?? '',
    actor: {
      kind: asOptionalString(actorObj.kind, '主体类型') ?? 'system',
      id: asOptionalString(actorObj.id, '主体标识') ?? '',
    },
    payload: data.payload,
    recordedAt: asOptionalString(data.recordedAt, '记录时间') ?? '',
  }
}

export function parseCaseEventsResponse(value: unknown): CaseEventsResponse {
  const data = asObject(value, '事项事件列表')
  const items = data.items === undefined || data.items === null ? [] : asArray(data.items, '事件条目').map(parseCaseEvent)
  return {
    items,
    nextAfterSeq: data.nextAfterSeq === undefined || data.nextAfterSeq === null ? 0 : asNonNegativeInt(data.nextAfterSeq, '下一序号'),
  }
}

export function parseCaseActionResult(value: unknown): CaseActionResult {
  const data = asObject(value, '事项操作结果')
  return {
    caseId: asIdentifier(data.caseId, '事项标识'),
    seq: asNonNegativeInt(data.seq, '事件序号'),
    status: asOneOf(data.status, caseStatuses, '事项状态'),
  }
}

export function parseCaseTakeoverResult(value: unknown): CaseTakeoverResult {
  const base = parseCaseActionResult(value)
  const data = asObject(value, '人工接管结果')
  const workspaceId = asOptionalString(data.workspaceId, '工作区标识')
  const branch = asOptionalString(data.branch, '分支名称')
  const candidate = asOptionalString(data.candidate, '候选提交')
  return {
    ...base,
    ...(workspaceId ? { workspaceId } : {}),
    ...(branch ? { branch } : {}),
    ...(candidate ? { candidate } : {}),
  }
}

export function parseCaseMergeBackResult(value: unknown): CaseMergeBackResult {
  const data = asObject(value, '合回工作区结果')
  const caseId = asOptionalString(data.caseId, '事项标识')
  const workspaceId = asOptionalString(data.workspaceId, '工作区标识')
  const branch = asOptionalString(data.branch, '分支名称')
  const targetBranch = asOptionalString(data.targetBranch, '目标分支')
  const beforeHead = asOptionalString(data.beforeHead, '合回前提交')
  const headCommit = asOptionalString(data.headCommit, '合回后提交')
  const candidateCommit = asOptionalString(data.candidateCommit, '候选提交')
  const strategy = asOptionalString(data.strategy, '合回策略')
  return {
    merged: asBoolean(data.merged, '是否已合回'),
    ...(data.alreadyMerged === undefined || data.alreadyMerged === null
      ? {}
      : { alreadyMerged: asBoolean(data.alreadyMerged, '是否重复合回') }),
    ...(caseId ? { caseId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(branch ? { branch } : {}),
    ...(targetBranch ? { targetBranch } : {}),
    ...(beforeHead ? { beforeHead } : {}),
    ...(headCommit ? { headCommit } : {}),
    ...(candidateCommit ? { candidateCommit } : {}),
    ...(strategy ? { strategy } : {}),
  }
}

export function parseSummaryCard(value: unknown): AutomationSummaryCard {
  if (value === undefined || value === null) return { changes: [], triggers: [], effects: [] }
  const data = asObject(value, '变更摘要')
  return {
    changes: asStringArray(data.changes, '变更项'),
    triggers: asStringArray(data.triggers, '触发范围'),
    effects: asStringArray(data.effects, '影响说明'),
  }
}

export function parseAutomationInventory(value: unknown): AutomationInventory {
  const data = asObject(value, '自动化资产清单')
  const rawItems = data.items === undefined || data.items === null ? [] : asArray(data.items, '资产条目')
  const items: AutomationInventoryItem[] = rawItems.map((entry) => {
    const obj = asObject(entry, '资产条目')
    const version = obj.version === undefined || obj.version === null ? undefined : asSafeInteger(obj.version, '资产版本', 0)
    return {
      id: asIdentifier(obj.id, '资产标识'),
      name: asOptionalString(obj.name, '资产名称') ?? asString(obj.id, '资产标识'),
      ...(version === undefined ? {} : { version }),
      attributes: asPlainRecord(obj.attributes, '资产属性'),
    }
  })
  return {
    scope: parseScopeRef(data.scope),
    configVersion: data.configVersion === undefined || data.configVersion === null ? 0 : asNonNegativeInt(data.configVersion, '配置版本'),
    items,
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
    disabledKinds: asStringArray(data.disabledKinds, '未启用能力'),
  }
}

export function parseAutomationValidation(value: unknown): AutomationValidation {
  const data = asObject(value, '配置校验结果')
  const issues = data.issues === undefined || data.issues === null
    ? []
    : asArray(data.issues, '问题列表').map((entry) => {
        const item = asObject(entry, '校验问题')
        return {
          path: asOptionalString(item.path, '问题路径') ?? '',
          code: asOptionalString(item.code, '问题代码') ?? '',
          message: asString(item.message, '问题说明'),
        }
      })
  return {
    valid: asBoolean(data.valid, '校验是否通过'),
    candidateHash: asOptionalString(data.candidateHash, '候选摘要') ?? '',
    issues,
    summary: parseSummaryCard(data.summary),
  }
}

function parseTraceEntry(value: unknown): AutomationTraceEntry {
  const data = asObject(value, '模拟轨迹项')
  return {
    caseId: asOptionalString(data.caseId, '模拟事项标识') ?? '',
    nodeId: asOptionalString(data.nodeId, '节点标识') ?? '',
    kind: asString(data.kind, '轨迹类型'),
    provenance: asOptionalString(data.provenance, '来源标记') ?? '',
    recordedAt: asOptionalString(data.recordedAt, '记录时间') ?? '',
  }
}

export function parseAutomationSimulation(value: unknown): AutomationSimulation {
  const data = asObject(value, '预演模拟结果')
  return {
    candidateHash: asOptionalString(data.candidateHash, '候选摘要') ?? '',
    matched: data.matched === undefined ? 0 : asNonNegativeInt(data.matched, '命中数'),
    created: data.created === undefined ? 0 : asNonNegativeInt(data.created, '新建数'),
    merged: data.merged === undefined ? 0 : asNonNegativeInt(data.merged, '合并数'),
    trace: data.trace === undefined || data.trace === null ? [] : asArray(data.trace, '执行轨迹').map(parseTraceEntry),
    stops: data.stops === undefined || data.stops === null ? [] : asArray(data.stops, '停靠点').map(parseTraceEntry),
    simulated: data.simulated === undefined ? true : asBoolean(data.simulated, '模拟标记'),
  }
}

export function parseAutomationDraft(value: unknown): AutomationDraft {
  const data = asObject(value, '自动化草案')
  return {
    draftId: asIdentifier(data.draftId, '草案标识'),
    baseVersion: asNonNegativeInt(data.baseVersion, '基线版本'),
    candidateHash: asString(data.candidateHash, '候选摘要'),
    status: asOneOf(data.status, automationDraftStatuses, '草案状态'),
    summaryCard: parseSummaryCard(data.summaryCard),
  }
}

export function parseAutomationDraftDetail(value: unknown): AutomationDraftDetail {
  const base = parseAutomationDraft(value)
  const data = asObject(value, '草案详情')
  return {
    ...base,
    candidate: asPlainRecord(data.candidate, '候选配置'),
  }
}

export function parseAutomationDraftListResponse(value: unknown): AutomationDraftListResponse {
  const data = asObject(value, '草案列表')
  const items = data.items === undefined || data.items === null ? [] : asArray(data.items, '草案条目').map(parseAutomationDraft)
  return {
    items,
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
  }
}

function parseVersionMap(value: unknown, label: string): Record<string, number> {
  if (value === undefined || value === null) return {}
  const obj = asObject(value, label)
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = asNonNegativeInt(v, `${label}.${k}`)
  }
  return out
}

function parseRouteManifestMap(value: unknown): Record<string, Record<string, unknown>> {
  if (value === undefined || value === null) return {}
  const obj = asObject(value, '路由清单')
  const out: Record<string, Record<string, unknown>> = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = asPlainRecord(v, `路由.${k}`)
  }
  return out
}

export function parseAutomationReleaseRecord(value: unknown): AutomationReleaseRecord {
  const data = asObject(value, '发布版本记录')
  const manifestObj = data.manifest === undefined || data.manifest === null ? {} : asObject(data.manifest, '版本清单')
  const rollbackOf = data.rollbackOf === undefined || data.rollbackOf === null
    ? null
    : asNonNegativeInt(data.rollbackOf, '回滚源版本')
  return {
    version: asNonNegativeInt(data.version, '版本号'),
    rollbackOf,
    approvedBy: asOptionalString(data.approvedBy, '发布审批人') ?? '',
    recordedAt: asOptionalString(data.recordedAt, '发布时间') ?? '',
    manifest: {
      profiles: parseVersionMap(manifestObj.profiles, '岗位模板版本'),
      protocols: parseVersionMap(manifestObj.protocols, '协议版本'),
      routes: parseRouteManifestMap(manifestObj.routes),
    },
  }
}

export function parseAutomationReleaseListResponse(value: unknown): AutomationReleaseListResponse {
  const data = asObject(value, '版本历史列表')
  const items = data.items === undefined || data.items === null ? [] : asArray(data.items, '版本条目').map(parseAutomationReleaseRecord)
  return {
    items,
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
  }
}

export function parseAutomationReleaseResult(value: unknown): AutomationReleaseResult {
  const data = asObject(value, '发布结果')
  const rollbackOf = data.rollbackOf === undefined || data.rollbackOf === null
    ? null
    : asNonNegativeInt(data.rollbackOf, '回滚源版本')
  return {
    version: asNonNegativeInt(data.version, '发布版本'),
    rollbackOf,
    candidateHash: asOptionalString(data.candidateHash, '候选摘要') ?? '',
  }
}

export function parseVisibleProjectsResponse(value: unknown): { items: VisibleProject[] } {
  const data = asObject(value, '可委派项目列表')
  const raw = data.items === undefined || data.items === null ? [] : asArray(data.items, '项目条目')
  return {
    items: raw.map((entry) => {
      const item = asObject(entry, '项目条目')
      return {
        projectId: asIdentifier(item.projectId, '项目标识'),
        name: asString(item.name, '项目名称'),
        writable: asBoolean(item.writable, '可写权限'),
      }
    }),
  }
}

export function parseCaseDelegationResult(value: unknown): CaseDelegationResult {
  const data = asObject(value, '跨项目委派结果')
  return {
    caseId: asIdentifier(data.caseId, '事项标识'),
    projectId: asIdentifier(data.projectId, '项目标识'),
    inboxRef: asOptionalString(data.inboxRef, '收件箱引用') ?? '',
  }
}

export function parseCaseInboxListResponse(value: unknown): CaseInboxListResponse {
  const data = asObject(value, '个人事项收件箱')
  const raw = data.items === undefined || data.items === null ? [] : asArray(data.items, '收件箱条目')
  return {
    items: raw.map((entry) => {
      const item = asObject(entry, '收件箱条目')
      return {
        caseId: asIdentifier(item.caseId, '事项标识'),
        lastSeq: asNonNegativeInt(item.lastSeq, '最新序号'),
        readSeq: asNonNegativeInt(item.readSeq, '已读序号'),
        case: parseCaseCard(item.case),
      }
    }),
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
  }
}
