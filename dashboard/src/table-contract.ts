import { createContractValidators } from './shared/contract-validators'

export const tableScopes = ['system', 'project', 'personal'] as const
export type TableScope = (typeof tableScopes)[number]

export const tableColumnTypes = [
  'primary_text',
  'text',
  'long_text',
  'number',
  'boolean',
  'single_select',
  'multi_select',
  'date',
  'datetime',
  'url',
  'email',
  'json',
  'image',
  'attachment',
  'relation',
  'lookup',
] as const

export type TableColumnType = (typeof tableColumnTypes)[number]

export const addableTableColumnTypes: readonly Exclude<TableColumnType, 'primary_text'>[] = [
  'text',
  'long_text',
  'number',
  'boolean',
  'single_select',
  'multi_select',
  'date',
  'datetime',
  'url',
  'email',
  'json',
  'image',
  'attachment',
  'relation',
  'lookup',
] as const

export const tableColumnTypeLabels: Record<TableColumnType, string> = {
  primary_text: '主标题文本',
  text: '文本',
  long_text: '多行长文本',
  number: '数字',
  boolean: '复选框',
  single_select: '单选',
  multi_select: '多选',
  date: '日期',
  datetime: '日期时间',
  url: '网址',
  email: '邮箱',
  json: 'JSON',
  image: '图片',
  attachment: '附件',
  relation: '关联记录',
  lookup: '关联查找',
}

export type TableNumberFormat = 'number' | 'percent' | 'currency'

export const tableNumberFormatLabels: Record<TableNumberFormat, string> = {
  number: '普通数字',
  percent: '百分比 (%)',
  currency: '货币 (¥)',
}

export type TableSelectOption = {
  id: string
  label: string
  color?: string
}

export const TABLE_OPTION_COLORS = [
  { id: 'slate', label: '灰色', bg: 'var(--secondary)', border: 'var(--border)', fg: 'var(--foreground)' },
  { id: 'blue', label: '蓝色', bg: 'color-mix(in oklab, #2563eb 13%, var(--surface))', border: 'color-mix(in oklab, #2563eb 34%, var(--border))', fg: '#1d4ed8' },
  { id: 'green', label: '绿色', bg: 'color-mix(in oklab, #16a34a 13%, var(--surface))', border: 'color-mix(in oklab, #16a34a 34%, var(--border))', fg: '#15803d' },
  { id: 'amber', label: '琥珀', bg: 'color-mix(in oklab, #d97706 14%, var(--surface))', border: 'color-mix(in oklab, #d97706 36%, var(--border))', fg: '#b45309' },
  { id: 'red', label: '红色', bg: 'color-mix(in oklab, #dc2626 13%, var(--surface))', border: 'color-mix(in oklab, #dc2626 34%, var(--border))', fg: '#b91c1c' },
  { id: 'purple', label: '紫色', bg: 'color-mix(in oklab, #7c3aed 13%, var(--surface))', border: 'color-mix(in oklab, #7c3aed 34%, var(--border))', fg: '#6d28d9' },
  { id: 'teal', label: '青色', bg: 'color-mix(in oklab, #0d9488 13%, var(--surface))', border: 'color-mix(in oklab, #0d9488 34%, var(--border))', fg: '#0f766e' },
] as const

export type TableColumnConfig = {
  options?: TableSelectOption[]
  allowAutoCreate?: boolean
  targetTableId?: string
  relationColId?: string
  targetColumnId?: string
  width?: number
}

export type TableColumn = {
  id: string
  name: string
  type: TableColumnType
  ord: number
  unique: boolean
  esSlot?: string
  config: TableColumnConfig
}

export type TableSummary = {
  id: string
  scope: TableScope
  projectId?: string
  ownerId: string
  name: string
  description: string
  primaryColId: string
  defaultRowHeight?: number
  schemaVersion: number
  revision: number
  rowEstimate: number
  createdAt: string
  updatedAt: string
  columns: TableColumn[]
}

export type TablePermissions = {
  canWriteRows: boolean
  canManageSchema: boolean
  canShare: boolean
}

export type TableRelationLink = {
  tableId?: string
  id: string
  title: string
  restricted?: boolean
}

export type TableRow = {
  id: string
  rowSeq: number
  version: number
  cells: Record<string, unknown>
  createdAt: string
  updatedAt: string
  relationCounts?: Record<string, number>
  updatedBy?: string
  claimedBy?: string
  leaseUntil?: string
}

export type TableBacklink = {
  tableId: string
  tableName: string
  rowId: string
  columnId: string
  title: string
}

export type TableFilterOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'in'
  | 'has_any'
  | 'has_all'
  | 'links_to'
  | 'linked_title_contains'
  | 'is_empty'
  | 'is_not_empty'

export const tableFilterOperatorLabels: Record<TableFilterOperator, string> = {
  eq: '等于',
  neq: '不等于',
  contains: '包含',
  not_contains: '不包含',
  starts_with: '开头是',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  between: '介于',
  in: '属于以下任一',
  has_any: '包含任一',
  has_all: '包含全部',
  links_to: '关联到记录',
  linked_title_contains: '关联标题包含',
  is_empty: '为空',
  is_not_empty: '不为空',
}

export function operatorsForColumnType(type: TableColumnType): readonly TableFilterOperator[] {
  switch (type) {
    case 'primary_text':
    case 'text':
    case 'long_text':
    case 'url':
    case 'email':
      return ['contains', 'not_contains', 'starts_with', 'eq', 'neq', 'is_empty', 'is_not_empty']
    case 'number':
    case 'date':
    case 'datetime':
      return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between', 'is_empty', 'is_not_empty']
    case 'boolean':
      return ['eq', 'neq', 'is_empty', 'is_not_empty']
    case 'single_select':
      return ['eq', 'neq', 'in', 'is_empty', 'is_not_empty']
    case 'multi_select':
      return ['has_any', 'has_all', 'is_empty', 'is_not_empty']
    case 'relation':
      return ['links_to', 'linked_title_contains', 'has_any', 'has_all', 'is_empty', 'is_not_empty']
    case 'json':
    case 'image':
    case 'attachment':
      return ['is_empty', 'is_not_empty']
    case 'lookup':
      return []
  }
}

export function columnSupportsUnique(type: TableColumnType): boolean {
  return type !== 'multi_select' && type !== 'lookup' && type !== 'relation' && type !== 'attachment' && type !== 'image' && type !== 'json'
}

export function columnSupportsSort(column: Pick<TableColumn, 'type' | 'esSlot'>): boolean {
  return column.type !== 'lookup' && (column.esSlot === undefined || column.esSlot !== '')
}

export type TableFilterCondition = {
  columnId: string
  op: TableFilterOperator
  value?: unknown
  values?: unknown[]
}

export type TableQueryFilter =
  | { logic: 'and' | 'or'; conditions: TableQueryFilter[] }
  | TableFilterCondition

export type TableSortSpec = {
  columnId: string
  direction: 'asc' | 'desc'
}

export type TableQueryInput = {
  filter?: TableQueryFilter
  sort?: TableSortSpec[]
  selectColumns?: string[]
  cursor?: string
  offset?: number
  limit?: number
  minRevision?: number
}

export type TableQueryResponse = {
  rows: TableRow[]
  nextCursor: string
  hasMore: boolean
  total: number
  totalExact: boolean
  revision: number
  columns?: TableColumn[]
}

export type TableDetailResponse = {
  table: TableSummary
  permissions: TablePermissions
}

export type TableRowDetailResponse = {
  row: TableRow
  backlinks: TableBacklink[]
  backlinkTotal?: number
}

export type CreateTableInput = {
  scope: TableScope
  projectId?: string
  name: string
  description?: string
  primaryColumnName?: string
  defaultRowHeight?: number
  columns?: Array<{
    name: string
    type: Exclude<TableColumnType, 'primary_text'>
    ord?: number
    unique?: boolean
    config?: TableColumnConfig
  }>
}

export type UpdateTableInput = {
  name?: string
  description?: string
  defaultRowHeight?: number
  columnOrder?: string[]
  columnWidths?: Record<string, number>
}

export type TableColumnInput = {
  name?: string
  type?: TableColumnType
  ord?: number
  unique?: boolean
  config?: TableColumnConfig
}

export type TableRowPatchInput = {
  rowId: string
  expectedVersion?: number
  cells: Record<string, unknown>
}

export type TableShareMode = 'project' | 'public'
export type TableShareAudience = 'all' | 'members'
export type TableShareContentMode = 'live' | 'snapshot'
export type TableSharePermission = 'read' | 'write'

export type TableShare = {
  id: string
  tableId: string
  ownerId?: string
  mode: TableShareMode
  audience?: TableShareAudience
  memberIds?: string[]
  contentMode: TableShareContentMode
  snapshotId?: string
  permission: TableSharePermission
  shareToken?: string
  permanent: boolean
  expiresAt?: string
  unlimitedViews: boolean
  maxViews: number
  viewCount: number
  revokedAt?: string
  createdAt: string
}

export type TableShareInput = {
  mode: TableShareMode
  audience?: TableShareAudience
  memberIds?: string[]
  contentMode: TableShareContentMode
  snapshotId?: string
  permission: TableSharePermission
  permanent?: boolean
  expiresInSeconds?: number
  unlimitedViews?: boolean
  maxViews?: number
}

export type TableSnapshot = {
  id: string
  tableId: string
  name: string
  rowCount: number
  chunkCount: number
  createdBy: string
  createdAt: string
}

export type TableCursorPos = {
  rowId?: string
  rowIndex: number
  colId: string
  relX: number
  relY: number
}

export type TablePresenceInput = {
  tabId?: string
  leave?: boolean
  focusRowId?: string
  focusColId?: string
  editing?: boolean
  viewportFirstRow?: number
  cursor?: TableCursorPos
}

export type TablePresenceViewer = {
  id: string
  name: string
  permission?: TableSharePermission
  isPublic?: boolean
  focusRowId?: string
  focusColId?: string
  editing?: boolean
  viewportFirstRow?: number
  cursor?: TableCursorPos
  seenAt: string
}

export type TableRowScalarPatch = {
  rowId: string
  version: number
  cells: Record<string, unknown>
}

export function applyTableRowScalarPatch(row: TableRow, patch: TableRowScalarPatch): TableRow {
  if (patch.rowId !== row.id || patch.version <= row.version) return row
  const cells = { ...row.cells }
  for (const [colId, value] of Object.entries(patch.cells)) {
    if (value === null) delete cells[colId]
    else cells[colId] = value
  }
  return { ...row, version: patch.version, cells }
}

export type TableCollabMutatedEvent = {
  type: 'mutated'
  kind: string
  revision: number
  schemaVersion: number
  rowEstimate: number
  defaultRowHeight?: number
  actorId?: string
  rowIds?: string[]
  colIds?: string[]
  scalarPatches?: TableRowScalarPatch[]
}

export type PublicTableShareOpenResult = {
  table: TableSummary
  share: TableShare
  viewToken: string
  permissions: TablePermissions
}

export class TableContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TableContractError'
  }
}

const {
  asObject,
  asString,
  asOptionalString,
  asIdentifier,
  asNumber,
  asBoolean,
  asArray,
  asOneOf,
} = createContractValidators((message) => new TableContractError(message))

export function parseTableSelectOption(value: unknown): TableSelectOption {
  const data = asObject(value, '选项配置')
  return {
    id: asIdentifier(data.id, '选项 ID'),
    label: asString(data.label, '选项名称'),
    ...(asOptionalString(data.color, '选项颜色') ? { color: asOptionalString(data.color, '选项颜色') } : {}),
  }
}

export function parseTableColumnConfig(value: unknown): TableColumnConfig {
  if (value === undefined || value === null) return {}
  const data = asObject(value, '列配置')
  const rawWidth = data.width === undefined || data.width === null ? undefined : asNumber(data.width, '列宽')
  return {
    ...(data.options === undefined || data.options === null
      ? {}
      : { options: asArray(data.options, '可选项列表').map(parseTableSelectOption) }),
    ...(data.allowAutoCreate === undefined ? {} : { allowAutoCreate: asBoolean(data.allowAutoCreate, '自动创建选项') }),
    ...(asOptionalString(data.targetTableId, '关联目标表') ? { targetTableId: asOptionalString(data.targetTableId, '关联目标表') } : {}),
    ...(asOptionalString(data.relationColId, '关联列') ? { relationColId: asOptionalString(data.relationColId, '关联列') } : {}),
    ...(asOptionalString(data.targetColumnId, '查找目标列') ? { targetColumnId: asOptionalString(data.targetColumnId, '查找目标列') } : {}),
    ...(rawWidth && rawWidth >= 60 && rawWidth <= 1000 ? { width: rawWidth } : {}),
  }
}

export function parseTableColumn(value: unknown): TableColumn {
  const data = asObject(value, '列定义')
  return {
    id: asIdentifier(data.id, '列 ID'),
    name: asString(data.name, '列名'),
    type: asOneOf(data.type, tableColumnTypes, '列类型'),
    ord: data.ord === undefined ? 0 : asNumber(data.ord, '列顺序'),
    unique: data.unique === undefined ? false : asBoolean(data.unique, '唯一约束'),
    ...(asOptionalString(data.esSlot, '索引槽位') ? { esSlot: asOptionalString(data.esSlot, '索引槽位') } : {}),
    config: parseTableColumnConfig(data.config),
  }
}

export function parseTableSummary(value: unknown): TableSummary {
  const data = asObject(value, '数据表')
  const rawColumns = data.columns === undefined || data.columns === null
    ? []
    : asArray(data.columns, '列列表').map(parseTableColumn)
  rawColumns.sort((a, b) => (a.ord !== b.ord ? a.ord - b.ord : a.id.localeCompare(b.id)))
  return {
    id: asIdentifier(data.id, '表格 ID'),
    scope: asOneOf(data.scope, tableScopes, '表格范围'),
    ...(asOptionalString(data.projectId, '项目 ID') ? { projectId: asOptionalString(data.projectId, '项目 ID') } : {}),
    ownerId: asOptionalString(data.ownerId, '所有者 ID') ?? '',
    name: asString(data.name, '表格名称'),
    description: data.description === undefined || data.description === null ? '' : asString(data.description, '表格说明'),
    primaryColId: asOptionalString(data.primaryColId, '主列 ID') ?? (rawColumns.find((col) => col.type === 'primary_text')?.id ?? ''),
    ...(data.defaultRowHeight !== undefined && data.defaultRowHeight !== null
      ? { defaultRowHeight: Math.max(28, Math.min(240, asNumber(data.defaultRowHeight, '默认行高'))) }
      : {}),
    schemaVersion: data.schemaVersion === undefined ? 1 : asNumber(data.schemaVersion, '结构版本'),
    revision: data.revision === undefined ? 0 : asNumber(data.revision, '修订号'),
    rowEstimate: data.rowEstimate === undefined ? 0 : asNumber(data.rowEstimate, '行数估计'),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
    columns: rawColumns,
  }
}

export function parseTablePermissions(value: unknown): TablePermissions {
  if (value === undefined || value === null) {
    return { canWriteRows: false, canManageSchema: false, canShare: false }
  }
  const data = asObject(value, '表格权限')
  return {
    canWriteRows: Boolean(data.canWriteRows),
    canManageSchema: Boolean(data.canManageSchema),
    canShare: Boolean(data.canShare),
  }
}

export function parseTableRow(value: unknown): TableRow {
  const data = asObject(value, '表格行')
  const cells = data.cells && typeof data.cells === 'object' && !Array.isArray(data.cells)
    ? (data.cells as Record<string, unknown>)
    : {}
  let relationCounts: Record<string, number> | undefined
  if (data.relationCounts && typeof data.relationCounts === 'object' && !Array.isArray(data.relationCounts)) {
    const map: Record<string, number> = {}
    for (const [k, v] of Object.entries(data.relationCounts as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        map[k] = Math.floor(v)
      }
    }
    if (Object.keys(map).length > 0) relationCounts = map
  }
  return {
    id: asIdentifier(data.id, '行 ID'),
    rowSeq: data.rowSeq === undefined ? 0 : asNumber(data.rowSeq, '行序'),
    version: data.version === undefined ? 1 : asNumber(data.version, '行版本'),
    cells,
    ...(relationCounts ? { relationCounts } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
    updatedAt: asOptionalString(data.updatedAt, '更新时间') ?? '',
    ...(asOptionalString(data.updatedBy, '更新人') ? { updatedBy: asOptionalString(data.updatedBy, '更新人') } : {}),
    ...(asOptionalString(data.claimedBy, '认领人') ? { claimedBy: asOptionalString(data.claimedBy, '认领人') } : {}),
    ...(asOptionalString(data.leaseUntil, '租约截止') ? { leaseUntil: asOptionalString(data.leaseUntil, '租约截止') } : {}),
  }
}

export function parseTableBacklink(value: unknown): TableBacklink {
  const data = asObject(value, '反向关联')
  return {
    tableId: asIdentifier(data.tableId, '来源表 ID'),
    tableName: asOptionalString(data.tableName, '来源表名') ?? '',
    rowId: asIdentifier(data.rowId, '来源行 ID'),
    columnId: asIdentifier(data.columnId, '来源列 ID'),
    title: data.title === undefined || data.title === null ? '' : asString(data.title, '来源标题'),
  }
}

export function parseTableQueryResponse(value: unknown): TableQueryResponse {
  const data = asObject(value, '表格查询结果')
  const rows = data.rows === undefined || data.rows === null ? [] : asArray(data.rows, '数据行').map(parseTableRow)
  const columns = data.columns === undefined || data.columns === null
    ? undefined
    : asArray(data.columns, '列列表').map(parseTableColumn).sort((a, b) => (a.ord !== b.ord ? a.ord - b.ord : a.id.localeCompare(b.id)))
  return {
    rows,
    nextCursor: asOptionalString(data.nextCursor, '分页游标') ?? '',
    hasMore: Boolean(data.hasMore),
    total: data.total === undefined ? rows.length : asNumber(data.total, '匹配行数'),
    totalExact: data.totalExact === undefined ? true : Boolean(data.totalExact),
    revision: data.revision === undefined ? 0 : asNumber(data.revision, '修订号'),
    ...(columns ? { columns } : {}),
  }
}

export function parseTableDetailResponse(value: unknown): TableDetailResponse {
  const data = asObject(value, '表格详情')
  return {
    table: parseTableSummary(data.table),
    permissions: parseTablePermissions(data.permissions),
  }
}

export function parseTableRowDetailResponse(value: unknown): TableRowDetailResponse {
  const data = asObject(value, '行详情')
  const backlinks = data.backlinks === undefined || data.backlinks === null
    ? []
    : asArray(data.backlinks, '反向关联').map(parseTableBacklink)
  const backlinkTotal = typeof data.backlinkTotal === 'number' && Number.isFinite(data.backlinkTotal)
    ? Math.max(backlinks.length, Math.floor(data.backlinkTotal))
    : undefined
  return {
    row: parseTableRow(data.row),
    backlinks,
    ...(backlinkTotal !== undefined ? { backlinkTotal } : {}),
  }
}

export function parseTableShare(value: unknown): TableShare {
  const data = asObject(value, '表格分享')
  const rawMode = data.mode ?? data.scope
  const mode = asOneOf(rawMode, ['project', 'public'] as const, '分享范围')
  const rawAudience = asOptionalString(data.audience, '可见协作者')
  const audience = rawAudience ? asOneOf(rawAudience, ['all', 'members'] as const, '可见协作者') : undefined
  return {
    id: asIdentifier(data.id, '分享 ID'),
    tableId: asIdentifier(data.tableId, '表格 ID'),
    ...(asOptionalString(data.ownerId, '创建人') ? { ownerId: asOptionalString(data.ownerId, '创建人') } : {}),
    mode,
    ...(audience ? { audience } : {}),
    ...(data.memberIds === undefined || data.memberIds === null
      ? {}
      : { memberIds: asArray(data.memberIds, '成员列表').map((id) => asIdentifier(id, '成员 ID')) }),
    contentMode: asOneOf(data.contentMode, ['live', 'snapshot'] as const, '内容模式'),
    ...(asOptionalString(data.snapshotId, '快照 ID') ? { snapshotId: asOptionalString(data.snapshotId, '快照 ID') } : {}),
    permission: asOneOf(data.permission, ['read', 'write'] as const, '访问权限'),
    ...(asOptionalString(data.shareToken, '分享令牌') ? { shareToken: asOptionalString(data.shareToken, '分享令牌') } : {}),
    permanent: Boolean(data.permanent),
    ...(asOptionalString(data.expiresAt, '到期时间') ? { expiresAt: asOptionalString(data.expiresAt, '到期时间') } : {}),
    unlimitedViews: Boolean(data.unlimitedViews),
    maxViews: data.maxViews === undefined ? 0 : asNumber(data.maxViews, '最大阅读次数'),
    viewCount: data.viewCount === undefined ? 0 : asNumber(data.viewCount, '已阅读次数'),
    ...(asOptionalString(data.revokedAt, '撤销时间') ? { revokedAt: asOptionalString(data.revokedAt, '撤销时间') } : {}),
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
  }
}

export function parseTableSnapshot(value: unknown): TableSnapshot {
  const data = asObject(value, '表格快照')
  return {
    id: asIdentifier(data.id, '快照 ID'),
    tableId: asIdentifier(data.tableId, '表格 ID'),
    name: asString(data.name, '快照名称'),
    rowCount: data.rowCount === undefined ? 0 : asNumber(data.rowCount, '快照行数'),
    chunkCount: data.chunkCount === undefined ? 0 : asNumber(data.chunkCount, '快照分块数'),
    createdBy: asOptionalString(data.createdBy, '创建人') ?? '',
    createdAt: asOptionalString(data.createdAt, '创建时间') ?? '',
  }
}

export function parseTablePresenceViewer(value: unknown): TablePresenceViewer {
  const data = asObject(value, '在线查看者')
  let cursor: TableCursorPos | undefined
  if (data.cursor && typeof data.cursor === 'object' && !Array.isArray(data.cursor)) {
    const raw = data.cursor as Record<string, unknown>
    const colId = typeof raw.colId === 'string' ? raw.colId : ''
    const rowIndex = typeof raw.rowIndex === 'number' && Number.isFinite(raw.rowIndex) ? Math.floor(raw.rowIndex) : -1
    const relX = typeof raw.relX === 'number' && Number.isFinite(raw.relX) ? Math.max(0, Math.min(1, raw.relX)) : 0.5
    const relY = typeof raw.relY === 'number' && Number.isFinite(raw.relY) ? Math.max(0, Math.min(1, raw.relY)) : 0.5
    if (colId) {
      cursor = {
        ...(typeof raw.rowId === 'string' && raw.rowId ? { rowId: raw.rowId } : {}),
        rowIndex,
        colId,
        relX,
        relY,
      }
    }
  }
  const rawPerm = asOptionalString(data.permission, '协作者权限')
  const permission: TableSharePermission | undefined =
    rawPerm === 'write' || rawPerm === 'read' ? rawPerm : undefined
  const viewportFirstRow =
    typeof data.viewportFirstRow === 'number' && Number.isFinite(data.viewportFirstRow) && data.viewportFirstRow >= 0
      ? Math.floor(data.viewportFirstRow)
      : undefined
  return {
    id: asIdentifier(data.id, '查看者 ID'),
    name: asOptionalString(data.name, '查看者名称') ?? '协作者',
    ...(permission ? { permission } : {}),
    ...(typeof data.isPublic === 'boolean' ? { isPublic: data.isPublic } : {}),
    ...(asOptionalString(data.focusRowId, '聚焦行') ? { focusRowId: asOptionalString(data.focusRowId, '聚焦行') } : {}),
    ...(asOptionalString(data.focusColId, '聚焦列') ? { focusColId: asOptionalString(data.focusColId, '聚焦列') } : {}),
    ...(data.editing === true ? { editing: true } : {}),
    ...(viewportFirstRow !== undefined ? { viewportFirstRow } : {}),
    ...(cursor ? { cursor } : {}),
    seenAt: asOptionalString(data.seenAt, '活跃时间') ?? '',
  }
}

export function parsePublicTableShareOpenResult(value: unknown): PublicTableShareOpenResult {
  const data = asObject(value, '公开表格分享')
  return {
    table: parseTableSummary(data.table),
    share: parseTableShare(data.share),
    viewToken: asIdentifier(data.viewToken, '查看票据'),
    permissions: parseTablePermissions(data.permissions),
  }
}

export function extractRelationLinks(raw: unknown): TableRelationLink[] {
  if (!Array.isArray(raw)) return []
  const links: TableRelationLink[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      links.push({ id: item, title: item })
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      const restricted = Boolean(obj.restricted)
      const id = typeof obj.id === 'string' ? obj.id : typeof obj.rowId === 'string' ? obj.rowId : ''
      const title = typeof obj.title === 'string' && obj.title ? obj.title : restricted ? '受限关联' : id || '未命名记录'
      const tableId = typeof obj.tableId === 'string' && obj.tableId ? obj.tableId : undefined
      links.push({ ...(tableId ? { tableId } : {}), id, title, ...(restricted ? { restricted: true } : {}) })
    }
  }
  return links
}

export function extractAttachmentIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

export function extractImageRefs(raw: unknown): string[] {
  if (typeof raw === 'string' && raw.trim().length > 0) return [raw.trim()]
  if (!Array.isArray(raw)) return []
  const refs: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      refs.push(item.trim())
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>
      const ref = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : typeof obj.url === 'string' ? obj.url.trim() : ''
      if (ref) refs.push(ref)
    }
  }
  return refs
}

export type PublicTableAssetScope = {
  shareToken: string
  viewToken: string
  visitorId: string
  rowId: string
}

export function resolveTableImageUrl(
  origin: string,
  ref: string,
  preview = true,
  publicScope?: PublicTableAssetScope,
): string {
  if (/^https?:\/\//i.test(ref)) return ref
  const base = origin.replace(/\/+$/, '')
  if (publicScope) {
    const params = new URLSearchParams({
      rowId: publicScope.rowId,
      viewToken: publicScope.viewToken,
      visitorId: publicScope.visitorId,
    })
    if (preview) params.set('preview', '1')
    return `${base}/api/v1/public-table-shares/${encodeURIComponent(publicScope.shareToken)}/assets/${encodeURIComponent(ref)}?${params.toString()}`
  }
  return `${base}/api/v1/assets/${encodeURIComponent(ref)}/content${preview ? '?preview=1' : ''}`
}

export function formatTableNumber(value: number, format: TableNumberFormat = 'number'): string {
  if (!Number.isFinite(value)) return ''
  if (format === 'percent') {
    return `${(value * 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`
  }
  if (format === 'currency') {
    return `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
}

export function formatCellDisplayText(
  column: TableColumn,
  value: unknown,
  numberFormat: TableNumberFormat = 'number',
): string {
  if (value === undefined || value === null || value === '') return ''
  switch (column.type) {
    case 'boolean':
      return value === true ? '是' : value === false ? '否' : ''
    case 'number':
      return typeof value === 'number' ? formatTableNumber(value, numberFormat) : String(value)
    case 'single_select': {
      const id = String(value)
      return column.config.options?.find((opt) => opt.id === id || opt.label === id)?.label ?? id
    }
    case 'multi_select': {
      const ids = Array.isArray(value) ? value.map(String) : []
      return ids
        .map((id) => column.config.options?.find((opt) => opt.id === id || opt.label === id)?.label ?? id)
        .join(', ')
    }
    case 'datetime': {
      if (typeof value !== 'string') return String(value)
      const parsed = new Date(value)
      if (Number.isNaN(parsed.getTime())) return value
      return parsed.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    }
    case 'json':
      try {
        return typeof value === 'string' ? value : JSON.stringify(value)
      } catch {
        return ''
      }
    case 'image':
      return extractImageRefs(value).join(', ')
    case 'attachment':
      return extractAttachmentIds(value).join(', ')
    case 'relation':
      return extractRelationLinks(value).map((link) => link.title).join(', ')
    case 'lookup': {
      const items = Array.isArray(value) ? value : [value]
      return items
        .map((item) => {
          if (item === null || item === undefined) return ''
          if (typeof item === 'object' && !Array.isArray(item) && (item as Record<string, unknown>).restricted) {
            return '受限关联'
          }
          if (typeof item === 'object') return JSON.stringify(item)
          return String(item)
        })
        .filter(Boolean)
        .join(', ')
    }
    default:
      return String(value)
  }
}

export function optionColorStyle(color?: string) {
  return TABLE_OPTION_COLORS.find((entry) => entry.id === color) ?? TABLE_OPTION_COLORS[0]
}

export function parseDelimitedTableText(input: string): string[][] {
  const text = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!text) return []
  const firstLine = text.split('\n')[0] ?? ''
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"' && cell === '') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell)
  rows.push(row)
  return rows.filter((entries) => entries.some((entry) => entry.trim() !== ''))
}

export function serializeRowsToCsv(
  columns: readonly TableColumn[],
  rows: readonly TableRow[],
  numberFormats: Readonly<Record<string, TableNumberFormat>> = {},
): string {
  const escapeCsv = (value: string) => {
    if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`
    return value
  }
  const header = columns.map((col) => escapeCsv(col.name)).join(',')
  const body = rows.map((row) =>
    columns
      .map((col) => escapeCsv(formatCellDisplayText(col, row.cells[col.id], numberFormats[col.id])))
      .join(','),
  )
  return `\uFEFF${[header, ...body].join('\r\n')}`
}

export function coerceImportedCellValue(column: TableColumn, rawText: string): unknown {
  const trimmed = rawText.trim()
  if (!trimmed) return undefined
  switch (column.type) {
    case 'number': {
      const cleaned = trimmed.replace(/[¥$,%\s]/g, '')
      const num = Number(cleaned)
      if (!Number.isFinite(num)) return undefined
      return trimmed.endsWith('%') ? num / 100 : num
    }
    case 'boolean': {
      const lower = trimmed.toLowerCase()
      if (['true', '1', 'yes', 'y', '是'].includes(lower)) return true
      if (['false', '0', 'no', 'n', '否'].includes(lower)) return false
      return undefined
    }
    case 'single_select': {
      const matched = column.config.options?.find((opt) => opt.id === trimmed || opt.label === trimmed)
      return matched ? matched.id : trimmed
    }
    case 'multi_select': {
      const parts = trimmed.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean)
      return parts.map((part) => column.config.options?.find((opt) => opt.id === part || opt.label === part)?.id ?? part)
    }
    case 'json': {
      try {
        return JSON.parse(trimmed)
      } catch {
        return undefined
      }
    }
    case 'image':
    case 'attachment':
    case 'relation':
      return trimmed.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
    case 'lookup':
      return undefined
    default:
      return rawText
  }
}

export function buildPublicTableShareUrl(origin: string, shareToken: string): string {
  const base = origin || (typeof window !== 'undefined' ? window.location.origin : '')
  const url = new URL(base || 'http://localhost/')
  url.searchParams.set('tableShare', shareToken)
  return url.toString()
}

export function buildTableCollabWsUrl(origin: string, tableId: string): string {
  const base = origin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
  const url = new URL(base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `/api/v1/tables/${encodeURIComponent(tableId)}/collab`
  url.search = ''
  url.hash = ''
  return url.href
}

export function buildPublicTableCollabWsUrl(origin: string, shareToken: string): string {
  const base = origin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost')
  const url = new URL(base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `/api/v1/public-table-shares/${encodeURIComponent(shareToken)}/collab`
  url.search = ''
  url.hash = ''
  return url.href
}
