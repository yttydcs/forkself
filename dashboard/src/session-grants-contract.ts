import { createContractValidators } from './shared/contract-validators'

export class SessionGrantContractError extends Error {}

const { asArray, asBoolean, asIdentifier, asObject, asOneOf, asOptionalString, asString } =
  createContractValidators(message => new SessionGrantContractError(message))

export type SessionGrantTarget = { kind: 'session' | 'resident'; id: string }
export type SessionGrantChange = SessionGrantTarget & { capability: string; mode: 'hour' | 'always' | 'revoke' }

export function grantTargetKey(target: SessionGrantTarget) {
  return `${target.kind}:${target.id}`
}

function subject(data: Record<string, unknown>): SessionGrantTarget {
  return { kind: asOneOf(data.kind, ['session', 'resident'], '授权对象类型'), id: asIdentifier(data.id, '授权对象 ID') }
}

function unique(keys: string[]) {
  if (new Set(keys).size !== keys.length) throw new SessionGrantContractError('会话权限清单包含重复记录，请刷新后重试。')
}

export function parseSessionGrants(raw: unknown) {
  const data = asObject(raw, '会话权限清单')
  const subjects = asArray(data.subjects, '授权对象').map(value => {
    const item = asObject(value, '授权对象')
    return { ...subject(item), name: asString(item.name, '授权对象名称'), projectId: asOptionalString(item.projectId, '项目 ID') ?? '' }
  })
  const capabilities = asArray(data.capabilities, '权限清单').map(value => {
    const item = asObject(value, '权限')
    const id = asIdentifier(item.id, '权限 ID')
    const platform = asBoolean(item.platform, '平台权限标记')
    const projectId = asOptionalString(item.projectId, '权限所属项目')?.trim()
    if (id.startsWith('platform.') && !platform) throw new SessionGrantContractError('平台权限标记不正确。')
    if (/^scripts\.(run|cancel)\b/.test(id) && (!projectId || platform || !/^scripts\.(run|cancel):scr_[0-9a-f]{32}:[1-9]\d*$/.test(id))) {
      throw new SessionGrantContractError('脚本授权缺少有效的所属项目或版本，请刷新后重试。')
    }
    return {
      id, name: asIdentifier(item.name, '权限名称'),
      ...(projectId ? { projectId } : {}),
      description: asString(item.description, '权限说明'), platform,
    }
  })
  const grants = asArray(data.grants, '已有授权').map(value => {
    const item = asObject(value, '授权记录')
    const target = subject(item)
    const mode = asOneOf(item.mode, ['hour', 'always'] as const, '授权时长')
    const expiresAt = asOptionalString(item.expiresAt, '授权到期时间')
    const source = asOneOf(item.source, ['grant', 'resident', 'session'] as const, '授权来源')
    const delegatedBy = asOptionalString(item.delegatedBy, '转授来源')
    if (mode === 'hour' && (!expiresAt || !Number.isFinite(Date.parse(expiresAt)))) throw new SessionGrantContractError('临时授权到期时间无效。')
    if (source !== 'grant' && (target.kind !== source || mode !== 'always' || delegatedBy)) throw new SessionGrantContractError('预设权限记录无效。')
    return {
      ...target, mode, source, capability: asIdentifier(item.capability, '权限 ID'),
      ...(expiresAt ? { expiresAt } : {}),
      ...(delegatedBy ? { delegatedBy: asIdentifier(delegatedBy, '转授来源') } : {}),
    }
  })
  unique(subjects.map(grantTargetKey))
  unique(capabilities.map(item => item.id))
  unique(grants.map(item => JSON.stringify([item.kind, item.id, item.capability, item.source])))
  return { subjects, capabilities, grants }
}

export type SessionGrants = ReturnType<typeof parseSessionGrants>
