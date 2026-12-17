import { isPlainObject } from './shared/contract-validators'
import { ResourceContractError } from './resource-contract'
import type { Configuration, ConfigurationKind } from './resource-contract'

type SyncKind = ConfigurationKind | 'skill_bundle'
export const inlineSyncLimit = 64 * 1024
export type SyncConfiguration = Pick<Configuration, 'id' | 'name' | 'version' | 'size'> & { kind: SyncKind }
export type SyncTarget = { id: string; label: string; scopes: ('user' | 'workspace')[]; kinds: SyncKind[]; maxBytes: number }
export type SyncResult = { action: SyncAction; supported: boolean; targets?: SyncTarget[]; targetId?: string; scope?: 'user' | 'workspace'; pathLabel?: string; currentHash?: string; contentHash?: string; resultHash?: string; canApply?: boolean; summary?: string; diff?: string; warnings?: string[]; appliedHash?: string; backupId?: string; rolledBack?: boolean }
export type SyncAction = 'targets' | 'preview' | 'apply' | 'rollback'
export type SyncOperation = { id: string; action: SyncAction; status: 'pending' | 'succeeded' | 'failed' | 'expired'; machineId: string; harnessId: string; targetId?: string; scope?: 'user' | 'workspace'; resourceId?: string; resourceVersion?: number; sourceOperationId?: string; createdAt: string; expiresAt: string; result?: SyncResult; error?: string }
function invalid(): never { throw new ResourceContractError('同步服务返回了无效结果，请重新预览。') }
function record(value: unknown): Record<string, unknown> { if (!isPlainObject(value)) invalid(); return value }
function text(value: unknown, maximum = 1024): string { if (typeof value !== 'string' || value.length > maximum) invalid(); return value }
function identifier(value: unknown): string { const result = text(value, 256); if (!result) invalid(); return result }
function flag(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value }
function option<T extends string>(value: unknown, allowed: readonly T[]): T { if (!allowed.includes(value as T)) invalid(); return value as T }
function integer(value: unknown): number { if (!Number.isSafeInteger(value) || (value as number) < 1) invalid(); return value as number }
function hash(value: unknown, absent = false): string { const result = text(value, 64); if (!(absent && result === 'absent') && !/^[0-9a-f]{64}$/.test(result)) invalid(); return result }
function parseResult(value: unknown): SyncResult {
  const data = record(value)
  const result: SyncResult = { action: option(data.action, ['targets', 'preview', 'apply', 'rollback']), supported: flag(data.supported) }
  if (data.targets !== undefined) {
    if (!Array.isArray(data.targets) || data.targets.length > 32) invalid()
    result.targets = data.targets.map(value => {
      const target = record(value)
      if (!Array.isArray(target.scopes) || !Array.isArray(target.kinds)) invalid()
      return { id: identifier(target.id), label: text(target.label, 256), scopes: target.scopes.map(value => option(value, ['user', 'workspace'])), kinds: target.kinds.map(value => option(value, ['skill', 'skill_bundle', 'text', 'json'])), maxBytes: integer(target.maxBytes) }
    })
  }
  for (const key of ['targetId', 'backupId'] as const) if (data[key] !== undefined) result[key] = identifier(data[key])
  for (const key of ['pathLabel', 'summary'] as const) if (data[key] !== undefined) result[key] = text(data[key])
  if (data.diff !== undefined) result.diff = text(data.diff, 16384)
  if (data.scope !== undefined) result.scope = option(data.scope, ['user', 'workspace'] as const)
  for (const key of ['canApply', 'rolledBack'] as const) if (data[key] !== undefined) result[key] = flag(data[key])
  for (const key of ['currentHash', 'contentHash', 'resultHash', 'appliedHash'] as const) {
    if (data[key] !== undefined) result[key] = hash(data[key], key === 'currentHash' || key === 'appliedHash' && result.action === 'rollback' && result.rolledBack === true)
  }
  if (data.warnings !== undefined) { if (!Array.isArray(data.warnings) || data.warnings.length > 20) invalid(); result.warnings = data.warnings.map(value => text(value)) }
  if (!result.supported && (!result.warnings?.length || result.canApply || result.appliedHash)) invalid()
  return result
}
export function parseSyncOperation(value: unknown): SyncOperation {
  const data = record(record(value).operation)
  const result: SyncOperation = { id: identifier(data.id), action: option(data.action, ['targets', 'preview', 'apply', 'rollback']), status: option(data.status, ['pending', 'succeeded', 'failed', 'expired']), machineId: identifier(data.machineId), harnessId: identifier(data.harnessId), createdAt: text(data.createdAt), expiresAt: text(data.expiresAt) }
  for (const key of ['targetId', 'resourceId', 'sourceOperationId'] as const) if (data[key] !== undefined) result[key] = identifier(data[key])
  if (data.scope !== undefined) result.scope = option(data.scope, ['user', 'workspace'] as const)
  if (data.resourceVersion !== undefined) result.resourceVersion = integer(data.resourceVersion)
  if (data.error !== undefined) result.error = text(data.error)
  if (data.result !== undefined) { result.result = parseResult(data.result); if (result.result.action !== result.action) invalid() }
  if (result.status === 'succeeded' && !result.result) invalid()
  return result
}
