import { isPlainObject } from './shared/contract-validators'
import { parseLibraryLimits, ResourceContractError } from './resource-contract'
import { parseNativeAccountQuota } from './native-account-contract'
import type { NativeAccountQuota } from './native-account-contract'

export const DEFAULT_K8S_NAMESPACE = 'forkself-agents'
export const DEFAULT_WORKER_IMAGE = 'forkself-node-worker:latest'

export const deviceTypes = ['ssh', 'kubernetes', 'docker', 'http', 'other'] as const
export type DeviceType = typeof deviceTypes[number]
export const deviceTypeLabels: Record<DeviceType, string> = { ssh: 'SSH', kubernetes: 'Kubernetes', docker: 'Docker', http: 'HTTP', other: '其他连接' }
export const credentialTypes = ['api_key', 'password', 'ssh_key', 'kubeconfig'] as const
export type CredentialType = typeof credentialTypes[number]
export const credentialTypeLabels: Record<CredentialType, string> = { api_key: 'API Key', password: '密码', ssh_key: 'SSH 私钥', kubeconfig: 'Kubeconfig' }
export const subscriptionProviders = ['codex', 'claude', 'pi', 'opencode', 'copilot', 'qwen', 'antigravity', 'gemini', 'other'] as const
export type PluginAccountProvider = `plugin-${string}-${string}`
export type SubscriptionProvider = typeof subscriptionProviders[number] | PluginAccountProvider
const pluginAccountPattern = /^plugin-([a-z][a-z0-9_-]{0,47})-([a-f0-9]{32})$/
export function isPluginAccountProvider(value: unknown, harnessId?: string): value is PluginAccountProvider {
  const match = typeof value === 'string' && pluginAccountPattern.exec(value)
  return Boolean(match && (harnessId === undefined || match[1] === harnessId))
}
export function subscriptionProviderLabel(provider: SubscriptionProvider): string {
  const match = pluginAccountPattern.exec(provider)
  return match ? `插件 ${match[1]} · ${match[2].slice(0, 8)}` : subscriptionProviderLabels[provider]
}
export const subscriptionProviderLabels: Record<SubscriptionProvider, string> = {
  codex: 'Codex',
  claude: 'Claude',
  pi: 'Pi',
  opencode: 'OpenCode',
  copilot: 'Copilot',
  qwen: 'Qwen Code',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  other: '其他 Harness',
}
export const accountAuthKinds = ['metadata_only', 'oauth_session', 'api_key', 'provider_bundle', 'service_credentials'] as const
export type AccountAuthKind = typeof accountAuthKinds[number]
export const accountSyncStrategies = ['file_replace', 'json_provider_merge', 'file_plus_config', 'env_or_file', 'adc_or_file', 'none'] as const
export type AccountSyncStrategy = typeof accountSyncStrategies[number]

export type AccountQuotaSnapshot = {
  quotaStatus: 'available' | 'unavailable' | 'not_applicable'
  quotas: NativeAccountQuota[]
  checkedAt: string
  machineId?: string
}
export type AccountQuotaSummary = AccountQuotaSnapshot

export type AccountCredentialInput = {
  apiKey?: string
  providerKeys?: Record<string, string>
  adcJson?: string
  headlessToken?: string
}

export type ProfileMetadata = { id: string; name: string; version: number; createdAt: string; updatedAt: string }
export type DeviceProfile = ProfileMetadata & { type: DeviceType; endpoint: string; username?: string; context?: string; namespace?: string; credentialId?: string }
export type DeviceDetail = DeviceProfile & { notes: string }
export type DeviceInput = Omit<DeviceProfile, keyof ProfileMetadata> & { name: string; notes: string }
export type Credential = ProfileMetadata & { type: CredentialType; username?: string; hasSecret: true }
export type CredentialDetail = Credential & { notes: string }
export type CredentialInput = { name: string; type: CredentialType; username?: string; notes: string; secret?: string }
export type SubscriptionAccount = ProfileMetadata & {
  provider: SubscriptionProvider
  email?: string
  plan?: string
  status: 'unverified' | 'managed'
  authKind?: AccountAuthKind
  accountId?: string
  subProviders?: string[]
  syncStrategy?: AccountSyncStrategy
  hasPayload?: boolean
  payloadHash?: string
  payloadVersion?: number
  sourceKind?: 'manual' | 'pulled'
  sourceMachineId?: string
  sourceHarnessId?: string
  pulledAt?: string
  pool?: string
  tags?: string[]
  lastQuota?: AccountQuotaSnapshot
}
export type SubscriptionDetail = SubscriptionAccount & { notes: string }
export type SubscriptionInput = {
  name: string
  provider: SubscriptionProvider
  email?: string
  plan?: string
  notes: string
  authKind?: AccountAuthKind
  pool?: string
  tags?: string[]
  credentialInput?: AccountCredentialInput
  clearCredential?: boolean
}

function object(value: unknown): Record<string, unknown> { if (!isPlainObject(value)) throw new ResourceContractError('个人资源响应无效。'); return value }
function text(value: unknown): string { if (typeof value !== 'string') throw new ResourceContractError('个人资源字段无效。'); return value }
function optional(data: Record<string, unknown>, key: string) { return data[key] === undefined ? {} : { [key]: text(data[key]) } }
function optionalStrings(data: Record<string, unknown>, key: string): Record<string, string[]> {
  if (data[key] === undefined) return {}
  if (!Array.isArray(data[key])) throw new ResourceContractError('个人资源列表字段无效。')
  return { [key]: (data[key] as unknown[]).map(text) }
}
function choice<T extends string>(value: unknown, values: readonly T[]): T { if (!values.includes(value as T)) throw new ResourceContractError('个人资源类型无效。'); return value as T }
function metadata(data: Record<string, unknown>): ProfileMetadata { if (!Number.isSafeInteger(data.version) || Number(data.version) < 1) throw new ResourceContractError('个人资源版本无效。'); return { id: text(data.id), name: text(data.name), version: data.version as number, createdAt: text(data.createdAt), updatedAt: text(data.updatedAt) } }
function notes(data: Record<string, unknown>) { return data.notes === undefined ? '' : text(data.notes) }
export function parseQuotaSnapshot(value: unknown): AccountQuotaSnapshot {
  const data = object(value)
  const quotaStatus = choice(data.quotaStatus, ['available', 'unavailable', 'not_applicable'] as const)
  const quotas = Array.isArray(data.quotas) ? data.quotas.map(parseNativeAccountQuota) : []
  return { quotaStatus, quotas, checkedAt: text(data.checkedAt), ...optional(data, 'machineId') }
}
export function parseDevice(value: unknown): DeviceProfile { const data = object(value); return { ...metadata(data), type: choice(data.type, deviceTypes), endpoint: text(data.endpoint), ...optional(data, 'username'), ...optional(data, 'context'), ...optional(data, 'namespace'), ...optional(data, 'credentialId') } }
export function parseDeviceResponse(value: unknown): DeviceProfile { return parseDevice(object(value).device) }
export function parseDeviceDetail(value: unknown): DeviceDetail { const data = object(object(value).device); return { ...parseDevice(data), notes: notes(data) } }
export function parseCredential(value: unknown): Credential { const data = object(value); if (data.hasSecret !== true || data.secret !== undefined) throw new ResourceContractError('凭据响应未保持隐藏。'); return { ...metadata(data), type: choice(data.type, credentialTypes), hasSecret: true, ...optional(data, 'username') } }
export function parseCredentialResponse(value: unknown): Credential { return parseCredential(object(value).credential) }
export function parseCredentialDetail(value: unknown): CredentialDetail { const data = object(object(value).credential); return { ...parseCredential(data), notes: notes(data) } }
export function parseCredentialSecret(value: unknown): string { return text(object(value).secret) }
export function parseSubscription(value: unknown): SubscriptionAccount {
  const data = object(value)
  if ('accountPayload' in data || 'secret' in data || 'token' in data || 'apiKey' in data) {
    throw new ResourceContractError('订阅账号响应不能包含敏感凭据。')
  }
  if (data.status !== 'unverified' && data.status !== 'managed') {
    throw new ResourceContractError('登记账号不能声明原生登录状态。')
  }
  const status = data.status
  const hasPayload = data.hasPayload === undefined ? status === 'managed' : Boolean(data.hasPayload)
  if (typeof data.hasPayload !== 'undefined' && typeof data.hasPayload !== 'boolean') {
    throw new ResourceContractError('订阅账号凭据状态无效。')
  }
  if (data.payloadVersion !== undefined && (!Number.isSafeInteger(data.payloadVersion) || Number(data.payloadVersion) < 0)) {
    throw new ResourceContractError('订阅账号凭据版本无效。')
  }
  return {
    ...metadata(data),
    provider: isPluginAccountProvider(data.provider) ? data.provider : choice(data.provider, subscriptionProviders),
    status,
    hasPayload,
    ...(data.authKind === undefined ? {} : { authKind: choice(data.authKind, accountAuthKinds) }),
    ...(data.syncStrategy === undefined ? {} : { syncStrategy: choice(data.syncStrategy, accountSyncStrategies) }),
    ...(data.sourceKind === undefined ? {} : { sourceKind: choice(data.sourceKind, ['manual', 'pulled'] as const) }),
    ...(data.payloadVersion === undefined ? {} : { payloadVersion: data.payloadVersion as number }),
    ...(data.lastQuota === undefined ? {} : { lastQuota: parseQuotaSnapshot(data.lastQuota) }),
    ...optional(data, 'email'),
    ...optional(data, 'plan'),
    ...optional(data, 'accountId'),
    ...optional(data, 'payloadHash'),
    ...optional(data, 'sourceMachineId'),
    ...optional(data, 'sourceHarnessId'),
    ...optional(data, 'pulledAt'),
    ...optional(data, 'pool'),
    ...optionalStrings(data, 'subProviders'),
    ...optionalStrings(data, 'tags'),
  }
}
export function parseSubscriptionResponse(value: unknown): SubscriptionAccount { return parseSubscription(object(value).account) }
export function parseSubscriptionDetail(value: unknown): SubscriptionDetail { const data = object(object(value).account); return { ...parseSubscription(data), notes: notes(data) } }
function list<T>(value: unknown, field: string, parse: (value: unknown) => T) { const data = object(value); if (!Array.isArray(data[field]) || data[field].length > 1000) throw new ResourceContractError('个人资源列表无效。'); return { entries: data[field].map(parse), limits: parseLibraryLimits(data.limits) } }
export function parseDevices(value: unknown) { return list(value, 'devices', parseDevice) }
export function parseCredentials(value: unknown) { return list(value, 'credentials', parseCredential) }
export function parseSubscriptions(value: unknown) { return list(value, 'accounts', parseSubscription) }

export function normalizeDeviceEndpoint(type: DeviceType, input: string): string {
  const value = input.trim()
  if (!value || /\s/.test(value)) throw new Error('请输入有效连接端点。')
  const normalized = type === 'ssh' && !value.includes('://') ? `ssh://${value}` : value
  let url: URL
  try { url = new URL(normalized) } catch { throw new Error('连接端点格式无效。') }
  const allowed = type === 'ssh' ? ['ssh:'] : type === 'kubernetes' || type === 'http' ? ['http:', 'https:'] : type === 'docker' ? ['http:', 'https:', 'tcp:', 'unix:', 'npipe:'] : ['http:', 'https:', 'ssh:', 'tcp:']
  if (!allowed.includes(url.protocol) || url.username || url.password || url.search || url.hash || (!url.hostname && !['unix:', 'npipe:'].includes(url.protocol))) throw new Error('端点协议无效，且不能包含凭据、查询或片段。')
  return normalized
}
export function deviceDescriptor(device: DeviceProfile): string { return JSON.stringify({ type: device.type, endpoint: device.endpoint, ...(device.username ? { username: device.username } : {}), ...(device.context ? { context: device.context } : {}), ...(device.namespace ? { namespace: device.namespace } : {}) }, null, 2) }
