import { hasControlChars, isPlainObject } from './shared/contract-validators'

export type LibraryLimits = { maxAssetBytes: number; maxConfigurationBytes: number; maxAccountBytes: number; maxAssets: number; maxConfigurations: number }
export type Asset = {
  id: string
  name: string
  size: number
  mediaType: string
  previewable: boolean
  sessionId?: string
  projectId?: string
  ownerId?: string
  createdAt: string
  updatedAt: string
  version: number
}
export type ConfigurationKind = 'skill' | 'text' | 'json'
export const configurationCategories = ['skill', 'instructions', 'mcp', 'harness', 'command', 'general'] as const
export type ConfigurationCategory = typeof configurationCategories[number]
export const configurationIntegrationKeys = ['ai-builder-skill', 'ai-builder-memory-skill', 'ai-builder-memory-mcp'] as const
export type ConfigurationIntegrationKey = typeof configurationIntegrationKeys[number]
export const configurationCategoryLabels: Record<ConfigurationCategory, string> = { skill: 'Skill', instructions: '指令', mcp: 'MCP', harness: '专用配置', command: '命令', general: '通用配置' }
export function configurationCategoryConfigLabel(category: ConfigurationCategory): string {
  const label = configurationCategoryLabels[category]
  return label.endsWith('配置') ? label : `${label}配置`
}
export type Configuration = { id: string; name: string; kind: ConfigurationKind; category?: ConfigurationCategory; integrationKey?: ConfigurationIntegrationKey; filename: string; size: number; createdAt: string; updatedAt: string; version: number }
export type ConfigurationDetail = Configuration & { content: string }
export type ConfigurationInput = { name: string; kind: ConfigurationKind; category?: ConfigurationCategory; integrationKey?: ConfigurationIntegrationKey; filename: string; content: string }
export function configurationCategory(value: Pick<Configuration, 'kind' | 'category'>): ConfigurationCategory { return value.category ?? (value.kind === 'skill' ? 'skill' : 'general') }
export class ResourceContractError extends Error {}
export function validResourceFilename(value: string): boolean { return Boolean(value) && !/[/\\]/.test(value) && !hasControlChars(value, { rejectDel: true }) }

function record(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new ResourceContractError('资源服务返回了无效数据，请重试。')
  return value
}
function text(value: unknown): string { if (typeof value !== 'string') throw new ResourceContractError('资源服务返回了无效文本。'); return value }
function integer(value: unknown, minimum = 0): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new ResourceContractError('资源服务返回了无效版本或大小。'); return value }
function metadata(value: Record<string, unknown>) { return { id: text(value.id), name: text(value.name), size: integer(value.size), createdAt: text(value.createdAt), updatedAt: text(value.updatedAt), version: integer(value.version, 1) } }
export function parseAsset(value: unknown): Asset {
  const data = record(value)
  if (typeof data.previewable !== 'boolean') throw new ResourceContractError('资源服务未提供预览能力。')
  const sessionId = data.sessionId === undefined || data.sessionId === null || data.sessionId === '' ? undefined : text(data.sessionId)
  const projectId = data.projectId === undefined || data.projectId === null || data.projectId === '' ? undefined : text(data.projectId)
  const ownerId = data.ownerId === undefined || data.ownerId === null || data.ownerId === '' ? undefined : text(data.ownerId)
  return {
    ...metadata(data),
    mediaType: text(data.mediaType),
    previewable: data.previewable,
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(ownerId !== undefined ? { ownerId } : {}),
  }
}
export function parseConfiguration(value: unknown): Configuration {
  const data = record(value)
  if (!['skill', 'text', 'json'].includes(String(data.kind))) throw new ResourceContractError('资源服务返回了未知配置类型。')
  const filename = text(data.filename)
  if (!validResourceFilename(filename)) throw new ResourceContractError('资源服务返回了无效文件名。')
  if (data.category !== undefined && !configurationCategories.includes(data.category as ConfigurationCategory)) throw new ResourceContractError('资源服务返回了未知配置分类。')
  const category = data.category as ConfigurationCategory | undefined
  if (category !== undefined && (category === 'skill') !== (data.kind === 'skill')) throw new ResourceContractError('配置分类与文件格式不一致。')
  if (data.integrationKey !== undefined && !configurationIntegrationKeys.includes(data.integrationKey as ConfigurationIntegrationKey)) throw new ResourceContractError('资源服务返回了未知接入配置来源。')
  return { ...metadata(data), kind: data.kind as ConfigurationKind, ...(category ? { category } : {}), ...(data.integrationKey ? { integrationKey: data.integrationKey as ConfigurationIntegrationKey } : {}), filename }
}
export function parseConfigurationDetail(value: unknown): ConfigurationDetail { const data = record(record(value).configuration); return { ...parseConfiguration(data), content: text(data.content) } }
export function parseAssetResponse(value: unknown): Asset { return parseAsset(record(value).asset) }
export function parseConfigurationResponse(value: unknown): Configuration { return parseConfiguration(record(value).configuration) }
export function parseLibraryLimits(value: unknown): LibraryLimits {
  const data = record(value)
  return { maxAssetBytes: integer(data.maxAssetBytes, 1), maxConfigurationBytes: integer(data.maxConfigurationBytes, 1), maxAccountBytes: integer(data.maxAccountBytes, 1), maxAssets: integer(data.maxAssets, 1), maxConfigurations: integer(data.maxConfigurations, 1) }
}
export function parseAssets(value: unknown): { assets: Asset[]; limits: LibraryLimits } { const data = record(value); if (!Array.isArray(data.assets)) throw new ResourceContractError('资产列表无效。'); return { assets: data.assets.map(parseAsset), limits: parseLibraryLimits(data.limits) } }
export function parseConfigurations(value: unknown): { configurations: Configuration[]; limits: LibraryLimits } { const data = record(value); if (!Array.isArray(data.configurations)) throw new ResourceContractError('配置列表无效。'); return { configurations: data.configurations.map(parseConfiguration), limits: parseLibraryLimits(data.limits) } }
export function parseResourceDeleted(value: unknown): void { if (record(value).ok !== true) throw new ResourceContractError('资源服务未确认删除。') }
