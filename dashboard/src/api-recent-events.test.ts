import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'

afterEach(() => vi.unstubAllGlobals())

const origin = 'https://controller.example'
const createdAt = '2026-12-24T00:00:00Z'
const sessionId = 'child/1'
const event = (sequence: number, type = 'assistant_delta') => ({
  eventId: `e-${sequence}`, sessionId, sequence, type, createdAt,
})
const latest = {
  events: [event(3, 'user_message'), event(4)], nextSequence: 4,
  hasEarlier: true, partialTurn: false,
}
const empty = { events: [], nextSequence: 0, hasEarlier: false, partialTurn: false }

function controller(...pages: unknown[]) {
  const fetcher = vi.fn()
  for (const page of pages) {
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify(page), { headers: { 'Content-Type': 'application/json' } }))
  }
  vi.stubGlobal('fetch', fetcher)
  return { api: new PlatformApi(origin, 'token'), fetcher }
}

describe('recent session history', () => {
  it('opens the tail, then pages strictly before the oldest visible sequence', async () => {
    const earlier = { ...empty, events: [event(1, 'user_message'), event(2)], nextSequence: 2 }
    const { api, fetcher } = controller(latest, earlier)
    const tail = await api.recentEvents(sessionId)
    expect(tail).toEqual(latest)
    await expect(api.recentEvents(sessionId, tail?.events[0].sequence)).resolves.toEqual(earlier)
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/api/v1/sessions/child%2F1/events?recent=1`,
      `${origin}/api/v1/sessions/child%2F1/events?recent=1&before=3`,
    ])
  })

  it('distinguishes truncated turns, empty history and legacy forward pages', async () => {
    const truncated = { ...latest, events: [event(4)], partialTurn: true }
    const { api } = controller(truncated, empty, empty, { events: [event(1)], nextSequence: 1 })
    await expect(api.recentEvents(sessionId)).resolves.toEqual(truncated)
    await expect(api.recentEvents(sessionId)).resolves.toEqual(empty)
    await expect(api.recentEvents(sessionId, 1)).resolves.toEqual(empty)
    await expect(api.recentEvents(sessionId)).resolves.toBeNull()
  })

  it('retains pending request IDs even if the permission events predate the tail', async () => {
    const waiting = { ...latest, pendingRequestIds: ['first', 'second'] }
    const { api } = controller(waiting)
    await expect(api.recentEvents(sessionId)).resolves.toEqual(waiting)
  })

  it.each([
    ['another session', { ...latest, events: [{ ...event(4), sessionId: 'other' }] }],
    ['descending sequence', { ...latest, events: [event(5), event(4)] }],
    ['duplicate sequence', { ...latest, events: [event(4), event(4)] }],
    ['fractional sequence', { ...latest, events: [event(3.5), event(4)] }],
    ['nonpositive sequence', { ...empty, events: [event(0)] }],
    ['unsafe cursor', { ...latest, events: [event(2 ** 53)], nextSequence: 2 ** 53 }],
    ['cursor after last event', { ...latest, nextSequence: 5 }],
    ['cursor before last event', { ...latest, nextSequence: 3 }],
    ['partial turn at start', { ...empty, events: [event(1)], nextSequence: 1, partialTurn: true }],
    ['empty page with earlier history', { ...empty, hasEarlier: true }],
    ['empty partial turn', { ...empty, partialTurn: true }],
    ['empty page with cursor', { ...empty, nextSequence: 1 }],
    ['missing partialTurn', { ...latest, partialTurn: undefined }],
    ['missing hasEarlier', { ...latest, hasEarlier: undefined }],
    ['invalid permission request ID', { ...latest, pendingRequestIds: ['first', null] }],
  ])('rejects %s', async (_, page) => {
    const { api } = controller(page)
    await expect(api.recentEvents(sessionId)).rejects.toBeInstanceOf(ApiError)
  })

  it('accepts sparse visible history without inferring an older page from its first sequence', async () => {
    const sparse = { ...empty, events: [event(2, 'user_message'), event(4)], nextSequence: 4 }
    const { api } = controller(sparse)
    await expect(api.recentEvents(sessionId, 6)).resolves.toEqual(sparse)
  })

  it.each([3, 4])('rejects events at or past the exclusive boundary %s', async before => {
    const { api } = controller(latest)
    await expect(api.recentEvents(sessionId, before)).rejects.toBeInstanceOf(ApiError)
  })

  it.each([-1, 0, 1.5, 2 ** 53, Infinity, NaN])('rejects invalid before=%s without a request', async before => {
    const { api, fetcher } = controller()
    await expect(api.recentEvents(sessionId, before)).rejects.toBeInstanceOf(ApiError)
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('session list history cursor', () => {
  const session = {
    id: 's', machineId: 'm', harnessId: 'codex', cwd: '/project', title: 'Chat', status: 'idle',
    capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
    createdAt, updatedAt: createdAt,
  }
  it('distinguishes unknown, empty and active history from the last result cursor', async () => {
    const { api } = controller({ sessions: [
      session, { ...session, id: 'empty', lastSequence: 0 },
      { ...session, id: 'active', lastSequence: 42, lastResultSequence: 38 },
    ] })
    const sessions = await api.sessions()
    expect(sessions.map(s => s.lastSequence)).toEqual([undefined, 0, 42])
    expect(sessions[2].lastResultSequence).toBe(38)
  })
  it.each([-1, 0.5, 2 ** 53, '4', null])('rejects an invalid lastSequence %s', async lastSequence => {
    const { api } = controller({ sessions: [{ ...session, lastSequence }] })
    await expect(api.sessions()).rejects.toBeInstanceOf(ApiError)
  })
})
