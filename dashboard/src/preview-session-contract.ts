export type PreviewSessionScope = 'project' | 'machine' | 'personal'
export type PreviewSessionSourceKind = 'url' | 'asset' | 'workspace_file'

export interface PreviewSession {
  id: string
  scope: PreviewSessionScope
  ownerId: string
  projectId?: string
  machineId?: string
  sourceKind: PreviewSessionSourceKind
  title: string
  url?: string
  assetId?: string
  assetName?: string
  assetMediaType?: string
  assetSize?: number
  assetPreviewable?: boolean
  assetSha256?: string
  workspaceCwd?: string
  workspacePath?: string
  pluginId?: string
  createdAt: string
  updatedAt: string
}

export interface CreatePreviewSessionInput {
  scope?: PreviewSessionScope
  projectId?: string
  machineId?: string
  sourceKind: PreviewSessionSourceKind
  title?: string
  url?: string
  assetId?: string
  workspaceCwd?: string
  workspacePath?: string
  pluginId?: string
}

export interface UpdatePreviewSessionInput {
  title?: string
  url?: string
  assetId?: string
  pluginId?: string
}

export class PreviewSessionContractError extends Error {
  constructor(message = '服务返回的预览会话数据无效。') {
    super(message)
  }
}

const PREVIEW_SESSION_ID_RE = /^psess_[0-9a-f]{32}$/

const COMMON_FILE_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'scss', 'less', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx',
  'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv', 'md', 'mdx', 'txt',
  'go', 'py', 'rs', 'java', 'kt', 'swift', 'rb', 'php', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs',
  'sh', 'bash', 'zsh', 'ps1', 'sql', 'vue', 'svelte', 'astro',
  'mod', 'sum', 'lock', 'env', 'ini', 'cfg', 'conf', 'proto', 'graphql', 'prisma', 'gradle',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'glb', 'gltf', 'stl', 'obj', 'zip', 'tar', 'gz',
  'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov',
])

export function isValidPreviewSessionId(value: unknown): value is string {
  return typeof value === 'string' && PREVIEW_SESSION_ID_RE.test(value)
}

export function looksLikePreviewUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\s\p{Cc}\u2028\u2029]/u.test(trimmed)) return false
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return Boolean(parsed.hostname) && !parsed.username && !parsed.password
    } catch {
      return false
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    // Allow host:port(/...), reject non-http schemes like javascript:, file:, mailto:, Windows C:\
    if (!/^[a-z0-9.-]+:\d{1,5}(?:[/?#]|$)/i.test(trimmed)) return false
  }
  const hostPart = trimmed.split(/[/?#]/, 1)[0] ?? ''
  if (!hostPart || hostPart.includes('\\')) return false
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/i.test(hostPart)) return true
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*:\d{1,5}$/i.test(hostPart)) return true
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(hostPart)) return false
  const labels = hostPart.toLowerCase().split('.')
  const tld = labels[labels.length - 1] ?? ''
  if (tld.length < 2 || /^\d+$/.test(tld)) return false
  // Avoid treating bare filenames like "app.tsx" or "README.md" as URLs unless there is a path/query or www. prefix.
  if (COMMON_FILE_EXTENSIONS.has(tld) && labels[0] !== 'www' && !/[/?#]/.test(trimmed)) {
    return false
  }
  return true
}

export function normalizeUserPreviewUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('请输入网页 URL。')
  if (trimmed.length > 2048 || /[\p{Cc}\u2028\u2029]/u.test(trimmed)) {
    throw new Error('URL 格式无效或包含非法字符。')
  }
  let candidate = trimmed
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) && !/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[::1\]|[a-z0-9.-]+):\d{1,5}(?:[/?#]|$)/i.test(candidate)) {
      throw new Error('仅支持 http:// 或 https:// 协议的网页地址。')
    }
    const local = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[::1\])(?::\d+|\/|$)/i.test(candidate)
    candidate = `${local ? 'http' : 'https'}://${candidate}`
  }
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 网页地址。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的网页地址。')
  }
  if (!parsed.hostname) {
    throw new Error('网页地址缺少有效域名或主机名。')
  }
  if (parsed.username || parsed.password) {
    throw new Error('网页地址不能包含用户名或密码凭据。')
  }
  return parsed.toString()
}

export function defaultPreviewUrlTitle(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const cleanPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
    const label = `${parsed.host}${cleanPath}`
    return [...label].slice(0, 80).join('') || parsed.host
  } catch {
    return '网页预览'
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PreviewSessionContractError()
  }
  return value as Record<string, unknown>
}

function reqString(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new PreviewSessionContractError()
  return value
}

function optString(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new PreviewSessionContractError()
  return value
}

export function parsePreviewSession(value: unknown): PreviewSession {
  const data = asObject(value)
  const id = reqString(data.id)
  if (!isValidPreviewSessionId(id)) throw new PreviewSessionContractError('预览会话 ID 无效。')
  const scope = data.scope
  if (scope !== 'project' && scope !== 'machine' && scope !== 'personal') {
    throw new PreviewSessionContractError('预览会话归属范围无效。')
  }
  const sourceKind = data.sourceKind
  if (sourceKind !== 'url' && sourceKind !== 'asset' && sourceKind !== 'workspace_file') {
    throw new PreviewSessionContractError('预览会话来源类型无效。')
  }
  const ownerId = reqString(data.ownerId)
  const title = reqString(data.title)
  const createdAt = reqString(data.createdAt)
  const updatedAt = reqString(data.updatedAt)
  const projectId = optString(data.projectId)
  const machineId = optString(data.machineId)
  const url = optString(data.url)
  const assetId = optString(data.assetId)
  const assetName = optString(data.assetName)
  const assetMediaType = optString(data.assetMediaType)
  const assetSha256 = optString(data.assetSha256)
  const workspaceCwd = optString(data.workspaceCwd)
  const workspacePath = optString(data.workspacePath)
  const pluginId = optString(data.pluginId)

  let assetSize: number | undefined
  if (data.assetSize !== undefined && data.assetSize !== null) {
    if (typeof data.assetSize !== 'number' || !Number.isSafeInteger(data.assetSize) || data.assetSize < 0) {
      throw new PreviewSessionContractError()
    }
    assetSize = data.assetSize
  }
  let assetPreviewable: boolean | undefined
  if (data.assetPreviewable !== undefined && data.assetPreviewable !== null) {
    if (typeof data.assetPreviewable !== 'boolean') throw new PreviewSessionContractError()
    assetPreviewable = data.assetPreviewable
  }
  if (sourceKind === 'url' && !url) throw new PreviewSessionContractError('URL 预览会话缺少地址。')
  if (sourceKind === 'asset' && !assetId) throw new PreviewSessionContractError('文件预览会话缺少资产 ID。')
  if (sourceKind === 'workspace_file' && (!machineId || !workspaceCwd || !workspacePath)) {
    throw new PreviewSessionContractError('工作区文件预览会话缺少路径信息。')
  }

  return {
    id,
    scope,
    ownerId,
    ...(projectId ? { projectId } : {}),
    ...(machineId ? { machineId } : {}),
    sourceKind,
    title,
    ...(url ? { url } : {}),
    ...(assetId ? { assetId } : {}),
    ...(assetName ? { assetName } : {}),
    ...(assetMediaType ? { assetMediaType } : {}),
    ...(assetSize !== undefined ? { assetSize } : {}),
    ...(assetPreviewable !== undefined ? { assetPreviewable } : {}),
    ...(assetSha256 ? { assetSha256 } : {}),
    ...(workspaceCwd ? { workspaceCwd } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(pluginId ? { pluginId } : {}),
    createdAt,
    updatedAt,
  }
}

export function parsePreviewSessionResult(value: unknown): PreviewSession {
  const outer = asObject(value)
  return parsePreviewSession(outer.previewSession ?? outer)
}

export function parsePreviewSessionList(value: unknown): PreviewSession[] {
  const outer = asObject(value)
  const raw = outer.previewSessions
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new PreviewSessionContractError()
  return raw.map(parsePreviewSession)
}
