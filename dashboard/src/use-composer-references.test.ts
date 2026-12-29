import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import type { Project } from './types'
import { useComposerReferences } from './use-composer-references'

function uploadSetup() {
  const systemSettings = vi.fn()
  const createAsset = vi.fn().mockResolvedValue({ id: 'uploaded' })
  const api = { accountVerified: true, currentUser: { id: 'me' }, identityKey: 'me', systemSettings, createAsset }
  const identityAbortRef = { current: new AbortController() }
  const { result } = renderHook(() => useComposerReferences({
    api: api as unknown as PlatformApi, authPhase: 'authenticated', identityAbortRef,
    machines: [], projects: [], allSessions: [], remoteDevices: [],
  }))
  const file = new File(['rar'], 'archive.rar', { type: 'application/vnd.rar' })
  Object.defineProperty(file, 'size', { value: Math.round(12.48 * 1024 * 1024) })
  return { upload: result.current.uploadComposerAsset, api, file }
}

it('shares a quota lookup for concurrent uploads and observes the updated limit on retry', async () => {
  const { upload, api, file } = uploadSetup()
  const settings = (mib: number) => ({ settings: { attachmentQuota: { maxAssetBytes: mib * 1024 * 1024 } } })
  api.systemSettings.mockResolvedValueOnce(settings(12)).mockResolvedValueOnce(settings(16))
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
  try {
    await Promise.all([expect(upload(file)).rejects.toThrow('12.0 MB'), expect(upload(file)).rejects.toThrow('12.0 MB')])
    expect(api.systemSettings).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
    expect(api.createAsset).not.toHaveBeenCalled()
    await expect(upload(file)).resolves.toMatchObject({ assetId: 'uploaded' })
    expect(api.createAsset).toHaveBeenCalledWith({ name: 'archive.rar', contentBase64: 'cmFy' }, expect.any(AbortSignal))
  } finally {
    read.mockRestore()
  }
})

it('lets the server enforce quota if settings are unavailable and preserves upload errors', async () => {
  const { upload, api, file } = uploadSetup()
  api.systemSettings.mockRejectedValue(new Error('设置不可用'))
  api.createAsset.mockRejectedValueOnce(new Error('服务器附件超限'))
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await expect(upload(file)).rejects.toThrow('服务器附件超限')
    await expect(upload(file)).resolves.toMatchObject({ assetId: 'uploaded' })
    expect(api.createAsset).toHaveBeenCalledTimes(2)
    expect(warning).toHaveBeenCalled()
  } finally {
    warning.mockRestore()
  }
})

it('stops when the account changes while fetching attachment limits', async () => {
  const { upload, api, file } = uploadSetup()
  api.systemSettings.mockResolvedValue({ settings: {} })
  const pending = upload(file)
  api.identityKey = 'other'
  await expect(pending).rejects.toThrow('账户已变化')
  expect(api.createAsset).not.toHaveBeenCalled()
})

it('filters cached memory references to the current project and its current bindings', async () => {
  const memoryIndex = vi.fn(async ({ projectId }: { projectId?: string }) => ({
    items: projectId
      ? [
          { id: projectId, title: projectId, scope: 'project', projectId },
          { id: 'library-' + projectId, title: 'Handbook', scope: 'library', libraryId: projectId },
        ]
      : [{ id: 'private', title: 'Private', scope: 'global' }],
  }))
  const api = {
    accountVerified: true,
    memoryIndex,
    tables: async () => ({ tables: [] }),
    deviceResources: async () => ({ entries: [] }),
    storageOverview: async () => ({ volumes: [] }),
  } as unknown as PlatformApi
  const projects: Project[] = ['a', 'b'].map((id) => ({
    id, name: id, ownerId: 'owner', myRole: 'owner', createdAt: '', updatedAt: '', memoryLibraryIds: [id],
  }))
  const options = { api, authPhase: 'authenticated', identityAbortRef: { current: new AbortController() }, machines: [], allSessions: [], remoteDevices: [] }
  const { result, rerender } = renderHook((visible: Project[]) => useComposerReferences({ ...options, projects: visible }), { initialProps: projects })
  await act(async () => {
    result.current.ensureReferenceData()
    result.current.ensureReferenceData('a')
    result.current.ensureReferenceData('b')
  })
  expect(memoryIndex.mock.calls.map(([query]) => query)).toEqual([
    { includeGlobal: true, limit: 30 },
    { projectId: 'a', includeGlobal: false, limit: 30 },
    { projectId: 'b', includeGlobal: false, limit: 30 },
  ])
  const ids = (project?: string) => result.current.buildReferenceOptions(project).map((item) => item.id)
  expect(ids()).toEqual(['private'])
  expect(ids('a')).toEqual(['a', 'library-a'])
  expect(ids('b')).toEqual(['b', 'library-b'])
  rerender(projects.map((p) => ({ ...p, memoryLibraryIds: [] })))
  expect(ids('a')).toEqual(['a'])
})
