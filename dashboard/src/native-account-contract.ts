import { hasControlChars, isPlainObject, isValidRfc3339Timestamp } from './shared/contract-validators'

export type NativeAccountQuota = { id: string; name?: string; usedPercent: number; windowMinutes: number; resetsAt: string }
export type NativeAccount = {
  status: 'authenticated' | 'signed_out' | 'not_required' | 'unavailable'
  authType?: string
  email?: string
  plan?: string
  quotaStatus: 'available' | 'unavailable' | 'not_applicable'
  quotas: NativeAccountQuota[]
  checkedAt: string
}

export class NativeAccountContractError extends Error {
  constructor(message = '原生账号响应无效，请更新 Node 后重新读取。') { super(message); this.name = 'NativeAccountContractError' }
}

function object(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) throw new NativeAccountContractError()
  return value
}
function fields(data: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(data).some(key => !allowed.includes(key))) throw new NativeAccountContractError('原生账号响应含有未声明字段，请更新平台与 Node 后重新读取。')
}
function label(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || hasControlChars(value, { rejectDel: true })) throw new NativeAccountContractError()
  return value
}
function optionalLabel(value: unknown, maximum: number): string | undefined { return value === undefined || value === '' ? undefined : label(value, maximum) }

function timestamp(value: unknown): string {
  if (typeof value !== 'string') throw new NativeAccountContractError()
  if (!isValidRfc3339Timestamp(value, { rejectZero: false })) throw new NativeAccountContractError('原生账号时间无效，请重新读取。')
  return value
}

export function parseNativeAccountQuota(value: unknown): NativeAccountQuota {
  const quota = object(value)
  fields(quota, ['id', 'name', 'usedPercent', 'windowMinutes', 'resetsAt'])
  const id = label(quota.id, 256), name = optionalLabel(quota.name, 256)
  if (typeof quota.usedPercent !== 'number' || !Number.isFinite(quota.usedPercent) || quota.usedPercent < 0 || quota.usedPercent > 100 || !Number.isInteger(quota.windowMinutes) || Number(quota.windowMinutes) < 1 || Number(quota.windowMinutes) > 525600) throw new NativeAccountContractError('原生额度窗口无效，请重新读取。')
  return { id, ...(name ? { name } : {}), usedPercent: quota.usedPercent, windowMinutes: quota.windowMinutes as number, resetsAt: timestamp(quota.resetsAt) }
}

export function parseNativeAccount(value: unknown): NativeAccount {
  const data = object(value)
  fields(data, ['status', 'authType', 'email', 'plan', 'quotaStatus', 'quotas', 'checkedAt'])
  if (!['authenticated', 'signed_out', 'not_required', 'unavailable'].includes(String(data.status)) || !['available', 'unavailable', 'not_applicable'].includes(String(data.quotaStatus)) || !Array.isArray(data.quotas) || data.quotas.length > 32) throw new NativeAccountContractError()
  const authType = optionalLabel(data.authType, 128), email = optionalLabel(data.email, 254), plan = optionalLabel(data.plan, 128)
  if (email && (!/^[^\s<>@]+@[^\s<>@]+$/.test(email) || [...email].some(character => '(),;:"[]\\'.includes(character)))) throw new NativeAccountContractError('原生账号邮箱格式无效。')
  if (data.status !== 'authenticated' && (email || plan)) throw new NativeAccountContractError('未登录的原生账号不能声明身份或套餐。')
  const seen = new Set<string>()
  const quotas = data.quotas.map(value => {
    const parsed = parseNativeAccountQuota(value)
    if (seen.has(parsed.id)) throw new NativeAccountContractError('原生额度窗口无效，请重新读取。')
    seen.add(parsed.id)
    return parsed
  })
  if (data.quotaStatus === 'available' ? data.status !== 'authenticated' || !quotas.length : quotas.length > 0) throw new NativeAccountContractError('原生额度状态与窗口不一致。')
  return { status: data.status as NativeAccount['status'], ...(authType ? { authType } : {}), ...(email ? { email } : {}), ...(plan ? { plan } : {}), quotaStatus: data.quotaStatus as NativeAccount['quotaStatus'], quotas, checkedAt: timestamp(data.checkedAt) }
}

// Keep this validation separate from the API client to avoid a contract/client cycle.
export function parseNativeAccountInspection(value: unknown): NativeAccount | undefined {
  const data = object(value), capabilities = object(data.capabilities)
  if (capabilities.account !== undefined && typeof capabilities.account !== 'boolean') throw new NativeAccountContractError()
  if (data.kind !== 'account') {
    if (data.account !== undefined || capabilities.account === true) throw new NativeAccountContractError('原生账号数据必须来自账号查询。')
    return undefined
  }
  if (['models', 'skills', 'commands', 'nativeSessions', 'nativeHistory', 'modelSelection'].some(key => capabilities[key] !== false) || ['models', 'tokens', 'nativeSessions', 'configOptions'].some(key => data[key] !== undefined && (!Array.isArray(data[key]) || data[key].length !== 0)) || data.nativeSession !== undefined || data.catalog !== undefined || data.nextCursor !== undefined && data.nextCursor !== '') throw new NativeAccountContractError('原生账号查询混入了其他查询内容。')
  const warnings = data.warnings === undefined ? [] : data.warnings
  if (!Array.isArray(warnings) || warnings.some(value => typeof value !== 'string' || !value.trim())) throw new NativeAccountContractError()
  if (!capabilities.account) {
    if (data.account !== undefined || !warnings.length) throw new NativeAccountContractError('不支持原生账号查询时必须返回明确说明。')
    return undefined
  }
  const account = parseNativeAccount(data.account)
  if ((account.status === 'unavailable' || account.quotaStatus === 'unavailable') && !warnings.length) throw new NativeAccountContractError('原生账号信息不完整时必须返回明确说明。')
  return account
}
