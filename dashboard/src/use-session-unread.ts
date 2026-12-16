import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { PlatformApi } from './api'
import type { Session, SessionEvent } from './types'
import { completedResultStatuses, latestResultSequence, readCheckpointKey, SessionReadTracker } from './session-unread'

const noSubscription = () => () => {}
const emptySnapshot = { reads: new Map<string, number>(), initialized: false, warning: null }
const emptyReadSnapshot = () => emptySnapshot
const pageAttended = () => document.visibilityState !== 'hidden' && document.hasFocus()
const subscribeAttention = (listener: () => void) => {
  window.addEventListener('focus', listener)
  window.addEventListener('blur', listener)
  document.addEventListener('visibilitychange', listener)
  return () => { window.removeEventListener('focus', listener); window.removeEventListener('blur', listener); document.removeEventListener('visibilitychange', listener) }
}
type Runtime = { api: PlatformApi; epoch: number; tracker: SessionReadTracker }

export function useSessionUnread(api: PlatformApi | null, epoch: number, sessions: readonly Session[], loaded: boolean, events: Readonly<Record<string, SessionEvent[]>>, historyReady: Readonly<Record<string, boolean>>, focusedId: string | null) {
  const [runtime, setRuntime] = useState<Runtime | null>(null)
  const attended = useSyncExternalStore(subscribeAttention, pageAttended, () => false)
  const active = runtime?.api === api && runtime?.epoch === epoch ? runtime.tracker : null
  const snapshot = useSyncExternalStore(active?.subscribe ?? noSubscription, active?.getSnapshot ?? emptyReadSnapshot, emptyReadSnapshot)
  const resultSequences = useMemo(() => new Map(Object.entries(events).map(([id, values]) => [id, latestResultSequence(values)])), [events])

  useEffect(() => {
    if (!api) return
    const key = readCheckpointKey(api.origin, api.currentUser?.id)
    let storage: Storage | undefined
    let storageUnavailable = false
    if (key) {
      try { storage = window.localStorage; storageUnavailable = !storage } catch { storageUnavailable = true }
    }
    const tracker = new SessionReadTracker(key, storageUnavailable ? { getItem: () => { throw new Error('Browser storage is unavailable') }, setItem: () => {} } : storage)
    setRuntime({ api, epoch, tracker })
    const sync = (event: StorageEvent) => { if (key && event.key === key) tracker.syncStorage(event.newValue) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [api, epoch])

  useEffect(() => { active?.observe(sessions, resultSequences, historyReady, loaded) }, [active, sessions, resultSequences, historyReady, loaded])

  const unreadSessionIds = useMemo(() => new Set(sessions.filter((session) => {
    const sequence = session.lastResultSequence ?? (historyReady[session.id] ? resultSequences.get(session.id) : undefined)
    return snapshot.initialized && sequence !== undefined && completedResultStatuses.has(session.status) && sequence > (snapshot.reads.get(session.id) ?? 0)
  }).map((session) => session.id)), [sessions, historyReady, resultSequences, snapshot])

  const markReadThrough = useCallback((id: string, sequence: number) => {
    if (!attended || focusedId !== id || !pageAttended()) return
    if ((resultSequences.get(id) ?? 0) < sequence) return
    active?.markRead(id, sequence)
  }, [active, focusedId, attended, resultSequences])

  return { unreadSessionIds, markReadThrough, warning: snapshot.warning }
}
