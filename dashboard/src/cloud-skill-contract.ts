import { isPlainObject } from './shared/contract-validators'

export type CloudSkillScope = 'personal' | 'project'

export type CloudSkillFileSummary = {
  path: string
  size: number
  sha256: string
  executable?: boolean
  isText: boolean
}

export type CloudSkillFileEntry = CloudSkillFileSummary & {
  content?: string
  contentBase64?: string
}

export type OfficialSkillStatus = {
  key: string
  repo: string
  externalSource?: boolean
  branch: string
  path: string
  protected: boolean
  autoUpdate: boolean
  syncToNode: boolean
  locallyModified: boolean
  updateAvailable: boolean
  lastCheckedAt?: string
  lastSyncedAt?: string
  lastError?: string
}

export type OfficialSkillsCheckResult = {
  checkedAt: string
  updatedIds: string[]
  skills: CloudSkillSummary[]
  error?: string
}

export type OfficialSkillUpdate = {
  autoUpdate?: boolean
  syncToNode?: boolean
  action?: 'apply' | 'follow'
}

export type CloudSkillSummary = {
  id: string
  ownerId: string
  scope: CloudSkillScope
  projectId?: string
  projectName?: string
  name: string
  slug: string
  description: string
  fileCount: number
  files: CloudSkillFileSummary[]
  hasScripts: boolean
  size: number
  skillBundle: boolean
  canEdit: boolean
  canFollowOfficial?: boolean
  integrationKey?: string
  official?: OfficialSkillStatus
  storageBinding?: { volumeId: string; path: string }
  version: number
  createdAt: string
  updatedAt: string
}

export type CloudSkillDetail = Omit<CloudSkillSummary, 'files'> & {
  files: CloudSkillFileEntry[]
}

export type CloudSkillLimits = {
  maxBundleBytes: number
  maxFiles: number
}

export type CloudSkillFileInput = {
  path: string
  content?: string
  contentBase64?: string
  executable?: boolean
}

export type CloudSkillWriteInput = {
  name: string
  slug: string
  description?: string
  projectId?: string
  files?: CloudSkillFileInput[]
  zipBase64?: string
  expectedVersion?: number
}

export type ParsedCloudSkillZip = {
  name: string
  slug: string
  description: string
  files: CloudSkillFileEntry[]
}

export function matchesCloudSkill(skill: CloudSkillSummary, filter: string): boolean {
  const query = filter.trim().toLowerCase().replace(/^\$/, '')
  return !query || [skill.name, skill.slug, skill.description, skill.projectName].some(value => value?.toLowerCase().includes(query))
}

export class CloudSkillContractError extends Error {}

function rec(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new CloudSkillContractError('云端 Skill 服务返回了无效数据。')
  }
  return value
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function reqStr(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) {
    throw new CloudSkillContractError(`云端 Skill 缺少有效${label}。`)
  }
  return value
}

function num(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new CloudSkillContractError('云端 Skill 返回了无效数值。')
  }
  return value
}

export function parseCloudSkillFileSummary(value: unknown): CloudSkillFileSummary {
  const d = rec(value)
  return {
    path: reqStr(d.path, '文件路径'),
    size: num(d.size, 0),
    sha256: str(d.sha256),
    ...(typeof d.executable === 'boolean' ? { executable: d.executable } : {}),
    isText: Boolean(d.isText),
  }
}

export function parseCloudSkillFileEntry(value: unknown): CloudSkillFileEntry {
  const d = rec(value)
  const base = parseCloudSkillFileSummary(d)
  return {
    ...base,
    ...(typeof d.content === 'string' ? { content: d.content } : {}),
    ...(typeof d.contentBase64 === 'string' ? { contentBase64: d.contentBase64 } : {}),
  }
}

function parseOfficialSkillStatus(value: unknown): OfficialSkillStatus | undefined {
  if (value == null) return undefined
  const d = rec(value)
  return {
    key: reqStr(d.key, '官方 Skill 标识'),
    repo: str(d.repo),
    ...(typeof d.externalSource === 'boolean' ? { externalSource: d.externalSource } : {}),
    branch: str(d.branch),
    path: str(d.path),
    protected: Boolean(d.protected),
    autoUpdate: Boolean(d.autoUpdate),
    syncToNode: d.syncToNode !== false,
    locallyModified: Boolean(d.locallyModified),
    updateAvailable: Boolean(d.updateAvailable),
    ...(typeof d.lastCheckedAt === 'string' && d.lastCheckedAt ? { lastCheckedAt: d.lastCheckedAt } : {}),
    ...(typeof d.lastSyncedAt === 'string' && d.lastSyncedAt ? { lastSyncedAt: d.lastSyncedAt } : {}),
    ...(typeof d.lastError === 'string' && d.lastError ? { lastError: d.lastError } : {}),
  }
}

export function parseCloudSkillSummary(value: unknown): CloudSkillSummary {
  const d = rec(value)
  const scope: CloudSkillScope = d.scope === 'project' ? 'project' : 'personal'
  const rawFiles = Array.isArray(d.files) ? d.files.map(parseCloudSkillFileSummary) : []
  const binding = d.storageBinding == null ? undefined : rec(d.storageBinding)
  const official = parseOfficialSkillStatus(d.official)
  return {
    id: reqStr(d.id, 'ID'),
    ownerId: str(d.ownerId),
    scope,
    ...(typeof d.projectId === 'string' && d.projectId ? { projectId: d.projectId } : {}),
    ...(typeof d.projectName === 'string' && d.projectName ? { projectName: d.projectName } : {}),
    name: reqStr(d.name, '名称'),
    slug: reqStr(d.slug, '调用标识'),
    description: str(d.description),
    fileCount: typeof d.fileCount === 'number' ? d.fileCount : Math.max(1, rawFiles.length),
    files: rawFiles,
    hasScripts: Boolean(d.hasScripts),
    size: num(d.size, 0),
    skillBundle: Boolean(d.skillBundle),
    canEdit: d.canEdit !== false,
    ...(typeof d.canFollowOfficial === 'boolean' ? { canFollowOfficial: d.canFollowOfficial } : {}),
    ...(typeof d.integrationKey === 'string' && d.integrationKey ? { integrationKey: d.integrationKey } : {}),
    ...(official ? { official } : {}),
    ...(binding ? { storageBinding: { volumeId: reqStr(binding.volumeId, '存储卷 ID'), path: reqStr(binding.path, '存储路径') } } : {}),
    version: num(d.version, 1),
    createdAt: reqStr(d.createdAt, '创建时间'),
    updatedAt: reqStr(d.updatedAt, '更新时间'),
  }
}

export function parseOfficialSkillsCheckResponse(value: unknown): OfficialSkillsCheckResult {
  const d = rec(value)
  if (!Array.isArray(d.skills)) throw new CloudSkillContractError('官方 Skill 检查结果格式无效。')
  return {
    checkedAt: str(d.checkedAt),
    updatedIds: Array.isArray(d.updatedIds) ? d.updatedIds.filter((item): item is string => typeof item === 'string') : [],
    skills: d.skills.map(parseCloudSkillSummary),
    ...(typeof d.error === 'string' && d.error ? { error: d.error } : {}),
  }
}

export function parseCloudSkillsResponse(value: unknown): { skills: CloudSkillSummary[]; limits: CloudSkillLimits } {
  const d = rec(value)
  if (!Array.isArray(d.skills)) throw new CloudSkillContractError('云端 Skill 列表格式无效。')
  const lim = d.limits && typeof d.limits === 'object' ? (d.limits as Record<string, unknown>) : {}
  return {
    skills: d.skills.map(parseCloudSkillSummary),
    limits: {
      maxBundleBytes: typeof lim.maxBundleBytes === 'number' ? lim.maxBundleBytes : 8 * 1024 * 1024,
      maxFiles: typeof lim.maxFiles === 'number' ? lim.maxFiles : 64,
    },
  }
}

export function parseCloudSkillDetailResponse(value: unknown): CloudSkillDetail {
  const root = rec(value)
  const d = rec(root.skill)
  const base = parseCloudSkillSummary(d)
  const files = Array.isArray(d.files) ? d.files.map(parseCloudSkillFileEntry) : []
  return {
    ...base,
    files,
  }
}

export function parseParsedCloudSkillZip(value: unknown): ParsedCloudSkillZip {
  const d = rec(value)
  if (!Array.isArray(d.files)) throw new CloudSkillContractError('压缩包文件列表无效。')
  return {
    name: str(d.name),
    slug: str(d.slug),
    description: str(d.description),
    files: d.files.map(parseCloudSkillFileEntry),
  }
}

export function normalizeCloudSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^\$+/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned.slice(0, 64).replace(/-+$/, '')
}

export function validCloudSkillSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug)
}

export function parseSkillFrontmatterClient(md: string): { name: string; description: string; body: string } {
  const norm = md.replace(/\r\n/g, '\n')
  if (!norm.startsWith('---\n')) {
    return { name: '', description: '', body: md }
  }
  const rest = norm.slice(4)
  let endIdx = rest.indexOf('\n---\n')
  let endLen = 5
  if (endIdx < 0 && rest.endsWith('\n---')) {
    endIdx = rest.length - 4
    endLen = 4
  }
  if (endIdx < 0) return { name: '', description: '', body: md }
  const header = rest.slice(0, endIdx)
  const body = rest.slice(endIdx + endLen).replace(/^\n+/, '')
  let name = ''
  let description = ''
  for (const line of header.split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const k = line.slice(0, colon).trim()
    const v = line.slice(colon + 1).trim().replace(/^["']|["']$/g, '')
    if (k === 'name' && !name) name = v
    if (k === 'description' && !description) description = v
  }
  return { name, description, body }
}

export function syncSkillFrontmatterClient(md: string, slug: string, description: string): string {
  const parsed = parseSkillFrontmatterClient(md)
  const cleanSlug = slug.trim() || parsed.name || 'my-skill'
  const singleDesc = (description.trim() || parsed.description || cleanSlug).replace(/\s+/g, ' ').trim()
  const needsQuote = /[:#{}[\]&*!|>'%@`]/.test(singleDesc)
  const descYaml = needsQuote ? `"${singleDesc.replace(/"/g, '\\"')}"` : singleDesc
  const body = parsed.body.trim() || `# ${cleanSlug}\n\n在此编写 Skill 的执行步骤、注意事项与脚本说明。`
  return `---\nname: ${cleanSlug}\ndescription: ${descYaml}\n---\n\n${body}\n`
}
