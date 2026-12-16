import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import type { Configuration, ConfigurationInput } from './resource-contract'
import { saveMemoryIntegration } from './memory-integration'

const input: ConfigurationInput & { integrationKey: 'ai-builder-memory-skill' } = { name: '共享记忆（Pi Skill）', kind: 'skill', category: 'skill', filename: 'SKILL.md', integrationKey: 'ai-builder-memory-skill', content: 'current template' }
const existing: Configuration = { ...input, id: 'existing', size: 10, version: 4, createdAt: 'now', updatedAt: 'now' }
const limits = { maxAssetBytes: 100, maxConfigurationBytes: 100, maxAccountBytes: 1000, maxAssets: 10, maxConfigurations: 10 }
afterEach(() => vi.restoreAllMocks())
describe('shared memory integration uses one configuration source', () => {
  it('updates the integration key through CAS instead of creating another entry', async () => {
    const api = new PlatformApi()
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [existing], limits })
    const create = vi.spyOn(api, 'createConfiguration')
    const update = vi.spyOn(api, 'updateConfiguration').mockResolvedValue({ ...existing, version: 5 })
    await saveMemoryIntegration(api, input)
    expect(create).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith('existing', { ...input, expectedVersion: 4 })
  })
  it('claims one legacy Skill while preserving unrelated user configurations', async () => {
    const api = new PlatformApi()
    vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [{ ...existing, integrationKey: undefined }, { ...existing, id: 'custom', name: 'My memory skill', integrationKey: undefined }], limits })
    const update = vi.spyOn(api, 'updateConfiguration').mockResolvedValue(existing)
    await saveMemoryIntegration(api, input)
    expect(update).toHaveBeenCalledWith('existing', expect.objectContaining({ integrationKey: input.integrationKey, expectedVersion: 4 }))
  })
  it('resolves a concurrent first creation using its unique integration key', async () => {
    const api = new PlatformApi()
    const list = vi.spyOn(api, 'configurations').mockResolvedValueOnce({ configurations: [], limits }).mockResolvedValueOnce({ configurations: [existing], limits })
    vi.spyOn(api, 'createConfiguration').mockRejectedValue(new ApiError('Already created', 409, 'RESOURCE_CHANGED'))
    const update = vi.spyOn(api, 'updateConfiguration').mockResolvedValue(existing)
    await saveMemoryIntegration(api, input)
    expect(list).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledWith('existing', expect.objectContaining({ expectedVersion: 4 }))
  })
  it('does not retry a CAS conflict or guess among duplicate legacy entries', async () => {
    const api = new PlatformApi()
    const list = vi.spyOn(api, 'configurations').mockResolvedValue({ configurations: [existing], limits })
    const update = vi.spyOn(api, 'updateConfiguration').mockRejectedValue(new ApiError('Changed', 409, 'RESOURCE_CHANGED'))
    await expect(saveMemoryIntegration(api, input)).rejects.toThrow('Changed')
    expect(update).toHaveBeenCalledTimes(1)
    list.mockResolvedValue({ configurations: [{ ...existing, integrationKey: undefined }, { ...existing, id: 'other', integrationKey: undefined }], limits })
    await expect(saveMemoryIntegration(api, input)).rejects.toThrow('多份旧版')
    expect(update).toHaveBeenCalledTimes(1)
  })
  it('blocks a later mutation if the account changes while listing configurations', async () => {
    const api = new PlatformApi()
    let identity = 'first'
    vi.spyOn(api, 'identityKey', 'get').mockImplementation(() => identity)
    vi.spyOn(api, 'configurations').mockImplementation(async () => { identity = 'second'; return { configurations: [], limits } })
    const create = vi.spyOn(api, 'createConfiguration')
    await expect(saveMemoryIntegration(api, input)).rejects.toThrow('账户已变化')
    expect(create).not.toHaveBeenCalled()
  })
})
