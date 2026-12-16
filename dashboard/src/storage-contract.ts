import { createContractValidators } from './shared/contract-validators'

export type StorageScope = 'global' | 'personal'
export type VolumeKind = 'allocated_home' | 'personal_volume' | 'project_shared' | 'global_root'

export type NodeStorageReport = {
  dataRoot: string
  workspaceDir: string
  storageDir: string
  cacheDir: string
  allowedRoots: string[]
  totalBytes: number
  freeBytes: number
}

export type StorageDriverField = {
  key: string
  label: string
  type: 'text' | 'password' | 'number' | 'boolean' | 'select' | 'machine_select'
  required?: boolean
  defaultValue?: string | number | boolean
  placeholder?: string
  helpText?: string
  secret?: boolean
  adminOnly?: boolean
  options?: { value: string; label: string }[]
}

export type StorageDriverCapabilities = {
  nativeDir: boolean
  rangeRead: boolean
  streamingWrite: boolean
  directRedirect: boolean
  quotaReport: boolean
  oauthProvider?: string
}

export type StorageDriverDescriptor = {
  id: string
  name: string
  category: 'local' | 'node' | 'object' | 'cloud_drive' | 'protocol'
  description: string
  adminOnly?: boolean
  capabilities: StorageDriverCapabilities
  fields: StorageDriverField[]
  setupGuide?: string[]
}

export type StorageQuota = { totalBytes?: number; freeBytes?: number; usedBytes?: number }

export type StorageDevice = {
  id: string
  scope: StorageScope
  ownerId: string
  name: string
  driver: string
  description?: string
  config: Record<string, unknown>
  secretSet: Record<string, boolean>
  status: 'online' | 'offline' | 'unconfigured' | 'error'
  statusMessage?: string
  quota?: StorageQuota
  isSystemDefault?: boolean
  createdAt: string
  updatedAt: string
}

export type StorageDeviceInput = Pick<StorageDevice, 'scope' | 'name' | 'driver' | 'description'> & {
  config?: Record<string, unknown>
  secrets?: Record<string, string>
}

export type ReplicaRule = {
  id: string
  name: string
  deviceIds: string[]
  minReplicas: number
  writeMode: 'sync' | 'async'
}

export type StoragePolicy = {
  id: string
  scope: StorageScope
  ownerId: string
  name: string
  description?: string
  deviceIds: string[]
  aggregation: 'single' | 'most_free' | 'priority' | 'round_robin'
  minTotalReplicas: number
  rules: ReplicaRule[]
  isSystemDefault?: boolean
  health?: { onlineDevices: number; totalDevices: number; pendingReplicas: number; failedReplicas: number }
  createdAt: string
  updatedAt: string
}

export type StoragePolicyInput = Pick<StoragePolicy, 'scope' | 'name' | 'description' | 'deviceIds' | 'aggregation' | 'minTotalReplicas'> & {
  rules?: (Omit<ReplicaRule, 'id'> & { id?: string })[]
}

export type StorageImplementation = {
  id: string
  scope: StorageScope
  ownerId: string
  name: string
  description?: string
  policyId: string
  dirMode: 'virtual' | 'native'
  isSystemDefault?: boolean
  createdAt: string
  updatedAt: string
}

export type StorageImplementationInput = Pick<StorageImplementation, 'scope' | 'name' | 'description' | 'policyId' | 'dirMode'>

export type VolumeMount = { id: string; mountPath: string; implId: string; subpath: string }

export type StorageVolume = {
  id: string
  kind: VolumeKind
  scope: StorageScope | 'project'
  ownerId: string
  projectId?: string
  slug: string
  name: string
  description?: string
  rootImplId: string
  rootSubpath: string
  mounts: VolumeMount[]
  writable: boolean
  webdavPath: string
  quota?: StorageQuota
  createdAt: string
  updatedAt: string
}

export type StorageVolumeInput = Pick<StorageVolume, 'slug' | 'name' | 'description' | 'rootImplId'> &
  Partial<Pick<StorageVolume, 'kind' | 'scope' | 'ownerId' | 'projectId' | 'rootSubpath'>> & {
    mounts?: (Pick<VolumeMount, 'mountPath' | 'implId'> & Partial<Pick<VolumeMount, 'id' | 'subpath'>>)[]
  }

export type StorageSkillBinding = { skillId: string; slug: string; name: string }

export type StorageEntry = {
  name: string
  path: string
  isDir: boolean
  isMountPoint?: boolean
  mountImplId?: string
  size: number
  mediaType?: string
  mtime: string
  etag?: string
  previewKind: 'image' | 'markdown' | 'code' | 'pdf' | 'audio' | 'video' | 'none'
  editableText: boolean
  replicaSummary?: { synced: number; target: number; status: 'healthy' | 'syncing' | 'degraded' }
  skillBinding?: StorageSkillBinding
}

export type StorageDirectoryListing = {
  volume: StorageVolume
  path: string
  entries: StorageEntry[]
  parentSkillBinding?: StorageSkillBinding
}

export type StorageTextDocument = {
  path: string
  content: string
  etag?: string
  size: number
  mtime: string
  mediaType?: string
}

export type MirrorPublication = {
  id: string
  scope: StorageScope
  ownerId: string
  slug: string
  title: string
  description?: string
  volumeId: string
  basePath: string
  visibility: 'public' | 'authenticated'
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export type MirrorPublicationInput = Pick<MirrorPublication, 'slug' | 'title' | 'description' | 'volumeId' | 'basePath' | 'visibility' | 'enabled'> & { scope?: StorageScope }

export type StorageOverview = {
  isSiteAdmin: boolean
  volumes: StorageVolume[]
  devices: StorageDevice[]
  policies: StoragePolicy[]
  implementations: StorageImplementation[]
  mirrors: MirrorPublication[]
  webdavRootUrl: string
}

export type RegisterDriveSkillInput = {
  path: string
  slug: string
  name: string
  description?: string
  projectId?: string
  createSkillMdIfMissing?: boolean
}

export type GoogleOAuthAuthorizeInput = { clientId: string; redirectUri: string }
export type GoogleOAuthExchangeInput = GoogleOAuthAuthorizeInput & { clientSecret: string; code: string }
export type GoogleOAuthAuthorizeResult = { url: string }
export type GoogleOAuthExchangeResult = { refreshToken: string; accessToken: string }

export type StorageUploadOptions = {
  overwrite?: boolean
  onProgress?: (loaded: number, total: number) => void
  signal?: AbortSignal
}

export class StorageContractError extends Error {
  constructor(field: string) {
    super(`存储服务返回的 ${field} 字段无效。`)
    this.name = 'StorageContractError'
  }
}

const storageField = (field: string) => field
const {
  asObject: record,
  asString: text,
  asBoolean: flag,
  asNonNegativeInt: count,
  asArray: storageArray,
} = createContractValidators((field) => new StorageContractError(field), {
  messages: {
    object: storageField,
    string: storageField,
    boolean: storageField,
    integer: storageField,
    array: storageField,
  },
})

function choice<const T extends string>(value: unknown, field: string, values: readonly T[]): T {
  const match = values.find(option => option === value)
  if (match === undefined) throw new StorageContractError(field)
  return match
}

function optional<T>(value: unknown, field: string, parse: (value: unknown, field: string) => T): T | undefined {
  return value == null ? undefined : parse(value, field)
}

function list<T>(value: unknown, field: string, parse: (value: unknown, field: string) => T): T[] {
  // Go nil slices are serialized as null.
  if (value === null) return []
  return storageArray(value, field).map(item => parse(item, field))
}

function identity(data: Record<string, unknown>) {
  return {
    id: text(data.id, 'id'),
    ownerId: text(data.ownerId ?? '', 'ownerId'),
    description: optional(data.description, 'description', text),
    createdAt: text(data.createdAt, 'createdAt'),
    updatedAt: text(data.updatedAt, 'updatedAt'),
  }
}

function scope(value: unknown): StorageScope {
  return choice(value, 'scope', ['global', 'personal'])
}

function parseQuota(value: unknown): StorageQuota {
  const data = record(value, 'quota')
  return {
    totalBytes: optional(data.totalBytes, 'totalBytes', count),
    freeBytes: optional(data.freeBytes, 'freeBytes', count),
    usedBytes: optional(data.usedBytes, 'usedBytes', count),
  }
}

export function parseNodeStorageReport(value: unknown): NodeStorageReport {
  const data = record(value, 'storage')
  return {
    dataRoot: text(data.dataRoot, 'dataRoot'),
    workspaceDir: text(data.workspaceDir, 'workspaceDir'),
    storageDir: text(data.storageDir, 'storageDir'),
    cacheDir: text(data.cacheDir, 'cacheDir'),
    allowedRoots: list(data.allowedRoots, 'allowedRoots', text),
    totalBytes: count(data.totalBytes, 'totalBytes'),
    freeBytes: count(data.freeBytes, 'freeBytes'),
  }
}

export function parseStorageDriverField(value: unknown): StorageDriverField {
  const data = record(value, 'fields')
  const defaultValue = data.defaultValue
  return {
    key: text(data.key, 'key'),
    label: text(data.label, 'label'),
    type: choice(data.type, 'type', ['text', 'password', 'number', 'boolean', 'select', 'machine_select']),
    required: optional(data.required, 'required', flag),
    defaultValue: typeof defaultValue === 'string' || typeof defaultValue === 'number' || typeof defaultValue === 'boolean' ? defaultValue : undefined,
    placeholder: optional(data.placeholder, 'placeholder', text),
    helpText: optional(data.helpText, 'helpText', text),
    secret: optional(data.secret, 'secret', flag),
    adminOnly: optional(data.adminOnly, 'adminOnly', flag),
    options: optional(data.options, 'options', (options, field) => list(options, field, option => {
      const data = record(option, field)
      return { value: text(data.value, 'value'), label: text(data.label, 'label') }
    })),
  }
}

export function parseStorageDriverCapabilities(value: unknown): StorageDriverCapabilities {
  const data = record(value, 'capabilities')
  return {
    nativeDir: flag(data.nativeDir, 'nativeDir'),
    rangeRead: flag(data.rangeRead, 'rangeRead'),
    streamingWrite: flag(data.streamingWrite, 'streamingWrite'),
    directRedirect: flag(data.directRedirect, 'directRedirect'),
    quotaReport: flag(data.quotaReport, 'quotaReport'),
    oauthProvider: optional(data.oauthProvider, 'oauthProvider', text),
  }
}

export function parseStorageDriverDescriptor(value: unknown): StorageDriverDescriptor {
  const data = record(value, 'drivers')
  return {
    id: text(data.id, 'id'),
    name: text(data.name, 'name'),
    category: choice(data.category, 'category', ['local', 'node', 'object', 'cloud_drive', 'protocol']),
    description: text(data.description, 'description'),
    adminOnly: optional(data.adminOnly, 'adminOnly', flag),
    capabilities: parseStorageDriverCapabilities(data.capabilities),
    fields: list(data.fields, 'fields', parseStorageDriverField),
    setupGuide: optional(data.setupGuide, 'setupGuide', (guide, field) => list(guide, field, text)),
  }
}

export function parseStorageDevice(value: unknown): StorageDevice {
  const data = record(value, 'device')
  const secretSet = record(data.secretSet ?? {}, 'secretSet')
  return {
    ...identity(data),
    scope: scope(data.scope),
    name: text(data.name, 'name'),
    driver: text(data.driver, 'driver'),
    config: record(data.config ?? {}, 'config'),
    secretSet: Object.fromEntries(Object.entries(secretSet).map(([key, value]) => [key, flag(value, 'secretSet')])),
    status: choice(data.status, 'status', ['online', 'offline', 'unconfigured', 'error']),
    statusMessage: optional(data.statusMessage, 'statusMessage', text),
    quota: optional(data.quota, 'quota', parseQuota),
    isSystemDefault: optional(data.isSystemDefault, 'isSystemDefault', flag),
  }
}

export function parseReplicaRule(value: unknown): ReplicaRule {
  const data = record(value, 'rule')
  return {
    id: text(data.id, 'id'),
    name: text(data.name, 'name'),
    deviceIds: list(data.deviceIds, 'deviceIds', text),
    minReplicas: count(data.minReplicas, 'minReplicas'),
    writeMode: choice(data.writeMode, 'writeMode', ['sync', 'async']),
  }
}

export function parseStoragePolicy(value: unknown): StoragePolicy {
  const data = record(value, 'policy')
  return {
    ...identity(data),
    scope: scope(data.scope),
    name: text(data.name, 'name'),
    deviceIds: list(data.deviceIds, 'deviceIds', text),
    aggregation: choice(data.aggregation, 'aggregation', ['single', 'most_free', 'priority', 'round_robin']),
    minTotalReplicas: count(data.minTotalReplicas, 'minTotalReplicas'),
    rules: list(data.rules ?? null, 'rules', parseReplicaRule),
    isSystemDefault: optional(data.isSystemDefault, 'isSystemDefault', flag),
    health: optional(data.health, 'health', (value, field) => {
      const health = record(value, field)
      return {
        onlineDevices: count(health.onlineDevices, 'onlineDevices'),
        totalDevices: count(health.totalDevices, 'totalDevices'),
        pendingReplicas: count(health.pendingReplicas, 'pendingReplicas'),
        failedReplicas: count(health.failedReplicas, 'failedReplicas'),
      }
    }),
  }
}

export function parseStorageImplementation(value: unknown): StorageImplementation {
  const data = record(value, 'implementation')
  return {
    ...identity(data),
    scope: scope(data.scope),
    name: text(data.name, 'name'),
    policyId: text(data.policyId, 'policyId'),
    dirMode: choice(data.dirMode, 'dirMode', ['virtual', 'native']),
    isSystemDefault: optional(data.isSystemDefault, 'isSystemDefault', flag),
  }
}

export function parseVolumeMount(value: unknown): VolumeMount {
  const data = record(value, 'mount')
  return {
    id: text(data.id, 'id'),
    mountPath: text(data.mountPath, 'mountPath'),
    implId: text(data.implId, 'implId'),
    subpath: text(data.subpath ?? '/', 'subpath'),
  }
}

export function parseStorageVolume(value: unknown): StorageVolume {
  const data = record(value, 'volume')
  return {
    ...identity(data),
    kind: choice(data.kind, 'kind', ['allocated_home', 'personal_volume', 'project_shared', 'global_root']),
    scope: choice(data.scope, 'scope', ['global', 'personal', 'project']),
    projectId: optional(data.projectId, 'projectId', text),
    slug: text(data.slug, 'slug'),
    name: text(data.name, 'name'),
    rootImplId: text(data.rootImplId, 'rootImplId'),
    rootSubpath: text(data.rootSubpath, 'rootSubpath'),
    mounts: list(data.mounts ?? null, 'mounts', parseVolumeMount),
    writable: flag(data.writable, 'writable'),
    webdavPath: text(data.webdavPath, 'webdavPath'),
    quota: optional(data.quota, 'quota', parseQuota),
  }
}

function parseSkillBinding(value: unknown): StorageSkillBinding {
  const data = record(value, 'skillBinding')
  return { skillId: text(data.skillId, 'skillId'), slug: text(data.slug, 'slug'), name: text(data.name, 'name') }
}

export function parseStorageEntry(value: unknown): StorageEntry {
  const data = record(value, 'entry')
  return {
    name: text(data.name, 'name'),
    path: text(data.path, 'path'),
    isDir: flag(data.isDir, 'isDir'),
    isMountPoint: optional(data.isMountPoint, 'isMountPoint', flag),
    mountImplId: optional(data.mountImplId, 'mountImplId', text),
    size: count(data.size, 'size'),
    mediaType: optional(data.mediaType, 'mediaType', text),
    mtime: text(data.mtime, 'mtime'),
    etag: optional(data.etag, 'etag', text),
    previewKind: choice(data.previewKind, 'previewKind', ['image', 'markdown', 'code', 'pdf', 'audio', 'video', 'none']),
    editableText: flag(data.editableText, 'editableText'),
    replicaSummary: optional(data.replicaSummary, 'replicaSummary', (value, field) => {
      const summary = record(value, field)
      return {
        synced: count(summary.synced, 'synced'),
        target: count(summary.target, 'target'),
        status: choice(summary.status, 'status', ['healthy', 'syncing', 'degraded']),
      }
    }),
    skillBinding: optional(data.skillBinding, 'skillBinding', parseSkillBinding),
  }
}

export function parseStorageDirectoryListing(value: unknown): StorageDirectoryListing {
  const data = record(value, 'directory')
  return {
    volume: parseStorageVolume(data.volume),
    path: text(data.path, 'path'),
    entries: list(data.entries, 'entries', parseStorageEntry),
    parentSkillBinding: optional(data.parentSkillBinding, 'parentSkillBinding', parseSkillBinding),
  }
}

export function parseStorageTextDocument(value: unknown): StorageTextDocument {
  const data = record(value, 'text document')
  return {
    path: text(data.path, 'path'),
    content: text(data.content, 'content'),
    etag: optional(data.etag, 'etag', text),
    size: count(data.size, 'size'),
    mtime: text(data.mtime, 'mtime'),
    mediaType: optional(data.mediaType, 'mediaType', text),
  }
}

export function parseMirrorPublication(value: unknown): MirrorPublication {
  const data = record(value, 'mirror')
  return {
    ...identity(data),
    scope: scope(data.scope),
    slug: text(data.slug, 'slug'),
    title: text(data.title, 'title'),
    volumeId: text(data.volumeId, 'volumeId'),
    basePath: text(data.basePath, 'basePath'),
    visibility: choice(data.visibility, 'visibility', ['public', 'authenticated']),
    enabled: flag(data.enabled, 'enabled'),
  }
}

export function parseStorageOverview(value: unknown): StorageOverview {
  const data = record(value, 'overview')
  return {
    isSiteAdmin: flag(data.isSiteAdmin, 'isSiteAdmin'),
    volumes: list(data.volumes, 'volumes', parseStorageVolume),
    devices: list(data.devices, 'devices', parseStorageDevice),
    policies: list(data.policies, 'policies', parseStoragePolicy),
    implementations: list(data.implementations, 'implementations', parseStorageImplementation),
    mirrors: list(data.mirrors, 'mirrors', parseMirrorPublication),
    webdavRootUrl: text(data.webdavRootUrl, 'webdavRootUrl'),
  }
}

export function parseStorageList<T>(value: unknown, key: string, parse: (value: unknown) => T): T[] {
  return list(record(value, key)[key], key, parse)
}

export function parseGoogleOAuthAuthorizeResult(value: unknown): GoogleOAuthAuthorizeResult {
  const data = record(value, 'Google OAuth')
  return { url: text(data.url ?? data.authorizeUrl, 'url') }
}

export function parseGoogleOAuthExchangeResult(value: unknown): GoogleOAuthExchangeResult {
  const data = record(value, 'Google OAuth')
  return { refreshToken: text(data.refreshToken, 'refreshToken'), accessToken: text(data.accessToken, 'accessToken') }
}

export function normalizeStoragePath(path: string): string {
  const parts: string[] = []
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) throw new Error('存储路径不能超出根目录。')
      parts.pop()
    } else {
      if (part.includes('\0')) throw new Error('存储路径不能包含空字符。')
      parts.push(part)
    }
  }
  return `/${parts.join('/')}`
}

function slugSegment(slug: string): string {
  if (!slug || slug === '.' || slug === '..') throw new Error('存储标识无效。')
  return encodeURIComponent(slug)
}

export function storageContentUrl(origin: string, volumeId: string, path: string, inline = false): string {
  const query = new URLSearchParams({ path })
  if (inline) query.set('inline', '1')
  return `${origin.replace(/\/+$/, '')}/api/v1/storage/volumes/${slugSegment(volumeId)}/content?${query}`
}

export function storageWebdavUrl(origin: string, slug?: string): string {
  return `${origin.replace(/\/+$/, '')}/dav/${slug === undefined ? '' : `${slugSegment(slug)}/`}`
}

export function storageMirrorUrl(origin: string, slug: string, path = '/'): string {
  const normalized = normalizeStoragePath(path)
  const encoded = normalized.split('/').map(encodeURIComponent).join('/')
  const trailingSlash = normalized !== '/' && /[\\/]$/.test(path) ? '/' : ''
  return `${origin.replace(/\/+$/, '')}/mirrors/${slugSegment(slug)}${encoded}${trailingSlash}`
}
