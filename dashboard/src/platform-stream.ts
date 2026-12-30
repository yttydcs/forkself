import { parseEvent } from './api'
import type { KernelHint } from './kernel-hints'
import type { SessionEvent } from './types'

export interface PlatformStreamSessionEvents {
  sessionId: string
  events: SessionEvent[]
  hasMore: boolean
}

export type PlatformStreamHint = KernelHint

export interface PlatformStreamOverviewChanged {
  machines?: boolean
  sessions?: boolean
  hints?: PlatformStreamHint[]
}

export interface PlatformStreamSessionError {
  sessionId: string
  code: string
  status: number
  message: string
}

export interface WebSocketLike {
  readonly readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: unknown) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export interface WebSocketLikeConstructor {
  readonly OPEN?: number
  new (url: string): WebSocketLike
}

export interface PlatformStreamOptions {
  onConnectionChange?: (connected: boolean) => void
  onSessionEvents?: (payload: PlatformStreamSessionEvents) => void
  onOverviewChanged?: (payload: PlatformStreamOverviewChanged) => void
  onSessionError?: (payload: PlatformStreamSessionError) => void
  onDegradedChange?: (ids: string[]) => void
  onAttemptFailed?: () => void
  pingIntervalMs?: number
  webSocketImpl?: WebSocketLikeConstructor
}

export const MAX_STREAM_SESSIONS = 32
const WS_OPEN = 1
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15_000
const DEFAULT_PING_INTERVAL_MS = 25_000

const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)
const defaultJsdomWebSocket = isJsdom && typeof WebSocket === 'function' ? WebSocket : undefined

export function buildPlatformStreamWsUrl(origin: string): string {
  const url = new URL('/api/v1/stream', origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.hash = ''
  return url.href
}

export function canUsePlatformStreamWebSocket(
  origin: string | undefined,
  webSocketImpl?: WebSocketLikeConstructor,
): boolean {
  if (!origin) return false
  const ctor = webSocketImpl ?? (typeof WebSocket === 'function' ? (WebSocket as unknown as WebSocketLikeConstructor) : undefined)
  if (typeof ctor !== 'function') return false

  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

  const isMocked = Boolean((ctor as unknown as { mock?: unknown }).mock) || Boolean(webSocketImpl)
  if (isJsdom && !isMocked) {
    const tag = Object.getOwnPropertyDescriptor(ctor.prototype ?? {}, Symbol.toStringTag)?.value
    if (ctor === defaultJsdomWebSocket && tag === 'WebSocket') {
      return false
    }
  }
  return true
}

function sameSubscriptions(
  aSessions: Record<string, number>,
  aTokens: Record<string, string>,
  aOverview: boolean,
  bSessions: Record<string, number>,
  bTokens: Record<string, string>,
  bOverview: boolean,
): boolean {
  if (aOverview !== bOverview) return false
  const aKeys = Object.keys(aSessions)
  const bKeys = Object.keys(bSessions)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    if (!Object.hasOwn(bSessions, key) || aSessions[key] !== bSessions[key] || aTokens[key] !== bTokens[key]) return false
  }
  return true
}

export class PlatformStreamClient {
  private readonly url: string
  private readonly options: PlatformStreamOptions
  private readonly pingIntervalMs: number
  private socket: WebSocketLike | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private reconnectAttempt = 0
  private connected = false
  private closed = false
  private sessions: Record<string, number> = {}
  private shareViewTokens: Record<string, string> = {}
  private lastSentTokens: Record<string, string> = {}
  private retries = new Map<string, { attempt: number; timer?: ReturnType<typeof setTimeout> }>()
  private overview = true
  private lastSentSessions: Record<string, number> | null = null
  private lastSentOverview: boolean | null = null

  constructor(url: string, options: PlatformStreamOptions = {}) {
    this.url = url
    this.options = options
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS
    this.connect()
  }

  get isConnected(): boolean {
    return this.connected
  }

  setSubscriptions(sessions: Record<string, number>, overview: boolean, shareViewTokens: Record<string, string> = {}): void {
    const next: Record<string, number> = {}
    let count = 0
    for (const [id, seq] of Object.entries(sessions)) {
      if (id && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) {
        next[id] = seq
        if (++count === MAX_STREAM_SESSIONS) break
      }
    }
    for (const id of this.retries.keys()) {
      if (!Object.hasOwn(next, id) || shareViewTokens[id] !== this.shareViewTokens[id]) this.clearRetry(id)
    }
    this.shareViewTokens = shareViewTokens
    this.sessions = next
    this.overview = overview
    if (this.connected && !this.closed) {
      this.sendSubscribe(false)
    }
  }

  updateCursor(sessionId: string, sequence: number): void {
    if (!sessionId || !Number.isSafeInteger(sequence) || sequence < 0) return
    if (Object.hasOwn(this.sessions, sessionId) && sequence > this.sessions[sessionId]) {
      this.sessions[sessionId] = sequence
      // The Controller keeps streaming from this cursor. Progress is not a
      // subscription change, even during a multi-page replay or HTTP catch-up.
      if (this.lastSentSessions && Object.hasOwn(this.lastSentSessions, sessionId)) {
        this.lastSentSessions[sessionId] = sequence
      }
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        socket.close()
      } catch {
        // Ignore close errors during teardown.
      }
    }
    this.lastSentSessions = null
    this.lastSentOverview = null
    if (this.connected) {
      this.connected = false
      this.options.onConnectionChange?.(false)
    }
  }

  private resolveWebSocketConstructor(): WebSocketLikeConstructor | undefined {
    if (this.options.webSocketImpl) return this.options.webSocketImpl
    if (typeof WebSocket === 'function') return WebSocket as unknown as WebSocketLikeConstructor
    return undefined
  }

  private connect(): void {
    if (this.closed) return
    this.clearTimers()

    const Ctor = this.resolveWebSocketConstructor()
    if (typeof Ctor !== 'function') {
      return
    }

    let socket: WebSocketLike
    try {
      socket = new Ctor(this.url)
    } catch {
      this.options.onAttemptFailed?.()
      this.scheduleReconnect()
      return
    }

    this.socket = socket
    let receivedReady = false
    const previousAttempt = this.reconnectAttempt

    socket.onopen = () => {
      if (this.closed || this.socket !== socket) {
        try { socket.close() } catch { /* ignore */ }
      }
    }

    socket.onmessage = (event) => {
      if (this.closed || this.socket !== socket) return
      if (typeof event.data !== 'string') return
      let raw: unknown
      try {
        raw = JSON.parse(event.data)
      } catch {
        return
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
      const frame = raw as Record<string, unknown>
      const type = frame.type
      if (typeof type !== 'string') return

      if (frame.code === 'SUBSCRIPTION_LIMIT') {
        this.reconnectAttempt = previousAttempt
        return
      }

      if (type === 'ready') {
        if (frame.protocolVersion !== 1) return
        receivedReady = true
        this.reconnectAttempt = 0
        this.lastSentSessions = null
        this.lastSentOverview = null
        this.startPing(socket)
        const becameConnected = !this.connected
        this.connected = true
        this.sendSubscribe(true)
        if (becameConnected) {
          this.options.onConnectionChange?.(true)
        }
        return
      }

      if (type === 'session_events') {
        const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : ''
        if (!sessionId || !Object.hasOwn(this.sessions, sessionId) || !Array.isArray(frame.events)) return
        const events: SessionEvent[] = []
        let maxSequence = 0
        for (const item of frame.events) {
          try {
            const parsed = parseEvent(item)
            if (parsed.sessionId !== sessionId) continue
            events.push(parsed)
            if (parsed.sequence > maxSequence) maxSequence = parsed.sequence
          } catch {
            // Skip malformed event items rather than dropping the stream.
          }
        }
        const hasMore = frame.hasMore === true
        this.updateCursor(sessionId, maxSequence)
        this.clearRetry(sessionId)
        // hasMore describes the page. Resubscribing here would replace every
        // pane's live subscription and discard pages already queued for it.
        this.options.onSessionEvents?.({ sessionId, events, hasMore })
        return
      }

      if (type === 'overview_changed') {
        const payload: PlatformStreamOverviewChanged = {}
        if (typeof frame.machines === 'boolean') payload.machines = frame.machines
        if (typeof frame.sessions === 'boolean') payload.sessions = frame.sessions
        if (Array.isArray(frame.hints)) {
          const hints: PlatformStreamHint[] = []
          for (const entry of frame.hints) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
            const rawHint = entry as Record<string, unknown>
            const kind = rawHint.kind
            const id = typeof rawHint.id === 'string' ? rawHint.id.trim() : ''
            const seq = rawHint.seq
            if ((kind === 'case' || kind === 'draft' || kind === 'work_case' || kind === 'work_project' || kind === 'workspace_layout' || kind === 'question' || kind === 'preview_session_personal' || kind === 'preview_session_project') && id && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0) {
              hints.push({ kind, id, seq })
            }
          }
          if (hints.length > 0) payload.hints = hints
        }
        this.options.onOverviewChanged?.(payload)
        return
      }

      if (type === 'session_error') {
        const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : ''
        if (!sessionId) return
        const code = typeof frame.code === 'string' && frame.code ? frame.code : 'STREAM_ERROR'
        const status = typeof frame.status === 'number' && Number.isFinite(frame.status) ? frame.status : 0
        const message = typeof frame.message === 'string' && frame.message ? frame.message : '会话事件流异常，请稍后重试。'
        if ([401, 403, 404, 410].includes(status) || code === 'SHARE_EXPIRED') {
          this.clearRetry(sessionId)
        } else if (Object.hasOwn(this.sessions, sessionId)) {
          this.scheduleRetry(sessionId)
        }
        this.options.onSessionError?.({ sessionId, code, status, message })
        return
      }

      if (type === 'pong') {
        return
      }
    }

    socket.onerror = () => {
      // onclose handles state transition and reconnect backoff.
    }

    socket.onclose = (event) => {
      if (this.socket !== socket) return
      if ((event as CloseEvent)?.reason === 'SUBSCRIPTION_LIMIT') this.reconnectAttempt = previousAttempt
      this.socket = null
      this.clearTimers()
      this.lastSentSessions = null
      this.lastSentOverview = null
      if (this.closed) return
      if (this.connected) {
        this.connected = false
        this.options.onConnectionChange?.(false)
      } else if (!receivedReady) {
        this.options.onAttemptFailed?.()
      }
      this.scheduleReconnect()
    }
  }

  private scheduleRetry(id: string): void {
    const retry = this.retries.get(id) ?? { attempt: 0 }
    if (retry.timer !== undefined) return
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** retry.attempt, RECONNECT_MAX_MS)
    retry.attempt += 1
    retry.timer = setTimeout(() => {
      retry.timer = undefined
      this.sendSubscribe(true)
    }, delay)
    this.retries.set(id, retry)
    if (retry.attempt === 1) this.options.onDegradedChange?.([...this.retries.keys()])
  }

  private clearRetry(id: string): void {
    const retry = this.retries.get(id)
    if (!retry) return
    clearTimeout(retry.timer)
    this.retries.delete(id)
    this.options.onDegradedChange?.([...this.retries.keys()])
  }

  private sendSubscribe(force: boolean): void {
    const socket = this.socket
    if (!socket || socket.readyState !== WS_OPEN) return
    // Subscribe replaces the entire set. Keep healthy sessions and respect each retry deadline.
    const snapshot = { ...this.sessions }
    const tokens: Record<string, string> = {}
    for (const id of Object.keys(snapshot)) {
      if (this.retries.get(id)?.timer !== undefined) delete snapshot[id]
      else if (this.shareViewTokens[id]) tokens[id] = this.shareViewTokens[id]
    }
    if (
      !force &&
      this.lastSentSessions !== null &&
      this.lastSentOverview !== null &&
      sameSubscriptions(snapshot, tokens, this.overview, this.lastSentSessions, this.lastSentTokens, this.lastSentOverview)
    ) {
      return
    }
    try {
      socket.send(
        JSON.stringify({
          type: 'subscribe',
          sessions: snapshot,
          ...(Object.keys(tokens).length ? { shareViewTokens: tokens } : {}),
          overview: this.overview,
        }),
      )
      this.lastSentTokens = tokens
      this.lastSentSessions = snapshot
      this.lastSentOverview = this.overview
    } catch {
      // Socket send error will be followed by close/reconnect.
    }
  }

  private startPing(socket: WebSocketLike): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
    if (this.pingIntervalMs <= 0) return
    this.pingTimer = setInterval(() => {
      if (this.closed || this.socket !== socket || socket.readyState !== WS_OPEN) return
      try {
        socket.send(JSON.stringify({ type: 'ping' }))
      } catch {
        // Ignore transient send error.
      }
    }, this.pingIntervalMs)
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.reconnectAttempt, RECONNECT_MAX_MS)
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private clearTimers(): void {
    for (const retry of this.retries.values()) clearTimeout(retry.timer)
    if (this.retries.size) {
      this.retries.clear()
      this.options.onDegradedChange?.([])
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }
}
