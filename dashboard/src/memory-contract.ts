import { createContractValidators } from './shared/contract-validators'

export type MemoryScope = 'global' | 'project' | 'library'
export type MemoryStatus = 'active' | 'archived'
export type MemoryTokenMode = 'read' | 'write'
export type MemoryScopeRole = 'owner' | 'admin' | 'editor' | 'viewer'
export const tokenScopes = ['memory', 'files', 'tables', 'messages', 'scripts'] as const
export type TokenScope = typeof tokenScopes[number]

export type AccountTokenLimits = {
  maxTokensPerUser: number
}

export type MemoryLibrary = {
  id: string
  ownerId: string
  name: string
  description?: string
  createdAt: string
  updatedAt: string
}

export type MemoryLibraryCreateInput = {
  name: string
  description?: string
}

export type MemoryLibraryUpdateInput = {
  name?: string
  description?: string
}

export type MemoryLimits = {
  maxContentBytes: number
  maxItemsPerScope: number
  maxTotalItems: number
  maxHistoryPerItem: number
  maxTokensPerUser: number
}

export type MemoryHeading = {
  level: number
  text: string
  slug: string
  line: number
}

export type MemoryLinkKind = 'memory' | 'table' | 'file' | 'drive_file' | 'script' | 'script_run' | 'session'
export type MemorySourceKind = 'code' | 'doc' | 'url' | 'session' | 'table' | 'other'

export type MemorySourceRef = {
  kind: MemorySourceKind
  path: string
  label?: string
}

export type MemoryLinkRef = {
  kind: MemoryLinkKind
  targetId: string
  label: string
  resolved: boolean
  fromWikilink?: boolean
  title?: string
  summary?: string
}

export type MemoryNodeRef = {
  id: string
  scope?: MemoryScope
  projectId?: string
  libraryId?: string
  parentId?: string
  title: string
  summary?: string
  childCount?: number
}

export type MemoryItemSummary = {
  id: string
  scope: MemoryScope
  projectId?: string
  libraryId?: string
  parentId?: string
  sortOrder?: number
  aliases?: string[]
  sourceCount?: number
  childCount?: number
  linkCount?: number
  backlinkCount?: number
  headings?: MemoryHeading[]
  ownerId: string
  status: MemoryStatus
  title: string
  summary: string
  tags: string[]
  pinned: boolean
  size: number
  version: number
  historyCount: number
  sourceSessionId?: string
  createdBy: string
  updatedBy: string
  createdAt: string
  updatedAt: string
}

export type MemoryTreeNode = MemoryItemSummary & {
  children: MemoryTreeNode[]
}

export type MemoryItemDetail = MemoryItemSummary & {
  content: string
  sources?: MemorySourceRef[]
  ancestors?: MemoryNodeRef[]
  children?: MemoryNodeRef[]
  links?: MemoryLinkRef[]
  backlinks?: MemoryNodeRef[]
}

export type MemoryRelatedHit = {
  item: MemoryItemSummary
  relation: 'outgoing' | 'incoming'
  viaIds: string[]
}

export type MemorySearchResponse = {
  hits: MemorySearchHit[]
  totalMatched: number
  truncated: boolean
  related?: MemoryRelatedHit[]
}

export type MemoryTreeInput = {
  projectId?: string
  libraryId?: string
  includeGlobal?: boolean
  rootId?: string
  depth?: number
  tag?: string
  includeHeadings?: boolean
  budgetBytes?: number
}

export type MemoryTreeResponse = {
  nodes: MemoryTreeNode[]
  totalMatched: number
  truncated: boolean
}

export type MemoryRevision = {
  version: number
  title: string
  summary: string
  tags: string[]
  sources?: MemorySourceRef[]
  content: string
  size: number
  updatedBy: string
  savedAt: string
}

export type MemoryScopeInfo = {
  scope: MemoryScope
  projectId?: string
  libraryId?: string
  description?: string
  name: string
  role: MemoryScopeRole
  canWrite: boolean
  canDelete: boolean
  activeCount: number
  archivedCount: number
}

export type MemorySearchHit = {
  item: MemoryItemSummary
  score: number
  snippet: string
  matchedBy: string[]
}

export type MemoryToken = {
  id: string
  name: string
  prefix: string
  mode: MemoryTokenMode
  scopes: TokenScope[]
  allowDelete: boolean
  allScopes: boolean
  includeGlobal: boolean
  projectIds: string[]
  createdAt: string
  lastUsedAt?: string
  revokedAt?: string
}

export type PersonalAccessToken = MemoryToken

export type CreatedMemoryToken = { token: MemoryToken; secret: string }

export type MemoryCreateInput = {
  scope: MemoryScope
  projectId?: string
  libraryId?: string
  parentId?: string
  sortOrder?: number
  aliases?: string[]
  title: string
  summary: string
  tags?: string[]
  content: string
  status?: MemoryStatus
  pinned?: boolean
  sources?: MemorySourceRef[]
  sourceSessionId?: string
}

export type MemoryUpdateInput = {
  expectedVersion: number
  title: string
  summary: string
  tags?: string[]
  parentId?: string
  sortOrder?: number
  aliases?: string[]
  sources?: MemorySourceRef[]
  content: string
  status: MemoryStatus
  pinned: boolean
}

export type MemorySearchInput = {
  query: string
  projectId?: string
  libraryId?: string
  includeGlobal?: boolean
  allProjects?: boolean
  status?: MemoryStatus
  tags?: string[]
  subtreeId?: string
  expandLinks?: number
  limit?: number
  budgetBytes?: number
}

export type MemoryListInput = {
  scope?: MemoryScope
  projectId?: string
  libraryId?: string
  status?: MemoryStatus
  tag?: string
  limit?: number
  offset?: number
}

export type MemoryIndexInput = {
  projectId?: string
  libraryId?: string
  includeGlobal?: boolean
  tag?: string
  limit?: number
  budgetBytes?: number
}

export type MemoryTokenCreateInput = {
  name: string
  mode: MemoryTokenMode
  scopes: TokenScope[]
  allowDelete: boolean
  allScopes: boolean
  includeGlobal: boolean
  projectIds: string[]
}

export type MemoryRestoreInput = { expectedVersion: number; targetVersion: number }
export type MemoryDeleteInput = { expectedVersion: number; permanent?: boolean }

export class MemoryContractError extends Error {
  constructor(message = '记忆服务返回了无效数据，请重试。') {
    super(message)
    this.name = 'MemoryContractError'
  }
}

const memoryValidators = createContractValidators((message) => new MemoryContractError(message), {
  trimIdentifier: false,
  messages: {
    object: (label) => `${label}无效，请重试。`,
    string: (label) => `记忆服务返回了无效${label}。`,
    identifierEmpty: (label) => `记忆服务返回了空的${label}。`,
    integer: (label) => `记忆服务返回了无效${label}。`,
    boolean: (label) => `记忆服务返回了无效${label}。`,
    array: (label) => `记忆服务返回了无效${label}。`,
  },
})

function record(value: unknown, label = '记忆数据'): Record<string, unknown> {
  return memoryValidators.asObject(value, label)
}
function text(value: unknown, label = '文本'): string {
  return memoryValidators.asString(value, label)
}
function filled(value: unknown, label = '文本'): string {
  return memoryValidators.asIdentifier(value, label)
}
function optionalText(value: unknown, label = '文本'): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : filled(value, label)
}
function integer(value: unknown, label = '数值', minimum = 0): number {
  return memoryValidators.asSafeInteger(value, label, minimum)
}
function signedInteger(value: unknown, label = '数值'): number {
  return memoryValidators.asSafeInteger(value, label)
}
function boolean(value: unknown, label = '状态'): boolean {
  return memoryValidators.asBoolean(value, label)
}
function list(value: unknown, label = '列表'): unknown[] {
  return memoryValidators.asArray(value, label)
}
function strings(value: unknown, label = '标签'): string[] {
  return list(value, label).map((entry) => filled(entry, label))
}
function safeId(value: unknown, prefix: string, label: string): string {
  const result = filled(value, label)
  if (!result.startsWith(prefix) || /\s/.test(result)) throw new MemoryContractError(`记忆服务返回了无效${label}。`)
  return result
}
function itemId(value: unknown): string { return safeId(value, 'mem_', '记忆 ID') }
function optionalItemId(value: unknown): string | undefined {
  return value === undefined || value === null || value === '' ? undefined : itemId(value)
}
const memoryLinkKinds = new Set<MemoryLinkKind>(['memory', 'table', 'file', 'drive_file', 'script', 'script_run', 'session'])
const memorySourceKinds = new Set<MemorySourceKind>(['code', 'doc', 'url', 'session', 'table', 'other'])
function sourceKindValue(value: unknown): MemorySourceKind {
  if (typeof value !== 'string' || !memorySourceKinds.has(value as MemorySourceKind)) {
    throw new MemoryContractError('记忆服务返回了未知溯源类型。')
  }
  return value as MemorySourceKind
}
function parseMemorySourceRef(value: unknown): MemorySourceRef {
  const data = record(value, '溯源出处')
  const label = optionalText(data.label, '出处说明')
  return {
    kind: sourceKindValue(data.kind),
    path: filled(data.path, '出处路径'),
    ...(label ? { label } : {}),
  }
}
function linkKindValue(value: unknown): MemoryLinkKind {
  if (typeof value !== 'string' || !memoryLinkKinds.has(value as MemoryLinkKind)) {
    throw new MemoryContractError('记忆服务返回了未知引用类型。')
  }
  return value as MemoryLinkKind
}
function parseMemoryHeading(value: unknown): MemoryHeading | null {
  const data = record(value, '章节标题')
  const headingText = text(data.text, '标题文本').trim()
  if (!headingText) return null
  return {
    level: integer(data.level, '标题层级', 1),
    text: headingText,
    slug: text(data.slug, '标题锚点'),
    line: integer(data.line, '标题行号', 0),
  }
}
function parseMemoryHeadings(value: unknown): MemoryHeading[] {
  const parsed: MemoryHeading[] = []
  for (const entry of list(value, '章节大纲')) {
    const heading = parseMemoryHeading(entry)
    if (heading) parsed.push(heading)
  }
  return parsed
}
function parseMemoryLinkRef(value: unknown): MemoryLinkRef {
  const data = record(value, '记忆引用')
  const fromWikilink = data.fromWikilink === undefined || data.fromWikilink === null
    ? undefined
    : boolean(data.fromWikilink, '双链来源')
  const title = optionalText(data.title, '引用标题')
  const summary = optionalText(data.summary, '引用简介')
  return {
    kind: linkKindValue(data.kind),
    targetId: text(data.targetId, '引用目标 ID'),
    label: text(data.label, '引用标签'),
    resolved: boolean(data.resolved, '解析状态'),
    ...(fromWikilink !== undefined ? { fromWikilink } : {}),
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
  }
}
function parseMemoryNodeRef(value: unknown): MemoryNodeRef {
  const data = record(value, '记忆节点引用')
  const scope = data.scope === undefined || data.scope === null ? undefined : scopeValue(data.scope)
  const projectId = optionalText(data.projectId, '项目 ID')
  const libraryId = optionalText(data.libraryId, '记忆库 ID')
  const parentId = optionalItemId(data.parentId)
  const summary = optionalText(data.summary, '简介')
  const childCount = data.childCount === undefined || data.childCount === null ? undefined : integer(data.childCount, '子文档数', 0)
  return {
    id: itemId(data.id),
    ...(scope ? { scope } : {}),
    ...(projectId ? { projectId } : {}),
    ...(libraryId ? { libraryId } : {}),
    ...(parentId ? { parentId } : {}),
    title: filled(data.title, '标题'),
    ...(summary ? { summary } : {}),
    ...(childCount !== undefined ? { childCount } : {}),
  }
}
function parseMemoryRelatedHit(value: unknown): MemoryRelatedHit {
  const data = record(value, '关联记忆命中')
  if (data.relation !== 'outgoing' && data.relation !== 'incoming') {
    throw new MemoryContractError('记忆服务返回了未知关联方向。')
  }
  const viaIds = data.viaIds === undefined || data.viaIds === null ? [] : strings(data.viaIds, '关联路径')
  return {
    item: parseMemoryItemSummary(data.item),
    relation: data.relation,
    viaIds,
  }
}
function tokenId(value: unknown): string {
  const result = filled(value, '令牌 ID')
  if ((!result.startsWith('memtok_') && !result.startsWith('pat_')) || /\s/.test(result)) {
    throw new MemoryContractError('记忆服务返回了无效令牌 ID。')
  }
  return result
}
function scopeValue(value: unknown): MemoryScope {
  if (value !== 'global' && value !== 'project' && value !== 'library') throw new MemoryContractError('记忆服务返回了未知分区。')
  return value
}
function statusValue(value: unknown): MemoryStatus {
  if (value !== 'active' && value !== 'archived') throw new MemoryContractError('记忆服务返回了未知状态。')
  return value
}
function tokenMode(value: unknown): MemoryTokenMode {
  if (value !== 'read' && value !== 'write') throw new MemoryContractError('记忆服务返回了未知令牌模式。')
  return value
}
function tokenScopeList(value: unknown): TokenScope[] {
  if (value === undefined || value === null) return ['memory']
  const parsed = list(value, '权限模块').map((entry) => {
    if (typeof entry !== 'string' || !tokenScopes.includes(entry as TokenScope)) {
      throw new MemoryContractError('令牌服务返回了未知权限模块。')
    }
    return entry as TokenScope
  })
  return parsed.length > 0 ? [...new Set(parsed)] : ['memory']
}
function scopeRole(value: unknown): MemoryScopeRole {
  if (value !== 'owner' && value !== 'admin' && value !== 'editor' && value !== 'viewer') throw new MemoryContractError('记忆服务返回了未知分区角色。')
  return value
}
function tags(value: unknown): string[] {
  if (value === undefined) return []
  return strings(value)
}

export function parseMemoryLimits(value: unknown): MemoryLimits {
  const data = record(value, '记忆限制')
  return {
    maxContentBytes: integer(data.maxContentBytes, '内容上限', 1),
    maxItemsPerScope: integer(data.maxItemsPerScope, '分区条目上限', 1),
    maxTotalItems: integer(data.maxTotalItems, '条目总数上限', 1),
    maxHistoryPerItem: integer(data.maxHistoryPerItem, '历史版本上限', 1),
    maxTokensPerUser: integer(data.maxTokensPerUser, '令牌上限', 1),
  }
}

export function parseMemoryItemSummary(value: unknown): MemoryItemSummary {
  const data = record(value, '记忆条目')
  const scope = scopeValue(data.scope)
  const projectId = optionalText(data.projectId, '项目 ID')
  const libraryId = optionalText(data.libraryId, '记忆库 ID')
  if (scope === 'global' && (projectId || libraryId)) throw new MemoryContractError('个人空间记忆不能关联项目或记忆库。')
  if (scope === 'project' && !projectId) throw new MemoryContractError('项目记忆缺少项目 ID。')
  if (scope === 'library' && !libraryId) throw new MemoryContractError('独立记忆库条目缺少记忆库 ID。')
  const parentId = optionalItemId(data.parentId)
  const sortOrder = data.sortOrder === undefined || data.sortOrder === null ? undefined : signedInteger(data.sortOrder, '排序权重')
  const aliases = data.aliases === undefined || data.aliases === null ? undefined : strings(data.aliases, '别名')
  const sourceCount = data.sourceCount === undefined || data.sourceCount === null ? undefined : integer(data.sourceCount, '溯源出处数', 0)
  const childCount = data.childCount === undefined || data.childCount === null ? undefined : integer(data.childCount, '子文档数', 0)
  const linkCount = data.linkCount === undefined || data.linkCount === null ? undefined : integer(data.linkCount, '引用数', 0)
  const backlinkCount = data.backlinkCount === undefined || data.backlinkCount === null ? undefined : integer(data.backlinkCount, '被引用数', 0)
  const headings = data.headings === undefined || data.headings === null ? undefined : parseMemoryHeadings(data.headings)
  const sourceSessionId = optionalText(data.sourceSessionId, '来源会话')
  return {
    id: itemId(data.id),
    scope,
    ...(projectId ? { projectId } : {}),
    ...(libraryId ? { libraryId } : {}),
    ...(parentId ? { parentId } : {}),
    ...(sortOrder !== undefined ? { sortOrder } : {}),
    ...(aliases !== undefined ? { aliases } : {}),
    ...(sourceCount !== undefined ? { sourceCount } : {}),
    ...(childCount !== undefined ? { childCount } : {}),
    ...(linkCount !== undefined ? { linkCount } : {}),
    ...(backlinkCount !== undefined ? { backlinkCount } : {}),
    ...(headings !== undefined ? { headings } : {}),
    ownerId: filled(data.ownerId, '所有者'),
    status: statusValue(data.status),
    title: filled(data.title, '标题'),
    summary: filled(data.summary, '简介'),
    tags: tags(data.tags),
    pinned: boolean(data.pinned, '置顶状态'),
    size: integer(data.size, '内容大小'),
    version: integer(data.version, '版本号', 1),
    historyCount: integer(data.historyCount, '历史版本数'),
    ...(sourceSessionId ? { sourceSessionId } : {}),
    createdBy: filled(data.createdBy, '创建者'),
    updatedBy: filled(data.updatedBy, '更新者'),
    createdAt: filled(data.createdAt, '创建时间'),
    updatedAt: filled(data.updatedAt, '更新时间'),
  }
}

export function parseMemoryItemDetail(value: unknown): MemoryItemDetail {
  const data = record(value, '记忆详情')
  const sources = data.sources === undefined || data.sources === null ? undefined : list(data.sources, '溯源出处').map(parseMemorySourceRef)
  const ancestors = data.ancestors === undefined || data.ancestors === null ? undefined : list(data.ancestors, '祖先路径').map(parseMemoryNodeRef)
  const children = data.children === undefined || data.children === null ? undefined : list(data.children, '子文档').map(parseMemoryNodeRef)
  const links = data.links === undefined || data.links === null ? undefined : list(data.links, '引用列表').map(parseMemoryLinkRef)
  const backlinks = data.backlinks === undefined || data.backlinks === null ? undefined : list(data.backlinks, '反向引用').map(parseMemoryNodeRef)
  return {
    ...parseMemoryItemSummary(data),
    content: text(data.content, '正文'),
    ...(sources !== undefined ? { sources } : {}),
    ...(ancestors !== undefined ? { ancestors } : {}),
    ...(children !== undefined ? { children } : {}),
    ...(links !== undefined ? { links } : {}),
    ...(backlinks !== undefined ? { backlinks } : {}),
  }
}

export function parseMemoryTreeNode(value: unknown): MemoryTreeNode {
  const data = record(value, '记忆树节点')
  const children = data.children === undefined || data.children === null ? [] : list(data.children, '子节点').map(parseMemoryTreeNode)
  return {
    ...parseMemoryItemSummary(data),
    children,
  }
}

export function parseMemoryTreeResponse(value: unknown): MemoryTreeResponse {
  const data = record(value, '记忆树')
  return {
    nodes: list(data.nodes, '记忆树节点').map(parseMemoryTreeNode),
    totalMatched: integer(data.totalMatched, '匹配总数'),
    truncated: boolean(data.truncated, '截断状态'),
  }
}

export function parseMemoryRevision(value: unknown): MemoryRevision {
  const data = record(value, '记忆修订')
  const sources = data.sources === undefined || data.sources === null ? undefined : list(data.sources, '修订溯源').map(parseMemorySourceRef)
  return {
    version: integer(data.version, '修订版本', 1),
    title: filled(data.title, '修订标题'),
    summary: filled(data.summary, '修订简介'),
    tags: tags(data.tags),
    ...(sources !== undefined ? { sources } : {}),
    content: text(data.content, '修订正文'),
    size: integer(data.size, '修订大小'),
    updatedBy: filled(data.updatedBy, '修订者'),
    savedAt: filled(data.savedAt, '修订时间'),
  }
}

export function parseMemoryScopeInfo(value: unknown): MemoryScopeInfo {
  const data = record(value, '记忆分区')
  const scope = scopeValue(data.scope)
  const projectId = optionalText(data.projectId, '分区项目 ID')
  const libraryId = optionalText(data.libraryId, '记忆库 ID')
  const description = optionalText(data.description, '记忆库说明')
  if (scope === 'global' && (projectId || libraryId)) throw new MemoryContractError('个人空间记忆不能关联项目或记忆库。')
  if (scope === 'project' && !projectId) throw new MemoryContractError('项目分区缺少项目 ID。')
  if (scope === 'library' && !libraryId) throw new MemoryContractError('独立记忆库分区缺少记忆库 ID。')
  return {
    scope,
    ...(projectId ? { projectId } : {}),
    ...(libraryId ? { libraryId } : {}),
    ...(description ? { description } : {}),
    name: filled(data.name, '分区名称'),
    role: scopeRole(data.role),
    canWrite: boolean(data.canWrite, '写权限'),
    canDelete: boolean(data.canDelete, '删除权限'),
    activeCount: integer(data.activeCount, '生效条目数'),
    archivedCount: integer(data.archivedCount, '归档条目数'),
  }
}

export function parseMemoryLibrary(value: unknown): MemoryLibrary {
  const data = record(value, '独立记忆库')
  const id = filled(data.id, '记忆库 ID')
  if (/\s/.test(id)) throw new MemoryContractError('记忆服务返回了无效记忆库 ID。')
  const description = optionalText(data.description, '记忆库说明')
  return {
    id,
    ownerId: filled(data.ownerId, '所有者'),
    name: filled(data.name, '记忆库名称'),
    ...(description ? { description } : {}),
    createdAt: filled(data.createdAt, '创建时间'),
    updatedAt: filled(data.updatedAt, '更新时间'),
  }
}

export function parseMemoryLibraryResponse(value: unknown): { library: MemoryLibrary; scope?: MemoryScopeInfo } {
  const data = record(value, '记忆库响应')
  return {
    library: parseMemoryLibrary(data.library),
    ...(data.scope === undefined || data.scope === null ? {} : { scope: parseMemoryScopeInfo(data.scope) }),
  }
}

export function parseMemoryLibraryDeleteResponse(value: unknown): { ok: true } {
  const data = record(value, '记忆库删除结果')
  if (data.ok !== true) throw new MemoryContractError('记忆服务未确认删除记忆库。')
  return { ok: true }
}

export function parseMemorySearchHit(value: unknown): MemorySearchHit {
  const data = record(value, '记忆命中')
  if (typeof data.score !== 'number' || !Number.isFinite(data.score)) throw new MemoryContractError('记忆服务返回了无效命中分数。')
  return {
    item: parseMemoryItemSummary(data.item),
    score: data.score,
    snippet: text(data.snippet, '命中片段'),
    matchedBy: strings(data.matchedBy, '命中方式'),
  }
}

export function parseMemoryToken(value: unknown): MemoryToken {
  const data = record(value, '记忆令牌')
  const projectIds = data.projectIds === undefined || data.projectIds === null ? [] : strings(data.projectIds, '令牌项目')
  return {
    id: tokenId(data.id),
    name: filled(data.name, '令牌名称'),
    prefix: filled(data.prefix, '令牌前缀'),
    mode: tokenMode(data.mode),
    scopes: tokenScopeList(data.scopes),
    allowDelete: boolean(data.allowDelete, '删除权限'),
    allScopes: boolean(data.allScopes, '全部分区'),
    includeGlobal: boolean(data.includeGlobal, '个人空间记忆'),
    projectIds,
    createdAt: filled(data.createdAt, '创建时间'),
    ...(optionalText(data.lastUsedAt, '最后使用时间') ? { lastUsedAt: text(data.lastUsedAt, '最后使用时间') } : {}),
    ...(optionalText(data.revokedAt, '吊销时间') ? { revokedAt: text(data.revokedAt, '吊销时间') } : {}),
  }
}

export function parseCreatedMemoryToken(value: unknown): CreatedMemoryToken {
  const data = record(value, '令牌创建结果')
  const secret = filled(data.secret, '令牌明文')
  if (!secret.startsWith('amem_')) throw new MemoryContractError('记忆服务返回了无效令牌明文。')
  return { token: parseMemoryToken(data.token), secret }
}

export function parseMemoryScopesResponse(value: unknown): { scopes: MemoryScopeInfo[]; limits: MemoryLimits } {
  const data = record(value, '记忆分区响应')
  return { scopes: list(data.scopes, '分区').map(parseMemoryScopeInfo), limits: parseMemoryLimits(data.limits) }
}

export function parseMemoryItemsResponse(value: unknown): { items: MemoryItemSummary[]; total: number; hasMore: boolean } {
  const data = record(value, '记忆列表')
  return { items: list(data.items, '记忆').map(parseMemoryItemSummary), total: integer(data.total, '条目总数'), hasMore: boolean(data.hasMore, '更多条目') }
}

export function parseMemoryIndexResponse(value: unknown): { items: MemoryItemSummary[]; totalMatched: number; truncated: boolean } {
  const data = record(value, '记忆索引')
  return { items: list(data.items, '记忆').map(parseMemoryItemSummary), totalMatched: integer(data.totalMatched, '匹配总数'), truncated: boolean(data.truncated, '截断状态') }
}

export function parseMemorySearchResponse(value: unknown): MemorySearchResponse {
  const data = record(value, '记忆检索')
  const related = data.related === undefined || data.related === null
    ? undefined
    : list(data.related, '关联记忆').map(parseMemoryRelatedHit)
  return {
    hits: list(data.hits, '命中').map(parseMemorySearchHit),
    totalMatched: integer(data.totalMatched, '匹配总数'),
    truncated: boolean(data.truncated, '截断状态'),
    ...(related !== undefined ? { related } : {}),
  }
}

export function parseMemoryItemResponse(value: unknown): { item: MemoryItemDetail } {
  return { item: parseMemoryItemDetail(record(value, '记忆响应').item) }
}

export function parseMemoryHistoryResponse(value: unknown): { revisions: MemoryRevision[] } {
  return { revisions: list(record(value, '记忆历史').revisions, '修订').map(parseMemoryRevision) }
}

export function parseMemoryDeleteResponse(value: unknown): { ok: true; archived: boolean; item?: MemoryItemSummary } {
  const data = record(value, '记忆删除结果')
  if (data.ok !== true) throw new MemoryContractError('记忆服务未确认删除。')
  const archived = boolean(data.archived, '归档结果')
  return { ok: true, archived, ...(data.item === undefined ? {} : { item: parseMemoryItemSummary(data.item) }) }
}

export function parseAccountTokenLimits(value: unknown): AccountTokenLimits {
  const data = record(value, '令牌限制')
  return {
    maxTokensPerUser: integer(data.maxTokensPerUser, '令牌上限', 1),
  }
}

export function parseAccountTokensResponse(value: unknown): { tokens: MemoryToken[]; limits: AccountTokenLimits } {
  const data = record(value, '令牌列表响应')
  return { tokens: list(data.tokens, '令牌').map(parseMemoryToken), limits: parseAccountTokenLimits(data.limits) }
}

export function parseMemoryTokensResponse(value: unknown): { tokens: MemoryToken[]; limits: MemoryLimits } {
  const data = record(value, '令牌列表响应')
  return { tokens: list(data.tokens, '令牌').map(parseMemoryToken), limits: parseMemoryLimits(data.limits) }
}

export function parseMemoryTokenResponse(value: unknown): { token: MemoryToken } {
  return { token: parseMemoryToken(record(value, '令牌响应').token) }
}
