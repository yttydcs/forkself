import { normalizeStoragePath } from './storage-contract'
import type {
  StorageDevice,
  StorageEntry,
  StoragePolicy,
  StorageQuota,
  VolumeKind,
} from './storage-contract'

export type StorageManagementTab = 'devices' | 'policies' | 'volumes' | 'mirrors'

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const exponent = Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1)
  if (exponent <= 0) return `${Math.round(bytes)} B`
  const value = bytes / 1000 ** exponent
  const digits = value >= 100 ? 0 : 1
  return `${value.toFixed(digits)} ${units[exponent]}`
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return ''
  return `${formatBytes(bytesPerSecond)}/s`
}

export type QuotaSummary = {
  total: number
  used: number
  free: number
  percent: number
  tone: 'normal' | 'warning' | 'danger'
}

export function resolveQuotaSummary(quota?: StorageQuota): QuotaSummary | null {
  if (!quota || quota.totalBytes === undefined || quota.totalBytes <= 0) return null
  const total = quota.totalBytes
  const used =
    quota.usedBytes !== undefined
      ? Math.max(0, Math.min(total, quota.usedBytes))
      : quota.freeBytes !== undefined
        ? Math.max(0, Math.min(total, total - quota.freeBytes))
        : 0
  const free =
    quota.freeBytes !== undefined
      ? Math.max(0, Math.min(total, quota.freeBytes))
      : Math.max(0, total - used)
  const percent = Math.max(0, Math.min(100, Math.round((used / total) * 100)))
  const tone: QuotaSummary['tone'] = percent >= 95 ? 'danger' : percent >= 80 ? 'warning' : 'normal'
  return { total, used, free, percent, tone }
}

export function joinStoragePath(basePath: string, childName: string): string {
  const cleanBase = normalizeStoragePath(basePath)
  const trimmedChild = childName.replace(/^[\\/]+|[\\/]+$/g, '')
  if (!trimmedChild) return cleanBase
  return normalizeStoragePath(cleanBase === '/' ? `/${trimmedChild}` : `${cleanBase}/${trimmedChild}`)
}

export function parentStoragePath(path: string): string {
  const clean = normalizeStoragePath(path)
  if (clean === '/') return '/'
  const idx = clean.lastIndexOf('/')
  return idx <= 0 ? '/' : clean.slice(0, idx)
}

export function basenameStoragePath(path: string): string {
  const clean = normalizeStoragePath(path)
  if (clean === '/') return ''
  const idx = clean.lastIndexOf('/')
  return idx < 0 ? clean : clean.slice(idx + 1)
}

export function storageBreadcrumbs(path: string): { label: string; path: string }[] {
  const clean = normalizeStoragePath(path)
  if (clean === '/') return []
  const parts = clean.split('/').filter(Boolean)
  const out: { label: string; path: string }[] = []
  let acc = ''
  for (const part of parts) {
    acc = `${acc}/${part}`
    out.push({ label: part, path: acc })
  }
  return out
}

export function editorFormatForEntry(entry: Pick<StorageEntry, 'name' | 'previewKind' | 'mediaType'>): 'markdown' | 'json' | 'text' {
  const lower = entry.name.toLowerCase()
  if (entry.previewKind === 'markdown' || lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown')) {
    return 'markdown'
  }
  if (lower.endsWith('.json') || entry.mediaType === 'application/json') {
    return 'json'
  }
  return 'text'
}

export function isArchiveName(name: string): boolean {
  return /\.(?:zip|tar|gz|tgz|bz2|xz|7z|rar|zst)$/i.test(name)
}

export type DriverVisualMeta = {
  shortName: string
  tagline: string
  categoryLabel: string
  accent: 'node' | 'google' | 'object' | 'webdav' | 'local' | 'default'
}

const DRIVER_META: Record<string, DriverVisualMeta> = {
  node_storage: {
    shortName: 'Node 节点存储',
    tagline: '复用个人电脑或服务器的本地硬盘，高速读写且受沙箱保护',
    categoryLabel: '节点本地盘',
    accent: 'node',
  },
  google_drive: {
    shortName: 'Google Drive 网盘',
    tagline: '支持 Google AI Ultra 30TB 超大空间，独立隔离目录不触碰私人相册',
    categoryLabel: '云网盘',
    accent: 'google',
  },
  s3: {
    shortName: 'MinIO / S3 对象存储',
    tagline: '兼容 MinIO、AWS S3、Cloudflare R2、阿里云 OSS 等对象存储',
    categoryLabel: '对象存储',
    accent: 'object',
  },
  webdav: {
    shortName: 'WebDAV / Alist 外部网盘',
    tagline: '挂载 NAS、Alist、OpenList、Nextcloud 等外部存储服务',
    categoryLabel: '标准协议',
    accent: 'webdav',
  },
  local_fs: {
    shortName: '平台本地目录',
    tagline: '直接使用 Controller 所在服务器的本地目录（仅网站管理员）',
    categoryLabel: '平台本地',
    accent: 'local',
  },
}

export function driverVisualMeta(driverId: string, fallbackName?: string, fallbackDesc?: string): DriverVisualMeta {
  const known = DRIVER_META[driverId]
  if (known) return known
  return {
    shortName: fallbackName || driverId,
    tagline: fallbackDesc || '自定义存储后端驱动',
    categoryLabel: '外部存储',
    accent: 'default',
  }
}

export const DEVICE_STATUS_LABELS: Record<StorageDevice['status'], string> = {
  online: '在线',
  offline: '离线',
  unconfigured: '待配置',
  error: '连接异常',
}

export const AGGREGATION_META: Record<
  StoragePolicy['aggregation'],
  { label: string; shortLabel: string; description: string }
> = {
  most_free: {
    label: '剩余空间最大优先',
    shortLabel: '容量优先扩容',
    description: '自动把新文件写入剩余可用空间最多的在线设备，多块硬盘无缝合并。',
  },
  priority: {
    label: '按优先级顺序分层',
    shortLabel: '顺序分层',
    description: '优先写入排在前面的高速设备，空间不足或离线时自动顺延至后续设备。',
  },
  round_robin: {
    label: '均衡轮询分布',
    shortLabel: '均衡轮询',
    description: '将新文件轮流分散写入池内设备，平衡多台设备的存储与读写压力。',
  },
  single: {
    label: '单设备直写',
    shortLabel: '单设备',
    description: '将所有文件固定写入选定的单个存储设备，结构简单直观。',
  },
}

export const VOLUME_KIND_LABELS: Record<VolumeKind, string> = {
  allocated_home: '平台个人空间',
  personal_volume: '私人存储卷',
  project_shared: '项目共享空间',
  global_root: '全局根空间',
}

export const DIR_MODE_META = {
  virtual: {
    label: '平台虚拟目录',
    shortLabel: '虚拟目录',
    description: '适合多盘合并扩容、Google Drive / S3 对象存储与秒级目录重命名。',
  },
  native: {
    label: '原生目录直通',
    shortLabel: '原生直通',
    description: '保持硬盘真实文件夹结构，本地与平台实时互通，支持多盘同路径镜像备份。',
  },
} as const

export function sanitizeStorageSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned.slice(0, 48).replace(/-+$/, '')
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to execCommand fallback below.
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export function buildDriveReferenceText(volumeName: string, entryPath: string): string {
  return `@${volumeName}:${normalizeStoragePath(entryPath)}`
}

export function summarizeDeviceLocation(
  device: StorageDevice,
  machineNameById?: ReadonlyMap<string, string>,
): string {
  const cfg = device.config
  if (device.driver === 'node_storage') {
    const machineId = typeof cfg.machineId === 'string' ? cfg.machineId : ''
    const machineLabel = (machineId && machineNameById?.get(machineId)) || '已绑定节点'
    const custom = typeof cfg.customAllowedPath === 'string' ? cfg.customAllowedPath.trim() : ''
    const subpath = typeof cfg.subpath === 'string' ? cfg.subpath.trim() : ''
    if (custom) return `${machineLabel} · ${custom}`
    return subpath ? `${machineLabel} · ${subpath}` : `${machineLabel} · 默认存储目录`
  }
  if (device.driver === 'google_drive') {
    const folder = typeof cfg.rootFolderPath === 'string' && cfg.rootFolderPath.trim() ? cfg.rootFolderPath.trim() : '/AIBuilder-Storage'
    return `隔离目录 ${folder}`
  }
  if (device.driver === 's3') {
    const bucket = typeof cfg.bucket === 'string' ? cfg.bucket : ''
    const endpoint = typeof cfg.endpoint === 'string' ? cfg.endpoint : ''
    const prefix = typeof cfg.rootPrefix === 'string' && cfg.rootPrefix.trim() ? `/${cfg.rootPrefix.trim().replace(/^\/+/, '')}` : ''
    const host = endpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
    if (bucket && host) return `${bucket}${prefix} · ${host}`
    return bucket || host || '对象存储桶'
  }
  if (device.driver === 'webdav') {
    const endpoint = typeof cfg.endpointUrl === 'string' ? cfg.endpointUrl : ''
    const rootPath = typeof cfg.rootPath === 'string' && cfg.rootPath.trim() ? cfg.rootPath.trim() : '/'
    return endpoint ? `${endpoint.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}${rootPath === '/' ? '' : rootPath}` : '外部 WebDAV 服务'
  }
  if (device.driver === 'local_fs') {
    const rootPath = typeof cfg.rootPath === 'string' && cfg.rootPath.trim() ? cfg.rootPath.trim() : '默认平台目录'
    return rootPath
  }
  return device.description || '已配置存储后端'
}
