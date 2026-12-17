import { describe, expect, it } from 'vitest'
import { parseAssetResponse, parseConfigurationDetail, parseConfigurations, ResourceContractError, validResourceFilename } from './resource-contract'
import { parseSyncOperation } from './resource-sync-contract'

const metadata = { id: 'resource', name: 'Example', size: 1, version: 1, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
const operation = { id: 'op', action: 'preview', status: 'succeeded', machineId: 'mine', harnessId: 'codex', createdAt: metadata.createdAt, expiresAt: metadata.createdAt }
describe('private resource response boundaries', () => {
  it('rejects malformed metadata rather than treating missing preview or versions as defaults', () => {
    expect(() => parseAssetResponse({ asset: { ...metadata, mediaType: 'text/plain' } })).toThrow(ResourceContractError)
    expect(() => parseAssetResponse({ asset: { ...metadata, version: 0, mediaType: 'text/plain', previewable: false } })).toThrow(ResourceContractError)
    expect(() => parseConfigurations({ configurations: [], limits: {} })).toThrow(ResourceContractError)
  })
  it('parses optional projectId and ownerId on assets while rejecting non-string values', () => {
    const parsed = parseAssetResponse({
      asset: { ...metadata, mediaType: 'image/png', previewable: true, projectId: 'project_1', ownerId: 'user_1' },
    })
    expect(parsed).toMatchObject({ projectId: 'project_1', ownerId: 'user_1', previewable: true })
    expect(() => parseAssetResponse({
      asset: { ...metadata, mediaType: 'image/png', previewable: true, projectId: 123 },
    })).toThrow(ResourceContractError)
  })
  it('accepts account configuration content but rejects path filenames', () => {
    expect(parseConfigurationDetail({ configuration: { ...metadata, kind: 'skill', filename: 'SKILL.md', content: '# Skill' } }).content).toBe('# Skill')
    for (const filename of ['../config.json', 'folder\\SKILL.md', 'bad\u0000.md', 'bad\n.txt']) expect(validResourceFilename(filename)).toBe(false)
    expect(() => parseConfigurationDetail({ configuration: { ...metadata, kind: 'json', filename: '../private.json', content: '{}' } })).toThrow(ResourceContractError)
  })
  it('rejects mismatched sync actions and unsafe unsupported success claims', () => {
    expect(() => parseSyncOperation({ operation: { ...operation, result: { action: 'apply', supported: true } } })).toThrow(ResourceContractError)
    expect(() => parseSyncOperation({ operation: { ...operation, result: { action: 'preview', supported: false, warnings: ['Unsupported'], canApply: true } } })).toThrow(ResourceContractError)
    const result = { action: 'preview', supported: true, currentHash: 'absent', contentHash: 'a'.repeat(64), canApply: true, pathLabel: '~/.agents/skills/example/SKILL.md' }
    expect(parseSyncOperation({ operation: { ...operation, result } }).result?.pathLabel).toBe(result.pathLabel)
  })
  it('accepts native bundles and limits an absent applied hash to confirmed rollbacks', () => {
    const target = { id: 'codex-user-skills', label: 'Skills', scopes: ['user'], kinds: ['skill', 'skill_bundle'], maxBytes: 9 << 20 }
    const targets = (value: typeof target) => parseSyncOperation({ operation: { ...operation, action: 'targets', result: { action: 'targets', supported: true, targets: [value] } } })
    expect(targets(target).result?.targets).toEqual([target])
    expect(() => targets({ ...target, kinds: ['unrecognized'] })).toThrow(ResourceContractError)
    const reply = (action: string, rolledBack: boolean) => parseSyncOperation({ operation: { ...operation, action, result: { action, supported: true, appliedHash: 'absent', rolledBack } } })
    expect(reply('rollback', true).result?.appliedHash).toBe('absent')
    expect(() => reply('rollback', false)).toThrow(ResourceContractError)
    expect(() => reply('apply', true)).toThrow(ResourceContractError)
  })
})
