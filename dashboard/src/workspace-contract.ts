import { createContractValidators } from './shared/contract-validators'

export class WorkspaceContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceContractError'
  }
}

export const workspaceKinds = ['main', 'branch'] as const
export type WorkspaceKind = (typeof workspaceKinds)[number]

export const workspaceStatuses = ['ready', 'provisioning', 'error', 'deleting'] as const
export type WorkspaceStatus = (typeof workspaceStatuses)[number]

export const gitPushPolicies = ['approve', 'branch_only', 'allow', 'deny'] as const
export type GitPushPolicy = (typeof gitPushPolicies)[number]

export const workspaceMergeStrategies = ['ff-only', 'merge'] as const
export type WorkspaceMergeStrategy = (typeof workspaceMergeStrategies)[number]

export interface WorkspaceRepoSnapshot {
  relPath: string
  remoteUrl?: string
  branch?: string
  baseBranch?: string
  baseCommit?: string
  dirty?: boolean
}

export interface WorkspaceSessionRef {
  sessionId: string
  title: string
  status: string
  harnessId: string
  role?: string
  parentSessionId?: string
}

export interface Workspace {
  id: string
  logicalWorkspaceId?: string
  projectId: string
  isPersonal?: boolean
  isDefault?: boolean
  machineId: string
  machineName?: string
  name: string
  kind: WorkspaceKind
  path: string
  sourceLocationId?: string
  parentWorkspaceId?: string
  parentWorkspaceName?: string
  originPath?: string
  baseRef?: string
  branchName?: string
  repos?: WorkspaceRepoSnapshot[]
  hasGit?: boolean
  status: WorkspaceStatus
  needsRebuild?: boolean
  error?: string
  activeSessions?: WorkspaceSessionRef[]
  createdAt: string
  updatedAt: string
}

export interface WorkspaceRepoDiff {
  relPath: string
  branch?: string
  baseBranch?: string
  baseCommit?: string
  ahead?: number
  behind?: number
  dirty?: boolean
  stat?: string
  diff?: string
}

export interface WorkspaceNonGitChange {
  relPath: string
  status: string
}

export interface WorkspaceDiffResponse {
  workspaceId: string
  path: string
  originPath?: string
  hasGit: boolean
  clean: boolean
  repos: WorkspaceRepoDiff[]
  nonGitChanges: WorkspaceNonGitChange[]
  truncated?: boolean
}

export interface WorkspaceMergeBackRepoResult {
  relPath: string
  merged?: boolean
  strategy?: string
  commit?: string
  conflicts?: string[]
  error?: string
}

export interface WorkspaceMergeBackResult {
  merged: boolean
  repos: WorkspaceMergeBackRepoResult[]
  nonGitApplied?: number
}

export interface ListWorkspacesParams {
  projectId?: string
  machineId?: string
}

export interface CreateMainWorkspaceInput {
  projectId?: string
  machineId: string
  kind: 'main'
  name: string
  path?: string
  bootstrapFromManifest?: boolean
}

export interface CreateBranchWorkspaceInput {
  projectId?: string
  machineId?: string
  kind: 'branch'
  parentWorkspaceId: string
  name: string
  branchName?: string
  includeUncommitted?: boolean
}

export type CreateWorkspaceInput = CreateMainWorkspaceInput | CreateBranchWorkspaceInput

export interface UpdateWorkspaceInput {
  name?: string
}

export interface MergeBackWorkspaceInput {
  strategy?: WorkspaceMergeStrategy
  includeNonGit?: boolean
}

export interface WorkspaceConflictRepoInfo {
  relPath: string
  conflicts: string[]
  error?: string
}

export function workspaceKindLabel(kind: WorkspaceKind): string {
  return kind === 'branch' ? '分支工作区' : '主工作区'
}

export function isPersonalWorkspace(workspace: Pick<Workspace, 'projectId' | 'isPersonal'>): boolean {
  return Boolean(workspace.isPersonal || !workspace.projectId)
}

export function suggestWorkspaceBranchName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
  return cleaned ? `ws/${cleaned}` : ''
}

export function parseWorkspaceConflictDetails(details?: Record<string, unknown>): WorkspaceConflictRepoInfo[] {
  if (!details || (typeof details.relPath !== 'string' && !Array.isArray(details.files))) return []
  return [{
    relPath: typeof details.relPath === 'string' && details.relPath.trim() ? details.relPath : '.',
    conflicts: Array.isArray(details.files)
      ? details.files.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
      : [],
  }]
}

export function parseWorkspaceInUseDetails(details?: Record<string, unknown>) {
  const count = details?.activeSessionCount
  const sessions: WorkspaceSessionRef[] = []
  if (Array.isArray(details?.activeSessions)) {
    for (const entry of details.activeSessions) {
      try { sessions.push(parseWorkspaceSessionRef(entry)) } catch (error) {
        if (!(error instanceof WorkspaceContractError)) throw error
      }
    }
  }
  return { count: typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : sessions.length, sessions }
}

const {
  asObject,
  asString,
  asIdentifier,
  asOptionalString,
  asBoolean,
  asNonNegativeInt,
  asArray,
  asOneOf,
} = createContractValidators((message) => new WorkspaceContractError(message), {
  trimIdentifier: false,
  messages: {
    object: (label) => `Controller 返回的${label}格式不正确。`,
    string: (label) => `Controller 返回的${label}缺少文本字段。`,
    identifierEmpty: (label) => `Controller 返回的${label}为空。`,
    boolean: (label) => `Controller 返回的${label}状态不正确。`,
    integer: (label) => `Controller 返回的${label}数值不正确。`,
    array: (label) => `Controller 返回的${label}列表不正确。`,
    oneOf: (label) => `Controller 返回了未知的${label}。`,
  },
})

export function parseWorkspaceRepoSnapshot(value: unknown): WorkspaceRepoSnapshot {
  const data = asObject(value, '工作区仓库快照')
  const remoteUrl = asOptionalString(data.remoteUrl, '仓库远程地址')
  const branch = asOptionalString(data.branch, '仓库分支')
  const baseBranch = asOptionalString(data.baseBranch, '基线分支')
  const baseCommit = asOptionalString(data.baseCommit, '基线提交')
  return {
    relPath: asIdentifier(data.relPath, '仓库相对路径'),
    ...(remoteUrl ? { remoteUrl } : {}),
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(baseCommit ? { baseCommit } : {}),
    ...(data.dirty === undefined ? {} : { dirty: asBoolean(data.dirty, '仓库变更状态') }),
  }
}

export function parseWorkspaceSessionRef(value: unknown): WorkspaceSessionRef {
  const data = asObject(value, '工作区会话引用')
  const role = asOptionalString(data.role, '会话角色')
  const parentSessionId = asOptionalString(data.parentSessionId, '父会话 ID')
  return {
    sessionId: asIdentifier(data.sessionId, '会话 ID'),
    title: asString(data.title, '会话标题'),
    status: asIdentifier(data.status, '会话状态'),
    harnessId: asString(data.harnessId, 'Harness ID'),
    ...(role ? { role } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  }
}

export function parseWorkspace(value: unknown): Workspace {
  const data = asObject(value, '工作区')
  const projectId = data.projectId === undefined || data.projectId === null
    ? ''
    : asString(data.projectId, '工作区项目 ID')
  const machineName = asOptionalString(data.machineName, '机器名称')
  const sourceLocationId = asOptionalString(data.sourceLocationId, '源位置 ID')
  const parentWorkspaceId = asOptionalString(data.parentWorkspaceId, '父工作区 ID')
  const parentWorkspaceName = asOptionalString(data.parentWorkspaceName, '父工作区名称')
  const originPath = asOptionalString(data.originPath, '派生源路径')
  const baseRef = asOptionalString(data.baseRef, '派生基线')
  const branchName = asOptionalString(data.branchName, '工作区分支')
  const error = asOptionalString(data.error, '工作区错误')
  const repos = data.repos === undefined || data.repos === null
    ? undefined
    : asArray(data.repos, '工作区仓库列表').map(parseWorkspaceRepoSnapshot)
  const activeSessions = data.activeSessions === undefined || data.activeSessions === null
    ? undefined
    : asArray(data.activeSessions, '活跃会话列表').map(parseWorkspaceSessionRef)

  return {
    id: asIdentifier(data.id, '工作区 ID'),
    ...(data.logicalWorkspaceId == null ? {} : { logicalWorkspaceId: asIdentifier(data.logicalWorkspaceId, '逻辑工作区 ID') }),
    projectId,
    ...(data.isPersonal === undefined ? {} : { isPersonal: asBoolean(data.isPersonal, '个人空间标识') }),
    ...(data.isDefault === undefined ? {} : { isDefault: asBoolean(data.isDefault, '默认工作区标识') }),
    machineId: asIdentifier(data.machineId, '工作区机器 ID'),
    ...(machineName ? { machineName } : {}),
    name: asIdentifier(data.name, '工作区名称'),
    kind: asOneOf(data.kind, workspaceKinds, '工作区类型'),
    path: asString(data.path, '工作区路径'),
    ...(sourceLocationId ? { sourceLocationId } : {}),
    ...(parentWorkspaceId ? { parentWorkspaceId } : {}),
    ...(parentWorkspaceName ? { parentWorkspaceName } : {}),
    ...(originPath ? { originPath } : {}),
    ...(baseRef ? { baseRef } : {}),
    ...(branchName ? { branchName } : {}),
    ...(repos === undefined ? {} : { repos }),
    ...(data.hasGit === undefined ? {} : { hasGit: asBoolean(data.hasGit, 'Git 仓库标识') }),
    status: asOneOf(data.status, workspaceStatuses, '工作区状态'),
    ...(data.needsRebuild === undefined ? {} : { needsRebuild: asBoolean(data.needsRebuild, '工作区重建状态') }),
    ...(error ? { error } : {}),
    ...(activeSessions === undefined ? {} : { activeSessions }),
    createdAt: asString(data.createdAt, '工作区创建时间'),
    updatedAt: asString(data.updatedAt, '工作区更新时间'),
  }
}

export function parseWorkspacesResponse(value: unknown): { workspaces: Workspace[] } {
  const data = asObject(value, '工作区列表响应')
  const raw = data.workspaces === undefined || data.workspaces === null
    ? []
    : asArray(data.workspaces, '工作区列表')
  return { workspaces: raw.map(parseWorkspace) }
}

export function parseWorkspaceResponse(value: unknown): { workspace: Workspace } {
  const data = asObject(value, '工作区响应')
  return { workspace: parseWorkspace(data.workspace ?? data) }
}

export function parseWorkspaceDeleteResponse(value: unknown): { deleted: boolean; id: string } {
  const data = asObject(value, '删除工作区响应')
  const deleted = asBoolean(data.deleted, '工作区删除状态')
  const id = asIdentifier(data.id, '已删除工作区 ID')
  return { deleted, id }
}

export function parseWorkspaceRepoDiff(value: unknown): WorkspaceRepoDiff {
  const data = asObject(value, '工作区仓库变更')
  const branch = asOptionalString(data.branch, '当前分支')
  const baseBranch = asOptionalString(data.baseBranch, '基线分支')
  const baseCommit = asOptionalString(data.baseCommit, '基线提交')
  const stat = asOptionalString(data.stat, '变更统计')
  const diff = data.diff === undefined || data.diff === null ? undefined : asString(data.diff, '仓库差异内容')
  return {
    relPath: asIdentifier(data.relPath, '仓库相对路径'),
    ...(branch ? { branch } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(baseCommit ? { baseCommit } : {}),
    ...(data.ahead === undefined ? {} : { ahead: asNonNegativeInt(data.ahead, '领先提交数') }),
    ...(data.behind === undefined ? {} : { behind: asNonNegativeInt(data.behind, '落后提交数') }),
    ...(data.dirty === undefined ? {} : { dirty: asBoolean(data.dirty, '未提交改动状态') }),
    ...(stat ? { stat } : {}),
    ...(diff === undefined ? {} : { diff }),
  }
}

export function parseWorkspaceNonGitChange(value: unknown): WorkspaceNonGitChange {
  const data = asObject(value, '非 Git 文件变更')
  return {
    relPath: asIdentifier(data.relPath, '变更文件路径'),
    status: asIdentifier(data.status, '文件变更状态'),
  }
}

export function parseWorkspaceDiffResponse(value: unknown): WorkspaceDiffResponse {
  const data = asObject(value, '工作区变更响应')
  const originPath = asOptionalString(data.originPath, '派生源路径')
  const repos = data.repos === undefined || data.repos === null
    ? []
    : asArray(data.repos, '仓库变更列表').map(parseWorkspaceRepoDiff)
  const nonGitChanges = data.nonGitChanges === undefined || data.nonGitChanges === null
    ? []
    : asArray(data.nonGitChanges, '非 Git 变更列表').map(parseWorkspaceNonGitChange)
  return {
    workspaceId: asIdentifier(data.workspaceId, '工作区 ID'),
    path: asString(data.path, '工作区路径'),
    ...(originPath ? { originPath } : {}),
    hasGit: data.hasGit === undefined ? repos.length > 0 : asBoolean(data.hasGit, 'Git 标识'),
    clean: asBoolean(data.clean, '工作区干净状态'),
    repos,
    nonGitChanges,
    ...(data.truncated === undefined ? {} : { truncated: asBoolean(data.truncated, '截断标识') }),
  }
}

export function parseWorkspaceMergeBackRepoResult(value: unknown): WorkspaceMergeBackRepoResult {
  const data = asObject(value, '仓库合并结果')
  const strategy = asOptionalString(data.strategy, '合并策略')
  const commit = asOptionalString(data.commit, '合并提交')
  const error = asOptionalString(data.error, '合并错误')
  const conflicts = data.conflicts === undefined || data.conflicts === null
    ? undefined
    : asArray(data.conflicts, '冲突文件列表').map((entry) => asString(entry, '冲突文件'))
  return {
    relPath: asIdentifier(data.relPath, '仓库相对路径'),
    ...(data.merged === undefined ? {} : { merged: asBoolean(data.merged, '仓库合并状态') }),
    ...(strategy ? { strategy } : {}),
    ...(commit ? { commit } : {}),
    ...(conflicts === undefined ? {} : { conflicts }),
    ...(error ? { error } : {}),
  }
}

export function parseWorkspaceMergeBackResult(value: unknown): WorkspaceMergeBackResult {
  const data = asObject(value, '工作区合并回源结果')
  const repos = data.repos === undefined || data.repos === null
    ? []
    : asArray(data.repos, '合并仓库结果').map(parseWorkspaceMergeBackRepoResult)
  return {
    merged: asBoolean(data.merged, '合并状态'),
    repos,
    ...(data.nonGitApplied === undefined ? {} : { nonGitApplied: asNonNegativeInt(data.nonGitApplied, '已同步非 Git 文件数') }),
  }
}
