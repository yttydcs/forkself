import { hasControlChars, isPlainObject, isValidRfc3339Timestamp } from './shared/contract-validators'
import type { MachineResources, MachineSettingsOperation } from './types'

export class MachineSettingsContractError extends Error {
  constructor(message = '机器资源或设置响应无效，请刷新机器状态。') { super(message); this.name = 'MachineSettingsContractError' }
}
function object(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new MachineSettingsContractError()
  return value
}
function text(value: unknown, limit = 256): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value).length > limit || hasControlChars(value, { rejectDel: true })) throw new MachineSettingsContractError()
  return value
}
function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new MachineSettingsContractError()
  return value
}
function identifier(value: unknown): string {
  const result = text(value, 128)
  if (result === '.' || result === '..' || !/^[a-zA-Z0-9_.-]+$/.test(result)) throw new MachineSettingsContractError('机器设置请求标识无效。')
  return result
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string') throw new MachineSettingsContractError()
  if (!isValidRfc3339Timestamp(value)) throw new MachineSettingsContractError('机器采样或设置时间无效。')
  return value
}

export function parseMachineResources(value: unknown): MachineResources {
  const data = object(value)
  const cpuModel = data.cpuModel === undefined ? undefined : text(data.cpuModel, 256)
  const logicalCpuCount = data.logicalCpuCount === undefined ? undefined : integer(data.logicalCpuCount, 1, 1048576)
  const totalMemoryBytes = data.totalMemoryBytes === undefined ? undefined : integer(data.totalMemoryBytes, 1)
  const availableMemoryBytes = data.availableMemoryBytes === undefined ? undefined : integer(data.availableMemoryBytes)
  if (availableMemoryBytes !== undefined && (totalMemoryBytes === undefined || availableMemoryBytes > totalMemoryBytes)) throw new MachineSettingsContractError('可用内存须同时提供总量，且不能超过内存总量。')
  return { ...(cpuModel === undefined ? {} : { cpuModel }), ...(logicalCpuCount === undefined ? {} : { logicalCpuCount }), ...(totalMemoryBytes === undefined ? {} : { totalMemoryBytes }), ...(availableMemoryBytes === undefined ? {} : { availableMemoryBytes }), sampledAt: timestamp(data.sampledAt) }
}

export function parseMachineSettingsOperation(value: unknown): MachineSettingsOperation {
  const data = object(object(value).operation)
  if (!['pending', 'succeeded', 'failed', 'expired'].includes(String(data.status))) throw new MachineSettingsContractError('未知的机器设置请求状态。')
  const requestedCapacity = integer(data.requestedCapacity, 1, 256)
  const createdAt = timestamp(data.createdAt), expiresAt = timestamp(data.expiresAt)
  if (Date.parse(expiresAt) <= Date.parse(createdAt)) throw new MachineSettingsContractError('机器设置请求的期限无效。')
  const result = data.result === undefined ? undefined : object(data.result)
  const parsedResult = result ? { capacity: integer(result.capacity, 1, 256), settingsVersion: integer(result.settingsVersion) } : undefined
  if (data.status === 'succeeded' ? !parsedResult || parsedResult.capacity !== requestedCapacity : parsedResult !== undefined) throw new MachineSettingsContractError('机器设置结果与请求状态不一致。')
  const error = data.error === undefined ? undefined : text(data.error, 2048), errorCode = data.errorCode === undefined ? undefined : text(data.errorCode, 128)
  return { id: identifier(data.id), machineId: identifier(data.machineId), instanceId: identifier(data.instanceId), status: data.status as MachineSettingsOperation['status'], requestedCapacity, createdAt, expiresAt, ...(parsedResult ? { result: parsedResult } : {}), ...(error ? { error } : {}), ...(errorCode ? { errorCode } : {}) }
}
