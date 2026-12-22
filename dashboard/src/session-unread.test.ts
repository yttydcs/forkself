import { describe, expect, it, vi } from 'vitest'
import type { Session, SessionEvent } from './types'
import { latestResultSequence, maximumReadCheckpoints, readCheckpointKey, SessionReadTracker } from './session-unread'

const session = (id = 'session-1', lastResultSequence: number | undefined = 5, status: Session['status'] = 'idle'): Session => ({ id, lastResultSequence, status, machineId: 'machine', harnessId: 'pi', title: 'A private title that must not persist', cwd: '/private/work', capabilities: { prompt: true, interrupt: true, permissions: false, resume: true, steer: false }, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' })
const key = readCheckpointKey('https://controller.example', 'user-1')!
function storage(initial?: Record<string, number>) {
  const values = new Map(initial ? [[key, JSON.stringify(initial)]] : [])
  return { values, getItem: vi.fn((name: string) => values.get(name) ?? null), setItem: vi.fn((name: string, value: string) => { values.set(name, value) }) }
}
const observe = (tracker: SessionReadTracker, sessions: Session[], results = new Map<string, number>(), ready: Record<string, boolean> = {}) => tracker.observe(sessions, results, ready, true)

describe('read-result watermarks', () => {
  it('baselines first-time old history, then detects a short background result without a status transition', () => {
    const saved = storage()
    const tracker = new SessionReadTracker(key, saved)
    observe(tracker, [session()])
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(5)
    observe(tracker, [session('session-1', 9)])
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(5)
    tracker.markRead('session-1', 8)
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(5)
    tracker.markRead('session-1', 9)
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(9)
  })

  it('restores the same account watermark after reload and starts newly discovered sessions at zero', () => {
    const saved = storage({ 'session-1': 5 })
    const tracker = new SessionReadTracker(key, saved)
    observe(tracker, [session('session-1', 10), session('new-background-session', 3)])
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(5)
    expect(tracker.getSnapshot().reads.get('new-background-session')).toBe(0)
    tracker.markRead('session-1', 10)
    const restored = new SessionReadTracker(key, saved)
    expect(restored.getSnapshot().reads.get('session-1')).toBe(10)
    expect(restored.getSnapshot().reads.get('new-background-session')).toBe(0)
  })

  it('does not treat an empty loading list as its initial snapshot or rewrite unchanged poll clones', () => {
    const saved = storage()
    const tracker = new SessionReadTracker(key, saved)
    tracker.observe([], new Map(), {}, false)
    expect(saved.setItem).not.toHaveBeenCalled()
    observe(tracker, [session()])
    expect(saved.setItem).toHaveBeenCalledTimes(1)
    observe(tracker, [{ ...session(), updatedAt: '2026-11-28T10:00:00Z' }])
    expect(saved.setItem).toHaveBeenCalledTimes(1)
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(5)
  })

  it('preserves unread work through running and permission states until a completed result is observed', () => {
    const tracker = new SessionReadTracker(key, storage({ 'session-1': 2 }))
    for (const status of ['running', 'waiting_permission', 'opening', 'closing'] as const) {
      observe(tracker, [session('session-1', 8, status)])
      tracker.markRead('session-1', 8)
      expect(tracker.getSnapshot().reads.get('session-1')).toBe(2)
    }
    observe(tracker, [session('session-1', 8, 'idle')])
    tracker.markRead('session-1', 8)
    expect(tracker.getSnapshot().reads.get('session-1')).toBe(8)
  })

  it('partitions controller/account keys and stores only platform IDs and numeric cursors', () => {
    const saved = storage({ 'session-1': 1 })
    const first = new SessionReadTracker(key, saved)
    observe(first, [session()])
    const otherKey = readCheckpointKey('https://controller.example', 'user-2')!
    const other = new SessionReadTracker(otherKey, saved)
    observe(other, [session('other-account-session', 4)])
    expect(other.getSnapshot().reads.has('session-1')).toBe(false)
    expect(readCheckpointKey('https://other.example', 'user-1')).not.toBe(key)
    expect(readCheckpointKey('https://controller.example')).toBeNull()
    expect(JSON.parse(saved.values.get(otherKey)!)).toEqual({ 'other-account-session': 4 })
    expect(saved.values.get(otherKey)).not.toContain('private')
    expect(saved.values.get(otherKey)).not.toContain('pi')
  })

  it('keeps legacy tokens in memory rather than giving different owners a shared storage key', () => {
    const saved = storage()
    const tracker = new SessionReadTracker(null, saved)
    observe(tracker, [session()])
    tracker.markRead('session-1', 5)
    expect(saved.getItem).not.toHaveBeenCalled()
    expect(saved.setItem).not.toHaveBeenCalled()
  })

  it('reports corrupt or denied storage once and keeps chat/read tracking usable in memory', () => {
    for (const bad of ['{broken', JSON.stringify({ 'session-1': 'not a cursor' })]) {
      const saved = storage()
      saved.values.set(key, bad)
      const report = vi.fn()
      const tracker = new SessionReadTracker(key, saved, report)
      observe(tracker, [session()])
      observe(tracker, [session('session-1', 9)])
      tracker.markRead('session-1', 9)
      expect(tracker.getSnapshot().reads.get('session-1')).toBe(9)
      expect(tracker.getSnapshot().warning).toContain('仅在本页')
      expect(report).toHaveBeenCalledTimes(1)
    }
    const report = vi.fn()
    const tracker = new SessionReadTracker(key, { getItem: () => null, setItem: () => { throw new Error('quota') } }, report)
    observe(tracker, [session()])
    expect(tracker.getSnapshot().warning).toContain('无法保存')
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('merges other tabs monotonically instead of overwriting newer read receipts', () => {
    const saved = storage({ a: 2, b: 2 })
    const tracker = new SessionReadTracker(key, saved)
    observe(tracker, [session('a', 8), session('b', 8)])
    saved.values.set(key, JSON.stringify({ a: 8, b: 2 }))
    tracker.markRead('b', 8)
    expect(JSON.parse(saved.values.get(key)!)).toEqual({ a: 8, b: 8 })
    tracker.syncStorage(JSON.stringify({ a: 1, b: 1 }))
    expect(tracker.getSnapshot().reads.get('a')).toBe(8)
  })

  it('does not label a legacy Controller historical catch-up as a new result', () => {
    const tracker = new SessionReadTracker(key, storage())
    const legacy = { ...session('old'), lastResultSequence: undefined }
    observe(tracker, [legacy], new Map(), {})
    observe(tracker, [legacy], new Map([['old', 100]]), {})
    expect(tracker.getSnapshot().reads.has('old')).toBe(false)
    observe(tracker, [legacy], new Map([['old', 180]]), { old: true })
    expect(tracker.getSnapshot().reads.get('old')).toBe(180)
    observe(tracker, [legacy], new Map([['old', 190]]), { old: true })
    expect(tracker.getSnapshot().reads.get('old')).toBe(180)
  })

  it('bounds persistence and baselines non-restored history at capacity rather than raising false dots', () => {
    const saved = storage()
    const report = vi.fn()
    const sessions = Array.from({ length: maximumReadCheckpoints + 5 }, (_, index) => session('session-' + index))
    const tracker = new SessionReadTracker(key, saved, report)
    observe(tracker, sessions)
    expect(Object.keys(JSON.parse(saved.values.get(key)!))).toHaveLength(maximumReadCheckpoints)
    expect(report).toHaveBeenCalledOnce()
    const restored = new SessionReadTracker(key, saved, vi.fn())
    observe(restored, sessions)
    expect(restored.getSnapshot().reads.get('session-2004')).toBe(5)
  })

  it('only advances result cursors for actual assistant/tool/error outputs', () => {
    const events = ['assistant_delta', 'tool_result', 'user_message', 'notice', 'status'].map((type, index) => ({ eventId: String(index), sessionId: 's', sequence: index + 1, type, createdAt: '' })) satisfies SessionEvent[]
    expect(latestResultSequence(events)).toBe(2)
    expect(latestResultSequence([...events, { ...events[0], sequence: 6, type: 'file_delivery' }])).toBe(6)
    expect(latestResultSequence([...events, { ...events[0], sequence: 6, type: 'file_delivery', data: { retrieved: true } }])).toBe(2)
  })
})
