import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { PlatformApi } from './api'
import type { ProfileMetadata } from './device-resource-contract'
import { errorMessage } from './use-platform'

export type ProfileAdapter<T extends ProfileMetadata, D> = {
  empty: D
  list: (signal: AbortSignal) => Promise<{ entries: T[] }>
  detail: (id: string, signal: AbortSignal) => Promise<T & { notes: string }>
  draft: (entry: T & { notes: string }) => D
  afterSave?: (draft: D) => D
  save: (draft: D, id: string | null, version: number | null, signal: AbortSignal) => Promise<T>
  remove: (id: string, version: number, signal: AbortSignal) => Promise<void>
}

export function useProfileEditor<T extends ProfileMetadata, D>(
  api: PlatformApi,
  adapter: ProfileAdapter<T, D>,
  active: boolean,
  onDirtyChange?: (dirty: boolean) => void,
) {
  const identity = useSyncExternalStore(api.subscribeIdentity, () => api.identityKey)
  const boundary = useSyncExternalStore(api.subscribeAccountBoundary, () => api.accountBoundary)
  const [entries, setEntries] = useState<T[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<D>(adapter.empty)
  const [version, setVersion] = useState<number | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [listLoading, setListLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<{ id: string | null; reload?: boolean } | null>(null)
  const [revision, setRevision] = useState(0)
  const [detailRevision, setDetailRevision] = useState(0)
  const generation = useRef(0)
  const mutation = useRef<AbortController | null>(null)
  const selectionScope = useRef<{ identity: string; adapter: typeof adapter } | null>(null)
  const loadedSelection = useRef<{ id: string; identity: string; adapter: typeof adapter; revision: number } | null>(null)
  const currentIdentity = useRef(identity)
  currentIdentity.current = identity

  useEffect(() => { onDirtyChange?.(dirty || busy) }, [dirty, busy, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => {
    generation.current++
    selectionScope.current = null
    loadedSelection.current = null
    setEntries([])
    setSelectedId(null)
    setDraft(adapter.empty)
    setVersion(null)
    setDirty(false)
    setError(null)
    setNotice(null)
    setPending(null)
    setBusy(false)
    setListLoading(false)
    setDetailLoading(false)
    return () => {
      generation.current++
      mutation.current?.abort()
    }
  }, [identity, adapter])

  useEffect(() => {
    if (boundary.status !== 'ready') {
      generation.current++
      mutation.current?.abort()
      setBusy(false)
      setDetailLoading(false)
    }
  }, [boundary.status])

  useEffect(() => {
    if (!active || !api.accountVerified || api.hasLegacyCredential) {
      setListLoading(false)
      return
    }
    const controller = new AbortController()
    setListLoading(true)
    setError(null)
    void adapter.list(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && api.identityKey === identity) setEntries(result.entries)
      })
      .catch((caught) => {
        if (!controller.signal.aborted && api.identityKey === identity) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted && api.identityKey === identity) setListLoading(false)
      })
    return () => controller.abort()
  }, [api, adapter, identity, active, revision, boundary.status])

  useEffect(() => {
    if (!active) {
      setDetailLoading(false)
      return
    }
    if (!selectedId) {
      setDetailLoading(false)
      return
    }
    if (!api.accountVerified || selectionScope.current?.identity !== identity || selectionScope.current.adapter !== adapter) {
      setDetailLoading(false)
      return
    }
    const loaded = loadedSelection.current
    if (loaded?.id === selectedId && loaded.identity === identity && loaded.adapter === adapter && loaded.revision === detailRevision) {
      setDetailLoading(false)
      return
    }
    const controller = new AbortController()
    const scope = ++generation.current
    setDetailLoading(true)
    setError(null)
    void adapter.detail(selectedId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || scope !== generation.current || api.identityKey !== identity || !api.accountVerified) return
        setDraft(adapter.draft(result))
        setVersion(result.version)
        setDirty(false)
        loadedSelection.current = { id: selectedId, identity, adapter, revision: detailRevision }
        setEntries((current) => current.map((entry) => (entry.id === result.id ? result : entry)))
      })
      .catch((caught) => {
        if (!controller.signal.aborted && scope === generation.current) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted && scope === generation.current) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [active, api, adapter, identity, selectedId, detailRevision, boundary.status])

  function select(id: string | null, discard = false) {
    if (busy) return
    if (dirty && !discard) {
      setPending({ id })
      return
    }
    if (id !== null && id === selectedId && !discard) {
      const loaded = loadedSelection.current
      if (loaded?.id === id && loaded.identity === identity && loaded.adapter === adapter && version !== null) {
        setPending(null)
        setError(null)
        setNotice(null)
        return
      }
    }
    generation.current++
    selectionScope.current = { identity, adapter }
    const nextDetailRev = detailRevision + 1
    setSelectedId(id)
    setDetailRevision(nextDetailRev)
    setDraft(adapter.empty)
    setVersion(null)
    setDirty(false)
    setPending(null)
    setError(null)
    setNotice(null)
  }

  function clearSelection() {
    if (busy) return
    generation.current++
    selectionScope.current = null
    loadedSelection.current = null
    setSelectedId(null)
    setDraft(adapter.empty)
    setVersion(null)
    setDirty(false)
    setPending(null)
    setError(null)
    setNotice(null)
  }

  function reload() {
    if (busy) return
    if (dirty) {
      setPending({ id: selectedId, reload: true })
      return
    }
    setRevision((value) => value + 1)
    select(selectedId, true)
  }

  function discardPending() {
    if (!pending) return
    if (pending.reload) setRevision((value) => value + 1)
    select(pending.id, true)
  }

  async function action(work: (signal: AbortSignal) => Promise<void>) {
    if (busy) return false
    if (!api.accountVerified) {
      setError('当前账户状态尚未确认，请确认登录后再试。')
      return false
    }
    const controller = new AbortController()
    const scope = generation.current
    mutation.current = controller
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await work(controller.signal)
      return !controller.signal.aborted && scope === generation.current && currentIdentity.current === identity
    } catch (caught) {
      if (!controller.signal.aborted && scope === generation.current && currentIdentity.current === identity) {
        setError(errorMessage(caught))
      }
      return false
    } finally {
      if (mutation.current === controller) mutation.current = null
      if (scope === generation.current && currentIdentity.current === identity) setBusy(false)
    }
  }

  async function save(overrideDraft?: D) {
    let savedEntry: T | undefined
    const ok = await action(async (signal) => {
      const scope = generation.current
      const payload = overrideDraft ?? draft
      if (selectedId && version === null) throw new Error('尚未获取到最新资源版本，请刷新后重试。')
      const result = await adapter.save(payload, selectedId, version, signal)
      if (signal.aborted || scope !== generation.current || api.identityKey !== identity || !api.accountVerified) return
      savedEntry = result
      setEntries((current) => [result, ...current.filter((entry) => entry.id !== result.id)])
      setVersion(result.version)
      setDirty(false)
      setNotice('已保存到个人账户。')
      if (adapter.afterSave) setDraft(adapter.afterSave(payload))
      selectionScope.current = { identity, adapter }
      loadedSelection.current = { id: result.id, identity, adapter, revision: detailRevision }
      setSelectedId(result.id)
    })
    return ok && savedEntry ? true : ok
  }

  async function removeEntry(targetId: string, targetVersion: number) {
    return action(async (signal) => {
      const scope = generation.current
      await adapter.remove(targetId, targetVersion, signal)
      if (signal.aborted || scope !== generation.current || api.identityKey !== identity || !api.accountVerified) return
      setEntries((current) => current.filter((entry) => entry.id !== targetId))
      if (selectedId === targetId) {
        loadedSelection.current = null
        setSelectedId(null)
        setDraft(adapter.empty)
        setVersion(null)
        setDirty(false)
      }
      setNotice('已删除。')
    })
  }

  async function remove() {
    if (!selectedId) return false
    if (version === null) {
      setError('尚未获取到最新资源版本，请刷新后重试。')
      return false
    }
    return removeEntry(selectedId, version)
  }

  return {
    entries,
    selectedId,
    draft,
    version,
    dirty,
    busy,
    listLoading,
    detailLoading,
    loading: listLoading || detailLoading,
    error,
    notice,
    pending,
    select,
    clearSelection,
    setPending,
    reload,
    discardPending,
    save,
    remove,
    removeEntry,
    action,
    setError,
    setNotice,
    update: (next: Partial<D>) => {
      setDraft((current) => ({ ...current, ...next }))
      setDirty(true)
      setNotice(null)
    },
    refresh: () => setRevision((value) => value + 1),
  }
}
