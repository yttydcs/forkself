import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { Configuration, ConfigurationInput, ConfigurationIntegrationKey } from './resource-contract'

export async function saveMemoryIntegration(api: PlatformApi, input: ConfigurationInput & { integrationKey: ConfigurationIntegrationKey }): Promise<Configuration> {
  const identity = api.identityKey
  function checkIdentity() { if (api.identityKey !== identity) throw new Error('账户已变化，请在当前账户重新保存接入配置。') }
  async function find() {
    checkIdentity()
    const { configurations } = await api.configurations()
    checkIdentity()
    const isBuiltinSkillKey = input.integrationKey === 'ai-builder-skill' || input.integrationKey === 'ai-builder-memory-skill'
    const existing = configurations.filter(value => isBuiltinSkillKey
      ? (value.integrationKey === 'ai-builder-skill' || value.integrationKey === 'ai-builder-memory-skill')
      : value.integrationKey === input.integrationKey)
    if (existing.length > 1) throw new Error('配置库中存在重复的接入来源，请先整理后重试。')
    if (existing[0]) return existing[0]
    if (isBuiltinSkillKey) {
      const legacy = configurations.filter(value => !value.integrationKey && value.name === '共享记忆（Pi Skill）' && value.kind === 'skill' && value.filename === 'SKILL.md')
      if (legacy.length > 1) throw new Error('配置库中存在多份旧版共享记忆 Skill，请先保留一份后重试。')
      return legacy[0]
    }
    return undefined
  }
  let existing = await find()
  if (!existing) {
    try { checkIdentity(); return await api.createConfiguration(input) }
    catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'RESOURCE_CHANGED') throw error
      existing = await find()
      if (!existing) throw error
    }
  }
  checkIdentity()
  return api.updateConfiguration(existing.id, { ...input, expectedVersion: existing.version })
}
