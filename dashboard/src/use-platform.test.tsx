import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { ApiError } from './api'
import type { SessionEvent } from './types'
import { mergeEvents, sessionEventPollDelay, usePlatform } from './use-platform'

function event(id: string, sequence: number): SessionEvent {
  return { eventId: `${id}-${sequence}`, sessionId: id, sequence, type: 'assistant_delta', text: `${id}:${sequence}`, createdAt: '2026-11-27T12:00:00Z' }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function platform() {
  const machines = vi.fn().mockResolvedValue([])
  const sessions = vi.fn().mockResolvedValue([])
  const events = vi.fn(async (id: string, after: number) => ({ events: [event(id, id === 'a' ? 10 : 2)], nextSequence: id === 'a' ? Math.max(after, 10) : Math.max(after, 2) }))
  return { api: { machines, sessions, events } as unknown as PlatformApi, machines, sessions, events }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('workspace session runtime', () => {
  function longSessions(...ids: string[]) {
    const mock = platform()
    mock.sessions.mockResolvedValue(ids.map(id => ({ id, ownerId: 'u', status: 'idle', updatedAt: '2026-12-12T10:00:00Z', lastSequence: 2000 })))
    mock.events.mockImplementation(async (_, after) => ({ events: [], nextSequence: after }))
    const recent = vi.fn<PlatformApi['recentEvents']>()
    Object.assign(mock.api, { currentUser: { id: 'u' }, recentEvents: recent })
    return { ...mock, recent }
  }

  function tail(id: string, sequence: number) {
    return { events: [event(id, sequence)], nextSequence: sequence, hasEarlier: true, partialTurn: false }
  }

  it('hydrates two foreground splits independently before background tabs and reuses their in-memory history', async () => {
    const mock = longSessions('a', 'b', 'c')
    const pending = deferred<ReturnType<typeof tail>>()
    mock.recent.mockImplementation(async id => id === 'b' ? pending.promise : tail(id, 2000))
    const { result, rerender } = renderHook(id => usePlatform(mock.api, id, ['c', 'a', 'b'], false, ['a', 'b']), { initialProps: 'a' })
    await act(async () => {})
    expect(mock.recent.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
    expect(result.current.eventHistoryReady.a).toBe(true)
    expect(mock.events.mock.calls.map(([id, after]) => [id, after])).toEqual([['a', 2000]])
    await act(async () => pending.resolve(tail('b', 2002)))
    expect(mock.recent.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c'])
    expect(mock.events).toHaveBeenCalledWith('b', 2002, expect.any(AbortSignal))
    rerender('b')
    rerender('a')
    expect(mock.recent).toHaveBeenCalledTimes(3)
    expect(result.current.events).toEqual([event('a', 2000)])
  })

  it('does not starve other sessions when a visible history request is in backoff', async () => {
    const mock = longSessions('a', 'b')
    mock.recent.mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValueOnce(tail('b', 2000))
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['b'], false, ['a']))
    await act(async () => {})
    expect(mock.recent.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
    expect(result.current.eventHistoryReady.b).toBe(true)
    expect(result.current.eventError).toBe('暂时不可用')
  })

  it('retries initial failures without requesting a full replay and falls back for old controllers only', async () => {
    const mock = longSessions('a')
    mock.recent.mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(null)
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    expect(result.current.eventError).toBe('网络中断')
    expect(mock.events).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mock.events).toHaveBeenCalledWith('a', 0, expect.any(AbortSignal))
    await act(async () => {})
    expect(result.current.eventHistoryReady.a).toBe(true)
  })

  it('fills only as far back as the missing pending request and keeps an older-page error separate', async () => {
    const mock = longSessions('a')
    mock.recent.mockResolvedValueOnce({ ...tail('a', 2000), pendingRequestIds: ['p'] })
      .mockResolvedValueOnce({ ...tail('a', 1999), events: [{ ...event('a', 1999), type: 'permission_request', data: { requestId: 'p' } }] })
      .mockRejectedValueOnce(new Error('读取失败'))
      .mockRejectedValueOnce(new ApiError('已撤销', 410, 'SHARE_EXPIRED'))
    const expired = vi.fn()
    const { result } = renderHook(() => usePlatform(mock.api, 'a', [], false, undefined, { onShareExpired: expired }))
    await act(async () => {})
    expect(mock.recent).toHaveBeenCalledTimes(2)
    expect(result.current.events.map(e => e.sequence)).toEqual([1999, 2000])
    await act(async () => result.current.earlierHistoryBySession.a.load())
    expect(result.current.earlierHistoryBySession.a.error).toBe('读取失败')
    expect(result.current.eventError).toBeNull()
    await act(async () => result.current.earlierHistoryBySession.a.load())
    expect(expired).toHaveBeenCalledWith('a')
    expect(result.current.events).toEqual([])
    expect(result.current.earlierHistoryBySession.a).toBeUndefined()
  })

  it('discards an in-flight history response from a previous identity', async () => {
    const old = longSessions('a')
    const current = longSessions('a')
    const pending = deferred<ReturnType<typeof tail>>()
    old.recent.mockReturnValue(pending.promise)
    current.recent.mockResolvedValue(tail('a', 2001))
    const { result, rerender } = renderHook(api => usePlatform(api, 'a'), { initialProps: old.api })
    await act(async () => {})
    rerender(current.api)
    await act(async () => pending.resolve(tail('a', 2000)))
    expect(old.recent.mock.calls[0][2]?.aborted).toBe(true)
    expect(result.current.events).toEqual([event('a', 2001)])
  })

  it('only changes the transcript map when a sibling streams and preserves it across empty-page recovery', async () => {
    const mock = platform()
    mock.events.mockImplementation(async (id, after) => {
      if (id === 'a' && after) return { events: [], nextSequence: after }
      return { events: [event(id, after + 1)], nextSequence: after + 1 }
    })
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['a', 'b']))
    await act(async () => {})
    const first = result.current
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    const second = result.current
    expect(second.eventsBySession.b).toHaveLength(2)
    expect(second.eventsBySession.a).toBe(first.eventsBySession.a)
    expect(second.eventHistoryReady).toBe(first.eventHistoryReady)
    expect(second.eventErrors).toBe(first.eventErrors)
    mock.events.mockImplementation(async (id, after) => {
      if (id === 'b') throw new Error('offline')
      return { events: [], nextSequence: after }
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current.eventErrors.b).toBe('offline')
    mock.events.mockImplementation(async (_id, after) => ({ events: [], nextSequence: after }))
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(result.current.eventErrors.b).toBeNull()
    expect(result.current.eventsBySession).toBe(second.eventsBySession)
    expect(result.current.eventHistoryReady).toBe(second.eventHistoryReady)
  })

  it('retains empty event pages by reference rather than reparsing an unchanged transcript', async () => {
    const mock = platform()
    mock.events.mockImplementation(async (id, after) => after ? { events: [], nextSequence: after } : { events: [event(id, 1)], nextSequence: 1 })
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    const events = result.current.events
    const bySession = result.current.eventsBySession
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current.events).toBe(events)
    expect(result.current.eventsBySession).toBe(bySession)
    expect(mergeEvents(events, [])).toBe(events)
  })

  it('bounds four visible live panes, deduplicates split sessions and keeps hidden unread subscriptions cold', async () => {
    const mock = platform()
    mock.sessions.mockResolvedValue(['a', 'b', 'c', 'd', 'hidden'].map(id => ({ id, status: 'running', updatedAt: '2026-11-30T00:00:00Z' })))
    mock.events.mockImplementation(async (_id, after) => ({ events: [], nextSequence: after }))
    const { result } = renderHook(() => usePlatform(mock.api, 'a', ['a', 'b', 'c', 'd', 'a', 'hidden'], false, ['a', 'b', 'c', 'd', 'a']))
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const initial = mock.events.mock.calls.length
    const initialHidden = mock.events.mock.calls.filter(([id]) => id === 'hidden').length
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    // A visible focused session is <=4 event polls/s, siblings <=2/s. Each
    // production event GET also has one auth/me guard; this is <=40 GETs/2s.
    expect(mock.events.mock.calls.length - initial).toBeLessThanOrEqual(20)
    expect(mock.events.mock.calls.filter(([id]) => id === 'hidden')).toHaveLength(initialHidden)
    expect(result.current.eventHistoryReady.a).toBe(true)
    expect(sessionEventPollDelay(0, true, true, 0)).toBe(250)
    expect(sessionEventPollDelay(0, true, true, 0, false)).toBe(500)
    expect(sessionEventPollDelay(0, true, true, 4000)).toBe(750)
    expect(sessionEventPollDelay(0, false, true, 0)).toBe(3000)
    expect(sessionEventPollDelay(100, false, false, 0)).toBe(20)
  })

  it('publishes the terminal event batch and refreshes confirmed session state immediately', async () => {
    const mock = platform()
    mock.sessions.mockResolvedValueOnce([{ id: 'a', status: 'running', updatedAt: '2026-11-30T00:00:00Z' }]).mockResolvedValue([{ id: 'a', status: 'idle', updatedAt: '2026-11-30T00:00:01Z' }])
    const final = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    mock.events.mockImplementation(async (id, after) => after ? final.promise : { events: [{ ...event(id, 1), type: 'status', data: { status: 'running' } }], nextSequence: 1 })
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    await act(async () => { final.resolve({ events: [event('a', 2), { ...event('a', 3), type: 'status', data: { status: 'idle' } }], nextSequence: 3 }) })
    expect(result.current.events.map(item => item.sequence)).toEqual([1, 2, 3])
    expect(result.current.sessions[0].status).toBe('idle')
    expect(mock.sessions).toHaveBeenCalledTimes(2)
  })

  it('backs off transient stream errors without overlapping retries or losing loaded output', async () => {
    const mock = platform()
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    mock.events.mockRejectedValue(new Error('Synthetic offline'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    const failed = mock.events.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mock.events).toHaveBeenCalledTimes(failed + 1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5999) })
    expect(mock.events).toHaveBeenCalledTimes(failed + 1)
    expect(result.current.events).toHaveLength(1)
    expect(result.current.eventError).toBe('Synthetic offline')
  })

  it('lets a fresh terminal overview cool an in-flight worker without needing another status event', async () => {
    const mock = platform()
    mock.sessions.mockResolvedValue([{ id: 'a', status: 'running', updatedAt: '2026-11-30T00:00:00Z' }])
    mock.events.mockImplementation(async (id, after) => after === 0 ? { events: [event(id, 1)], nextSequence: 1 } : after === 1 ? { events: [{ ...event(id, 2), type: 'status', data: { status: 'running' } }], nextSequence: 2 } : { events: [], nextSequence: after })
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(result.current.events.at(-1)?.sequence).toBe(2)
    const held = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    mock.events.mockImplementationOnce(() => held.promise)
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    mock.sessions.mockResolvedValue([{ id: 'a', status: 'error', updatedAt: '2026-11-30T00:00:00Z' }])
    await act(async () => { await result.current.refresh() })
    expect(result.current.sessions[0].status).toBe('error')
    await act(async () => { held.resolve({ events: [], nextSequence: 2 }) })
    const calls = mock.events.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(999) })
    expect(mock.events).toHaveBeenCalledTimes(calls)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(mock.events).toHaveBeenCalledTimes(calls + 1)
  })

  it('warms a new running event before its overview and queues foreground wake behind an in-flight read', async () => {
    const mock = platform()
    const oldOverview = deferred<never[]>()
    mock.sessions.mockResolvedValueOnce([{ id: 'a', status: 'idle', updatedAt: '2026-11-30T00:00:00Z' }]).mockImplementationOnce(() => oldOverview.promise).mockResolvedValue([{ id: 'a', status: 'running', updatedAt: '2026-11-30T00:00:00Z' }])
    mock.events.mockImplementation(async (_id, after) => ({ events: [], nextSequence: after }))
    const { result, rerender } = renderHook(({ foreground }) => usePlatform(mock.api, 'a', ['a'], false, foreground), { initialProps: { foreground: [] as string[] } })
    await act(async () => {})
    const incoming = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    mock.events.mockImplementationOnce(() => incoming.promise)
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    rerender({ foreground: ['a'] })
    await act(async () => { incoming.resolve({ events: [{ ...event('a', 1), type: 'status', data: { status: 'running' } }], nextSequence: 1 }) })
    const followup = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    mock.events.mockImplementationOnce(() => followup.promise)
    const calls = mock.events.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(249) })
    expect(mock.events).toHaveBeenCalledTimes(calls)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(mock.events).toHaveBeenCalledTimes(calls + 1)
    await act(async () => { await result.current.refresh() })
    expect(mock.events).toHaveBeenCalledTimes(calls + 1)
    await act(async () => { followup.resolve({ events: [], nextSequence: 1 }); await vi.advanceTimersByTimeAsync(0) })
    expect(mock.events).toHaveBeenCalledTimes(calls + 2)
    await act(async () => { oldOverview.resolve([]) })
    expect(result.current.sessions[0].status).toBe('running')
  })

  it('does not let an older overlapping overview response undo a newer confirmed state', async () => {
    const mock = platform()
    const older = deferred<never[]>()
    mock.sessions.mockResolvedValueOnce([{ id: 'a', status: 'idle', updatedAt: '2026-11-30T00:00:00Z' }]).mockImplementationOnce(() => older.promise).mockResolvedValue([{ id: 'a', status: 'running', updatedAt: '2026-11-30T00:00:00Z' }])
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    let late!: ReturnType<typeof result.current.refresh>
    await act(async () => { late = result.current.refresh(); await result.current.refresh() })
    expect(result.current.sessions[0].status).toBe('running')
    await act(async () => { older.resolve([]); await late })
    expect(result.current.sessions[0].status).toBe('running')
  })

  it('does not treat paginated historical statuses as live cadence overrides', async () => {
    const mock = platform()
    mock.sessions.mockResolvedValue([{ id: 'a', status: 'running', updatedAt: '2026-11-30T00:00:00Z' }])
    const history = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    mock.events.mockImplementation(async (id, after) => after === 0 ? history.promise : after === 100 ? { events: [{ ...event(id, 101), type: 'status', data: { status: 'idle' } }], nextSequence: 101 } : { events: [], nextSequence: after })
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    await act(async () => { history.resolve({ events: Array.from({ length: 100 }, (_, index) => ({ ...event('a', index + 1), type: 'status', data: { status: 'idle' } })), nextSequence: 100 }); await vi.advanceTimersByTimeAsync(20) })
    expect(result.current.eventHistoryReady.a).toBe(true)
    expect(mock.sessions).toHaveBeenCalledTimes(2)
    const calls = mock.events.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(mock.events).toHaveBeenCalledTimes(calls + 1)
  })

  it('shares one event poll per session, preserves independent cursors, and retains hidden tab history', async () => {
    const mock = platform()
    const { result, rerender } = renderHook(({ ids }) => usePlatform(mock.api, 'a', ids), { initialProps: { ids: ['a', 'b', 'b'] } })
    await act(async () => {})
    expect(mock.events.mock.calls.map(([id, after]) => [id, after])).toEqual([['a', 0], ['b', 0]])
    expect(result.current.eventsBySession.a.map((item) => item.sequence)).toEqual([10])
    expect(result.current.eventsBySession.b.map((item) => item.sequence)).toEqual([2])
    rerender({ ids: ['a'] })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(mock.events.mock.calls.map(([id, after]) => [id, after])).toEqual([['a', 0], ['b', 0], ['a', 10]])
    rerender({ ids: ['b', 'a'] })
    await act(async () => {})
    expect(mock.events.mock.calls.at(-1)?.slice(0, 2)).toEqual(['b', 2])
    expect(result.current.eventsBySession.a).toHaveLength(1)
    expect(result.current.eventsBySession.b).toHaveLength(1)
    expect(result.current.events).toEqual(result.current.eventsBySession.a)
  })

  it('locks only the affected session and keeps failed operations separate', async () => {
    const mock = platform()
    const { result } = renderHook(() => usePlatform(mock.api, null, ['a', 'b']))
    await act(async () => {})
    const a = deferred<void>()
    const b = deferred<void>()
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    const duplicate = vi.fn()
    await act(async () => {
      first = result.current.runSession('a', () => a.promise)
      second = result.current.runSession('b', () => b.promise)
      expect(await result.current.runSession('a', duplicate)).toBe(false)
    })
    expect(duplicate).not.toHaveBeenCalled()
    expect(result.current.busyBySession).toEqual({ a: true, b: true })
    await act(async () => { b.reject(new Error('b failed')); expect(await second).toBe(false) })
    expect(result.current.busyBySession).toEqual({ a: true, b: false })
    expect(result.current.sessionErrors.b).toBe('b failed')
    expect(result.current.sessionErrors.a).toBeNull()
    await act(async () => { a.resolve(); expect(await first).toBe(true) })
    expect(result.current.busyBySession.a).toBe(false)
    expect(mock.machines).toHaveBeenCalledTimes(2)
  })

  it('discards old connection events and action errors and restarts cursors at zero', async () => {
    const old = platform()
    const next = platform()
    const oldPage = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    old.events.mockImplementation(() => oldPage.promise)
    const { result, rerender } = renderHook(({ api }) => usePlatform(api, 'a', ['a']), { initialProps: { api: old.api } })
    await act(async () => {})
    const oldAction = deferred<void>()
    let action!: Promise<boolean>
    await act(async () => { action = result.current.runSession('a', () => oldAction.promise) })
    rerender({ api: next.api })
    await act(async () => {})
    expect(next.events.mock.calls[0].slice(0, 2)).toEqual(['a', 0])
    expect(result.current.busyBySession).toEqual({})
    await act(async () => {
      oldPage.resolve({ events: [event('a', 999)], nextSequence: 999 })
      oldAction.reject(new Error('old failure'))
      expect(await action).toBe(false)
    })
    expect(result.current.events.map((item) => item.sequence)).toEqual([10])
    expect(result.current.sessionErrors).toEqual({})
    expect(old.machines).toHaveBeenCalledTimes(1)
  })

  it('reports a failed refresh as submitted rather than encouraging a duplicate action', async () => {
    const mock = platform()
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    mock.machines.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { expect(await result.current.runSession('a', async () => {})).toBe(true) })
    expect(result.current.sessionErrors.a).toBe('操作已提交，状态刷新失败：offline')
    expect(result.current.busyBySession.a).toBe(false)
  })

  it.each(['operation', 'refresh'] as const)('rejects a late successful receipt after the connection changes during %s', async (phase) => {
    const old = platform()
    const next = platform()
    const { result, rerender } = renderHook(({ api }) => usePlatform(api, 'a'), { initialProps: { api: old.api } })
    await act(async () => {})
    const operation = deferred<void>()
    const refresh = deferred<never[]>()
    if (phase === 'refresh') old.machines.mockReturnValueOnce(refresh.promise)
    let receipt!: Promise<boolean>
    await act(async () => {
      receipt = result.current.runSession('a', () => operation.promise)
      if (phase === 'refresh') operation.resolve()
    })
    rerender({ api: next.api })
    await act(async () => {})
    await act(async () => {
      operation.resolve()
      refresh.resolve([])
      expect(await receipt).toBe(false)
    })
    expect(result.current.busyBySession).toEqual({})
    expect(result.current.sessionErrors).toEqual({})
    expect(old.machines).toHaveBeenCalledTimes(phase === 'refresh' ? 2 : 1)
  })

  it('clears old-account streams and receipts when identity changes on the same API object', async () => {
    const mock = platform()
    let epoch = 1
    const listeners = new Set<() => void>()
    Object.defineProperty(mock.api, 'identityVersion', { get: () => epoch })
    Object.defineProperty(mock.api, 'subscribeIdentity', { value: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) } })
    const late = deferred<{ events: SessionEvent[]; nextSequence: number }>()
    const pendingAction = deferred<void>()
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    expect(result.current.events).toHaveLength(1)
    mock.events.mockImplementationOnce(() => late.promise)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    let receipt!: Promise<boolean>
    await act(async () => { receipt = result.current.runSession('a', () => pendingAction.promise) })
    await act(async () => { epoch++; for (const listener of listeners) listener() })
    expect(result.current.identityVersion).toBe(2)
    expect(result.current.busyBySession).toEqual({})
    expect(mock.events.mock.calls.at(-1)?.slice(0, 2)).toEqual(['a', 0])
    await act(async () => {
      late.resolve({ events: [event('a', 999)], nextSequence: 999 })
      pendingAction.resolve()
      expect(await receipt).toBe(false)
    })
    expect(result.current.events.map(item => item.sequence)).toEqual([10])
    expect(result.current.sessionErrors).toEqual({})
  })

  it('removes a denied session transcript and restarts from zero if access returns', async () => {
    const mock = platform()
    const { result } = renderHook(() => usePlatform(mock.api, 'a'))
    await act(async () => {})
    expect(result.current.events).toHaveLength(1)
    mock.events.mockRejectedValueOnce(new ApiError('会话不可见', 404, 'NOT_FOUND'))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(result.current.events).toEqual([])
    expect(result.current.eventError).toBe('会话不可见')
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(mock.events.mock.calls.at(-1)?.slice(0, 2)).toEqual(['a', 0])
    expect(result.current.events).toHaveLength(1)
    expect(result.current.eventError).toBeNull()
  })

  it('defers collaborator shared-session event polling until open-share is ready and stops polling on 410 SHARE_EXPIRED', async () => {
    const mock = platform()
    Object.defineProperty(mock.api, 'currentUser', { value: { id: 'user_bob', email: 'bob@example.com', name: 'Bob' } })
    Object.defineProperty(mock.api, 'hasLegacyCredential', { value: false })
    mock.sessions.mockResolvedValue([
      { id: 'own_1', ownerId: 'user_bob', status: 'idle', updatedAt: '2026-12-03T10:00:00Z' },
      { id: 'shared_1', ownerId: 'user_alice', status: 'idle', updatedAt: '2026-12-03T10:01:00Z' },
    ])
    const onShareExpired = vi.fn()

    const { result, rerender } = renderHook(
      ({ ready }: { ready: string[] }) =>
        usePlatform(mock.api, 'shared_1', ['own_1', 'shared_1'], false, ['shared_1'], {
          readySharedSessionIds: ready,
          onShareExpired,
        }),
      { initialProps: { ready: [] as string[] } },
    )

    await act(async () => {})
    // Own session polls immediately once overview loads, while collaborator shared_1 waits for open-share readiness.
    expect(mock.events.mock.calls.map(([id]) => id)).toEqual(['own_1'])

    // Once openSharedSession succeeds and readySharedSessionIds includes shared_1, /events starts immediately.
    rerender({ ready: ['shared_1'] })
    await act(async () => {})
    expect(mock.events.mock.calls.some(([id]) => id === 'shared_1')).toBe(true)
    expect(result.current.eventsBySession.shared_1).toHaveLength(1)

    // On 410 SHARE_EXPIRED, callback fires and polling halts instead of retrying endlessly.
    mock.events.mockImplementation(async (id, after) => {
      if (id === 'shared_1') throw new ApiError('Share expired', 410, 'SHARE_EXPIRED')
      return { events: [], nextSequence: after }
    })
    const callsBeforeExpiry = mock.events.mock.calls.filter(([id]) => id === 'shared_1').length
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(onShareExpired).toHaveBeenCalledWith('shared_1')
    const callsAfterExpiry = mock.events.mock.calls.filter(([id]) => id === 'shared_1').length
    expect(callsAfterExpiry).toBe(callsBeforeExpiry + 1)

    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
    expect(mock.events.mock.calls.filter(([id]) => id === 'shared_1')).toHaveLength(callsAfterExpiry)
  })
})
