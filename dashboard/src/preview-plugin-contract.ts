import type { MessageAttachment } from './types'

export const maxPluginZipBytes = 2 << 20
export const maxPluginFileBytes = 16 << 20
export type PersonalPreviewPlugin = {
  id: string
  name: string
  version: string
  type: 'preview'
  entry: 'index.html'
  extensions: string[]
  sha256: string
  enabled: boolean
}
export type PreviewPluginDetail = PersonalPreviewPlugin & { html: string }

export function pluginMatches(plugin: PersonalPreviewPlugin, file: Pick<MessageAttachment, 'name' | 'size'>) {
  const ext = /\.([a-z0-9]{1,16})$/i.exec(file.name ?? '')?.[1].toLowerCase()
  return !!ext && plugin.extensions.includes(ext) && file.size !== undefined &&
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
  const { id, name, type, entry, version, extensions, enabled, sha256 } = record(value)
  if (typeof id !== 'string' || id.length > 64 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) ||
    typeof name !== 'string' || !name.trim() || [...name].length > 64 ||
    type !== 'preview' || entry !== 'index.html' ||
    typeof version !== 'string' || version.length > 32 || !/^\d+\.\d+\.\d+$/.test(version) ||
    !Array.isArray(extensions) || !extensions.length || extensions.length > 16 ||
    extensions.some(ext => typeof ext !== 'string' || !/^[a-z0-9]{1,16}$/.test(ext)) ||
    typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof enabled !== 'boolean') {
    throw new PreviewPluginContractError()
  }
  return { id, name, type, entry, version, extensions, sha256, enabled }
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
