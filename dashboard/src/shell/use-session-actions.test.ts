import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from '@/api'
import type { SessionEvent } from '@/types'
import { useSessionActions, type UseSessionActionsParams } from './use-session-actions'

const request = (sequence: number, requestId: string): SessionEvent => ({
  eventId: String(sequence), sessionId: 'child', sequence, type: 'permission_request',
  data: { requestId, options: [] }, createdAt: '2026-01-01T00:00:00Z',
})

function setup() {
  const api = {
    identityKey: 'owner', accountVerified: true,
    getShareViewToken: vi.fn<PlatformApi['getShareViewToken']>(),
    registerChildShareSession: vi.fn(),
    recentEvents: vi.fn<PlatformApi['recentEvents']>(),
    events: vi.fn<PlatformApi['events']>(),
  }
  const { result } = renderHook(() => useSessionActions({
    api, authPhase: 'authenticated', platformSessions: [], retainedSharedSessions: {},
  } as unknown as UseSessionActionsParams))
  const controller = new AbortController()
  return { api, controller, load: () => result.current.loadChildEvents('child', controller.signal, 'parent') }
}

describe('delegated session approval history', () => {
  const tail = {
    events: [request(33000, 'last')], nextSequence: 33000, hasEarlier: true, partialTurn: true,
    pendingRequestIds: ['early', 'middle', 'last'],
  }

  it('starts at the tail and retains only missing approval requests from older pages', async () => {
    const { api, controller, load } = setup()
    api.recentEvents.mockResolvedValueOnce(tail)
      .mockResolvedValueOnce({ events: [request(32900, 'old'), request(32910, 'middle')], nextSequence: 32910, hasEarlier: true, partialTurn: false })
      .mockResolvedValueOnce({ events: [request(32800, 'early')], nextSequence: 32800, hasEarlier: true, partialTurn: false })
    await expect(load()).resolves.toEqual([request(32800, 'early'), request(32910, 'middle'), request(33000, 'last')])
    expect(api.recentEvents.mock.calls).toEqual([undefined, 33000, 32900].map(before => ['child', before, controller.signal]))
    expect(api.events).not.toHaveBeenCalled()
  })

  it('stops at the first page when the latest request is present', async () => {
    const { api, load } = setup()
    api.recentEvents.mockResolvedValueOnce({ ...tail, pendingRequestIds: ['last'] })
    await expect(load()).resolves.toEqual(tail.events)
    expect(api.recentEvents).toHaveBeenCalledOnce()
  })

  it('stops at the beginning even if an expected request has disappeared', async () => {
    const { api, load } = setup()
    api.recentEvents.mockResolvedValueOnce(tail)
      .mockResolvedValueOnce({ events: [], nextSequence: 0, hasEarlier: false, partialTurn: false })
    await expect(load()).resolves.toEqual(tail.events)
    expect(api.recentEvents).toHaveBeenCalledTimes(2)
  })

  it('uses forward paging on a legacy controller', async () => {
    const { api, load, controller } = setup()
    api.recentEvents.mockResolvedValueOnce(null)
    api.events.mockResolvedValueOnce({ events: tail.events, nextSequence: tail.nextSequence })
    await expect(load()).resolves.toEqual(tail.events)
    expect(api.events).toHaveBeenCalledExactlyOnceWith('child', 0, controller.signal)
  })

  it.each(['account', 'share', 'abort'])('discards a stale page after %s changes', async change => {
    const { api, controller, load } = setup()
    api.getShareViewToken.mockReturnValue('view')
    api.recentEvents.mockResolvedValueOnce(tail).mockImplementationOnce(async () => {
      if (change === 'account') api.identityKey = 'other'
      if (change === 'share') api.getShareViewToken.mockReturnValue(undefined)
      if (change === 'abort') controller.abort()
      return { ...tail, events: [request(32000, 'early')], nextSequence: 32000 }
    })
    await expect(load()).resolves.toBeNull()
    expect(api.registerChildShareSession).toHaveBeenCalledExactlyOnceWith('child', 'parent')
    expect(api.recentEvents).toHaveBeenCalledTimes(2)
    expect(api.events).not.toHaveBeenCalled()
  })
})
