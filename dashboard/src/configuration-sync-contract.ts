import { hasControlChars, isPlainObject } from './shared/contract-validators'
import { ResourceContractError } from './resource-contract'

export type ConfigurationSyncScope = 'all' | 'machines' | 'harnesses'
export type ConfigurationSyncSelection = { autoSync: boolean; scope: ConfigurationSyncScope; machineIds: string[]; harnesses: { machineId: string; harnessId: string }[] }
export type ConfigurationSyncPolicy = ConfigurationSyncSelection & { resourceId: string; version: number; updatedAt?: string; error?: string }
export type ConfigurationDeployment = { machineId: string; harnessId: string; targetId?: string; status: 'pending' | 'discovering' | 'previewing' | 'applying' | 'synced' | 'conflict' | 'failed' | 'unsupported' | 'offline' | 'disabled'; resourceVersion?: number; syncedVersion?: number; operationId?: string; pathLabel?: string; error?: string; warnings?: string[]; sharedWithHarnessId?: string; updatedAt: string }
export type ConfigurationSyncState = { policy: ConfigurationSyncPolicy; deployments: ConfigurationDeployment[] }

function invalid(): never { throw new ResourceContractError('同步设置返回了无效数据，请重新读取。') }
function record(value: unknown): Record<string, unknown> { if (!isPlainObject(value)) invalid(); return value }
function text(value: unknown, maximum = 1024): string { if (typeof value !== 'string' || value.length > maximum) invalid(); return value }
function identifier(value: unknown): string { const result = text(value, 256); if (!result || hasControlChars(result)) invalid(); return result }
function version(value: unknown, minimum = 0): number { if (!Number.isSafeInteger(value) || (value as number) < minimum) invalid(); return value as number }
function scope(value: unknown): ConfigurationSyncScope { if (value !== 'all' && value !== 'machines' && value !== 'harnesses') invalid(); return value }
const statuses: ConfigurationDeployment['status'][] = ['pending', 'discovering', 'previewing', 'applying', 'synced', 'conflict', 'failed', 'unsupported', 'offline', 'disabled']

export function parseConfigurationSyncState(value: unknown): ConfigurationSyncState {
  const data = record(value), input = record(data.policy)
  if (typeof input.autoSync !== 'boolean' || !Array.isArray(input.machineIds) || input.machineIds.length > 256 || !Array.isArray(input.harnesses) || input.harnesses.length > 256 || !Array.isArray(data.deployments) || data.deployments.length > 256) invalid()
  const policy: ConfigurationSyncPolicy = { resourceId: identifier(input.resourceId), version: version(input.version), autoSync: input.autoSync, scope: scope(input.scope), machineIds: input.machineIds.map(identifier), harnesses: input.harnesses.map(value => { const item = record(value); return { machineId: identifier(item.machineId), harnessId: identifier(item.harnessId) } }) }
  if (input.updatedAt !== undefined) policy.updatedAt = text(input.updatedAt)
  if (input.error !== undefined) policy.error = text(input.error, 2048)
  if (new Set(policy.machineIds).size !== policy.machineIds.length || new Set(policy.harnesses.map(item => `${item.machineId}\0${item.harnessId}`)).size !== policy.harnesses.length || policy.scope !== 'machines' && policy.machineIds.length || policy.scope !== 'harnesses' && policy.harnesses.length) invalid()
  const deployments = data.deployments.map(value => {
    const item = record(value)
    if (!statuses.includes(item.status as ConfigurationDeployment['status'])) invalid()
    const result: ConfigurationDeployment = { machineId: identifier(item.machineId), harnessId: identifier(item.harnessId), status: item.status as ConfigurationDeployment['status'], updatedAt: text(item.updatedAt) }
    for (const key of ['targetId', 'operationId', 'sharedWithHarnessId'] as const) if (item[key] !== undefined) result[key] = identifier(item[key])
    if (item.pathLabel !== undefined) result.pathLabel = text(item.pathLabel)
    if (item.error !== undefined) result.error = text(item.error, 2048)
    for (const key of ['resourceVersion', 'syncedVersion'] as const) if (item[key] !== undefined) result[key] = version(item[key], 1)
    if (item.warnings !== undefined) { if (!Array.isArray(item.warnings) || item.warnings.length > 20) invalid(); result.warnings = item.warnings.map(value => text(value)) }
    return result
  })
  return { policy, deployments }
}

export function syncSelection(policy: ConfigurationSyncSelection): ConfigurationSyncSelection {
  return { autoSync: policy.autoSync, scope: policy.scope, machineIds: policy.scope === 'machines' ? [...policy.machineIds].sort() : [], harnesses: policy.scope === 'harnesses' ? [...policy.harnesses].sort((a, b) => `${a.machineId}\0${a.harnessId}`.localeCompare(`${b.machineId}\0${b.harnessId}`)) : [] }
}
