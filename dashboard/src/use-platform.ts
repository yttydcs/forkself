import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { planHistory, useHistoryPages, type HistoryWindow, type PublishHistory } from './use-history-pages'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import {
  buildPlatformStreamWsUrl,
  canUsePlatformStreamWebSocket,
  MAX_STREAM_SESSIONS,
  PlatformStreamClient,
} from './platform-stream'
import type { PlatformStreamHint } from './platform-stream'
import { coalesceKernelHints, publishKernelHintBatch } from './kernel-hints'
import { sessionStatuses } from './types'
import type { Machine, Session, SessionEvent, SessionStatus } from './types'

const OVERVIEW_POLL_HTTP_MS = 3000
const OVERVIEW_POLL_WS_MS = 60_000
const OVERVIEW_WS_DEBOUNCE_MS = 150
const WS_INITIAL_HYDRATION_GRACE_MS = 300
const WS_DELTA_BATCH_MS = 32
const WS_DELTA_BATCH_LIMIT = 256
const EMPTY_MACHINES: Machine[] = []
const EMPTY_SESSIONS: Session[] = []
const EMPTY_EVENTS: SessionEvent[] = []
const EMPTY_EVENTS_BY_SESSION: Record<string, SessionEvent[]> = {}
const EMPTY_READY_BY_SESSION: Record<string, boolean> = {}
const EMPTY_ERRORS_BY_SESSION: Record<string, string | null> = {}
const EMPTY_BUSY_BY_SESSION: Record<string, boolean> = {}

export function errorMessage(error: unknown): string { return error instanceof Error ? error.message : '操作失败，请重试。' }

export function mergeEvents(current: SessionEvent[], incoming: SessionEvent[]): SessionEvent[] {
  if (!incoming.length) return current
  let strictlyAppending = current.length === 0 || incoming[0].sequence > current[current.length - 1].sequence
  if (strictlyAppending) {
    for (let i = 1; i < incoming.length; i++) {
      if (incoming[i].sequence <= incoming[i - 1].sequence) {
        strictlyAppending = false
        break
      }
    }
  }
  if (strictlyAppending) {
    return current.length === 0 ? incoming.slice() : current.concat(incoming)
  }
  const events = new Map(current.map((event) => [event.sequence, event]))
  for (const event of incoming) events.set(event.sequence, event)
  return [...events.values()].sort((a, b) => a.sequence - b.sequence)
}

type Scope = { api: PlatformApi | null; epoch: number }
type OverviewState = Scope & { machines: Machine[]; sessions: Session[]; error: string | null; loaded: boolean }
type EventState = Scope & {
  events: Record<string, SessionEvent[]>
  errors: Record<string, string | null>
  ready: Record<string, boolean>
  windows?: Record<string, HistoryWindow>
}

function acceptEventPage(current: EventState, id: string, incoming: SessionEvent[], complete: boolean): EventState {
  const ready = Boolean(current.ready[id]) || complete
  const previous = current.events[id]
  const events = mergeEvents(previous ?? [], incoming)
  const errors = current.errors[id] === null ? current.errors : { ...current.errors, [id]: null }
  const history = current.ready[id] === ready ? current.ready : { ...current.ready, [id]: ready }
  if (events === previous && errors === current.errors && history === current.ready) return current
  return { ...current, events: events === previous ? current.events : { ...current.events, [id]: events }, errors, ready: history }
}

function rejectEventPage(current: EventState, id: string, message: string, accessLost: boolean): EventState {
  const errors = current.errors[id] === message ? current.errors : { ...current.errors, [id]: message }
  if (!accessLost || (current.events[id] === undefined && current.ready[id] === undefined)) {
    return errors === current.errors ? current : { ...current, errors }
  }
  const events = { ...current.events }
  const ready = { ...current.ready }
  delete events[id]
  delete ready[id]
  const windows = { ...current.windows }
  delete windows[id]
  return { ...current, events, ready, errors, windows }
}

type ActionState = Scope & { busy: Record<string, boolean>; errors: Record<string, string | null> }
type EventWorker = { controller: AbortController; timer?: number; wake?: (submitted?: boolean) => void; status?: SessionStatus; statusOverviewRequest?: number }
type EventRuntime = Scope & {
  workers: Map<string, EventWorker>
  cursors: Map<string, number>
  flushDeltas?: (sessionId?: string) => void
}
type OverviewConnection = Scope & {
  controller: AbortController
  issuedMachines: number
  confirmedMachines: number
  issuedSessions: number
  confirmedSessions: number
  sessions: Session[]
}
type OverviewRefreshScope = { machines: boolean; sessions: boolean }
const noSubscription = () => () => {}

export function retainMachineMetadata(current: readonly Machine[], incoming: Machine[]): Machine[] {
  const known = new Map(current.map(machine => [machine.id, machine]))
  return incoming.map(machine => {
    const saved = known.get(machine.id)
    const sameOwner = saved?.ownerId === machine.ownerId
    const metadata = sameOwner && (saved?.metadataVersion ?? 0) > (machine.metadataVersion ?? 0)
      ? {
          ...machine,
          description: saved!.description,
          ...(saved!.caseLabels !== undefined ? { caseLabels: saved!.caseLabels } : {}),
          metadataVersion: saved!.metadataVersion,
        }
      : machine
    // A late heartbeat response must not undo a setting already confirmed by
    // this instance. A replacement instance always takes its own reported state.
    return sameOwner && saved?.instanceId === machine.instanceId && (saved?.settingsVersion ?? 0) > (machine.settingsVersion ?? 0)
      ? { ...metadata, capacity: saved!.capacity, settingsVersion: saved!.settingsVersion } : metadata
  })
}

export function sessionEventPollDelay(count: number, foreground: boolean, live: boolean, quietMs: number, focused = true): number {
  if (count >= 100) return 20
  if (!foreground) return 3000
  if (!live) return 1000
  return quietMs >= 3000 ? 750 : focused ? 250 : 500
}

export function usePlatform(
  api: PlatformApi | null,
  selectedId: string | null,
  visibleSessionIds: readonly string[] = [],
  paused = false,
  foregroundSessionIds?: readonly string[],
  options?: {
    readySharedSessionIds?: readonly string[]
    onShareExpired?: (sessionId: string) => void
    onOverviewHints?: (hints: readonly PlatformStreamHint[]) => void
    onStreamReconnect?: () => void
  },
) {
  const epoch = useSyncExternalStore(api?.subscribeIdentity ?? noSubscription, () => api?.identityVersion ?? 0, () => 0)
  const accountVerified = useSyncExternalStore(api?.subscribeAccountBoundary ?? noSubscription, () => api?.accountVerified ?? true, () => true)
  const [overview, setOverview] = useState<OverviewState>({ api: null, epoch: 0, machines: [], sessions: [], error: null, loaded: false })
  const [eventState, setEventState] = useState<EventState>({ api: null, epoch: 0, events: {}, errors: {}, ready: {} })
  const [actionState, setActionState] = useState<ActionState>({ api: null, epoch: 0, busy: {}, errors: {} })
  const [degradedIds, setDegradedIds] = useState<string[]>([])
  const [wsConnected, setWsConnected] = useState(false)
  const connection = useRef<OverviewConnection | null>(null)
  const eventRuntime = useRef<EventRuntime>({ api: null, epoch: 0, workers: new Map(), cursors: new Map() })
  const actionRuntime = useRef<Scope & { locks: Set<string> }>({ api: null, epoch: 0, locks: new Set() })
  const streamClientRef = useRef<PlatformStreamClient | null>(null)
  const wsConnectedRef = useRef(false)
  const wsGraceDeadlineRef = useRef(0)
  const overviewRescheduleRef = useRef<(() => void) | null>(null)
  const overviewDebounceRef = useRef<{ timer?: number; lastAt: number; pending: boolean; machines: boolean; sessions: boolean }>({ lastAt: 0, pending: false, machines: false, sessions: false })
  const hintsDebounceRef = useRef<{ timer?: number; pending: Map<string, PlatformStreamHint> }>({ pending: new Map() })
  const hadConnectedOnceRef = useRef(false)
  const onShareExpiredRef = useRef(options?.onShareExpired)
  onShareExpiredRef.current = options?.onShareExpired
  const onOverviewHintsRef = useRef(options?.onOverviewHints)
  onOverviewHintsRef.current = options?.onOverviewHints
  const onStreamReconnectRef = useRef(options?.onStreamReconnect)
  onStreamReconnectRef.current = options?.onStreamReconnect
  const readySharedSet = new Set(options?.readySharedSessionIds ?? [])
  const rawSubscribed = [...new Set(selectedId ? [selectedId, ...visibleSessionIds] : visibleSessionIds)]
  const needsShareGate = Boolean(api && !api.hasLegacyCredential && api.currentUser?.id)
  const overviewReady = overview.api === api && overview.epoch === epoch && overview.loaded
  const collaboratorSessionIds = new Set(
    needsShareGate && overviewReady
      ? overview.sessions
          .filter((session) => Boolean(session.ownerId && session.ownerId !== api!.currentUser!.id))
          .map((session) => session.id)
      : [],
  )
  const sharedSessionIdsRef = useRef<Set<string>>(new Set())
  sharedSessionIdsRef.current = new Set([...collaboratorSessionIds, ...readySharedSet])
  const subscribedList = needsShareGate
    ? rawSubscribed.filter((id) => {
        if (!overviewReady) return readySharedSet.has(id)
        return !collaboratorSessionIds.has(id) || readySharedSet.has(id)
      })
    : rawSubscribed
  if (subscribedList.length > MAX_STREAM_SESSIONS) {
    const visible = new Set(foregroundSessionIds)
    const updated = new Map(overview.sessions.map(session => [session.id, Date.parse(session.updatedAt)]))
    const priority = (id: string) => id === selectedId ? 2 : visible.has(id) ? 1 : 0
    subscribedList.sort((a, b) => priority(b) - priority(a) || (updated.get(b) ?? 0) - (updated.get(a) ?? 0))
  }
  const inScope = eventState.api === api && eventState.epoch === epoch
  const windows = inScope ? eventState.windows : undefined
  const foreground = new Set(foregroundSessionIds ?? subscribedList)
  if (selectedId) foreground.add(selectedId)
  const { live, reads } = planHistory(subscribedList, foreground, api, overviewReady ? overview.sessions : EMPTY_SESSIONS,
    inScope ? eventState.events : EMPTY_EVENTS_BY_SESSION, windows ?? {}, inScope ? eventState.errors : EMPTY_ERRORS_BY_SESSION)
  const streamIds = live.slice(0, MAX_STREAM_SESSIONS)
  const streamSubscription = JSON.stringify(streamIds.map(id => [id, api?.getShareViewToken?.(id)]))
  const pollIds = JSON.stringify(wsConnected
    ? live.filter((id, index) => index >= MAX_STREAM_SESSIONS || degradedIds.includes(id))
    : live)
  const foregroundIds = JSON.stringify([...new Set(foregroundSessionIds ?? subscribedList)].sort())
  const liveIds = JSON.stringify(overview.api === api && overview.epoch === epoch ? overview.sessions.filter(session => ['running', 'opening'].includes(session.status)).map(session => session.id).sort() : [])
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== 'hidden')
  const polling = useRef({ foreground: new Set<string>(), visible: pageVisible, selectedId, ready: eventState.ready })
  polling.current = { foreground: new Set<string>(JSON.parse(foregroundIds)), visible: pageVisible, selectedId, ready: eventState.api === api && eventState.epoch === epoch ? eventState.ready : {} }
  const wsEligible = Boolean(
    api &&
    !paused &&
    !api.hasLegacyCredential &&
    accountVerified &&
    canUsePlatformStreamWebSocket(api.origin),
  )

  useEffect(() => {
    const change = () => setPageVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', change)
    return () => document.removeEventListener('visibilitychange', change)
  }, [])

  const refreshScope = useCallback(async (scope: OverviewRefreshScope, signal?: AbortSignal) => {
    const activeConnection = connection.current
    if (!api || paused || activeConnection?.api !== api || activeConnection.epoch !== epoch) return
    if (!scope.machines && !scope.sessions) return
    const requestSignal = signal ?? activeConnection.controller.signal
    const machinesReq = scope.machines ? ++activeConnection.issuedMachines : 0
    const sessionsReq = scope.sessions ? ++activeConnection.issuedSessions : 0
    const [machines, sessions] = await Promise.all([
      scope.machines ? api.machines(requestSignal) : Promise.resolve<Machine[] | null>(null),
      scope.sessions ? api.sessions(requestSignal) : Promise.resolve<Session[] | null>(null),
    ])
    if (requestSignal.aborted || connection.current !== activeConnection) return
    const applyMachines = Boolean(machines && machinesReq >= activeConnection.confirmedMachines)
    const applySessions = Boolean(sessions && sessionsReq >= activeConnection.confirmedSessions)
    if (!applyMachines && !applySessions) return machines ?? undefined
    if (applyMachines) activeConnection.confirmedMachines = machinesReq
    if (applySessions && sessions) {
      activeConnection.confirmedSessions = sessionsReq
      activeConnection.sessions = sessions
    }
    setOverview((current) => {
      const sameScope = current.api === api && current.epoch === epoch
      const nextMachines = applyMachines && machines
        ? retainMachineMetadata(sameScope ? current.machines : [], machines)
        : (sameScope ? current.machines : [])
      const nextSessions = applySessions && sessions
        ? sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        : (sameScope ? current.sessions : [])
      return {
        api,
        epoch,
        machines: nextMachines,
        sessions: nextSessions,
        error: null,
        loaded: sameScope ? current.loaded || (applyMachines && applySessions) : (applyMachines && applySessions),
      }
    })
    return machines ?? undefined
  }, [api, epoch, paused])

  const refresh = useCallback(
    (signal?: AbortSignal) => refreshScope({ machines: true, sessions: true }, signal),
    [refreshScope],
  )

  const triggerOverviewRefresh = useCallback((scope: OverviewRefreshScope = { machines: true, sessions: true }) => {
    const activeConnection = connection.current
    if (!api || paused || activeConnection?.api !== api || activeConnection.epoch !== epoch) return
    if (!scope.machines && !scope.sessions) return
    const state = overviewDebounceRef.current
    state.machines = state.machines || scope.machines
    state.sessions = state.sessions || scope.sessions
    const run = () => {
      state.timer = undefined
      state.pending = false
      const runScope: OverviewRefreshScope = { machines: state.machines, sessions: state.sessions }
      state.machines = false
      state.sessions = false
      state.lastAt = Date.now()
      const currentConnection = connection.current
      if (!currentConnection || currentConnection.api !== api || currentConnection.epoch !== epoch || currentConnection.controller.signal.aborted) return
      void refreshScope(runScope, currentConnection.controller.signal).catch(error => {
        if (!currentConnection.controller.signal.aborted) {
          setOverview(current => current.api === api && current.epoch === epoch ? { ...current, error: errorMessage(error) } : current)
        }
      })
    }
    const elapsed = Date.now() - state.lastAt
    if (state.timer === undefined && elapsed >= OVERVIEW_WS_DEBOUNCE_MS) {
      run()
    } else {
      state.pending = true
      if (state.timer === undefined) {
        state.timer = window.setTimeout(() => {
          if (state.pending) run()
          else state.timer = undefined
        }, Math.max(0, OVERVIEW_WS_DEBOUNCE_MS - elapsed))
      }
    }
  }, [api, epoch, paused, refreshScope])

  const flushOverviewHints = useCallback(() => {
    const state = hintsDebounceRef.current
    state.timer = undefined
    if (state.pending.size === 0) return
    const batch = [...state.pending.values()]
    state.pending.clear()
    onOverviewHintsRef.current?.(batch)
    publishKernelHintBatch({ hints: batch })
  }, [])

  const scheduleOverviewHints = useCallback((hints: readonly PlatformStreamHint[]) => {
    if (!hints.length) return
    const state = hintsDebounceRef.current
    coalesceKernelHints(state.pending, hints)
    if (state.timer === undefined) {
      state.timer = window.setTimeout(flushOverviewHints, OVERVIEW_WS_DEBOUNCE_MS)
    }
  }, [flushOverviewHints])

  const updateMachineMetadata = useCallback((machine: Machine) => {
    if (!api?.accountVerified || api.identityVersion !== epoch) return
    setOverview(current => current.api === api && current.epoch === epoch ? {
      ...current,
      machines: current.machines.map(item => item.id === machine.id && item.ownerId === machine.ownerId && (machine.metadataVersion ?? 0) >= (item.metadataVersion ?? 0)
        ? {
            ...item,
            description: machine.description,
            ...(machine.caseLabels !== undefined ? { caseLabels: machine.caseLabels } : {}),
            metadataVersion: machine.metadataVersion,
          }
        : item),
    } : current)
  }, [api, epoch])

  const updateSession = useCallback((session: Session) => {
    if (!api?.accountVerified || api.identityVersion !== epoch) return
    setOverview(current => current.api === api && current.epoch === epoch ? {
      ...current,
      sessions: current.sessions.some(item => item.id === session.id)
        ? current.sessions.map(item => item.id === session.id ? session : item)
        : [session, ...current.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    } : current)
  }, [api, epoch])

  useEffect(() => {
    const controller = new AbortController()
    const activeConnection: OverviewConnection = {
      api,
      epoch,
      controller,
      issuedMachines: 0,
      confirmedMachines: 0,
      issuedSessions: 0,
      confirmedSessions: 0,
      sessions: [],
    }
    connection.current = activeConnection
    const debounce = overviewDebounceRef.current
    clearTimeout(debounce.timer)
    debounce.timer = undefined
    debounce.pending = false
    debounce.machines = false
    debounce.sessions = false
    debounce.lastAt = 0
    clearTimeout(hintsDebounceRef.current.timer)
    hintsDebounceRef.current.timer = undefined
    hintsDebounceRef.current.pending.clear()
    hadConnectedOnceRef.current = false
    if (paused) {
      overviewRescheduleRef.current = null
      return () => controller.abort()
    }
    actionRuntime.current = { api, epoch, locks: new Set() }
    setOverview(current => current.api === api && current.epoch === epoch ? current : { api, epoch, machines: [], sessions: [], error: null, loaded: false })
    setEventState(current => current.api === api && current.epoch === epoch ? current : { api, epoch, events: {}, errors: {}, ready: {} })
    setActionState(current => current.api === api && current.epoch === epoch ? current : { api, epoch, busy: {}, errors: {} })
    if (!api) {
      overviewRescheduleRef.current = null
      return () => controller.abort()
    }
    let timer: number | undefined
    const scheduleNext = () => {
      clearTimeout(timer)
      if (!controller.signal.aborted) {
        timer = window.setTimeout(poll, wsConnectedRef.current ? OVERVIEW_POLL_WS_MS : OVERVIEW_POLL_HTTP_MS)
      }
    }
    const poll = async () => {
      try { await refresh(controller.signal) } catch (error) {
        if (!controller.signal.aborted) setOverview((current) => current.api === api && current.epoch === epoch ? { ...current, error: errorMessage(error) } : current)
      }
      scheduleNext()
    }
    overviewRescheduleRef.current = scheduleNext
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
      if (overviewRescheduleRef.current === scheduleNext) overviewRescheduleRef.current = null
      clearTimeout(overviewDebounceRef.current.timer)
      overviewDebounceRef.current.timer = undefined
      overviewDebounceRef.current.pending = false
      overviewDebounceRef.current.machines = false
      overviewDebounceRef.current.sessions = false
      clearTimeout(hintsDebounceRef.current.timer)
      hintsDebounceRef.current.timer = undefined
      hintsDebounceRef.current.pending.clear()
    }
  }, [api, epoch, refresh, paused])

  useEffect(() => {
    if (!wsEligible || !api) {
      wsGraceDeadlineRef.current = 0
      if (wsConnectedRef.current) {
        wsConnectedRef.current = false
        setWsConnected(false)
        overviewRescheduleRef.current?.()
      }
      return
    }
    if (eventRuntime.current.api !== api || eventRuntime.current.epoch !== epoch) {
      for (const worker of eventRuntime.current.workers.values()) { worker.controller.abort(); clearTimeout(worker.timer) }
      eventRuntime.current = { api, epoch, workers: new Map(), cursors: new Map() }
    }

    wsGraceDeadlineRef.current = Date.now() + WS_INITIAL_HYDRATION_GRACE_MS
    const wsUrl = typeof api.websocketUrl === 'function'
      ? api.websocketUrl('/api/v1/stream')
      : buildPlatformStreamWsUrl(api.origin)

    // Advance cursors on receipt, but publish interleaved token streams together.
    // A fixed window from the first delta prevents continuous output starving paint.
    const streamRuntime = eventRuntime.current
    let pending = new Map<string, SessionEvent[]>()
    let pendingCount = 0
    let deltaTimer: number | undefined
    const flushDeltas = (sessionId?: string) => {
      if (!pendingCount || (sessionId !== undefined && !pending.has(sessionId))) return
      clearTimeout(deltaTimer)
      deltaTimer = undefined
      const batch = pending
      pending = new Map()
      pendingCount = 0
      setEventState((current) => {
        if (current.api !== api || current.epoch !== epoch) return current
        let next = current
        for (const [id, events] of batch) next = acceptEventPage(next, id, events, true)
        return next
      })
    }
    streamRuntime.flushDeltas = flushDeltas

    const client = new PlatformStreamClient(wsUrl, {
      onDegradedChange: setDegradedIds,
      onConnectionChange(connected) {
        if (streamClientRef.current !== client) return
        wsConnectedRef.current = connected
        if (connected) {
          wsGraceDeadlineRef.current = 0
          if (hadConnectedOnceRef.current) {
            onStreamReconnectRef.current?.()
            publishKernelHintBatch({ hints: [], reconnect: true })
          }
          hadConnectedOnceRef.current = true
        } else {
          flushDeltas()
          // Remote sign-out closes the actor's stream. Verify without renewing the cookie.
          void api.checkAccountInBackground()
        }
        setWsConnected(connected)
        overviewRescheduleRef.current?.()
      },
      onAttemptFailed() {
        if (streamClientRef.current !== client) return
        if (wsGraceDeadlineRef.current > 0) {
          wsGraceDeadlineRef.current = 0
          for (const worker of eventRuntime.current.workers.values()) {
            worker.wake?.(false)
          }
        }
      },
      onSessionEvents({ sessionId, events, hasMore }) {
        if (streamClientRef.current !== client) return
        const runtime = eventRuntime.current
        if (runtime.api !== api || runtime.epoch !== epoch) return
        const hadCursor = runtime.cursors.has(sessionId)
        let maxSequence = runtime.cursors.get(sessionId) ?? 0
        for (const event of events) {
          if (event.sequence > maxSequence) maxSequence = event.sequence
        }
        runtime.cursors.set(sessionId, maxSequence)
        if (!hasMore && polling.current.ready[sessionId] && !runtime.workers.has(sessionId) &&
            events.length && events.every(event => event.type === 'assistant_delta')) {
          const queued = pending.get(sessionId) ?? []
          for (const event of events) queued.push(event)
          pending.set(sessionId, queued)
          pendingCount += events.length
          if (pendingCount >= WS_DELTA_BATCH_LIMIT) flushDeltas()
          else if (deltaTimer === undefined) deltaTimer = window.setTimeout(flushDeltas, WS_DELTA_BATCH_MS)
          return
        }
        flushDeltas()
        setEventState((current) => {
          if (current.api !== api || current.epoch !== epoch) return current
          return acceptEventPage(current, sessionId, events, !hasMore)
        })
        if (!hasMore && hadCursor && events.some(event => event.type === 'status' && ['idle', 'error', 'interrupted', 'closed', 'disconnected'].includes(String(event.data?.status)))) {
          triggerOverviewRefresh({ machines: false, sessions: true })
        }
      },
      onOverviewChanged(payload) {
        if (streamClientRef.current !== client) return
        if (payload.hints && payload.hints.length > 0) {
          scheduleOverviewHints(payload.hints)
        }
        const hasExplicitFlags = typeof payload.machines === 'boolean' || typeof payload.sessions === 'boolean'
        if (hasExplicitFlags) {
          if (payload.machines === true || payload.sessions === true) {
            triggerOverviewRefresh({ machines: payload.machines === true, sessions: payload.sessions === true })
          }
        } else if (!payload.hints || payload.hints.length === 0) {
          triggerOverviewRefresh({ machines: true, sessions: true })
        }
      },
      onSessionError({ sessionId, code, status, message }) {
        if (streamClientRef.current !== client) return
        const runtime = eventRuntime.current
        if (runtime.api !== api || runtime.epoch !== epoch) return
        const isShared = sharedSessionIdsRef.current.has(sessionId)
        const shareExpired = status === 410 || code === 'SHARE_EXPIRED' || (isShared && [403, 404].includes(status))
        const accessLost = shareExpired || [401, 403, 404].includes(status)
        flushDeltas()
        if (accessLost) runtime.cursors.delete(sessionId)
        setEventState((current) => {
          if (current.api !== api || current.epoch !== epoch) return current
          return rejectEventPage(current, sessionId, message, accessLost)
        })
        if (shareExpired) {
          onShareExpiredRef.current?.(sessionId)
        }
      },
    })

    streamClientRef.current = client

    return () => {
      flushDeltas()
      delete streamRuntime.flushDeltas
      if (streamClientRef.current === client) streamClientRef.current = null
      client.close()
      wsGraceDeadlineRef.current = 0
      if (wsConnectedRef.current) {
        wsConnectedRef.current = false
        setWsConnected(false)
        overviewRescheduleRef.current?.()
      }
    }
  }, [api, epoch, wsEligible, triggerOverviewRefresh, scheduleOverviewHints])

  useEffect(() => {
    const client = streamClientRef.current
    if (!client) return
    const nextSessions: Record<string, number> = {}
    const tokens: Record<string, string> = {}
    for (const [id, token] of JSON.parse(streamSubscription) as [string, string | null][]) {
      nextSessions[id] = eventRuntime.current.cursors.get(id) ?? 0
      if (token) tokens[id] = token
    }
    client.setSubscriptions(nextSessions, true, tokens)
  }, [api, epoch, streamSubscription, wsEligible])

  useEffect(() => {
    let runtime = eventRuntime.current
    if (runtime.api !== api || runtime.epoch !== epoch) {
      for (const worker of runtime.workers.values()) { worker.controller.abort(); clearTimeout(worker.timer) }
      runtime = { api, epoch, workers: new Map(), cursors: new Map() }
      eventRuntime.current = runtime
    }
    if (paused) {
      for (const worker of runtime.workers.values()) { worker.controller.abort(); clearTimeout(worker.timer) }
      runtime.workers.clear()
      return
    }
    const ids = new Set<string>(JSON.parse(pollIds))
    for (const [id, worker] of runtime.workers) {
      if (!ids.has(id)) { worker.controller.abort(); clearTimeout(worker.timer); runtime.workers.delete(id) }
    }
    if (!api) return
    for (const id of ids) {
      if (runtime.workers.has(id)) continue
      // Reprioritizing the WebSocket slots can move a live session to HTTP.
      runtime.flushDeltas?.(id)
      const worker: EventWorker = { controller: new AbortController() }
      runtime.workers.set(id, worker)
      const active = () => !worker.controller.signal.aborted && eventRuntime.current === runtime && runtime.workers.get(id) === worker
      let inFlight = false, expedite = false, stopped = false, failures = 0, lastActivity = Date.now()
      let caughtUp = Boolean(polling.current.ready[id]), refreshAfterCatchup = false
      const poll = async () => {
        if (!active() || inFlight || stopped) return
        inFlight = true
        worker.timer = undefined
        let delay = 3000
        try {
          const hadCursor = runtime.cursors.has(id)
          const page = await api.events(id, runtime.cursors.get(id) ?? 0, worker.controller.signal)
          if (!active()) return
          runtime.cursors.set(id, Math.max(runtime.cursors.get(id) ?? 0, page.nextSequence))
          streamClientRef.current?.updateCursor(id, page.nextSequence)
          failures = 0
          if (page.events.some(event => event.type !== 'status' || event.data?.status !== worker.status)) lastActivity = Date.now()
          if (caughtUp) for (const event of page.events) {
            if (event.type === 'status' && sessionStatuses.includes(event.data?.status as SessionStatus)) {
              worker.status = event.data!.status as SessionStatus
              worker.statusOverviewRequest = connection.current?.issuedSessions ?? 0
            }
          }
          caughtUp ||= page.events.length < 100
          setEventState((current) => {
            if (current.api !== api || current.epoch !== epoch) return current
            return acceptEventPage(current, id, page.events, page.events.length < 100)
          })
          // Publish the final event batch first, then re-read its authoritative
          // session state rather than waiting for the independent 3s overview.
          refreshAfterCatchup ||= hadCursor && page.events.some(event => event.type === 'status' && ['idle', 'error', 'interrupted', 'closed', 'disconnected'].includes(String(event.data?.status)))
          if (caughtUp && refreshAfterCatchup) {
            refreshAfterCatchup = false
            void refresh(worker.controller.signal).catch(error => {
              if (active()) setOverview(current => current.api === api && current.epoch === epoch ? { ...current, error: errorMessage(error) } : current)
            })
          }
          const confirmed = connection.current
          // Only a GET started after observing this event can supersede it.
          // Local request order avoids comparing clocks on different machines.
          const freshOverview = confirmed && (worker.status === undefined || confirmed.confirmedSessions > (worker.statusOverviewRequest ?? 0))
          const status = freshOverview ? confirmed.sessions.find(session => session.id === id)?.status : worker.status
          delay = sessionEventPollDelay(page.events.length, !wsConnectedRef.current && polling.current.visible && polling.current.foreground.has(id), status === 'running' || status === 'opening', Date.now() - lastActivity, polling.current.selectedId === id)
        } catch (error) {
          if (!active()) return
          expedite = false
          const shareExpired = error instanceof ApiError && (error.status === 410 || error.code === 'SHARE_EXPIRED')
          const accessLost = shareExpired || (error instanceof ApiError && [403, 404].includes(error.status))
          if (accessLost) { runtime.cursors.delete(id); worker.status = undefined; caughtUp = false }
          setEventState((current) => {
            if (current.api !== api || current.epoch !== epoch) return current
            return rejectEventPage(current, id, errorMessage(error), accessLost)
          })
          if (shareExpired) {
            stopped = true
            onShareExpiredRef.current?.(id)
            return
          }
          failures++
          delay = accessLost ? 3000 : Math.min(3000 * 2 ** (failures - 1), 15000)
        } finally {
          inFlight = false
          if (active() && !stopped) worker.timer = window.setTimeout(poll, expedite ? 0 : delay)
          expedite = false
        }
      }
      worker.wake = (submitted = false) => {
        if (!active()) return
        if (submitted) { worker.status = undefined; worker.statusOverviewRequest = undefined }
        lastActivity = Date.now()
        if (inFlight) { expedite = true; return }
        clearTimeout(worker.timer)
        void poll()
      }
      const graceRemaining = wsEligible && !runtime.cursors.has(id) ? wsGraceDeadlineRef.current - Date.now() : 0
      if (graceRemaining > 0) {
        worker.timer = window.setTimeout(poll, graceRemaining)
      } else {
        void poll()
      }
    }
  }, [api, epoch, pollIds, paused, wsEligible, refresh])

  useEffect(() => {
    if (!pageVisible || paused || wsConnected) return
    if (wsEligible && wsGraceDeadlineRef.current > Date.now()) return
    const live = new Set<string>(JSON.parse(liveIds))
    for (const id of JSON.parse(foregroundIds) as string[]) {
      if (!live.has(id)) continue
      const worker = eventRuntime.current.workers.get(id)
      worker?.wake?.()
    }
  }, [foregroundIds, liveIds, pageVisible, paused, wsConnected, wsEligible])

  useEffect(() => () => {
    for (const worker of eventRuntime.current.workers.values()) { worker.controller.abort(); clearTimeout(worker.timer) }
    eventRuntime.current.workers.clear()
  }, [])

  const runSession = useCallback(async (id: string, operation: () => Promise<unknown>): Promise<boolean> => {
    if (!api) return false
    const runtime = actionRuntime.current
    if (runtime.api !== api || runtime.epoch !== epoch || runtime.locks.has(id)) return false
    runtime.locks.add(id)
    setActionState((current) => current.api === api && current.epoch === epoch ? { api, epoch, busy: { ...current.busy, [id]: true }, errors: { ...current.errors, [id]: null } } : current)
    const report = (message: string) => setActionState((current) => current.api === api && current.epoch === epoch && actionRuntime.current === runtime ? { ...current, errors: { ...current.errors, [id]: message } } : current)
    try {
      await operation()
      if (actionRuntime.current !== runtime) return false
      eventRuntime.current.workers.get(id)?.wake?.(true)
      try { await refresh() } catch (error) { report(`操作已提交，状态刷新失败：${errorMessage(error)}`) }
      return actionRuntime.current === runtime
    } catch (error) { report(errorMessage(error)); return false } finally {
      runtime.locks.delete(id)
      setActionState((current) => current.api === api && current.epoch === epoch && actionRuntime.current === runtime ? { ...current, busy: { ...current.busy, [id]: false } } : current)
    }
  }, [api, epoch, refresh])

  const publishHistory = useCallback<PublishHistory>((id, before, result) => {
    const runtime = eventRuntime.current
    if (runtime.api !== api || runtime.epoch !== epoch) return
    if ('error' in result) {
      const error = result.error
      const expired = error instanceof ApiError && (error.status === 410 || error.code === 'SHARE_EXPIRED' ||
        (sharedSessionIdsRef.current.has(id) && [403, 404].includes(error.status)))
      const accessLost = expired || (error instanceof ApiError && [401, 403, 404].includes(error.status))
      if (accessLost) runtime.cursors.delete(id)
      setEventState(current => {
        if (current.api !== api || current.epoch !== epoch) return current
        if (accessLost || before === null) return rejectEventPage(current, id, errorMessage(error), accessLost)
        const window = current.windows?.[id]
        if (window?.before !== before) return current
        return { ...current, windows: { ...current.windows, [id]: { ...window, loading: false, error: errorMessage(error) } } }
      })
      if (expired) onShareExpiredRef.current?.(id)
      return
    }
    const { page } = result
    // The older page is independent of the live cursor. The stream may have
    // advanced while it was loading, including deltas still awaiting a flush.
    if (before === null && page) runtime.cursors.set(id, page.nextSequence)
    setEventState(current => {
      if (current.api !== api || current.epoch !== epoch) return current
      if (!page) return acceptEventPage(current, id, [], false)
      const previous = current.windows?.[id]
      if (before !== null && previous?.before !== before) return current
      const next = before === null
        ? acceptEventPage(current, id, page.events, true)
        : { ...current, events: { ...current.events, [id]: page.events.concat(current.events[id]) } }
      const nextWindows = { ...current.windows }
      if (page.hasEarlier) {
        const missing = new Set(page.pendingRequestIds ?? previous?.pendingRequestIds)
        for (const event of page.events) {
          if (event.type === 'permission_request' && typeof event.data?.requestId === 'string') missing.delete(event.data.requestId)
        }
        nextWindows[id] = { before: page.events[0].sequence, partialTurn: page.partialTurn, loading: missing.size > 0, pendingRequestIds: [...missing] }
      } else delete nextWindows[id]
      return { ...next, windows: nextWindows }
    })
  }, [api, epoch])
  useHistoryPages(api, epoch, paused ? '[]' : reads, publishHistory)
  const earlierHistoryBySession = useMemo(() => Object.fromEntries(Object.entries(windows ?? {}).map(([id, window]) => [
    id, {
      ...window,
      load: () => setEventState(current => {
        if (current.api !== api || current.epoch !== epoch || current.windows?.[id] !== window || window.loading) return current
        return { ...current, windows: { ...current.windows, [id]: { ...window, error: undefined, loading: true } } }
      }),
    },
  ])), [api, epoch, windows])
  const eventsBySession = inScope ? eventState.events : EMPTY_EVENTS_BY_SESSION
  const eventErrors = eventState.api === api && eventState.epoch === epoch ? eventState.errors : EMPTY_ERRORS_BY_SESSION
  return {
    updateMachineMetadata,
    updateSession,
    machines: overview.api === api && overview.epoch === epoch ? overview.machines : EMPTY_MACHINES,
    sessions: overview.api === api && overview.epoch === epoch ? overview.sessions : EMPTY_SESSIONS,
    sessionsLoaded: overview.api === api && overview.epoch === epoch && overview.loaded,
    error: overview.api === api && overview.epoch === epoch ? overview.error : null,
    events: selectedId ? eventsBySession[selectedId] ?? EMPTY_EVENTS : EMPTY_EVENTS,
    eventError: selectedId ? eventErrors[selectedId] ?? null : null,
    eventsBySession,
    eventHistoryReady: inScope ? eventState.ready : EMPTY_READY_BY_SESSION,
    earlierHistoryBySession,
    eventErrors,
    busyBySession: actionState.api === api && actionState.epoch === epoch ? actionState.busy : EMPTY_BUSY_BY_SESSION,
    sessionErrors: actionState.api === api && actionState.epoch === epoch ? actionState.errors : EMPTY_ERRORS_BY_SESSION,
    identityVersion: epoch,
    streamConnected: wsConnected,
    runSession,
    refresh,
  }
}
