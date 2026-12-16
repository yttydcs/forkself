import { ResourceContractError } from './resource-contract'
export type ModelPreferences = { version: number; modelPins: Record<string, string[]>; updatedAt?: string }
export function parseModelPreferences(value: unknown): ModelPreferences {
  if (!value || typeof value !== 'object' || !('preferences' in value)) throw new ResourceContractError('模型偏好响应无效。')
  const data = value.preferences as Partial<ModelPreferences>
  if (!data || !Number.isSafeInteger(data.version) || data.version! < 0 || !data.modelPins || typeof data.modelPins !== 'object' || Array.isArray(data.modelPins)) throw new ResourceContractError('模型偏好版本或目录无效。')
  const entries = Object.entries(data.modelPins)
  if (entries.length > 32 || entries.some(([key, ids]) => !key || new TextEncoder().encode(key).length > 128 || !Array.isArray(ids) || ids.length > 64 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !id || new TextEncoder().encode(id).length > 256))) throw new ResourceContractError('模型偏好超出有效范围。')
  if (data.updatedAt !== undefined && typeof data.updatedAt !== 'string') throw new ResourceContractError('模型偏好时间无效。')
  return { version: data.version!, modelPins: Object.fromEntries(entries.map(([key, ids]) => [key, [...ids]])), ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}) }
}
