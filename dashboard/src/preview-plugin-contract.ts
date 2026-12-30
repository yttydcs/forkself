import type { MessageAttachment } from './types'

export const maxPluginZipBytes = 2 << 20
export const maxPluginFileBytes = 16 << 20

export const PRESET_PLUGIN_ICONS = [
  'globe', 'image', 'code', 'file-text', 'book', 'table', 'presentation',
  'box', 'audio', 'video', 'archive', 'palette', 'sparkles', 'layers',
  'cpu', 'database', 'chart', 'terminal', 'puzzle', 'braces', 'list-tree',
] as const

export type PresetPluginIconName = typeof PRESET_PLUGIN_ICONS[number]

export type PersonalPreviewPlugin = {
  id: string
  name: string
  version: string
  type: 'preview'
  entry: 'index.html'
  extensions: string[]
  icon?: string
  sha256: string
  enabled: boolean
}
export type PreviewPluginDetail = PersonalPreviewPlugin & { html: string }

const presetIconSet = new Set<string>(PRESET_PLUGIN_ICONS)
const unsafeSvgPattern = /<\s*(?:script|foreignobject|iframe|object|embed|style|image|use)\b|\bon[a-z]+\s*=|(?:javascript|data|https?)\s*:|xlink\s*:|xmlns\s*:/i
const standardSvgXmlnsPattern = /^<svg\b([^>]*?)\s+xmlns\s*=\s*(?:"http:\/\/www\.w3\.org\/2000\/svg"|'http:\/\/www\.w3\.org\/2000\/svg')([^>]*)>/i

export function isValidPreviewPluginIcon(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 4096) return false
  if (presetIconSet.has(trimmed)) return true
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return false
    }
  }
  const withoutStandardXmlns = trimmed.replace(standardSvgXmlnsPattern, '<svg$1$2>')
  if (/\bxmlns\s*=/i.test(withoutStandardXmlns)) return false
  if (unsafeSvgPattern.test(withoutStandardXmlns)) return false
  return true
}

export function pluginMatchesExtension(plugin: PersonalPreviewPlugin, fileName?: string) {
  const ext = /\.([a-z0-9]{1,16})$/i.exec(fileName ?? '')?.[1].toLowerCase()
  return !!ext && plugin.extensions.includes(ext)
}

export function pluginMatches(plugin: PersonalPreviewPlugin, file: Pick<MessageAttachment, 'name' | 'size'>) {
  return pluginMatchesExtension(plugin, file.name) && file.size !== undefined &&
    Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= maxPluginFileBytes
}

export class PreviewPluginContractError extends Error {
  constructor() { super('服务返回的预览插件信息无效。') }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PreviewPluginContractError()
  return value as Record<string, unknown>
}

function summary(value: unknown): PersonalPreviewPlugin {
  const { id, name, type, entry, version, extensions, icon, enabled, sha256 } = record(value)
  if (typeof id !== 'string' || id.length > 64 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) ||
    typeof name !== 'string' || !name.trim() || [...name].length > 64 ||
    type !== 'preview' || entry !== 'index.html' ||
    typeof version !== 'string' || version.length > 32 || !/^\d+\.\d+\.\d+$/.test(version) ||
    !Array.isArray(extensions) || !extensions.length || extensions.length > 16 ||
    extensions.some(ext => typeof ext !== 'string' || !/^[a-z0-9]{1,16}$/.test(ext)) ||
    (icon !== undefined && icon !== '' && !isValidPreviewPluginIcon(icon)) ||
    typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof enabled !== 'boolean') {
    throw new PreviewPluginContractError()
  }
  const normalizedIcon = typeof icon === 'string' && icon.trim() ? icon.trim() : undefined
  return {
    id,
    name,
    type,
    entry,
    version,
    extensions,
    ...(normalizedIcon ? { icon: normalizedIcon } : {}),
    sha256,
    enabled,
  }
}

export function parsePreviewPlugins(value: unknown) {
  const { plugins } = record(value)
  if (!Array.isArray(plugins)) throw new PreviewPluginContractError()
  return plugins.map(summary)
}

export function parsePreviewPlugin(value: unknown) {
  return summary(record(value).plugin)
}

export function parsePreviewPluginDetail(value: unknown): PreviewPluginDetail {
  const { plugin } = record(value)
  const { html } = record(plugin)
  if (typeof html !== 'string' || !html.trim() || html.length > 1 << 20) throw new PreviewPluginContractError()
  return { ...summary(plugin), html }
}
