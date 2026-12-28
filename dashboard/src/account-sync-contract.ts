import { isPlainObject } from './shared/contract-validators'
import {
  accountAuthKinds,
  accountSyncStrategies,
  isPluginAccountProvider,
  subscriptionProviders,
} from './device-resource-contract'
import type {
  AccountAuthKind,
  AccountQuotaSummary,
  AccountSyncStrategy,
  PluginAccountProvider,
  SubscriptionProvider,
} from './device-resource-contract'
export type { AccountQuotaSummary } from './device-resource-contract'
import { parseNativeAccountQuota } from './native-account-contract'
import type { NativeAccountQuota } from './native-account-contract'
import type { Harness } from './types'
import { harnessBrand } from './harness-icon'

export type AccountPushMode = 'native_file' | 'managed_env'
export type AccountStorageMode = 'file' | 'keyring' | 'env' | 'managed_env' | 'none' | 'unknown'
export type AccountLoginStatus = 'authenticated' | 'signed_out' | 'not_required' | 'unavailable'
export type AccountBindingSyncState = 'unlinked' | 'synced' | 'local_drifted' | 'cloud_outdated' | 'env_overridden'
export type AccountSyncAction = 'inspect' | 'pull' | 'push' | 'rollback' | 'clear'
const accountSyncStatuses = ['pending', 'succeeded', 'failed', 'expired', 'superseded', 'interrupted'] as const
export type AccountSyncOperationStatus = typeof accountSyncStatuses[number]

export type AccountDriverCapabilities = {
  vendor: SubscriptionProvider | ''
  strategy: AccountSyncStrategy
  canInspect: boolean
  canInspectQuota: boolean
  canPull: boolean
  canPush: boolean
  pushModes: AccountPushMode[]
  pullBlockedReason?: string
  pushBlockedReason?: string
}

export type MachineAccountProviderEntry = {
  id: string
  authKind: string
  portable: boolean
  note?: string
}

export type MachineAccountState = {
  vendor: SubscriptionProvider | ''
  status: AccountLoginStatus
  authKind?: AccountAuthKind
  authType?: string
  storageMode?: AccountStorageMode
  pathLabel?: string
  email?: string
  accountId?: string
  plan?: string
  providers?: MachineAccountProviderEntry[]
  envOverrides?: string[]
  localPayloadHash?: string
  quotaStatus: 'available' | 'unavailable' | 'not_applicable'
  quotas: NativeAccountQuota[]
  capabilities: AccountDriverCapabilities
  warnings?: string[]
  checkedAt: string
}

export type MachineAccountBinding = {
  machineId: string
  harnessId: string
  vendor: SubscriptionProvider | ''
  poolId?: string
  cloudAccountId?: string
  cloudAccountVersion?: number
  syncedPayloadHash?: string
  lastObserved?: MachineAccountState
  lastOperationId?: string
  lastBackupId?: string
  lastAction?: AccountSyncAction
  lastSyncedAt?: string
  updatedAt: string
  syncState: AccountBindingSyncState
}

export const accountPoolStrategies = ['quota_first', 'priority', 'round_robin'] as const
export type AccountPoolStrategy = typeof accountPoolStrategies[number]

export const accountHealthStatuses = ['healthy', 'cooldown', 'auth_invalid'] as const
export type AccountHealthStatus = typeof accountHealthStatuses[number]

export const accountPoolProviders: readonly SubscriptionProvider[] = [
  'codex',
  'antigravity',
  'claude',
  'pi',
  'opencode',
  'copilot',
  'qwen',
] as const

export type AccountLeaseRef = {
  machineId: string
  machineName: string
  harnessId: string
  busy: boolean
}

export type AccountPoolMemberView = {
  accountId: string
  name: string
  email?: string
  plan?: string
  authKind: string
  hasPayload: boolean
  healthStatus: AccountHealthStatus
  cooldownUntil?: string
  lastFailureKind?: 'quota_exhausted' | 'auth_required' | ''
  lastFailureError?: string
  lastQuota?: AccountQuotaSummary
  activeBindings?: AccountLeaseRef[]
}

export type AccountPool = {
  id: string
  name: string
  provider: SubscriptionProvider
  accountIds: string[]
  strategy: AccountPoolStrategy
  autoFailover: boolean
  cooldownMinutes: number
  notes?: string
  version: number
  createdAt: string
  updatedAt: string
  members: AccountPoolMemberView[]
}

export type CreateAccountPoolInput = {
  name: string
  provider: SubscriptionProvider
  accountIds: string[]
  strategy: AccountPoolStrategy
  autoFailover: boolean
  cooldownMinutes: number
  notes?: string
}

export type UpdateAccountPoolInput = {
  expectedVersion: number
  name?: string
  accountIds?: string[]
  strategy?: AccountPoolStrategy
  autoFailover?: boolean
  cooldownMinutes?: number
  notes?: string
}

export type BindAccountPoolInput = {
  machineId: string
  harnessId: string
  poolId: string
  syncNow?: boolean
}

export type BindAccountPoolResponse = {
  ok: boolean
  binding: MachineAccountBinding
  operation?: AccountSyncOperation
}

export type AccountSyncResult = {
  action: AccountSyncAction
  vendor?: SubscriptionProvider | ''
  supported: boolean
  applied?: boolean
  rolledBack?: boolean
  cleared?: boolean
  accountId?: string
  accountVersion?: number
  backupId?: string
  pathLabel?: string
  pushMode?: AccountPushMode
  summary?: string
  warnings?: string[]
  state?: MachineAccountState
}

export type AccountSyncOperation = {
  id: string
  action: AccountSyncAction
  status: AccountSyncOperationStatus
  machineId: string
  harnessId: string
  accountId?: string
  accountVersion?: number
  createdAt: string
  expiresAt: string
  result?: AccountSyncResult
  error?: string
}

export type AccountSyncTarget = {
  machineId: string
  harnessId: string
  accountProvider?: PluginAccountProvider
}

export type AccountSyncPullInput = AccountSyncTarget & {
  targetAccountId?: string
  expectedAccountVersion?: number
  name?: string
  plan?: string
  notes?: string
  pool?: string
  tags?: string[]
  selectedProviders?: string[]
}

export type AccountSyncPushTarget = AccountSyncTarget & {
  selectedProviders?: string[]
}

export type AccountSyncMigrateSource = {
  machineId: string
  harnessId: string
  clearLocal?: boolean
}

export type AccountSyncPushInput = {
  accountId: string
  expectedAccountVersion: number
  targets: AccountSyncPushTarget[]
  migrateFrom?: AccountSyncMigrateSource[]
}

export type AccountSyncPushResponse = {
  operations: AccountSyncOperation[]
  warnings: string[]
}

export type AccountSyncClearResponse = {
  ok?: boolean
  binding?: MachineAccountBinding
  operation?: AccountSyncOperation
}

export const authKindLabels: Record<AccountAuthKind, string> = {
  metadata_only: '仅记录',
  oauth_session: 'OAuth 订阅',
  api_key: 'API Key / Token',
  provider_bundle: '多 Provider 凭据',
  service_credentials: '服务凭证 (ADC)',
}

export function accountAuthLabel(provider: SubscriptionProvider, kind: AccountAuthKind): string {
  return isPluginAccountProvider(provider) ? '插件凭据' : authKindLabels[kind]
}

export const syncStrategyLabels: Record<AccountSyncStrategy, string> = {
  file_replace: '原生凭据文件同步',
  json_provider_merge: '按 Provider 精准合并',
  file_plus_config: '凭据文件与配置联动',
  env_or_file: '凭据文件 / 托管环境变量',
  adc_or_file: '系统钥匙串 / OAuth Token / ADC',
  none: '暂不支持自动同步',
}

export const storageModeLabels: Record<AccountStorageMode, string> = {
  file: '本地凭据文件',
  keyring: '系统钥匙串',
  env: '宿主机环境变量',
  managed_env: '平台托管环境变量',
  none: '未检测到本地凭据',
  unknown: '存储方式未知',
}

export const accountSyncStatusLabels: Record<AccountSyncOperationStatus, string> = {
  pending: '执行中',
  succeeded: '成功',
  failed: '失败',
  expired: '已过期',
  superseded: '已失效',
  interrupted: '已中断',
}

export function accountSyncFailure(operation: AccountSyncOperation, fallback: string): string {
  if (operation.error) return operation.error
  switch (operation.status) {
    case 'expired': return '账号同步请求已过期，请刷新设备账号状态后重试。'
    case 'superseded': return '账号同步请求已失效，请刷新并确认最新的设备配置。'
    case 'interrupted': return '设备实例已切换，账号同步已中断，请重新探测账号状态。'
    default: return fallback
  }
}

export const syncStateLabels: Record<AccountBindingSyncState, string> = {
  unlinked: '未关联云端',
  synced: '已同步',
  local_drifted: '本地已更新',
  cloud_outdated: '云端有新版',
  env_overridden: '环境变量覆盖',
}

export const loginStatusLabels: Record<AccountLoginStatus, string> = {
  authenticated: '已登录',
  signed_out: '未登录',
  not_required: '无需登录',
  unavailable: '状态未知',
}

export const accountPoolStrategyLabels: Record<AccountPoolStrategy, string> = {
  quota_first: '额度优先',
  priority: '主备顺序',
  round_robin: '均衡轮询',
}

export const accountPoolStrategyOptionLabels: Record<AccountPoolStrategy, string> = {
  quota_first: '剩余额度优先（推荐）',
  priority: '按成员顺序主备切换',
  round_robin: '轮询均衡分配',
}

export const accountHealthStatusLabels: Record<AccountHealthStatus, string> = {
  healthy: '健康',
  cooldown: '冷却中',
  auth_invalid: '凭据异常',
}

export function harnessVendor(harness: Pick<Harness, 'id' | 'name' | 'protocol' | 'pluginVersion' | 'accountProvider'>): SubscriptionProvider | '' {
  // A plugin's display name never grants access to a built-in's credentials.
  if (harness.pluginVersion || harness.accountProvider !== undefined) {
    return harness.pluginVersion && harness.protocol === 'acp' && isPluginAccountProvider(harness.accountProvider, harness.id)
      ? harness.accountProvider : ''
  }
  if (harness.protocol === 'codex-app-server') return 'codex'
  if (harness.protocol === 'pi-rpc') return 'pi'
  const brand = harnessBrand(harness)
  if (brand) return brand
  const normalized = harness.id.toLowerCase()
  if ((subscriptionProviders as readonly string[]).includes(normalized)) {
    return normalized as SubscriptionProvider
  }
  return ''
}

export function accountSyncTarget(machineId: string, harness: Harness): AccountSyncTarget {
  const target = { machineId, harnessId: harness.id }
  if (!harness.pluginVersion && harness.accountProvider === undefined) return target
  const vendor = harnessVendor(harness)
  if (!isPluginAccountProvider(vendor)) throw new AccountSyncContractError('此插件未授权账号同步。')
  return { ...target, accountProvider: vendor }
}

export function defaultStrategyForVendor(vendor: SubscriptionProvider | ''): AccountSyncStrategy {
  if (isPluginAccountProvider(vendor)) return 'file_replace'
  switch (vendor) {
    case 'codex': return 'file_replace'
    case 'pi':
    case 'opencode': return 'json_provider_merge'
    case 'qwen': return 'file_plus_config'
    case 'claude':
    case 'copilot': return 'env_or_file'
    case 'antigravity': return 'adc_or_file'
    default: return 'none'
  }
}

export function bindingKey(machineId: string, harnessId: string): string {
  return `${machineId}:${harnessId}`
}

export class AccountSyncContractError extends Error {
  constructor(message = '账号同步响应格式无效，请更新平台或设备端后重试。') {
    super(message)
    this.name = 'AccountSyncContractError'
  }
}

function asObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new AccountSyncContractError()
  return value
}
function asString(value: unknown): string {
  if (typeof value !== 'string') throw new AccountSyncContractError()
  return value
}
function asOptString(value: unknown): string | undefined {
  return value === undefined || value === '' ? undefined : asString(value)
}
function asBool(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new AccountSyncContractError()
  return value
}
function asStringList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new AccountSyncContractError()
  return value.map(asString)
}
function asVendor(value: unknown): SubscriptionProvider | '' {
  if (value === undefined || value === '') return ''
  const v = asString(value)
  if (!isPluginAccountProvider(v) && !(subscriptionProviders as readonly string[]).includes(v)) throw new AccountSyncContractError()
  return v as SubscriptionProvider
}
function asChoice<T extends string>(value: unknown, allowed: readonly T[]): T {
  const v = asString(value)
  if (!allowed.includes(v as T)) throw new AccountSyncContractError()
  return v as T
}

export function parseDriverCapabilities(value: unknown): AccountDriverCapabilities {
  const data = asObject(value)
  const pushModes = Array.isArray(data.pushModes)
    ? data.pushModes.map(item => asChoice(item, ['native_file', 'managed_env'] as const))
    : []
  return {
    vendor: asVendor(data.vendor),
    strategy: data.strategy === undefined ? 'none' : asChoice(data.strategy, accountSyncStrategies),
    canInspect: asBool(data.canInspect),
    canInspectQuota: asBool(data.canInspectQuota),
    canPull: asBool(data.canPull),
    canPush: asBool(data.canPush),
    pushModes,
    pullBlockedReason: asOptString(data.pullBlockedReason),
    pushBlockedReason: asOptString(data.pushBlockedReason),
  }
}

export function parseMachineAccountState(value: unknown): MachineAccountState {
  const data = asObject(value)
  const providers = Array.isArray(data.providers)
    ? data.providers.map(item => {
        const entry = asObject(item)
        return {
          id: asString(entry.id),
          authKind: asString(entry.authKind),
          portable: asBool(entry.portable),
          note: asOptString(entry.note),
        }
      })
    : undefined
  const quotas = Array.isArray(data.quotas) ? data.quotas.map(parseNativeAccountQuota) : []
  return {
    vendor: asVendor(data.vendor),
    status: asChoice(data.status, ['authenticated', 'signed_out', 'not_required', 'unavailable'] as const),
    ...(data.authKind === undefined || data.authKind === '' ? {} : { authKind: asChoice(data.authKind, accountAuthKinds) }),
    authType: asOptString(data.authType),
    ...(data.storageMode === undefined || data.storageMode === '' ? {} : { storageMode: asChoice(data.storageMode, ['file', 'keyring', 'env', 'managed_env', 'none', 'unknown'] as const) }),
    pathLabel: asOptString(data.pathLabel),
    email: asOptString(data.email),
    accountId: asOptString(data.accountId),
    plan: asOptString(data.plan),
    ...(providers && providers.length ? { providers } : {}),
    ...(asStringList(data.envOverrides)?.length ? { envOverrides: asStringList(data.envOverrides) } : {}),
    localPayloadHash: asOptString(data.localPayloadHash),
    quotaStatus: data.quotaStatus === undefined ? 'not_applicable' : asChoice(data.quotaStatus, ['available', 'unavailable', 'not_applicable'] as const),
    quotas,
    capabilities: data.capabilities ? parseDriverCapabilities(data.capabilities) : {
      vendor: asVendor(data.vendor),
      strategy: defaultStrategyForVendor(asVendor(data.vendor)),
      canInspect: true,
      canInspectQuota: false,
      canPull: false,
      canPush: false,
      pushModes: [],
    },
    ...(asStringList(data.warnings)?.length ? { warnings: asStringList(data.warnings) } : {}),
    checkedAt: asString(data.checkedAt),
  }
}

export function parseMachineAccountBinding(value: unknown): MachineAccountBinding {
  const data = asObject(value)
  return {
    machineId: asString(data.machineId),
    harnessId: asString(data.harnessId),
    vendor: asVendor(data.vendor),
    poolId: asOptString(data.poolId),
    cloudAccountId: asOptString(data.cloudAccountId),
    ...(typeof data.cloudAccountVersion === 'number' ? { cloudAccountVersion: data.cloudAccountVersion } : {}),
    syncedPayloadHash: asOptString(data.syncedPayloadHash),
    ...(data.lastObserved ? { lastObserved: parseMachineAccountState(data.lastObserved) } : {}),
    lastOperationId: asOptString(data.lastOperationId),
    lastBackupId: asOptString(data.lastBackupId),
    ...(data.lastAction === undefined || data.lastAction === '' ? {} : { lastAction: asChoice(data.lastAction, ['inspect', 'pull', 'push', 'rollback', 'clear'] as const) }),
    lastSyncedAt: asOptString(data.lastSyncedAt),
    updatedAt: asString(data.updatedAt),
    syncState: data.syncState === undefined
      ? (asOptString(data.cloudAccountId) ? 'synced' : 'unlinked')
      : asChoice(data.syncState, ['unlinked', 'synced', 'local_drifted', 'cloud_outdated', 'env_overridden'] as const),
  }
}

export function parseAccountSyncBindings(value: unknown): MachineAccountBinding[] {
  const data = asObject(value)
  if (!Array.isArray(data.bindings)) throw new AccountSyncContractError()
  return data.bindings.map(parseMachineAccountBinding)
}

export function parseAccountSyncResult(value: unknown): AccountSyncResult {
  const data = asObject(value)
  return {
    action: asChoice(data.action, ['inspect', 'pull', 'push', 'rollback', 'clear'] as const),
    ...(data.vendor === undefined ? {} : { vendor: asVendor(data.vendor) }),
    supported: asBool(data.supported),
    ...(data.applied === undefined ? {} : { applied: asBool(data.applied) }),
    ...(data.rolledBack === undefined ? {} : { rolledBack: asBool(data.rolledBack) }),
    ...(data.cleared === undefined ? {} : { cleared: asBool(data.cleared) }),
    accountId: asOptString(data.accountId),
    ...(typeof data.accountVersion === 'number' ? { accountVersion: data.accountVersion } : {}),
    backupId: asOptString(data.backupId),
    pathLabel: asOptString(data.pathLabel),
    ...(data.pushMode === undefined || data.pushMode === '' ? {} : { pushMode: asChoice(data.pushMode, ['native_file', 'managed_env'] as const) }),
    summary: asOptString(data.summary),
    ...(asStringList(data.warnings)?.length ? { warnings: asStringList(data.warnings) } : {}),
    ...(data.state ? { state: parseMachineAccountState(data.state) } : {}),
  }
}

export function parseAccountSyncOperation(value: unknown): AccountSyncOperation {
  const data = asObject(value)
  return {
    id: asString(data.id),
    action: asChoice(data.action, ['inspect', 'pull', 'push', 'rollback', 'clear'] as const),
    status: asChoice(data.status, accountSyncStatuses),
    machineId: asString(data.machineId),
    harnessId: asString(data.harnessId),
    accountId: asOptString(data.accountId),
    ...(typeof data.accountVersion === 'number' ? { accountVersion: data.accountVersion } : {}),
    createdAt: asString(data.createdAt),
    expiresAt: asString(data.expiresAt),
    ...(data.result ? { result: parseAccountSyncResult(data.result) } : {}),
    error: asOptString(data.error),
  }
}

export function parseAccountSyncOperationResponse(value: unknown): AccountSyncOperation {
  return parseAccountSyncOperation(asObject(value).operation)
}

export function parseAccountSyncPushResponse(value: unknown): AccountSyncPushResponse {
  const data = asObject(value)
  if (!Array.isArray(data.operations)) throw new AccountSyncContractError()
  return {
    operations: data.operations.map(parseAccountSyncOperation),
    warnings: asStringList(data.warnings) ?? [],
  }
}

export function parseAccountSyncClearResponse(value: unknown): AccountSyncClearResponse {
  const data = asObject(value)
  return {
    ...(typeof data.ok === 'boolean' ? { ok: data.ok } : {}),
    ...(data.binding ? { binding: parseMachineAccountBinding(data.binding) } : {}),
    ...(data.operation ? { operation: parseAccountSyncOperation(data.operation) } : {}),
  }
}

function parseAccountPoolQuotaSummary(value: unknown): AccountQuotaSummary {
  const data = asObject(value)
  const quotas = Array.isArray(data.quotas) ? data.quotas.map(parseNativeAccountQuota) : []
  const quotaStatus = data.quotaStatus === undefined
    ? (quotas.length > 0 ? 'available' : 'unavailable')
    : asChoice(data.quotaStatus, ['available', 'unavailable', 'not_applicable'] as const)
  return {
    quotaStatus,
    quotas,
    checkedAt: data.checkedAt === undefined ? '' : asString(data.checkedAt),
    ...(asOptString(data.machineId) ? { machineId: asOptString(data.machineId) } : {}),
  }
}

export function parseAccountLeaseRef(value: unknown): AccountLeaseRef {
  const data = asObject(value)
  return {
    machineId: asString(data.machineId),
    machineName: data.machineName === undefined ? asString(data.machineId) : asString(data.machineName),
    harnessId: asString(data.harnessId),
    busy: asBool(data.busy, false),
  }
}

export function parseAccountPoolMemberView(value: unknown): AccountPoolMemberView {
  const data = asObject(value)
  const failureKindRaw = data.lastFailureKind
  let lastFailureKind: 'quota_exhausted' | 'auth_required' | '' | undefined
  if (failureKindRaw !== undefined && failureKindRaw !== null) {
    lastFailureKind = asChoice(failureKindRaw, ['quota_exhausted', 'auth_required', ''] as const)
  }
  const activeBindings = Array.isArray(data.activeBindings)
    ? data.activeBindings.map(parseAccountLeaseRef)
    : undefined
  return {
    accountId: asString(data.accountId),
    name: asString(data.name),
    email: asOptString(data.email),
    plan: asOptString(data.plan),
    authKind: data.authKind === undefined ? '' : asString(data.authKind),
    hasPayload: asBool(data.hasPayload, false),
    healthStatus: data.healthStatus === undefined
      ? 'healthy'
      : asChoice(data.healthStatus, accountHealthStatuses),
    cooldownUntil: asOptString(data.cooldownUntil),
    ...(lastFailureKind !== undefined ? { lastFailureKind } : {}),
    lastFailureError: asOptString(data.lastFailureError),
    ...(data.lastQuota !== undefined && data.lastQuota !== null ? { lastQuota: parseAccountPoolQuotaSummary(data.lastQuota) } : {}),
    ...(activeBindings && activeBindings.length > 0 ? { activeBindings } : {}),
  }
}

export function parseAccountPool(value: unknown): AccountPool {
  const data = asObject(value)
  const version = data.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new AccountSyncContractError('账号池版本无效。')
  }
  const cooldownMinutes = data.cooldownMinutes === undefined ? 30 : data.cooldownMinutes
  if (typeof cooldownMinutes !== 'number' || !Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 0) {
    throw new AccountSyncContractError('账号池冷却时长无效。')
  }
  const accountIds = data.accountIds === undefined || data.accountIds === null
    ? []
    : (Array.isArray(data.accountIds) ? data.accountIds.map(asString) : (() => { throw new AccountSyncContractError() })())
  const members = data.members === undefined || data.members === null
    ? []
    : (Array.isArray(data.members) ? data.members.map(parseAccountPoolMemberView) : (() => { throw new AccountSyncContractError() })())
  return {
    id: asString(data.id),
    name: asString(data.name),
    provider: asChoice(data.provider, subscriptionProviders),
    accountIds,
    strategy: data.strategy === undefined ? 'quota_first' : asChoice(data.strategy, accountPoolStrategies),
    autoFailover: asBool(data.autoFailover, true),
    cooldownMinutes,
    notes: asOptString(data.notes),
    version,
    createdAt: asString(data.createdAt),
    updatedAt: asString(data.updatedAt),
    members,
  }
}

export function parseAccountPoolsResponse(value: unknown): { accountPools: AccountPool[] } {
  const data = asObject(value)
  if (data.accountPools === undefined || data.accountPools === null) return { accountPools: [] }
  if (!Array.isArray(data.accountPools)) throw new AccountSyncContractError()
  return { accountPools: data.accountPools.map(parseAccountPool) }
}

export function parseAccountPoolResponse(value: unknown): { accountPool: AccountPool } {
  const data = asObject(value)
  return { accountPool: parseAccountPool(data.accountPool) }
}

export function parseBindAccountPoolResponse(value: unknown): BindAccountPoolResponse {
  const data = asObject(value)
  return {
    ok: asBool(data.ok, true),
    binding: parseMachineAccountBinding(data.binding),
    ...(data.operation !== undefined && data.operation !== null ? { operation: parseAccountSyncOperation(data.operation) } : {}),
  }
}
