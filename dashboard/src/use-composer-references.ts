import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import type { AccountPool } from './account-sync-contract'
import { encodeFileToBase64, formatAttachmentSize, MAX_MESSAGE_ATTACHMENT_BYTES } from './composer-helpers'
import type { ComposerReferenceOption } from './composer-helpers'
import type { Credential, DeviceProfile, DeviceType } from './device-resource-contract'
import type { MemoryScope, MemoryScopeInfo } from './memory-contract'
import { formatBytes } from './storage-helpers'
import type { TableSummary } from './table-contract'
import type { Machine, MessageAttachment, Project, Session, WorkspaceFileEntry } from './types'

type ReferenceMemoryEntry = {
  id: string
  title: string
  summary: string
  scope: MemoryScope
  projectId?: string
  libraryId?: string
}

type ReferenceDriveFileEntry = {
  volumeId: string
  volumeName: string
  projectId?: string
  path: string
  name: string
  size: number
}

type ReferenceDeviceEntry = {
  id: string
  name: string
  type: DeviceType
  endpoint: string
}

export type InjectedComposerRef = {
  targetKey: string
  nonce: number
  option: ComposerReferenceOption
}

export function useComposerReferences(options: {
  api: PlatformApi
  authPhase: string
  identityAbortRef: RefObject<AbortController>
  machines: readonly Machine[]
  projects: readonly Project[]
  allSessions: readonly Session[]
  remoteDevices: readonly DeviceProfile[]
}) {
  const { api, authPhase, identityAbortRef, machines, projects, allSessions, remoteDevices } = options

  const [referenceMemories, setReferenceMemories] = useState<ReferenceMemoryEntry[]>([])
  const [referenceTables, setReferenceTables] = useState<TableSummary[]>([])
  const [referenceDriveFiles, setReferenceDriveFiles] = useState<ReferenceDriveFileEntry[]>([])
  const [memoryScopes, setMemoryScopes] = useState<MemoryScopeInfo[]>([])
  const memoryScopesFetchedRef = useRef(false)
  const [referenceDevices, setReferenceDevices] = useState<ReferenceDeviceEntry[]>([])
  const [ownerCredentials, setOwnerCredentials] = useState<Credential[]>([])
  const [ownerDevices, setOwnerDevices] = useState<DeviceProfile[]>([])
  const [ownerAccountPools, setOwnerAccountPools] = useState<AccountPool[]>([])
  const [injectedComposerRef, setInjectedComposerRef] = useState<InjectedComposerRef | null>(null)
  const injectRefNonce = useRef(0)
  const referenceFetchedRef = useRef<Set<string>>(new Set())
  const [workspaceFilesCache, setWorkspaceFilesCache] = useState<Record<string, { files: WorkspaceFileEntry[]; truncated: boolean }>>({})
  const workspaceFilesCacheRef = useRef(workspaceFilesCache)
  workspaceFilesCacheRef.current = workspaceFilesCache
  const workspaceFilesFlightRef = useRef<Set<string>>(new Set())
  const workspaceFilesDebounceRef = useRef<Map<string, number>>(new Map())
  const workspaceFilesPendingQueryRef = useRef<Map<string, string>>(new Map())
  const credentialsFetchedRef = useRef(false)
  const ownerDevicesFetchedRef = useRef(false)

  const clearTimers = useCallback(() => {
    for (const timer of workspaceFilesDebounceRef.current.values()) window.clearTimeout(timer)
    workspaceFilesDebounceRef.current.clear()
  }, [])

  useEffect(() => () => clearTimers(), [clearTimers])

  const injectComposerReference = useCallback((targetKey: string, option: ComposerReferenceOption) => {
    setInjectedComposerRef({ targetKey, nonce: ++injectRefNonce.current, option })
  }, [])

  const ensureOwnerCredentials = useCallback(() => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
    if (credentialsFetchedRef.current) return
    credentialsFetchedRef.current = true
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.credentials(signal)
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setOwnerCredentials(result.entries)
      })
      .catch(() => {
        credentialsFetchedRef.current = false
      })
  }, [api, authPhase, identityAbortRef])

  const ensureOwnerDevices = useCallback((force = false) => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
    if (!force && ownerDevicesFetchedRef.current) return
    ownerDevicesFetchedRef.current = true
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.deviceResources(signal)
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setOwnerDevices(result.entries)
      })
      .catch(() => {
        ownerDevicesFetchedRef.current = false
      })
  }, [api, authPhase, identityAbortRef])

  const loadOwnerAccountPools = useCallback(() => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.accountPools(signal)
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setOwnerAccountPools(result.accountPools)
      })
      .catch(() => {
        // Account pools are optional in project settings; ignore transient failures cleanly.
      })
  }, [api, authPhase, identityAbortRef])

  const availableProjectDevices = useMemo(() => {
    const byId = new Map<string, DeviceProfile>()
    for (const dev of ownerDevices) byId.set(dev.id, dev)
    for (const dev of remoteDevices) {
      const existing = byId.get(dev.id)
      if (!existing || dev.version >= existing.version) byId.set(dev.id, dev)
    }
    return [...byId.values()]
  }, [ownerDevices, remoteDevices])

  const loadMemoryCatalog = useCallback((force = false) => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
    if (!force && memoryScopesFetchedRef.current) return
    memoryScopesFetchedRef.current = true
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.memoryScopes(signal)
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setMemoryScopes(result.scopes)
      })
      .catch(() => {
        if (!force) memoryScopesFetchedRef.current = false
      })
  }, [api, authPhase, identityAbortRef])

  const ensureReferenceData = useCallback((projectId?: string) => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
    const key = projectId ?? '__global__'
    if (referenceFetchedRef.current.has(key)) return
    referenceFetchedRef.current.add(key)
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.memoryIndex({ ...(projectId ? { projectId } : {}), includeGlobal: !projectId, limit: 30 }, signal)
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setReferenceMemories((current) => {
          const byId = new Map(current.map((item) => [item.id, item]))
          for (const item of result.items) {
            byId.set(item.id, {
              id: item.id,
              title: item.title,
              summary: item.summary,
              scope: item.scope,
              projectId: item.projectId,
              libraryId: item.libraryId,
            })
          }
          return [...byId.values()]
        })
      })
      .catch(() => {
        referenceFetchedRef.current.delete(key)
      })
    if (!referenceFetchedRef.current.has('__devices__')) {
      referenceFetchedRef.current.add('__devices__')
      void api.deviceResources(signal)
        .then((result) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          setReferenceDevices(result.entries.map((dev) => ({
            id: dev.id,
            name: dev.name,
            type: dev.type,
            endpoint: dev.endpoint,
          })))
        })
        .catch(() => {
          referenceFetchedRef.current.delete('__devices__')
        })
    }
    const tableKey = projectId ? `__tables__:${projectId}` : '__tables__:personal'
    if (!referenceFetchedRef.current.has(tableKey)) {
      referenceFetchedRef.current.add(tableKey)
      const requests: Promise<{ tables: TableSummary[] }>[] = [
        api.tables({ scope: 'personal' }, signal),
        ...(projectId ? [api.tables({ scope: 'project', projectId }, signal)] : []),
      ]
      void Promise.allSettled(requests)
        .then((results) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          const loaded: TableSummary[] = []
          for (const entry of results) {
            if (entry.status === 'fulfilled') loaded.push(...entry.value.tables)
          }
          if (loaded.length === 0) return
          setReferenceTables((current) => {
            const byId = new Map(current.map((item) => [item.id, item]))
            for (const tbl of loaded) byId.set(tbl.id, tbl)
            return [...byId.values()]
          })
        })
        .catch(() => {
          referenceFetchedRef.current.delete(tableKey)
        })
    }
    const driveKey = projectId ? `__drive__:${projectId}` : '__drive__:personal'
    if (!referenceFetchedRef.current.has(driveKey)) {
      referenceFetchedRef.current.add(driveKey)
      void api.storageOverview(signal)
        .then(async (overview) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          const targetVolumes = overview.volumes.filter((v) =>
            v.kind === 'allocated_home' ||
            v.kind === 'personal_volume' ||
            (projectId && v.kind === 'project_shared' && v.projectId === projectId),
          ).slice(0, 4)
          const listings = await Promise.allSettled(
            targetVolumes.map((vol) => api.storageEntries(vol.id, '/', signal).then((res) => ({ vol, entries: res.entries }))),
          )
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          const collected: ReferenceDriveFileEntry[] = []
          for (const item of listings) {
            if (item.status !== 'fulfilled') continue
            for (const entry of item.value.entries) {
              if (entry.isDir) continue
              collected.push({
                volumeId: item.value.vol.id,
                volumeName: item.value.vol.name,
                ...(item.value.vol.projectId ? { projectId: item.value.vol.projectId } : {}),
                path: entry.path,
                name: entry.name,
                size: entry.size,
              })
            }
          }
          if (!collected.length) return
          setReferenceDriveFiles((current) => {
            const byKey = new Map(current.map((entry) => [`${entry.volumeId}:${entry.path}`, entry]))
            for (const entry of collected) byKey.set(`${entry.volumeId}:${entry.path}`, entry)
            return [...byKey.values()]
          })
        })
        .catch(() => {
          // Ignore gracefully when storage endpoints are unavailable or mocked in tests.
        })
    }
  }, [api, authPhase, identityAbortRef])

  // Share only an in-flight lookup so the next selection sees changes to the site quota.
  const quotaLookup = useRef<{ signal: AbortSignal; request: Promise<number | undefined> } | null>(null)
  const uploadComposerAsset = useCallback(async (file: File, projectId?: string): Promise<MessageAttachment> => {
    const startedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    if (signal.aborted || !api.accountVerified || api.hasLegacyCredential || !api.currentUser) {
      throw new ApiError('登录状态需要重新确认，已中止附件上传。', 0, 'AUTH_RECHECK_REQUIRED')
    }
    const checkIdentity = () => {
      if (signal.aborted || api.identityKey !== startedIdentity || !api.accountVerified) {
        throw new ApiError('账户已变化或登录状态已失效，已中止附件上传。', 0, 'AUTH_CONTEXT_CHANGED')
      }
    }
    if (quotaLookup.current?.signal !== signal) {
      const request = api.systemSettings(signal)
        .then(({ settings }) => settings.attachmentQuota?.maxAssetBytes)
        .catch((error) => {
          if (signal.aborted || (error instanceof ApiError && (error.status === 401 || error.code.startsWith('AUTH_')))) throw error
          // Older Controllers may not expose settings. The upload endpoint enforces the actual quota.
          console.warn('无法读取附件配额，将由上传接口校验文件大小。', error)
          return undefined
        })
        .finally(() => {
          if (quotaLookup.current?.request === request) quotaLookup.current = null
        })
      quotaLookup.current = { signal, request }
    }
    const quota = await quotaLookup.current.request
    checkIdentity()
    const limit = Math.min(quota ?? MAX_MESSAGE_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENT_BYTES)
    if (file.size > limit) throw new Error(`单个文件不能超过 ${formatAttachmentSize(limit)}。`)
    const contentBase64 = await encodeFileToBase64(file)
    checkIdentity()
    const asset = await api.createAsset({ name: file.name, contentBase64, ...(projectId ? { projectId } : {}) }, signal)
    if (asset.projectId !== projectId) {
      throw new ApiError('附件与当前对话的归属不一致，请重新上传。', 0, 'ATTACHMENT_SCOPE_MISMATCH')
    }
    return {
      assetId: asset.id,
      name: asset.name,
      mediaType: asset.mediaType,
      size: asset.size,
      previewable: asset.previewable,
    }
  }, [api, identityAbortRef])

  const workspaceFilesKeyFor = useCallback((scope?: { machineId?: string; cwd?: string; projectId?: string }): string | null => {
    if (!scope?.machineId || !scope.cwd) return null
    const machine = machines.find((item) => item.id === scope.machineId)
    if (!machine || !machine.online || machine.revoked) return null
    return `${machine.id}::${machine.instanceId}::${scope.cwd}::${scope.projectId ?? ''}`
  }, [machines])

  const dispatchWorkspaceFileSearch = useCallback((
    key: string,
    scope: { machineId: string; cwd: string; projectId?: string },
    trimmedQuery: string,
    expectedIdentity: string,
    signal: AbortSignal,
  ) => {
    if (api.identityKey !== expectedIdentity || signal.aborted || !trimmedQuery) return
    void api.workspaceFiles(
      scope.machineId,
      { cwd: scope.cwd, ...(scope.projectId ? { projectId: scope.projectId } : {}), query: trimmedQuery, limit: 100 },
      signal,
    )
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted || !result.files.length) return
        setWorkspaceFilesCache((current) => {
          const prev = current[key]
          if (!prev) return current
          const byPath = new Map(prev.files.map((entry) => [entry.path, entry]))
          let changed = false
          for (const entry of result.files) {
            if (!byPath.has(entry.path)) {
              byPath.set(entry.path, entry)
              changed = true
            }
          }
          if (!changed) return current
          const next = { ...current, [key]: { ...prev, files: [...byPath.values()] } }
          workspaceFilesCacheRef.current = next
          return next
        })
      })
      .catch(() => {
        // Ignore transient search errors; cached entries remain usable.
      })
  }, [api])

  const ensureWorkspaceFiles = useCallback((scope?: { machineId?: string; cwd?: string; projectId?: string }) => {
    if (authPhase !== 'authenticated' || !scope?.machineId || !scope.cwd) return
    const key = workspaceFilesKeyFor(scope)
    if (!key) return
    if (workspaceFilesCacheRef.current[key] || workspaceFilesFlightRef.current.has(key)) return
    workspaceFilesFlightRef.current.add(key)
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    const resolvedScope = { machineId: scope.machineId, cwd: scope.cwd, projectId: scope.projectId }
    void api.workspaceFiles(
      resolvedScope.machineId,
      { cwd: resolvedScope.cwd, ...(resolvedScope.projectId ? { projectId: resolvedScope.projectId } : {}), limit: 1500 },
      signal,
    )
      .then((result) => {
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        const truncated = Boolean(result.truncated)
        const pendingQuery = workspaceFilesPendingQueryRef.current.get(key)
        workspaceFilesPendingQueryRef.current.delete(key)
        setWorkspaceFilesCache((current) => {
          const next = {
            ...current,
            [key]: { files: result.files, truncated },
          }
          workspaceFilesCacheRef.current = next
          return next
        })
        if (truncated && pendingQuery) {
          dispatchWorkspaceFileSearch(key, resolvedScope, pendingQuery, expectedIdentity, signal)
        }
      })
      .catch(() => {
        workspaceFilesPendingQueryRef.current.delete(key)
      })
      .finally(() => {
        workspaceFilesFlightRef.current.delete(key)
      })
  }, [api, authPhase, identityAbortRef, workspaceFilesKeyFor, dispatchWorkspaceFileSearch])

  const searchWorkspaceFiles = useCallback((scope: { machineId?: string; cwd?: string; projectId?: string } | undefined, query: string) => {
    if (authPhase !== 'authenticated' || !scope?.machineId || !scope.cwd) return
    const key = workspaceFilesKeyFor(scope)
    if (!key) return
    const trimmed = query.trim()
    const cached = workspaceFilesCacheRef.current[key]
    if (!cached) {
      if (trimmed) workspaceFilesPendingQueryRef.current.set(key, trimmed)
      else workspaceFilesPendingQueryRef.current.delete(key)
      return
    }
    if (!cached.truncated) return
    const existingTimer = workspaceFilesDebounceRef.current.get(key)
    if (existingTimer !== undefined) window.clearTimeout(existingTimer)
    if (!trimmed) {
      workspaceFilesDebounceRef.current.delete(key)
      return
    }
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    const resolvedScope = { machineId: scope.machineId, cwd: scope.cwd, projectId: scope.projectId }
    const timer = window.setTimeout(() => {
      workspaceFilesDebounceRef.current.delete(key)
      dispatchWorkspaceFileSearch(key, resolvedScope, trimmed, expectedIdentity, signal)
    }, 180)
    workspaceFilesDebounceRef.current.set(key, timer)
  }, [api, authPhase, identityAbortRef, workspaceFilesKeyFor, dispatchWorkspaceFileSearch])

  const buildReferenceOptions = useCallback((
    contextProjectId?: string,
    excludeSessionId?: string,
    workspaceScope?: { machineId?: string; cwd?: string; projectId?: string },
  ): ComposerReferenceOption[] => {
    const machineNames = new Map(machines.map((item) => [item.id, item.name]))
    const projectNames = new Map(projects.map((item) => [item.id, item.name]))
    const sessionRefs: ComposerReferenceOption[] = allSessions
      .filter((item) => !item.archivedAt && item.id !== excludeSessionId)
      .sort((a, b) => {
        const aMatch = contextProjectId && a.projectId === contextProjectId ? 0 : 1
        const bMatch = contextProjectId && b.projectId === contextProjectId ? 0 : 1
        if (aMatch !== bMatch) return aMatch - bMatch
        return b.updatedAt.localeCompare(a.updatedAt)
      })
      .map((item) => ({
        kind: 'session',
        id: item.id,
        label: item.title,
        sublabel: [item.projectId ? projectNames.get(item.projectId) : '个人会话', machineNames.get(item.machineId)].filter(Boolean).join(' · '),
        harnessId: item.harnessId,
        searchText: `${item.cwd} ${item.harnessId}`,
      }))

    const boundLibraries = projects.find((project) => project.id === contextProjectId)?.memoryLibraryIds
    const memoryRefs: ComposerReferenceOption[] = referenceMemories
      .filter((item) => {
        if (!contextProjectId) return item.scope === 'global'
        if (item.scope === 'library') return item.libraryId && boundLibraries?.includes(item.libraryId)
        return item.scope === 'project' && item.projectId === contextProjectId
      })
      .map((item) => ({
        kind: 'memory',
        id: item.id,
        label: item.title,
        sublabel: item.summary,
        searchText: item.scope === 'global' ? '个人空间记忆' : item.scope === 'library' ? '记忆库' : '项目记忆',
      }))

    const tableRefs: ComposerReferenceOption[] = referenceTables
      .filter((tbl) => tbl.scope === 'personal' || !contextProjectId || tbl.projectId === contextProjectId)
      .map((tbl) => ({
        kind: 'table',
        id: tbl.id,
        label: tbl.name,
        sublabel: tbl.scope === 'personal'
          ? `个人表格 · ${tbl.rowEstimate} 行`
          : `${tbl.projectId ? (projectNames.get(tbl.projectId) ?? '项目表格') : '项目表格'} · ${tbl.rowEstimate} 行`,
        searchText: `表格 table ${tbl.description} ${tbl.id}`,
      }))

    const mergedDevices = new Map<string, ReferenceDeviceEntry>()
    for (const dev of remoteDevices) mergedDevices.set(dev.id, { id: dev.id, name: dev.name, type: dev.type, endpoint: dev.endpoint })
    for (const dev of referenceDevices) if (!mergedDevices.has(dev.id)) mergedDevices.set(dev.id, dev)
    const deviceRefs: ComposerReferenceOption[] = [...mergedDevices.values()].map((dev) => ({
      kind: 'device',
      id: dev.id,
      label: dev.name,
      sublabel: dev.endpoint,
      deviceType: dev.type,
      searchText: dev.type,
    }))

    const machineRefs: ComposerReferenceOption[] = machines
      .filter((item) => !item.revoked)
      .map((item) => ({
        kind: 'machine',
        id: item.id,
        label: item.name,
        sublabel: item.online ? '在线' : '离线',
        os: item.os,
        online: item.online,
        searchText: `${item.os} ${item.arch}`,
      }))

    const wsKey = workspaceFilesKeyFor(workspaceScope)
    const cachedFiles = wsKey ? (workspaceFilesCache[wsKey]?.files ?? []) : []
    const fileRefs: ComposerReferenceOption[] = cachedFiles.map((entry) => ({
      kind: 'file',
      id: entry.path,
      label: entry.path,
      sublabel: entry.isDir ? 'dir' : 'file',
      badge: entry.isDir ? '目录' : '文件',
      searchText: entry.isDir ? '目录 folder dir' : '文件 file',
    }))

    const driveRefs: ComposerReferenceOption[] = referenceDriveFiles
      .filter((entry) => !entry.projectId || !contextProjectId || entry.projectId === contextProjectId)
      .map((entry) => ({
        kind: 'drive_file',
        id: `${entry.volumeId}:${entry.path}`,
        label: `${entry.volumeName}:${entry.path}`,
        sublabel: formatBytes(entry.size),
        badge: '云盘',
        searchText: `云盘 网盘 drive ${entry.volumeName} ${entry.name} ${entry.path}`,
      }))

    return [...sessionRefs, ...memoryRefs, ...tableRefs, ...deviceRefs, ...machineRefs, ...fileRefs, ...driveRefs]
  }, [allSessions, machines, projects, referenceMemories, referenceTables, referenceDriveFiles, remoteDevices, referenceDevices, workspaceFilesCache, workspaceFilesKeyFor])

  const invalidateTableReferences = useCallback(() => {
    for (const key of [...referenceFetchedRef.current]) {
      if (key.startsWith('__tables__:')) referenceFetchedRef.current.delete(key)
    }
  }, [])

  const reset = useCallback(() => {
    clearTimers()
    setReferenceMemories([])
    setReferenceTables([])
    setReferenceDriveFiles([])
    setMemoryScopes([])
    setReferenceDevices([])
    setOwnerCredentials([])
    setOwnerDevices([])
    setOwnerAccountPools([])
    setInjectedComposerRef(null)
    referenceFetchedRef.current.clear()
    workspaceFilesFlightRef.current.clear()
    workspaceFilesPendingQueryRef.current.clear()
    workspaceFilesCacheRef.current = {}
    setWorkspaceFilesCache({})
    memoryScopesFetchedRef.current = false
    credentialsFetchedRef.current = false
    ownerDevicesFetchedRef.current = false
  }, [clearTimers])

  return {
    memoryScopes,
    ownerCredentials,
    ownerDevices,
    ownerAccountPools,
    availableProjectDevices,
    injectedComposerRef,
    injectComposerReference,
    ensureOwnerCredentials,
    ensureOwnerDevices,
    loadOwnerAccountPools,
    loadMemoryCatalog,
    ensureReferenceData,
    uploadComposerAsset,
    workspaceFilesKeyFor,
    dispatchWorkspaceFileSearch,
    ensureWorkspaceFiles,
    searchWorkspaceFiles,
    buildReferenceOptions,
    invalidateTableReferences,
    clearTimers,
    reset,
  }
}
