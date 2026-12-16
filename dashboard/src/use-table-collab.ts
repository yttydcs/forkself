import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import {
  buildPublicTableCollabWsUrl,
  buildTableCollabWsUrl,
  parseTablePresenceViewer,
} from './table-contract'
import type {
  TableCollabMutatedEvent,
  TableCursorPos,
  TablePresenceInput,
  TablePresenceViewer,
  TableRowScalarPatch,
} from './table-contract'

const CURSOR_SEND_INTERVAL_MS = 66
const PRESENCE_RENDER_INTERVAL_MS = 180

function samePresenceDetails(a: TablePresenceViewer, b: TablePresenceViewer) {
  return a.name === b.name && a.permission === b.permission && a.isPublic === b.isPublic &&
    a.focusRowId === b.focusRowId && a.focusColId === b.focusColId &&
    a.editing === b.editing && a.viewportFirstRow === b.viewportFirstRow
}

function makeTabId(): string {
  const bytes = new Uint8Array(6)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return `tab_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

function isExpiredError(caught: unknown): boolean {
  return caught instanceof ApiError && (caught.status === 410 || caught.status === 428 || caught.code === 'SHARE_EXPIRED')
}

function parseMutatedEvent(data: Record<string, unknown>): TableCollabMutatedEvent | null {
  const revision = typeof data.revision === 'number' && Number.isFinite(data.revision) ? data.revision : 0
  const schemaVersion = typeof data.schemaVersion === 'number' && Number.isFinite(data.schemaVersion) ? data.schemaVersion : 0
  const rowEstimate = typeof data.rowEstimate === 'number' && Number.isFinite(data.rowEstimate) ? data.rowEstimate : 0
  const kind = typeof data.kind === 'string' ? data.kind : 'rows'
  const defaultRowHeight =
    typeof data.defaultRowHeight === 'number' && Number.isFinite(data.defaultRowHeight)
      ? data.defaultRowHeight
      : undefined
  const actorId = typeof data.actorId === 'string' && data.actorId ? data.actorId : undefined
  const rowIds = Array.isArray(data.rowIds)
    ? data.rowIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined
  const colIds = Array.isArray(data.colIds)
    ? data.colIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined

  let scalarPatches: TableRowScalarPatch[] | undefined
  if (Array.isArray(data.scalarPatches)) {
    const list: TableRowScalarPatch[] = []
    for (const item of data.scalarPatches) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const rec = item as Record<string, unknown>
      if (
        typeof rec.rowId === 'string' &&
        typeof rec.version === 'number' &&
        rec.cells &&
        typeof rec.cells === 'object' &&
        !Array.isArray(rec.cells)
      ) {
        list.push({
          rowId: rec.rowId,
          version: rec.version,
          cells: rec.cells as Record<string, unknown>,
        })
      }
    }
    if (list.length > 0) scalarPatches = list
  }

  return {
    type: 'mutated',
    kind,
    revision,
    schemaVersion,
    rowEstimate,
    ...(defaultRowHeight ? { defaultRowHeight } : {}),
    ...(actorId ? { actorId } : {}),
    ...(rowIds ? { rowIds } : {}),
    ...(colIds ? { colIds } : {}),
    ...(scalarPatches ? { scalarPatches } : {}),
  }
}

export type UseTableCollabOptions = {
  api: PlatformApi
  tableId: string
  active: boolean
  shareFocus: boolean
  focusedRowId: string | null
  focusedColId: string | null
  editing: boolean
  viewportFirstRow: number
  publicShare?: {
    shareToken: string
    viewToken: string
    visitorId: string
    visitorName: string
    isSnapshot: boolean
    onExpired: () => void
    onViewersChange?: (viewers: TablePresenceViewer[]) => void
  }
  projectViewToken?: string
  onOverlayPresenceChange: () => void
  onRemoteMutation: (event: TableCollabMutatedEvent) => void
  onWelcomeRevision?: (revision: number) => void
}

export function useTableCollab({
  api,
  tableId,
  active,
  shareFocus,
  focusedRowId,
  focusedColId,
  editing,
  viewportFirstRow,
  publicShare,
  projectViewToken,
  onOverlayPresenceChange,
  onRemoteMutation,
  onWelcomeRevision,
}: UseTableCollabOptions) {
  const [viewers, setViewers] = useState<TablePresenceViewer[]>([])
  const [wsConnected, setWsConnected] = useState(false)
  const [tabId] = useState(makeTabId)
  const viewersRef = useRef<TablePresenceViewer[]>([])
  const publishedViewersRef = useRef(new Map<string, TablePresenceViewer>())
  const presenceTimerRef = useRef<number | null>(null)
  const lastPublishedAtRef = useRef(-Infinity)

  const cursorRef = useRef<TableCursorPos | undefined>(undefined)
  const socketRef = useRef<WebSocket | null>(null)
  const wsReadyRef = useRef(false)
  const throttleTimerRef = useRef<number | null>(null)
  const lastSentAtRef = useRef(0)

  const latestRef = useRef({
    shareFocus,
    focusedRowId,
    focusedColId,
    editing,
    viewportFirstRow,
    visitorName: publicShare?.visitorName ?? '',
    onRemoteMutation,
    onWelcomeRevision,
    onOverlayPresenceChange,
    onViewersChange: publicShare?.onViewersChange,
    onExpired: publicShare?.onExpired,
  })
  latestRef.current = {
    shareFocus,
    focusedRowId,
    focusedColId,
    editing,
    viewportFirstRow,
    visitorName: publicShare?.visitorName ?? '',
    onRemoteMutation,
    onWelcomeRevision,
    onOverlayPresenceChange,
    onViewersChange: publicShare?.onViewersChange,
    onExpired: publicShare?.onExpired,
  }

  const publishViewers = useCallback(() => {
    if (presenceTimerRef.current !== null) {
      window.clearTimeout(presenceTimerRef.current)
      presenceTimerRef.current = null
    }
    const list = viewersRef.current
    publishedViewersRef.current = new Map(list.map((viewer) => [viewer.id, viewer]))
    lastPublishedAtRef.current = performance.now()
    setViewers(list)
    latestRef.current.onViewersChange?.(list)
  }, [])

  const applyViewers = useCallback((list: TablePresenceViewer[]) => {
    const hadOverlay = viewersRef.current.some((viewer) => viewer.cursor || viewer.focusRowId)
    viewersRef.current = list
    if (hadOverlay || list.some((viewer) => viewer.cursor || viewer.focusRowId)) {
      latestRef.current.onOverlayPresenceChange()
    }

    const previous = publishedViewersRef.current
    if (list.length !== previous.size || list.some((viewer) => !previous.has(viewer.id))) {
      publishViewers()
      return
    }
    if (list.every((viewer) => samePresenceDetails(viewer, previous.get(viewer.id)!))) {
      if (presenceTimerRef.current !== null) {
        window.clearTimeout(presenceTimerRef.current)
        presenceTimerRef.current = null
      }
      return
    }
    const remaining = PRESENCE_RENDER_INTERVAL_MS - (performance.now() - lastPublishedAtRef.current)
    if (remaining <= 0) publishViewers()
    else presenceTimerRef.current ??= window.setTimeout(publishViewers, remaining)
  }, [publishViewers])

  const buildFocusPayload = useCallback((): TablePresenceInput => {
    const cur = latestRef.current
    if (!cur.shareFocus) {
      return {}
    }
    return {
      ...(cur.focusedRowId ? { focusRowId: cur.focusedRowId } : {}),
      ...(cur.focusedColId ? { focusColId: cur.focusedColId } : {}),
      ...(cur.editing ? { editing: true } : {}),
      viewportFirstRow: Math.max(0, Math.floor(cur.viewportFirstRow)),
      ...(cursorRef.current ? { cursor: cursorRef.current } : {}),
    }
  }, [])

  const isPublicShare = Boolean(publicShare)
  const flushWsState = useCallback(() => {
    if (throttleTimerRef.current !== null) {
      window.clearTimeout(throttleTimerRef.current)
      throttleTimerRef.current = null
    }
    const ws = socketRef.current
    if (!ws || !wsReadyRef.current || ws.readyState !== WebSocket.OPEN) return
    lastSentAtRef.current = performance.now()
    try {
      ws.send(
        JSON.stringify({
          type: 'state',
          ...(isPublicShare ? { visitorName: latestRef.current.visitorName } : {}),
          focus: buildFocusPayload(),
        }),
      )
    } catch {
      // Ignore transient send error; reconnect loop handles broken socket.
    }
  }, [buildFocusPayload, isPublicShare])

  const scheduleWsState = useCallback(
    (immediate = false) => {
      const ws = socketRef.current
      if (!ws || !wsReadyRef.current || ws.readyState !== WebSocket.OPEN) return
      if (immediate) {
        flushWsState()
        return
      }
      const elapsed = performance.now() - lastSentAtRef.current
      if (elapsed >= CURSOR_SEND_INTERVAL_MS) {
        flushWsState()
      } else if (throttleTimerRef.current === null) {
        throttleTimerRef.current = window.setTimeout(flushWsState, CURSOR_SEND_INTERVAL_MS - elapsed)
      }
    },
    [flushWsState],
  )

  const updateLocalCursor = useCallback(
    (next: TableCursorPos | undefined) => {
      const prev = cursorRef.current
      if (!prev && !next) return
      if (
        prev &&
        next &&
        prev.colId === next.colId &&
        prev.rowIndex === next.rowIndex &&
        Math.abs(prev.relX - next.relX) < 0.008 &&
        Math.abs(prev.relY - next.relY) < 0.008
      ) {
        return
      }
      cursorRef.current = next
      scheduleWsState(next === undefined)
    },
    [scheduleWsState],
  )

  // Immediate sync when discrete state changes (focus cell, editing, shareFocus, nickname, coarse scroll)
  const coarseRowBucket = Math.floor(viewportFirstRow / 5)
  useEffect(() => {
    scheduleWsState(true)
  }, [shareFocus, focusedRowId, focusedColId, editing, publicShare?.visitorName, coarseRowBucket, scheduleWsState])

  // WebSocket lifecycle with automatic fallback to HTTP presence polling when WS is unavailable
  useEffect(() => {
    if (viewersRef.current.length > 0) applyViewers([])
    if (!active) return
    if (publicShare?.isSnapshot) return

    let disposed = false
    let reconnectTimer: number | null = null
    let pingTimer: number | null = null
    let attempt = 0

    // Check whether real browser WebSocket can connect to this origin
    const canUseWs =
      typeof WebSocket === 'function' &&
      (() => {
        try {
          const u = new URL(api.origin || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost'))
          // In Vitest jsdom without mocked WebSocket server on controller.example, avoid noisy unhandled WS errors unless localhost/https or custom WS stub
          if (u.hostname.endsWith('.example') || u.hostname.endsWith('.test')) {
            return Boolean((WebSocket as unknown as { mock?: unknown }).mock)
          }
          return u.protocol === 'https:' || u.protocol === 'http:'
        } catch {
          return false
        }
      })()

    const connectWs = () => {
      if (disposed || !canUseWs) return
      const wsUrl = publicShare
        ? buildPublicTableCollabWsUrl(api.origin, publicShare.shareToken)
        : buildTableCollabWsUrl(api.origin, tableId)

      let ws: WebSocket
      try {
        ws = new WebSocket(wsUrl)
      } catch {
        return
      }
      socketRef.current = ws
      wsReadyRef.current = false

      ws.onopen = () => {
        if (disposed) {
          ws.close()
          return
        }
        attempt = 0
        try {
          ws.send(
            JSON.stringify(
              publicShare
                ? {
                    type: 'hello',
                    tabId,
                    visitorId: publicShare.visitorId,
                    visitorName: latestRef.current.visitorName,
                    viewToken: publicShare.viewToken,
                    focus: buildFocusPayload(),
                  }
                : {
                    type: 'hello',
                    tabId,
                    ...(projectViewToken ? { viewToken: projectViewToken } : {}),
                    focus: buildFocusPayload(),
                  },
            ),
          )
        } catch {
          // ignore
        }
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }))
            } catch {
              // ignore
            }
          }
        }, 24_000)
      }

      ws.onmessage = (ev) => {
        if (disposed || typeof ev.data !== 'string') return
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(ev.data) as Record<string, unknown>
        } catch {
          return
        }
        const msgType = parsed.type
        if (msgType === 'welcome' || msgType === 'presence') {
          if (msgType === 'welcome') {
            wsReadyRef.current = true
            setWsConnected(true)
            const revision = typeof parsed.revision === 'number' ? parsed.revision : undefined
            if (revision !== undefined) latestRef.current.onWelcomeRevision?.(revision)
          }
          if (Array.isArray(parsed.viewers)) {
            const list: TablePresenceViewer[] = []
            for (const raw of parsed.viewers) {
              try {
                list.push(parseTablePresenceViewer(raw))
              } catch {
                // skip malformed entry
              }
            }
            applyViewers(list)
          }
        } else if (msgType === 'mutated') {
          const event = parseMutatedEvent(parsed)
          if (event) {
            latestRef.current.onRemoteMutation(event)
          }
        } else if (msgType === 'expired') {
          latestRef.current.onExpired?.()
          disposed = true
          ws.close()
        }
      }

      ws.onclose = (ev) => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer)
          pingTimer = null
        }
        wsReadyRef.current = false
        if (socketRef.current === ws) {
          socketRef.current = null
        }
        if (disposed) return
        setWsConnected(false)
        if (ev.code === 4410) {
          latestRef.current.onExpired?.()
          return
        }
        const delay = Math.min(4000, 600 * Math.pow(1.6, attempt))
        attempt += 1
        reconnectTimer = window.setTimeout(connectWs, delay)
      }

      ws.onerror = () => {
        // onclose handles retry
      }
    }

    connectWs()

    return () => {
      disposed = true
      wsReadyRef.current = false
      setWsConnected(false)
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      if (pingTimer !== null) window.clearInterval(pingTimer)
      if (presenceTimerRef.current !== null) {
        window.clearTimeout(presenceTimerRef.current)
        presenceTimerRef.current = null
      }
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current)
        throttleTimerRef.current = null
      }
      const ws = socketRef.current
      socketRef.current = null
      if (ws) {
        try {
          ws.close()
        } catch {
          // ignore
        }
      }
    }
  }, [
    api.origin,
    tableId,
    active,
    tabId,
    publicShare?.shareToken,
    publicShare?.viewToken,
    publicShare?.visitorId,
    publicShare?.isSnapshot,
    projectViewToken,
    buildFocusPayload,
    applyViewers,
  ])

  const pubShareToken = publicShare?.shareToken
  const pubViewToken = publicShare?.viewToken
  const pubVisitorId = publicShare?.visitorId
  const pubIsSnapshot = publicShare?.isSnapshot

  // HTTP Presence fallback (runs immediately before WS welcome and continues only while WS is disconnected)
  useEffect(() => {
    if (!active || pubIsSnapshot || wsConnected) return
    let disposed = false
    const ctl = new AbortController()

    const beat = async () => {
      try {
        const focusPayload = buildFocusPayload()
        const res =
          pubShareToken && pubViewToken && pubVisitorId
            ? await api.publicTableSharePresence(
                pubShareToken,
                {
                  visitorId: pubVisitorId,
                  visitorName: latestRef.current.visitorName,
                  viewToken: pubViewToken,
                  tabId,
                  ...focusPayload,
                },
                ctl.signal,
              )
            : await api.postTablePresence(
                tableId,
                {
                  tabId,
                  ...focusPayload,
                },
                ctl.signal,
              )
        if (!disposed) applyViewers(res.viewers)
      } catch (caught) {
        if (!disposed && pubShareToken && isExpiredError(caught)) {
          latestRef.current.onExpired?.()
        }
      }
    }

    void beat()
    const timer = window.setInterval(() => void beat(), 5000)
    return () => {
      disposed = true
      ctl.abort()
      window.clearInterval(timer)
    }
  }, [
    api,
    tableId,
    active,
    wsConnected,
    tabId,
    pubShareToken,
    pubViewToken,
    pubVisitorId,
    pubIsSnapshot,
    shareFocus,
    focusedRowId,
    focusedColId,
    buildFocusPayload,
    applyViewers,
  ])

  return {
    viewers,
    viewersRef,
    wsConnected,
    updateLocalCursor,
  }
}
