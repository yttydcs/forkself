import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PlatformApi } from './api'
import type { Session, SessionEvent } from './types'
import { completedResultStatuses, latestResultSequence, readCheckpointKey, SessionReadTracker } from './session-unread'

const noSubscription = () => () => {}
const emptySnapshot = { reads: new Map<string, number>(), initialized: false, warning: null }
const emptyReadSnapshot = () => emptySnapshot
const noLegacyHistory: Readonly<Record<string, boolean>> = {}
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
  // Modern overviews carry the result cursor and status atomically. Streaming
  // output should only invalidate the unread list for legacy sessions.
  const legacyIds = useMemo(() => sessions.filter(session => session.lastResultSequence === undefined).map(session => session.id), [sessions])
  const legacyHistory = legacyIds.length ? historyReady : noLegacyHistory
  const legacyEvents = legacyIds.length ? events : null
  const legacyResults = useMemo(() => {
    const results = new Map<string, number>()
    for (const id of legacyIds) {
      const values = legacyEvents?.[id]
      if (values && legacyHistory[id]) results.set(id, latestResultSequence(values))
    }
    return results
  }, [legacyIds, legacyHistory, legacyEvents])

  const focusedEvents = focusedId ? events[focusedId] : undefined
  const coverage = useRef<{ tracker: SessionReadTracker | null; id: string | null; through: number } | null>(null)
  useLayoutEffect(() => {
    coverage.current = { tracker: active, id: focusedId, through: focusedEvents ? latestResultSequence(focusedEvents) : 0 }
  }, [active, focusedId, focusedEvents])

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

  useEffect(() => { active?.observe(sessions, legacyResults, legacyHistory, loaded) }, [active, sessions, legacyResults, legacyHistory, loaded])

  const unreadSessionIds = useMemo(() => new Set(sessions.filter((session) => {
    const sequence = session.lastResultSequence ?? legacyResults.get(session.id)
    return snapshot.initialized && sequence !== undefined && completedResultStatuses.has(session.status) && sequence > (snapshot.reads.get(session.id) ?? 0)
  }).map((session) => session.id)), [sessions, legacyResults, snapshot])

  const markReadThrough = useCallback((id: string, sequence: number) => {
    if (!attended || focusedId !== id || !pageAttended()) return
    // A completed summary can arrive after the final event. Let the visible
    // pane retry once the tracker has observed that change.
    if (!snapshot.initialized) return
    const current = coverage.current
    if (current?.tracker !== active || current.id !== id || current.through < sequence) return
    active?.markRead(id, sequence)
  }, [active, focusedId, attended, snapshot])

  return { unreadSessionIds, markReadThrough, warning: snapshot.warning }
}
