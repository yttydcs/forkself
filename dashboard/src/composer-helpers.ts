import type { ComposerAttachmentItem, Harness, InvitationRole, Machine, MessageAttachment, MessageReference, ProjectRole, RepoManifest, Token, WorkspaceProbeDetail, WorkspaceProbeEntry } from './types'
import { deliveredPreview } from './attachment-preview'
import { validCloudSkillSlug, type CloudSkillSummary } from './cloud-skill-contract'
import type { DeviceType } from './device-resource-contract'

export const MAX_ATTACHMENTS = 8
export const MAX_MESSAGE_ATTACHMENT_BYTES = 64 * 1024 * 1024
// Review screenshots and annotated images have a separate rendering budget.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export function attachmentBytes(files: readonly { size?: number }[]) {
  return files.reduce((total, file) => total + (file.size ?? 0), 0)
}

export function restoreComposerAttachment(file: MessageAttachment, localId: string, projectId: string | undefined, previewUrl: string): ComposerAttachmentItem {
  return {
    localId, projectId, assetId: file.assetId,
    name: file.name || '附件',
    mediaType: file.mediaType || 'application/octet-stream',
    size: file.size ?? 0,
    previewable: file.previewable,
    status: 'ready',
    previewUrl: deliveredPreview(file) === 'image' ? previewUrl : undefined,
  }
}

export const roleLabels: Record<ProjectRole, string> = {
  owner: '创建者',
  admin: '可管理',
  editor: '可新建',
  viewer: '可查看',
}

export const roleDescriptions: Record<InvitationRole, string> = {
  admin: '调整项目设置、管理成员与邀请、关联自己的机器与设备',
  editor: '在项目已关联机器上新建会话、调用项目关联远程设备、查看共享给自己的会话',
  viewer: '查看项目内公开给自己或全员的会话与项目记忆',
}

export function canManageProject(role?: ProjectRole): boolean {
  return role === 'owner' || role === 'admin'
}

export function canCreateProjectSession(role?: ProjectRole): boolean {
  return canManageProject(role) || role === 'editor'
}

export const routineProbeReason = /^Executable found; login\/provider readiness is unverified until session startup\.(?: Last negotiated capabilities; native resume is rechecked during session initialization\.)?$/

// Keeps explicit UI context within declared roots; the Controller still authorizes real paths.
export function isDirectoryWithinRoots(directory: string, roots: readonly string[], os: string): boolean {
  const windows = os.toLowerCase() === 'windows'
  function normalized(value: string): string | null {
    const path = windows ? value.replace(/\\/g, '/').toLowerCase() : value
    if (windows ? !/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+)/.test(path) : !path.startsWith('/')) return null
    const segments: string[] = []
    for (const segment of path.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (!segments.length) return null
        segments.pop()
      } else segments.push(segment)
    }
    return `${path.startsWith('//') ? '//' : path.startsWith('/') ? '/' : ''}${segments.join('/')}`
  }
  const candidate = normalized(directory)
  return candidate !== null && roots.some((root) => {
    const base = normalized(root)
    return base !== null && (candidate === base || candidate.startsWith(base === '/' ? '/' : `${base}/`))
  })
}

export function consumeInviteFragment(
  loc: Pick<Location, 'hash' | 'pathname' | 'search'> = window.location,
  hist: Pick<History, 'replaceState'> = window.history,
): string | null {
  const hash = loc.hash?.trim() ?? ''
  if (!hash) return null
  const match = hash.match(/^#(?:\/)?invite[=/](.+)$/)
  if (!match) return null
  let token: string
  try {
    token = decodeURIComponent(match[1]).trim()
  } catch {
    token = match[1].trim()
  }
  try {
    hist.replaceState(null, '', `${loc.pathname}${loc.search}`)
  } catch {
    // History replacement can be restricted in detached or opaque test environments.
  }
  if (!token || /\s/.test(token)) return null
  return token
}

export function buildInviteUrl(origin: string, inviteToken: string): string {
  return `${origin.replace(/\/$/, '')}/#invite=${encodeURIComponent(inviteToken)}`
}

export function extractInviteTokenInput(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    if (trimmed.includes('#')) {
      const parsed = new URL(trimmed, 'https://placeholder.invalid')
      const match = parsed.hash.match(/^#(?:\/)?invite[=/](.+)$/)
      if (match) return decodeURIComponent(match[1]).trim()
    }
  } catch {
    // Fall back to returning the trimmed text when not formatted as a URL.
  }
  return trimmed
}

export function deriveSessionTitle(prompt: string, fallback = '新对话'): string {
  const firstLine = prompt
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .find(Boolean)
  if (!firstLine) return fallback
  const chars = Array.from(firstLine)
  if (chars.length <= 48) return firstLine
  return `${chars.slice(0, 47).join('').trimEnd()}…`
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const CLOUD_SKILL_TOKEN_PREFIX = 'cloud_skill:'

export function buildCloudSkillTokens(cloudSkills: readonly CloudSkillSummary[], projectId?: string): Token[] {
  if (!cloudSkills.length) return []
  const scoped = cloudSkills.filter((skill) => {
    if (skill.official && !skill.official.syncToNode) {
      return false
    }
    if (skill.scope === 'project') {
      return Boolean(projectId && skill.projectId === projectId)
    }
    return true
  })
  // Prefer project skills over personal skills when both share the same $slug in a project session
  scoped.sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === 'project' ? -1 : 1
    return a.slug.localeCompare(b.slug)
  })
  const seenSlugs = new Set<string>()
  const out: Token[] = []
  for (const skill of scoped) {
    if (!skill.slug || seenSlugs.has(skill.slug)) continue
    seenSlugs.add(skill.slug)
    const scopeBadge = skill.scope === 'project' ? '项目云端' : '个人云端'
    const badge = skill.hasScripts ? `${scopeBadge} · 脚本` : scopeBadge
    const descParts = [skill.name]
    if (skill.description && skill.description !== skill.name) {
      descParts.push(skill.description)
    }
    out.push({
      id: `${CLOUD_SKILL_TOKEN_PREFIX}${skill.id}`,
      kind: 'skill',
      prefix: '$',
      name: skill.slug,
      description: descParts.join(' · '),
      insertText: `$${skill.slug}`,
      badge,
      source: 'cloud',
    })
  }
  return out
}

export function mergeComposerTokens(nativeTokens: readonly Token[], cloudTokens: readonly Token[]): Token[] {
  if (!cloudTokens.length) return nativeTokens as Token[]
  if (!nativeTokens.length) return cloudTokens as Token[]
  const cloudInsertTexts = new Set(cloudTokens.map((t) => t.insertText))
  const filteredNative = nativeTokens.filter((t) => !(t.kind === 'skill' && t.prefix === '$' && cloudInsertTexts.has(t.insertText)))
  return [...cloudTokens, ...filteredNative]
}

export function extractReferencedCloudSkillIds(text: string, tokens: readonly Token[]): string[] {
  if (!text.trim() || !tokens.length) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const token of tokens) {
    const isCloud = token.source === 'cloud' || token.id.startsWith(CLOUD_SKILL_TOKEN_PREFIX)
    if (!isCloud || token.kind !== 'skill' || token.prefix !== '$') continue
    const cleanId = token.id.startsWith(CLOUD_SKILL_TOKEN_PREFIX)
      ? token.id.slice(CLOUD_SKILL_TOKEN_PREFIX.length)
      : token.id
    if (!cleanId || cleanId.length > 256 || seen.has(cleanId)) continue
    const candidates = [token.insertText.trim(), `${token.prefix}${token.name}`.trim()].filter(Boolean)
    const matched = candidates.some((candidate) => {
      const pattern = new RegExp(`(?:^|\\s)${escapeRegex(candidate)}(?=$|\\s|[.,;:!?)\\]}'"，。；：！？）】])`)
      return pattern.test(text)
    })
    if (matched) {
      seen.add(cleanId)
      ids.push(cleanId)
      if (ids.length >= 16) break
    }
  }
  return ids
}

export function extractReferencedSkillIds(text: string, tokens: readonly Token[], protocol?: Harness['protocol']): string[] {
  if (protocol !== 'codex-app-server' || !text.trim() || !tokens.length) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.source === 'cloud' || token.id.startsWith(CLOUD_SKILL_TOKEN_PREFIX)) continue
    if (token.kind !== 'skill' || token.prefix !== '$') continue
    if (!token.id || token.id.length > 256 || seen.has(token.id)) continue
    const candidates = [token.insertText.trim(), `${token.prefix}${token.name}`.trim()].filter(Boolean)
    const matched = candidates.some((candidate) => {
      const pattern = new RegExp(`(?:^|\\s)${escapeRegex(candidate)}(?=$|\\s|[.,;:!?)\\]}'"，。；：！？）】])`)
      return pattern.test(text)
    })
    if (matched) {
      seen.add(token.id)
      ids.push(token.id)
      if (ids.length >= 32) break
    }
  }
  return ids
}

export type ComposerTrigger =
  | { kind: 'reserved-hash'; raw: string; start: number; end: number }
  | { kind: 'autocomplete'; prefix: string; query: string; start: number; end: number; matches: Token[] }

export function detectComposerTrigger(text: string, cursor: number, tokens: readonly Token[]): ComposerTrigger | null {
  const clamped = Math.max(0, Math.min(cursor, text.length))
  const before = text.slice(0, clamped)
  const match = before.match(/(?:^|\s)([^\s]+)$/)
  if (!match) return null
  const raw = match[1]
  const end = clamped
  const start = end - raw.length

  if (raw.startsWith('#')) {
    return { kind: 'reserved-hash', raw, start, end }
  }

  const prefixes = [...new Set(tokens.map((token) => token.prefix).filter(Boolean))].sort((a, b) => b.length - a.length)
  const prefix = prefixes.find((candidate) => raw.startsWith(candidate))
  if (!prefix) return null

  const query = raw.slice(prefix.length).toLowerCase()
  const matches = tokens.filter((token) => {
    if (token.prefix !== prefix) return false
    if (!query) return true
    return (
      token.name.toLowerCase().includes(query) ||
      token.insertText.toLowerCase().includes(query) ||
      (token.description?.toLowerCase().includes(query) ?? false)
    )
  })
  return { kind: 'autocomplete', prefix, query, start, end, matches }
}

export function summarizeDirectoryLabel(cwd: string, alias?: string): string {
  const trimmedAlias = alias?.trim()
  if (trimmedAlias) return trimmedAlias
  const trimmed = cwd.trim()
  if (!trimmed) return ''
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '')
  if (!withoutTrailing) return trimmed
  if (/^[a-zA-Z]:$/.test(withoutTrailing)) return `${withoutTrailing}\\`
  const parts = withoutTrailing.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) ?? trimmed
}

export function sameDirectoryPath(left: string, right: string, os?: string): boolean {
  const normalize = (value: string) => {
    const trimmed = value.trim().replace(/[\\/]+$/, '')
    const slashes = trimmed.replace(/\\/g, '/')
    const lower = os?.toLowerCase() === 'windows' || /^[a-zA-Z]:\//.test(slashes)
    return lower ? slashes.toLowerCase() : slashes
  }
  const a = normalize(left)
  const b = normalize(right)
  return Boolean(a && b && a === b)
}

export function isSameOrSubdirectoryPath(candidate: string, base: string, os?: string): boolean {
  const normalize = (value: string) => {
    const trimmed = value.trim().replace(/[\\/]+$/, '')
    const slashes = trimmed.replace(/\\/g, '/')
    const lower = os?.toLowerCase() === 'windows' || /^[a-zA-Z]:\//.test(slashes)
    return lower ? slashes.toLowerCase() : slashes
  }
  const c = normalize(candidate)
  const b = normalize(base)
  if (!c || !b) return false
  return c === b || c.startsWith(b === '/' ? '/' : `${b}/`)
}

export function defaultManagedProjectRoot(machine: Pick<Machine, 'os' | 'roots'>, projectId: string): string {
  const root = machine.roots[0]?.trim().replace(/[\\/]+$/, '') ?? ''
  if (!root || !projectId) return ''
  const sep = machine.os.toLowerCase() === 'windows' || /^[a-zA-Z]:/.test(root) ? '\\' : '/'
  return `${root}${sep}.aib-workspaces${sep}projects${sep}${projectId}`
}

export function buildRepoManifestFromProbe(
  detail?: WorkspaceProbeDetail,
  entry?: WorkspaceProbeEntry,
): RepoManifest | undefined {
  const primaryRemoteUrl = detail?.gitRemoteUrl?.trim() || entry?.gitRemoteUrl?.trim() || undefined
  const defaultBranch = detail?.gitBranch?.trim() || entry?.gitBranch?.trim() || undefined
  const subrepos = detail?.subrepos
    ?.filter((item) => Boolean(item.gitRemoteUrl?.trim()))
    .map((item) => ({
      relPath: item.relPath,
      remoteUrl: item.gitRemoteUrl!.trim(),
      ...(item.gitBranch?.trim() ? { defaultBranch: item.gitBranch.trim() } : {}),
    }))
  if (!primaryRemoteUrl && !subrepos?.length) return undefined
  return {
    ...(primaryRemoteUrl ? { primaryRemoteUrl } : {}),
    ...(primaryRemoteUrl && defaultBranch ? { defaultBranch } : {}),
    ...(subrepos?.length ? { subrepos } : {}),
  }
}

export type MachineSelectionResult = {
  machine?: Machine
  routedCrossMachine: boolean
  tier: 1 | 2 | 3
}

function machineHasCapability(machine: Machine, harnessId?: string): boolean {
  if (harnessId) {
    return machine.harnesses.some((item) => item.id === harnessId && item.available)
  }
  return machine.harnesses.some((item) => item.available)
}

/**
 * 3-tier deterministic machine-affinity & capability selector:
 * 1. Prefer preferredMachineId if online and has the requested harnessId (or >=1 available harness when unselected).
 * 2. Fall back to an online scoped machine with the required harness capability (preferring machines with spare capacity),
 *    never choosing an agent-less relay node or offline machine while a capable online machine exists.
 * 3. When no machine meets capability requirements, return undefined (tier 3) so callers surface an honest status.
 */
export function selectCapableMachine(params: {
  machines: readonly Machine[]
  activeCounts?: ReadonlyMap<string, number>
  preferredMachineId?: string
  harnessId?: string
}): MachineSelectionResult {
  const { machines, activeCounts, preferredMachineId, harnessId } = params
  const onlineMachines = machines.filter((machine) => machine.online && !machine.revoked)
  const hasCapacity = (machine: Machine) => (activeCounts?.get(machine.id) ?? 0) < machine.capacity

  if (preferredMachineId) {
    const preferred = onlineMachines.find((machine) => machine.id === preferredMachineId)
    if (preferred && machineHasCapability(preferred, harnessId)) {
      return { machine: preferred, routedCrossMachine: false, tier: 1 }
    }
  }

  const capableWithCapacity = onlineMachines.find(
    (machine) => machineHasCapability(machine, harnessId) && hasCapacity(machine),
  )
  if (capableWithCapacity) {
    return {
      machine: capableWithCapacity,
      routedCrossMachine: Boolean(preferredMachineId && capableWithCapacity.id !== preferredMachineId),
      tier: 2,
    }
  }

  const capableAny = onlineMachines.find((machine) => machineHasCapability(machine, harnessId))
  if (capableAny) {
    return {
      machine: capableAny,
      routedCrossMachine: Boolean(preferredMachineId && capableAny.id !== preferredMachineId),
      tier: 2,
    }
  }

  return { machine: undefined, routedCrossMachine: false, tier: 3 }
}

export type ComposerReferenceOption = MessageReference & {
  label: string
  badge?: string
  harnessId?: string
  deviceType?: DeviceType
  os?: string
  online?: boolean
  searchText?: string
}

export type ReferenceFilterKind = 'all' | 'file' | 'session' | 'memory' | 'table' | 'device'

export type ComposerReferenceTrigger = {
  kind: 'reference'
  query: string
  start: number
  end: number
}

export function detectReferenceTrigger(text: string, cursor: number): ComposerReferenceTrigger | null {
  const clamped = Math.max(0, Math.min(cursor, text.length))
  const before = text.slice(0, clamped)
  const match = before.match(/(?:^|\s)(@[^\s]*)$/)
  if (!match) return null
  const raw = match[1]
  const query = raw.slice(1)
  const end = clamped
  const start = end - raw.length
  return { kind: 'reference', query, start, end }
}

function normalizePathText(value: string): string {
  return value.replace(/\\/g, '/').toLowerCase()
}

function basenameOfPath(normalizedPath: string): string {
  const trimmed = normalizedPath.replace(/\/+$/, '')
  const slashIdx = trimmed.lastIndexOf('/')
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true
  let matched = 0
  for (let i = 0; i < haystack.length && matched < needle.length; i += 1) {
    if (haystack[i] === needle[matched]) matched += 1
  }
  return matched === needle.length
}

function scoreReferenceOption(item: ComposerReferenceOption, normalizedQuery: string): number {
  const labelNorm = normalizePathText(item.label)
  const idNorm = normalizePathText(item.id)
  const baseNorm = basenameOfPath(labelNorm)

  if (baseNorm === normalizedQuery || labelNorm === normalizedQuery || idNorm === normalizedQuery) return 100
  if (baseNorm.startsWith(normalizedQuery)) return 85
  if (labelNorm.startsWith(normalizedQuery) || idNorm.startsWith(normalizedQuery)) return 75
  if (baseNorm.includes(normalizedQuery)) return 65
  if (labelNorm.includes(normalizedQuery) || idNorm.includes(normalizedQuery)) return 55
  if (isOrderedSubsequence(normalizedQuery, labelNorm) || isOrderedSubsequence(normalizedQuery, idNorm)) return 40

  const extraNorm = normalizePathText(`${item.sublabel ?? ''} ${item.searchText ?? ''}`)
  if (extraNorm.includes(normalizedQuery)) return 25
  return 0
}

export function filterReferenceOptions(
  options: readonly ComposerReferenceOption[],
  query: string,
  filter: ReferenceFilterKind = 'all',
  limit = 10,
): ComposerReferenceOption[] {
  const normalizedQuery = normalizePathText(query.trim())
  const filtered: ComposerReferenceOption[] = []
  for (const item of options) {
    if (filter === 'file' && item.kind !== 'file' && item.kind !== 'drive_file') continue
    if (filter === 'session' && item.kind !== 'session') continue
    if (filter === 'memory' && item.kind !== 'memory') continue
    if (filter === 'table' && item.kind !== 'table') continue
    if (filter === 'device' && item.kind !== 'device' && item.kind !== 'machine') continue
    filtered.push(item)
  }
  if (!normalizedQuery) return filtered.slice(0, limit)

  const scored: Array<{ item: ComposerReferenceOption; score: number; index: number }> = []
  for (let index = 0; index < filtered.length; index += 1) {
    const item = filtered[index]
    const score = scoreReferenceOption(item, normalizedQuery)
    if (score > 0) scored.push({ item, score, index })
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.item.label.length !== b.item.label.length) return a.item.label.length - b.item.label.length
    return a.index - b.index
  })
  return scored.slice(0, limit).map((entry) => entry.item)
}

export function listActiveReferences(
  text: string,
  tracked: readonly MessageReference[],
): MessageReference[] {
  if (!text.trim() || !tracked.length) return []
  const result: MessageReference[] = []
  const seen = new Set<string>()
  for (const ref of tracked) {
    const label = ref.label?.trim()
    if (!label) continue
    const key = `${ref.kind}:${ref.id}`
    if (seen.has(key)) continue
    if (text.includes(`@${label}`)) {
      seen.add(key)
      result.push({ ...ref, label })
      if (result.length >= 16) break
    }
  }
  return result
}

export function extractActiveReferences(
  text: string,
  tracked: readonly MessageReference[],
): (Pick<MessageReference, 'kind' | 'id'> & { sublabel?: string })[] {
  return listActiveReferences(text, tracked).map(({ kind, id, sublabel }) => ({
    kind,
    id,
    ...(kind === 'file' && sublabel === 'dir' ? { sublabel: 'dir' } : {}),
  }))
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function normalizePastedFilename(file: Pick<File, 'name' | 'type'>, now = new Date()): string {
  const raw = file.name?.trim() ?? ''
  if (raw && raw.toLowerCase() !== 'image.png' && raw.toLowerCase() !== 'blob') {
    return raw
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const extByType: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'text/plain': 'txt',
    'application/pdf': 'pdf',
  }
  const ext = extByType[file.type] ?? (raw.includes('.') ? raw.split('.').pop() : undefined) ?? 'png'
  const prefix = file.type.startsWith('image/') || !file.type ? '粘贴图片' : '粘贴文件'
  return `${prefix}-${stamp}.${ext}`
}

export async function encodeFileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取文件，请重新选择。'))
    reader.onload = () => {
      const value = reader.result
      if (typeof value !== 'string' || !value.includes(',')) {
        reject(new Error('文件编码失败。'))
      } else {
        resolve(value.slice(value.indexOf(',') + 1))
      }
    }
    reader.readAsDataURL(file)
  })
}

export type ReferenceTextSegment = {
  text: string
  highlighted: boolean
  ref?: MessageReference
  skill?: Token
}

export function buildSkillHighlightIndex(tokens: readonly Token[]): ReadonlyMap<string, Token> {
  const skills = new Map<string, Token>()
  for (const token of tokens) {
    if (token.kind !== 'skill' || token.prefix !== '$') continue
    const mention = token.insertText.trim()
    if (mention.startsWith('$') && validCloudSkillSlug(mention.slice(1)) && !skills.has(mention)) {
      skills.set(mention, token)
    }
  }
  return skills
}

export function segmentReferenceHighlights(
  text: string,
  activeRefs: readonly MessageReference[],
  skills?: ReadonlyMap<string, Token>,
): ReferenceTextSegment[] {
  if (!text) return []
  if (!activeRefs.length && (!skills?.size || !text.includes('$'))) return [{ text, highlighted: false }]
  const tokenEntries = activeRefs
    .map((ref) => ({ ref, label: ref.label?.trim() ?? '' }))
    .filter((entry) => Boolean(entry.label))
    .map((entry) => ({ token: `@${entry.label}`, ref: entry.ref }))
    .sort((a, b) => b.token.length - a.token.length)
  // Match the Controller's resources.SkillMentions boundaries, keeping each occurrence for display.
  const skillLeadBoundary = /[\p{White_Space}([{"'“‘<]/u
  const skillMention = /\$[a-z0-9-]{1,64}(?=$|[\p{White_Space}.,;:!?)\]}"'”’>，。；：！？）】》、])/uy
  const segments: ReferenceTextSegment[] = []
  let cursor = 0
  let plainStart = 0
  while (cursor < text.length) {
    let matched: ReferenceTextSegment | undefined
    if (text[cursor] === '@') {
      const entry = tokenEntries.find((entry) => text.startsWith(entry.token, cursor))
      if (entry) matched = { text: entry.token, highlighted: true, ref: entry.ref }
    } else if (text[cursor] === '$' && skills?.size && (cursor === 0 || skillLeadBoundary.test(text[cursor - 1]))) {
      skillMention.lastIndex = cursor
      const mention = skillMention.exec(text)?.[0]
      const skill = mention && skills.get(mention)
      if (skill) matched = { text: mention, highlighted: true, skill }
    }
    if (matched) {
      if (cursor > plainStart) segments.push({ text: text.slice(plainStart, cursor), highlighted: false })
      segments.push(matched)
      cursor += matched.text.length
      plainStart = cursor
    } else {
      cursor += 1
    }
  }
  if (plainStart < text.length) segments.push({ text: text.slice(plainStart), highlighted: false })
  return segments
}
