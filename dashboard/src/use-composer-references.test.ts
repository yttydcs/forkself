import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import type { Project } from './types'
import { useComposerReferences } from './use-composer-references'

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
