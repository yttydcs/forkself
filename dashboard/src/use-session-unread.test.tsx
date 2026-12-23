import { act, renderHook, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import type { Session, SessionEvent } from './types'
import { readCheckpointKey } from './session-unread'
import { useSessionUnread } from './use-session-unread'

const origin = 'https://controller.example'
const userApi = (id: string) => ({ origin, currentUser: { id, email: `${id}@example.test`, name: id } }) as PlatformApi
const api = userApi('viewer-1')
const session: Session = { id: 'session-1', projectId: 'shared-project', machineId: 'machine', harnessId: 'pi', cwd: '/work', title: 'Private title', status: 'idle', lastResultSequence: 8, capabilities: { prompt: true, interrupt: true, permissions: false, resume: true, steer: false }, createdAt: '', updatedAt: '' }
const event: SessionEvent = { eventId: 'result-8', sessionId: session.id, sequence: 8, type: 'assistant_message', text: 'Private message', createdAt: '' }
type Props = { api: PlatformApi; epoch: number; sessions: Session[]; events: Record<string, SessionEvent[]>; focused: string | null }
function useTracker(props: Props) { return useSessionUnread(props.api, props.epoch, props.sessions, true, props.events, { 'session-1': true }, props.focused) }

let previousStorage: PropertyDescriptor | undefined
beforeEach(() => {
  previousStorage = Object.getOwnPropertyDescriptor(window, 'localStorage')
  const values = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    clear: () => values.clear(),
  } })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
})
afterEach(() => {
  if (previousStorage) Object.defineProperty(window, 'localStorage', previousStorage)
  else Reflect.deleteProperty(window, 'localStorage')
  vi.restoreAllMocks()
})

describe('attended conversation read acknowledgements', () => {
  it('rechecks a visible result when the completed overview arrives after the final event', () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 2 }))
    const initial: Props = { api, epoch: 1, sessions: [{ ...session, status: 'running' }], events: { [session.id]: [event] }, focused: session.id }
    const view = renderHook((props: Props) => {
      const { markReadThrough, unreadSessionIds } = useTracker(props)
      useEffect(() => { markReadThrough(session.id, 8) }, [markReadThrough])
      return unreadSessionIds
    }, { initialProps: initial })
    expect(JSON.parse(window.localStorage.getItem(readCheckpointKey(origin, 'viewer-1')!)!)).toEqual({ [session.id]: 2 })
    view.rerender({ ...initial, sessions: [session] })
    expect(view.result.current.has(session.id)).toBe(false)
    expect(JSON.parse(window.localStorage.getItem(readCheckpointKey(origin, 'viewer-1')!)!)).toEqual({ [session.id]: 8 })
  })

  it('keeps the rail and read callback stable while sibling panes stream, and validates against the current focused history', () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 2 }))
    const sibling = { ...session, id: 'sibling', status: 'running' } as Session
    const initial: Props = { api, epoch: 1, sessions: [session, sibling], events: { [session.id]: [event] }, focused: session.id }
    const view = renderHook(useTracker, { initialProps: initial })
    const { unreadSessionIds, markReadThrough } = view.result.current
    expect(unreadSessionIds.has(session.id)).toBe(true)
    view.rerender({ ...initial, events: { ...initial.events, [sibling.id]: [{ ...event, sessionId: sibling.id, sequence: 15 }] } })
    expect(view.result.current.unreadSessionIds).toBe(unreadSessionIds)
    expect(view.result.current.markReadThrough).toBe(markReadThrough)
    view.rerender({ ...initial, events: {} })
    act(() => markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    view.rerender(initial)
    act(() => markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(false)
  })

  it('continues to track legacy sessions without a result summary next to modern ones', () => {
    const initial: Props = { api, epoch: 1, sessions: [{ ...session, lastResultSequence: undefined }, { ...session, id: 'modern' }], events: { [session.id]: [event] }, focused: session.id }
    const view = renderHook(useTracker, { initialProps: initial })
    expect(view.result.current.unreadSessionIds.size).toBe(0)
    view.rerender({ ...initial, events: { [session.id]: [event, { ...event, eventId: 'extra', sequence: 9 }] } })
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    act(() => view.result.current.markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    act(() => view.result.current.markReadThrough(session.id, 9))
    expect(view.result.current.unreadSessionIds.size).toBe(0)
  })

  it('waits for the atomic summary/status snapshot before showing a completed result dot', async () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 5 }))
    const initial: Props = { api, epoch: 1, sessions: [{ ...session, lastResultSequence: 5 }], events: { [session.id]: [event] }, focused: null }
    const view = renderHook(useTracker, { initialProps: initial })
    await waitFor(() => expect(window.localStorage.getItem(readCheckpointKey(origin, 'viewer-1')!)).not.toBeNull())
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(false)
    view.rerender({ ...initial, sessions: [session] })
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true))
    view.rerender({ ...initial, sessions: [session], focused: session.id })
    act(() => view.result.current.markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(false)
  })

  it('requires the focused session and loaded result coverage instead of clearing on navigation', async () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 2 }))
    const initial: Props = { api, epoch: 1, sessions: [session], events: {}, focused: null }
    const view = renderHook(useTracker, { initialProps: initial })
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true))
    act(() => view.result.current.markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    view.rerender({ ...initial, focused: session.id })
    act(() => view.result.current.markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    view.rerender({ ...initial, focused: session.id, events: { [session.id]: [event] } })
    act(() => view.result.current.markReadThrough(session.id, 8))
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(false))
    const stored = window.localStorage.getItem(readCheckpointKey(origin, 'viewer-1')!)!
    expect(JSON.parse(stored)).toEqual({ [session.id]: 8 })
    expect(stored).not.toContain('Private')
    expect(stored).not.toContain('viewer-1@example')
  })

  it('keeps results unread in a hidden or unfocused document and permits reading after focus returns', async () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 2 }))
    const focused = vi.mocked(document.hasFocus)
    focused.mockReturnValue(false)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const initial: Props = { api, epoch: 1, sessions: [session], events: { [session.id]: [event] }, focused: session.id }
    const view = renderHook(useTracker, { initialProps: initial })
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true))
    act(() => view.result.current.markReadThrough(session.id, 8))
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    focused.mockReturnValue(true)
    visibility.mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')); view.result.current.markReadThrough(session.id, 8) })
    expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true)
    visibility.mockReturnValue('visible')
    act(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    act(() => view.result.current.markReadThrough(session.id, 8))
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(false))
  })

  it('does not leak unread state or metadata through an account switch', async () => {
    window.localStorage.setItem(readCheckpointKey(origin, 'viewer-1')!, JSON.stringify({ [session.id]: 2 }))
    const initial: Props = { api, epoch: 1, sessions: [session], events: { [session.id]: [event] }, focused: null }
    const view = renderHook(useTracker, { initialProps: initial })
    await waitFor(() => expect(view.result.current.unreadSessionIds.has(session.id)).toBe(true))
    const nextApi = userApi('other-viewer')
    view.rerender({ ...initial, api: nextApi, epoch: 2, sessions: [], events: {} })
    await waitFor(() => expect(view.result.current.unreadSessionIds.size).toBe(0))
    expect(JSON.parse(window.localStorage.getItem(readCheckpointKey(origin, 'other-viewer')!)!)).toEqual({})
    expect(JSON.parse(window.localStorage.getItem(readCheckpointKey(origin, 'viewer-1')!)!)).toEqual({ [session.id]: 2 })
  })
})
