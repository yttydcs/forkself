import { describe, expect, it } from 'vitest'
import { parseConfigurationSyncState, syncSelection } from './configuration-sync-contract'
import { parseConfigurationResponse } from './resource-contract'

const policy = { resourceId: 'config', version: 0, autoSync: false, scope: 'all', machineIds: [], harnesses: [] }
const deployment = { machineId: 'mine', harnessId: 'codex', status: 'synced', syncedVersion: 3, resourceVersion: 3, pathLabel: '~/.agents/skills/review/SKILL.md', warnings: ['原生配置目录共享'], updatedAt: '2026-11-29T00:00:00Z' }
describe('native configuration sync response contract', () => {
  it('accepts an unconfigured policy and delivered file metadata without inventing a loaded state', () => {
    expect(parseConfigurationSyncState({ policy, deployments: [] }).policy).toEqual(policy)
    expect(parseConfigurationSyncState({ policy: { ...policy, version: 2, autoSync: true }, deployments: [deployment] }).deployments[0]).toEqual(deployment)
    expect(() => parseConfigurationSyncState({ policy, deployments: [{ ...deployment, status: 'loaded' }] })).toThrow('无效数据')
    const error = 'x'.repeat(2047) + '\n'
    expect(parseConfigurationSyncState({ policy: { ...policy, error }, deployments: [{ ...deployment, status: 'failed', error }] }).deployments[0].error).toBe(error)
  })
  it('rejects malformed scope, duplicate bindings, unsafe versions and missing deployment fields', () => {
    for (const invalid of [{ ...policy, scope: 'project' }, { ...policy, version: -1 }, { ...policy, autoSync: 'true' }, { ...policy, scope: 'machines', machineIds: ['mine', 'mine'] }, { ...policy, scope: 'harnesses', harnesses: [{ machineId: 'mine' }] }, { ...policy, machineIds: ['mine'] }]) expect(() => parseConfigurationSyncState({ policy: invalid, deployments: [] })).toThrow('无效数据')
    expect(() => parseConfigurationSyncState({ policy, deployments: [{ ...deployment, updatedAt: undefined }] })).toThrow('无效数据')
  })
  it('only sends selections from the active scope and keeps the source unmodified', () => {
    const value = { ...policy, scope: 'machines' as const, machineIds: ['z', 'a'], harnesses: [{ machineId: 'old', harnessId: 'pi' }] }
    expect(syncSelection(value)).toEqual({ autoSync: false, scope: 'machines', machineIds: ['a', 'z'], harnesses: [] })
    expect(value.machineIds).toEqual(['z', 'a'])
  })
  it('preserves and validates the built-in integration identity', () => {
    const configuration = { id: 'config', name: 'Memory', kind: 'skill', category: 'skill', filename: 'SKILL.md', integrationKey: 'ai-builder-memory-skill', size: 10, version: 1, createdAt: 'now', updatedAt: 'now' }
    expect(parseConfigurationResponse({ configuration }).integrationKey).toBe('ai-builder-memory-skill')
    expect(parseConfigurationResponse({ configuration: { ...configuration, integrationKey: 'ai-builder-skill' } }).integrationKey).toBe('ai-builder-skill')
    expect(() => parseConfigurationResponse({ configuration: { ...configuration, integrationKey: 'custom-secret' } })).toThrow('未知接入配置来源')
  })
})
