import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import {
  buildPlatformStreamWsUrl,
  PlatformStreamClient,
  type WebSocketLike,
} from './platform-stream'
import type { SessionEvent } from './types'
import { mergeEvents, usePlatform } from './use-platform'

function makeEvent(sessionId: string, sequence: number, text?: string): SessionEvent {
  return {
    eventId: `${sessionId}-${sequence}`,
    sessionId,
    sequence,
    type: 'assistant_delta',
    text: text ?? `${sessionId}:${sequence}`,
    createdAt: '2026-12-10T12:00:00Z',
  }
}

class MockSocket implements WebSocketLike {
  static OPEN = 1
  static instances: MockSocket[] = []

  readyState = 0
  sent: string[] = []
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: ((event: unknown) => void) | null = null

  constructor(readonly url: string) {
    MockSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({})
  }

  open(): void {
    this.readyState = MockSocket.OPEN
    this.onopen?.({})
  }

  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  drop(): void {
    this.readyState = 3
    this.onclose?.({})
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  MockSocket.instances = []
  vi.stubGlobal('WebSocket', MockSocket)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('mergeEvents fast-path and fallback', () => {
  it('returns the exact same reference when incoming is empty', () => {
    const current = [makeEvent('s1', 1), makeEvent('s1', 2)]
    expect(mergeEvents(current, [])).toBe(current)
  })

  it('appends strictly ascending events in O(k) fast path without mutating inputs', () => {
    const current = [makeEvent('s1', 1), makeEvent('s1', 2)]
    const incoming = [makeEvent('s1', 3), makeEvent('s1', 4), makeEvent('s1', 5)]
    const merged = mergeEvents(current, incoming)
    expect(merged).not.toBe(current)
    expect(merged.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5])
    expect(current).toHaveLength(2)

    const fromEmpty = mergeEvents([], incoming)
    expect(fromEmpty).not.toBe(incoming)
    expect(fromEmpty.map((e) => e.sequence)).toEqual([3, 4, 5])
  })

  it('deduplicates overlapping and duplicate incoming sequences', () => {
    const current = [makeEvent('s1', 1, 'old-1'), makeEvent('s1', 2, 'old-2')]
    const mergedOverlap = mergeEvents(current, [makeEvent('s1', 2, 'new-2'), makeEvent('s1', 3, 'new-3')])
    expect(mergedOverlap.map((e) => [e.sequence, e.text])).toEqual([
      [1, 'old-1'],
      [2, 'new-2'],
      [3, 'new-3'],
    ])

    const mergedDuplicateIncoming = mergeEvents(current, [
      makeEvent('s1', 3, 'first-3'),
      makeEvent('s1', 3, 'second-3'),
      makeEvent('s1', 4, 'four'),
    ])
    expect(mergedDuplicateIncoming.map((e) => [e.sequence, e.text])).toEqual([
      [1, 'old-1'],
      [2, 'old-2'],
      [3, 'second-3'],
      [4, 'four'],
    ])
  })

  it('sorts out-of-order incoming batches correctly via fallback path', () => {
    const current = [makeEvent('s1', 2), makeEvent('s1', 5)]
    const incoming = [makeEvent('s1', 4), makeEvent('s1', 1), makeEvent('s1', 6), makeEvent('s1', 3)]
    const merged = mergeEvents(current, incoming)
    expect(merged.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5, 6])
  })
})

describe('PlatformStreamClient', () => {
  it('transforms http/https origins to ws/wss stream endpoints', () => {
    expect(buildPlatformStreamWsUrl('http://127.0.0.1:24002')).toBe('ws://127.0.0.1:24002/api/v1/stream')
    expect(buildPlatformStreamWsUrl('https://agents.example.com')).toBe('wss://agents.example.com/api/v1/stream')
    const api = new PlatformApi('https://agents.example.com')
    expect(api.websocketUrl('/api/v1/stream')).toBe('wss://agents.example.com/api/v1/stream')
  })

  it('subscribes once and receives the full history pushed by the Controller', () => {
    const onConnectionChange = vi.fn()
    const onSessionEvents = vi.fn()
    const client = new PlatformStreamClient('ws://127.0.0.1:24002/api/v1/stream', {
      onConnectionChange,
      onSessionEvents,
    })
    client.setSubscriptions({ s1: 0 }, true)

    expect(MockSocket.instances).toHaveLength(1)
    const socket = MockSocket.instances[0]
    expect(socket.url).toBe('ws://127.0.0.1:24002/api/v1/stream')

    socket.open()
    expect(onConnectionChange).not.toHaveBeenCalled()
    expect(socket.sent).toHaveLength(0)

    socket.receive({ type: 'ready', protocolVersion: 1 })
    expect(onConnectionChange).toHaveBeenCalledWith(true)
    expect(client.isConnected).toBe(true)
    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'subscribe',
      sessions: { s1: 0 },
      overview: true,
    })

    // The server sends each following page without a request from the client.
    socket.receive({
      type: 'session_events',
      sessionId: 's1',
      events: [makeEvent('s1', 1), makeEvent('s1', 2)],
      hasMore: true,
    })
    expect(onSessionEvents).toHaveBeenCalledTimes(1)
    expect(onSessionEvents).toHaveBeenLastCalledWith({
      sessionId: 's1',
      events: [makeEvent('s1', 1), makeEvent('s1', 2)],
      hasMore: true,
    })
    client.setSubscriptions({ s1: 2 }, true)
    expect(socket.sent).toHaveLength(1)

    // Final batch with hasMore: false advances cursor without sending another subscribe
    socket.receive({
      type: 'session_events',
      sessionId: 's1',
      events: [makeEvent('s1', 3)],
      hasMore: false,
    })
    expect(onSessionEvents).toHaveBeenCalledTimes(2)
    client.setSubscriptions({ s1: 3 }, true)
    expect(socket.sent).toHaveLength(1)

    client.close()
    expect(onConnectionChange).toHaveBeenLastCalledWith(false)
    expect(client.isConnected).toBe(false)
  })

  it('keeps split replays independent across a tab change, HTTP progress and reconnect', () => {
    const onSessionEvents = vi.fn()
    const client = new PlatformStreamClient('ws://localhost/stream', { onSessionEvents })
    const token = { shared: 'view-ticket' }
    client.setSubscriptions({ a: 0, shared: 0 }, true, token)
    const socket = MockSocket.instances[0]
    socket.open()
    socket.receive({ type: 'ready', protocolVersion: 1 })
    for (let page = 0; page < 5; page++) {
      for (const id of ['a', 'shared']) {
        const events = Array.from({ length: 200 }, (_, i) => makeEvent(id, page * 200 + i + 1))
        socket.receive({ type: 'session_events', sessionId: id, events, hasMore: true })
      }
    }
    expect(onSessionEvents).toHaveBeenCalledTimes(10)
    client.setSubscriptions({ shared: 1000, a: 1000 }, true, token)
    expect(socket.sent).toHaveLength(1)

    client.setSubscriptions({ shared: 1000, b: 0 }, true, token)
    expect(JSON.parse(socket.sent[1])).toEqual({
      type: 'subscribe', sessions: { shared: 1000, b: 0 }, shareViewTokens: token, overview: true,
    })
    // A page in flight for a removed pane must not repopulate its transcript.
    socket.receive({ type: 'session_events', sessionId: 'a', events: [makeEvent('a', 1001)], hasMore: true })
    expect(onSessionEvents).toHaveBeenCalledTimes(10)
    socket.receive({ type: 'session_events', sessionId: 'shared', events: [makeEvent('shared', 1001)], hasMore: true })
    socket.receive({ type: 'session_events', sessionId: 'b', events: [makeEvent('b', 1)], hasMore: false })
    expect(socket.sent).toHaveLength(2)
    socket.drop()
    client.updateCursor('b', 2)
    client.updateCursor('shared', 800)
    vi.advanceTimersByTime(1000)
    const resumed = MockSocket.instances[1]
    resumed.open()
    resumed.receive({ type: 'ready', protocolVersion: 1 })
    expect(JSON.parse(resumed.sent[0])).toEqual({
      type: 'subscribe', sessions: { shared: 1001, b: 2 }, shareViewTokens: token, overview: true,
    })
    client.close()
  })

  it('uses a new share token immediately even if the prior subscription was backing off', () => {
    const client = new PlatformStreamClient('ws://localhost/stream')
    client.setSubscriptions({ shared: 0 }, true, { shared: 'first' })
    const socket = MockSocket.instances[0]
    socket.open()
    socket.receive({ type: 'ready', protocolVersion: 1 })
    socket.receive({ type: 'session_error', sessionId: 'shared', status: 503 })
    client.setSubscriptions({ shared: 0 }, true, { shared: 'second' })
    expect(JSON.parse(socket.sent[1])).toMatchObject({ sessions: { shared: 0 }, shareViewTokens: { shared: 'second' } })
    vi.advanceTimersByTime(2000)
    expect(socket.sent).toHaveLength(2)
    client.close()
  })

  it('sends dynamic subscription updates and deduplicates unchanged subscriptions', () => {
    const client = new PlatformStreamClient('ws://127.0.0.1:24002/api/v1/stream')
    const socket = MockSocket.instances[0]
    socket.open()
    socket.receive({ type: 'ready', protocolVersion: 1 })
    expect(JSON.parse(socket.sent[0])).toEqual({ type: 'subscribe', sessions: {}, overview: true })

    client.setSubscriptions({ a: 5, b: 0 }, true)
    expect(socket.sent).toHaveLength(2)
    expect(JSON.parse(socket.sent[1])).toEqual({ type: 'subscribe', sessions: { a: 5, b: 0 }, overview: true })

    // Duplicate call with identical subscriptions does not send a redundant frame
    client.setSubscriptions({ b: 0, a: 5 }, true)
    expect(socket.sent).toHaveLength(2)

    // Removing a session sends an updated subscribe frame
    client.setSubscriptions({ a: 5 }, false)
    expect(socket.sent).toHaveLength(3)
    expect(JSON.parse(socket.sent[2])).toEqual({ type: 'subscribe', sessions: { a: 5 }, overview: false })

    client.close()
  })

  it('dispatches overview_changed, session_error, and keepalive ping/pong', () => {
    const onOverviewChanged = vi.fn()
    const onSessionError = vi.fn()
    const client = new PlatformStreamClient('ws://127.0.0.1:24002/api/v1/stream', {
      onOverviewChanged,
      onSessionError,
      pingIntervalMs: 5000,
    })
    const socket = MockSocket.instances[0]
    socket.open()
    socket.receive({ type: 'ready', protocolVersion: 1 })

    socket.receive({ type: 'overview_changed', machines: true, sessions: false })
    expect(onOverviewChanged).toHaveBeenCalledWith({ machines: true, sessions: false })

    socket.receive({
      type: 'session_error',
      sessionId: 'shared_1',
      code: 'NOT_FOUND',
      status: 404,
      message: '会话不可见',
    })
    expect(onSessionError).toHaveBeenCalledWith({
      sessionId: 'shared_1',
      code: 'NOT_FOUND',
      status: 404,
      message: '会话不可见',
    })

    vi.advanceTimersByTime(5000)
    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ type: 'ping' })
    socket.receive({ type: 'pong' })

    client.close()
  })

  it('reconnects with exponential backoff (1s -> 2s -> 4s -> 8s -> 15s cap) and resumes from last cursor', () => {
    const onConnectionChange = vi.fn()
    const client = new PlatformStreamClient('ws://127.0.0.1:24002/api/v1/stream', {
      onConnectionChange,
      pingIntervalMs: 0,
    })
    client.setSubscriptions({ s1: 0 }, true)

    // Initial connection succeeds and advances cursor to 12
    const first = MockSocket.instances[0]
    first.open()
    first.receive({ type: 'ready', protocolVersion: 1 })
    first.receive({ type: 'session_events', sessionId: 's1', events: [makeEvent('s1', 12)], hasMore: false })

    // Disconnect #1 -> wait 1s
    first.drop()
    expect(onConnectionChange).toHaveBeenLastCalledWith(false)
    vi.advanceTimersByTime(999)
    expect(MockSocket.instances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(MockSocket.instances).toHaveLength(2)

    // Disconnect #2 (without ready) -> wait 2s
    MockSocket.instances[1].drop()
    vi.advanceTimersByTime(1999)
    expect(MockSocket.instances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(MockSocket.instances).toHaveLength(3)

    // Disconnect #3 -> wait 4s
    MockSocket.instances[2].drop()
    vi.advanceTimersByTime(3999)
    expect(MockSocket.instances).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(MockSocket.instances).toHaveLength(4)

    // Disconnect #4 -> wait 8s
    MockSocket.instances[3].drop()
    vi.advanceTimersByTime(7999)
    expect(MockSocket.instances).toHaveLength(4)
    vi.advanceTimersByTime(1)
    expect(MockSocket.instances).toHaveLength(5)

    // Disconnect #5 -> capped at 15s (not 16s)
    MockSocket.instances[4].drop()
    vi.advanceTimersByTime(14999)
    expect(MockSocket.instances).toHaveLength(5)
    vi.advanceTimersByTime(1)
    expect(MockSocket.instances).toHaveLength(6)

    // Reconnect succeeds -> resumes from cursor 12 and resets backoff to 1s
    const recovered = MockSocket.instances[5]
    recovered.open()
    recovered.receive({ type: 'ready', protocolVersion: 1 })
    expect(JSON.parse(recovered.sent[0])).toEqual({
      type: 'subscribe',
      sessions: { s1: 12 },
      overview: true,
    })

    // Next drop starts back at 1s
    recovered.drop()
    vi.advanceTimersByTime(1000)
    expect(MockSocket.instances).toHaveLength(7)

    // close() stops any further reconnect attempts
    client.close()
    vi.advanceTimersByTime(60_000)
    expect(MockSocket.instances).toHaveLength(7)
  })

  it('keeps reconnect backoff across ready frames rejected for subscription limits', () => {
    const client = new PlatformStreamClient('ws://localhost/stream')
    for (const delay of [1000, 2000, 4000]) {
      const socket = MockSocket.instances.at(-1)!
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
      socket.receive({ type: 'session_error', sessionId: '', status: 400, code: 'SUBSCRIPTION_LIMIT' })
      socket.drop()
      vi.advanceTimersByTime(delay - 1)
      expect(MockSocket.instances.at(-1)).toBe(socket)
      vi.advanceTimersByTime(1)
      expect(MockSocket.instances.at(-1)).not.toBe(socket)
    }
    client.close()
  })

  it('safely stays idle when WebSocket is unavailable', () => {
    vi.stubGlobal('WebSocket', undefined)
    const onConnectionChange = vi.fn()
    const client = new PlatformStreamClient('ws://127.0.0.1:24002/api/v1/stream', { onConnectionChange })
    expect(client.isConnected).toBe(false)
    expect(onConnectionChange).not.toHaveBeenCalled()
    client.setSubscriptions({ s1: 0 }, true)
    client.close()
  })
})

describe('usePlatform WebSocket integration and HTTP fallback', () => {
  function mockApi(overrides: Partial<PlatformApi> = {}) {
    const machines = vi.fn().mockResolvedValue([])
    const sessions = vi.fn().mockResolvedValue([
      { id: 'a', ownerId: 'user_1', status: 'running', updatedAt: '2026-12-10T12:00:00Z' },
    ])
    const events = vi.fn(async (id: string, after: number) => ({
      events: [makeEvent(id, after + 1)],
      nextSequence: after + 1,
    }))
    const api = {
      origin: 'http://127.0.0.1:24002',
      hasLegacyCredential: false,
      accountVerified: true,
      checkAccountInBackground: vi.fn().mockResolvedValue(undefined),
      currentUser: { id: 'user_1', email: 'u@example.com', name: 'User' },
      websocketUrl: (path: string) => `ws://127.0.0.1:24002${path}`,
      machines,
      sessions,
      events,
      ...overrides,
    } as unknown as PlatformApi
    return { api, machines, sessions, events }
  }

  it('starts at the recent page cursor and preserves live messages during backward pagination and reconnection', async () => {
    const recentEvents = vi.fn()
    const mock = mockApi({ recentEvents })
    mock.sessions.mockResolvedValue([{ id: 'a', ownerId: 'user_1', status: 'running', lastSequence: 33000 }])
    let finish!: () => void
    recentEvents.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ events: [makeEvent('a', 33001)], nextSequence: 33001, hasEarlier: true, partialTurn: true })
    }))
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
      await vi.advanceTimersByTimeAsync(600)
    })
    expect(JSON.parse(socket.sent[0]).sessions).toEqual({})
    expect(mock.events).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(JSON.parse(socket.sent.at(-1)!).sessions).toEqual({ a: 33001 })
    expect(result.current.eventHistoryReady.a).toBe(true)
    expect(result.current.earlierHistoryBySession.a.partialTurn).toBe(true)
    recentEvents.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ events: [makeEvent('a', 33000)], nextSequence: 33000, hasEarlier: true, partialTurn: false })
    }))
    await act(async () => {
      result.current.earlierHistoryBySession.a.load()
      result.current.earlierHistoryBySession.a.load()
    })
    expect(recentEvents).toHaveBeenCalledTimes(2)
    expect(recentEvents).toHaveBeenLastCalledWith('a', 33001, expect.any(AbortSignal))
    await act(async () => {
      socket.receive({ type: 'session_events', sessionId: 'a', events: [makeEvent('a', 33002)] })
      await vi.advanceTimersByTimeAsync(50)
      finish()
    })
    expect(result.current.events.map(event => event.sequence)).toEqual([33000, 33001, 33002])
    expect(result.current.earlierHistoryBySession.a.before).toBe(33000)
    await act(async () => socket.drop())
    expect(mock.events).toHaveBeenCalledWith('a', 33002, expect.any(AbortSignal))
  })

  it('suspends HTTP event polling when WS connects, stretches overview poll to 60s, and refreshes on overview_changed', async () => {
    const mock = mockApi()
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['a']))
    await act(async () => {})

    // Initial overview runs once; HTTP /events waits for 300ms grace period while WS connects
    expect(mock.machines).toHaveBeenCalledTimes(1)
    expect(mock.events).not.toHaveBeenCalled()
    expect(MockSocket.instances).toHaveLength(1)

    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    expect(result.current.streamConnected).toBe(true)
    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'subscribe',
      sessions: { a: 0 },
      overview: true,
    })

    // Receive events over WS
    await act(async () => {
      socket.receive({
        type: 'session_events',
        sessionId: 'a',
        events: [makeEvent('a', 1), makeEvent('a', 2)],
        hasMore: false,
      })
    })
    expect(result.current.events.map((e) => e.sequence)).toEqual([1, 2])
    expect(result.current.eventHistoryReady.a).toBe(true)

    // Advance 10s: neither HTTP /events nor 3s HTTP overview should fire while WS is connected!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(mock.events).not.toHaveBeenCalled()
    expect(mock.machines).toHaveBeenCalledTimes(1)

    // Burst of overview_changed frames: leading sessions-only hits sessions without machines,
    // then trailing machines-only fires after the 150ms debounce without refetching sessions.
    await act(async () => {
      socket.receive({ type: 'overview_changed', sessions: true })
      socket.receive({ type: 'overview_changed', machines: true })
    })
    expect(mock.sessions).toHaveBeenCalledTimes(2)
    expect(mock.machines).toHaveBeenCalledTimes(1)

    // Coalesced trailing refresh fires after 150ms debounce for machines only
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(mock.machines).toHaveBeenCalledTimes(2)
    expect(mock.sessions).toHaveBeenCalledTimes(2)

    // Safety-net overview poll still fires after 60s
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_850)
    })
    expect(mock.machines).toHaveBeenCalledTimes(3)
    expect(mock.sessions).toHaveBeenCalledTimes(3)
  })

  it('publishes interleaved live deltas together on a fixed deadline without delaying initial history', async () => {
    const mock = mockApi()
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['a', 'b']))
    await act(async () => {})
    const socket = MockSocket.instances[0]
    const receive = (sessionId: string, sequence: number, hasMore = false) => socket.receive({
      type: 'session_events', sessionId, events: [makeEvent(sessionId, sequence)], hasMore,
    })
    act(() => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
      receive('a', 1, true)
      receive('b', 1)
    })
    expect(result.current.eventHistoryReady).toEqual({ a: false, b: true })
    act(() => receive('a', 2))
    const previous = result.current
    expect(previous.eventHistoryReady.a).toBe(true)
    expect(previous.events).toHaveLength(2)
    act(() => receive('a', 3))
    act(() => vi.advanceTimersByTime(20))
    act(() => receive('b', 2))
    act(() => receive('a', 4))
    expect(result.current).toBe(previous)
    act(() => vi.advanceTimersByTime(12))
    expect(result.current.events.map(event => event.sequence)).toEqual([1, 2, 3, 4])
    expect(result.current.eventsBySession.b.map(event => event.sequence)).toEqual([1, 2])
    expect(result.current.eventHistoryReady).toBe(previous.eventHistoryReady)
    expect(result.current.eventErrors).toBe(previous.eventErrors)
    // A stalled timer (such as a throttled background tab) must not grow the queue indefinitely.
    act(() => socket.receive({
      type: 'session_events', sessionId: 'b',
      events: Array.from({ length: 256 }, (_, i) => makeEvent('b', i + 3)),
    }))
    expect(result.current.eventsBySession.b).toHaveLength(258)
  })

  it('delivers queued deltas before urgent events and drains accepted output when paused', async () => {
    const mock = mockApi()
    const { result, rerender } = renderHook(paused => usePlatform(mock.api, 'a', ['a'], paused), { initialProps: false })
    await act(async () => {})
    const socket = MockSocket.instances[0]
    const receive = (event: SessionEvent) => socket.receive({ type: 'session_events', sessionId: 'a', events: [event] })
    act(() => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
      receive(makeEvent('a', 1))
    })
    act(() => receive(makeEvent('a', 2)))
    act(() => receive({ ...makeEvent('a', 3), type: 'permission_request' }))
    expect(result.current.events.map(event => event.sequence)).toEqual([1, 2, 3])
    act(() => receive(makeEvent('a', 4)))
    await act(async () => receive({ ...makeEvent('a', 5), type: 'status', data: { status: 'idle' } }))
    expect(result.current.events.map(event => event.sequence)).toEqual([1, 2, 3, 4, 5])
    expect(mock.sessions).toHaveBeenCalledTimes(2)
    act(() => receive(makeEvent('a', 6)))
    rerender(true)
    expect(result.current.events.at(-1)?.sequence).toBe(6)
    const paused = result.current
    act(() => vi.advanceTimersByTime(100))
    expect(result.current).toBe(paused)
  })

  it('falls back to HTTP polling from the latest WS cursor on disconnect and hydrates if WS is slow (>300ms)', async () => {
    const mock = mockApi()
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['a']))
    await act(async () => {})

    // WS doesn't send ready within 300ms -> HTTP hydration fires so first paint isn't delayed
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(mock.events).toHaveBeenCalledWith('a', 0, expect.any(AbortSignal))
    expect(result.current.events.map((e) => e.sequence)).toEqual([1])

    // WS finally connects -> subscribes starting from HTTP-hydrated cursor (1) and suspends HTTP polling
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'subscribe',
      sessions: { a: 1 },
      overview: true,
    })

    const callsBeforeWs = mock.events.mock.calls.length
    await act(async () => {
      socket.receive({
        type: 'session_events',
        sessionId: 'a',
        events: [makeEvent('a', 2), makeEvent('a', 3)],
        hasMore: false,
      })
      await vi.advanceTimersByTimeAsync(2000)
    })
    expect(mock.events).toHaveBeenCalledTimes(callsBeforeWs)
    expect(result.current.events.map((e) => e.sequence)).toEqual([1, 2, 3])

    // WS drops during a batch. HTTP resumes from the received cursor, preserving the unpublished event.
    act(() => socket.receive({ type: 'session_events', sessionId: 'a', events: [makeEvent('a', 4)] }))
    expect(result.current.events).toHaveLength(3)
    await act(async () => {
      socket.drop()
    })
    expect(mock.api.checkAccountInBackground).toHaveBeenCalledOnce()
    expect(mock.events.mock.calls.at(-1)?.slice(0, 2)).toEqual(['a', 4])
    expect(result.current.events.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5])
  })

  it('polls only the failed session, retries with backoff and stops polling after WS recovery', async () => {
    const mock = mockApi()
    renderHook(() => usePlatform(mock.api, 'a', ['a', 'b']))
    await act(async () => {})
    const socket = MockSocket.instances[0]
    const fail = () => socket.receive({ type: 'session_error', sessionId: 'a', status: 503 })
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    await act(async () => { fail() })
    expect(mock.events).toHaveBeenCalledExactlyOnceWith('a', 0, expect.any(AbortSignal))
    act(() => vi.advanceTimersByTime(999))
    expect(socket.sent).toHaveLength(1)
    act(() => vi.advanceTimersByTime(1))
    expect(JSON.parse(socket.sent[1]).sessions).toEqual({ a: 1, b: 0 })
    act(fail)
    act(() => vi.advanceTimersByTime(1999))
    expect(socket.sent).toHaveLength(2)
    expect(mock.events).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(socket.sent).toHaveLength(3)
    expect(mock.events).toHaveBeenCalledTimes(2)
    act(() => socket.receive({ type: 'session_events', sessionId: 'a', events: [makeEvent('a', 3)] }))
    act(() => vi.advanceTimersByTime(6000))
    expect(mock.events).toHaveBeenCalledTimes(2)
  })

  it('keeps focused, visible and most recently updated sessions within the 32-slot limit', async () => {
    const ids = Array.from({ length: 33 }, (_, i) => 's' + i)
    const mock = mockApi()
    mock.sessions.mockResolvedValue(ids.map((id, i) => ({ id, updatedAt: new Date(i * 1000).toISOString() })))
    const { result, rerender } = renderHook(selected => usePlatform(mock.api, selected, ids, false, ['s1']), { initialProps: 's0' })
    await act(async () => {})
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    const sessions = JSON.parse(socket.sent[0]).sessions
    expect(Object.keys(sessions)).toHaveLength(32)
    expect(sessions).toMatchObject({ s0: 0, s1: 0, s32: 0 })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(mock.events).toHaveBeenCalledExactlyOnceWith('s2', 0, expect.any(AbortSignal))
    act(() => socket.receive({ type: 'session_events', sessionId: 's0', events: [makeEvent('s0', 1)] }))
    act(() => socket.receive({ type: 'session_events', sessionId: 's0', events: [makeEvent('s0', 2)] }))
    expect(result.current.events).toHaveLength(1)
    await act(async () => rerender('s2'))
    expect(JSON.parse(socket.sent.at(-1)!).sessions).toMatchObject({ s2: 1 })
    expect(mock.events).toHaveBeenLastCalledWith('s0', 2, expect.any(AbortSignal))
    expect(result.current.eventsBySession.s0.map(event => event.sequence)).toEqual([1, 2, 3])
  })

  it('triggers onShareExpired on 403/404 session_error for a shared session and skips WS for legacy credentials', async () => {
    const onShareExpired = vi.fn()
    const mock = mockApi({
      getShareViewToken: id => id === 'shared_1' ? 'view-ticket' : undefined,
      sessions: vi.fn().mockResolvedValue([
        { id: 'shared_1', ownerId: 'user_other', status: 'idle', updatedAt: '2026-12-10T12:00:00Z' },
      ]) as unknown as PlatformApi['sessions'],
    })
    const { result } = renderHook(() =>
      usePlatform(mock.api, 'shared_1', ['shared_1'], false, ['shared_1'], {
        readySharedSessionIds: ['shared_1'],
        onShareExpired,
      }),
    )
    await act(async () => {})
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
      socket.receive({
        type: 'session_events',
        sessionId: 'shared_1',
        events: [makeEvent('shared_1', 1)],
        hasMore: false,
      })
    })
    expect(result.current.events).toHaveLength(1)
    expect(JSON.parse(socket.sent[0]).shareViewTokens).toEqual({ shared_1: 'view-ticket' })

    // An already queued delta must never re-create a revoked transcript.
    act(() => socket.receive({ type: 'session_events', sessionId: 'shared_1', events: [makeEvent('shared_1', 2)] }))
    expect(result.current.events).toHaveLength(1)
    await act(async () => {
      socket.receive({
        type: 'session_error',
        sessionId: 'shared_1',
        code: 'FORBIDDEN',
        status: 403,
        message: '分享已失效',
      })
    })
    act(() => vi.advanceTimersByTime(3000))
    expect(socket.sent).toHaveLength(1)
    expect(mock.events).not.toHaveBeenCalled()
    expect(onShareExpired).toHaveBeenCalledWith('shared_1')
    expect(result.current.events).toEqual([])
    expect(result.current.eventError).toBe('分享已失效')

    // Legacy admin token skips WS completely and polls via HTTP immediately
    MockSocket.instances = []
    const legacy = mockApi({ hasLegacyCredential: true })
    renderHook(() => usePlatform(legacy.api, 'a', ['a']))
    await act(async () => {})
    expect(MockSocket.instances).toHaveLength(0)
    expect(legacy.events).toHaveBeenCalledWith('a', 0, expect.any(AbortSignal))
  })

  it('fetches only the changed endpoint(s) for overview_changed masks and coalesces within debounce window', async () => {
    const mock = mockApi()
    renderHook(() => usePlatform(mock.api, 'a', ['a']))
    await act(async () => {})
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    const initialMachinesCalls = mock.machines.mock.calls.length
    const initialSessionsCalls = mock.sessions.mock.calls.length

    // Advance past leading-edge debounce window, then send sessions-only change
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
      socket.receive({ type: 'overview_changed', machines: false, sessions: true })
    })
    expect(mock.sessions).toHaveBeenCalledTimes(initialSessionsCalls + 1)
    expect(mock.machines).toHaveBeenCalledTimes(initialMachinesCalls)

    // Advance past debounce window, then send machines-only change
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
      socket.receive({ type: 'overview_changed', machines: true, sessions: false })
    })
    expect(mock.machines).toHaveBeenCalledTimes(initialMachinesCalls + 1)
    expect(mock.sessions).toHaveBeenCalledTimes(initialSessionsCalls + 1)

    // Within 150ms debounce window, merge separate sessions + machines frames into one combined refresh
    await act(async () => {
      socket.receive({ type: 'overview_changed', machines: false, sessions: true })
      socket.receive({ type: 'overview_changed', machines: true, sessions: false })
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mock.machines).toHaveBeenCalledTimes(initialMachinesCalls + 2)
    expect(mock.sessions).toHaveBeenCalledTimes(initialSessionsCalls + 2)
  })

  it('coalesces overview_changed.hints by kind+id within debounce window without refetching machines/sessions and signals reconnect', async () => {
    const mock = mockApi()
    const onOverviewHints = vi.fn()
    const onStreamReconnect = vi.fn()
    renderHook(() =>
      usePlatform(mock.api, 'a', ['a'], false, undefined, {
        onOverviewHints,
        onStreamReconnect,
      }),
    )
    await act(async () => {})
    const socket = MockSocket.instances[0]
    await act(async () => {
      socket.open()
      socket.receive({ type: 'ready', protocolVersion: 1 })
    })
    const machinesBefore = mock.machines.mock.calls.length
    const sessionsBefore = mock.sessions.mock.calls.length

    await act(async () => {
      socket.receive({
        type: 'overview_changed',
        machines: false,
        sessions: false,
        hints: [
          { kind: 'case', id: 'case_1', seq: 4 },
          { kind: 'draft', id: 'draft_1', seq: 1 },
            { kind: 'workspace_layout', id: 'user-1', seq: 9 },
        ],
      })
      socket.receive({
        type: 'overview_changed',
        machines: false,
        sessions: false,
        hints: [
          { kind: 'case', id: 'case_1', seq: 7 },
          { kind: 'case', id: 'case_1', seq: 5 },
        ],
      })
      await vi.advanceTimersByTimeAsync(200)
    })

    expect(mock.machines).toHaveBeenCalledTimes(machinesBefore)
    expect(mock.sessions).toHaveBeenCalledTimes(sessionsBefore)
    expect(onOverviewHints).toHaveBeenCalledTimes(1)
    expect(onOverviewHints).toHaveBeenCalledWith([
      { kind: 'case', id: 'case_1', seq: 7 },
      { kind: 'draft', id: 'draft_1', seq: 1 },
        { kind: 'workspace_layout', id: 'user-1', seq: 9 },
    ])

    // Simulate reconnect
    await act(async () => {
      socket.close()
      await vi.advanceTimersByTimeAsync(1100)
    })
    const reconnected = MockSocket.instances[1]
    expect(reconnected).toBeDefined()
    await act(async () => {
      reconnected.open()
      reconnected.receive({ type: 'ready', protocolVersion: 1 })
    })
    expect(onStreamReconnect).toHaveBeenCalledTimes(1)
  })
})
