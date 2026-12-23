import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { applyLayoutDelta, nextLayoutWrite } from './workspace-layout'
import type { LayoutPatch, LayoutSnapshot } from './workspace-layout'
import { startWorkspaceSync } from './workspace-layout-sync'
import { closeTab, createWorkspaceState, openResource, renameWorkspaceTab, setWorkspaceTabLocked } from './workspace-state'
import type { WorkspaceState } from './workspace-state'

function fakeServer(layout: WorkspaceState | null) {
  let stored: LayoutSnapshot = { revision: layout ? 1 : 0, layout }
  const getWorkspaceLayout = vi.fn(async (): Promise<LayoutSnapshot> => stored)
  const saveWorkspaceLayout = vi.fn(async (patch: LayoutPatch) => {
    if (patch.revision !== stored.revision) throw new ApiError('stale', 409, 'WORKSPACE_LAYOUT_CONFLICT')
    stored = applyLayoutDelta(stored, {
      revision: patch.revision + 1,
      order: patch.order ?? stored.layout?.tabs.map(t => t.id),
      activeTabId: patch.activeTabId ?? stored.layout?.activeTabId,
      tabs: patch.tabs ?? [],
      ...(patch.sidebar && { sidebar: patch.sidebar }),
    })
    return stored.revision
  })
  return {
    getWorkspaceLayout, saveWorkspaceLayout,
    snapshot: () => stored,
    replace(next: WorkspaceState) { stored = { revision: stored.revision + 1, layout: next } },
  }
}

const clients: ReturnType<typeof startWorkspaceSync>[] = []
function connect(api: ReturnType<typeof fakeServer>, scope = 'user1', initial = createWorkspaceState()) {
  let state = initial
  const warning = vi.fn()
  const protectedPane = vi.fn(() => false)
  const apply = vi.fn((next: WorkspaceState) => { state = next })
  const sync = startWorkspaceSync({ api, scope, initial: state, apply, warning, protected: protectedPane })
  clients.push(sync)
  return {
    ...sync, apply, warning, protectedPane, current: () => state,
    edit(next: WorkspaceState) { state = next; sync.change(next) },
  }
}

function addTab(state: WorkspaceState) {
  return openResource(state, { kind: 'new' }, 'tab')
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  for (const client of clients.splice(0)) client.stop()
  sessionStorage.clear()
  vi.useRealTimers()
})

describe('account workspace synchronization', () => {
  it('restores a lock after reload and syncs unlock without replacing the split or echoing a write', async () => {
    const initial = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'test' }, 'right')
    const server = fakeServer(initial)
    const a = connect(server)
    await tick()
    const id = initial.activeTabId
    a.edit(setWorkspaceTabLocked(a.current(), id, true))
    await tick(500)
    const b = connect(server)
    await tick()
    expect(b.current().tabs[0].locked).toBe(true)
    b.edit(setWorkspaceTabLocked(b.current(), id, false))
    await tick(500)
    a.reconcile(server.snapshot().revision)
    await tick(500)
    expect(a.current()).toStrictEqual(initial)
    expect(a.current().tabs[0].root).toBe(initial.tabs[0].root)
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(2)
  })

  it('retains a lock set during initial load on a blank tab or a matching session', async () => {
    for (const blank of [true, false]) {
      const resource = { kind: 'session', sessionId: 'test' } as const
      const server = fakeServer(openResource(createWorkspaceState(), resource))
      const a = connect(server, String(blank), blank ? createWorkspaceState() : openResource(createWorkspaceState(), resource))
      a.edit(setWorkspaceTabLocked(a.current(), a.current().activeTabId, true))
      await tick(500)
      expect(server.snapshot().layout?.tabs.map(t => t.locked)).toEqual(blank ? [undefined, true] : [true])
    }
  })

  it('syncs renames and resets across clients without replacing a pane or resending the edit', async () => {
    const initial = createWorkspaceState()
    const server = fakeServer(initial)
    const a = connect(server)
    const b = connect(server)
    await tick()
    const id = initial.activeTabId
    a.edit(renameWorkspaceTab(a.current(), id, '工作笔记'))
    await tick(500)
    b.reconcile(server.snapshot().revision)
    await tick(500)
    expect(b.current().tabs[0].alias).toBe('工作笔记')
    expect(b.current().tabs[0].root).toBe(initial.tabs[0].root)
    b.edit(renameWorkspaceTab(b.current(), id, ''))
    await tick(500)
    a.reconcile(server.snapshot().revision)
    await tick(500)
    expect(a.current()).toStrictEqual(initial)
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(2)
  })

  it('keeps a renamed blank tab while loading the account layout', async () => {
    const server = fakeServer(createWorkspaceState())
    const a = connect(server)
    a.edit(renameWorkspaceTab(a.current(), a.current().activeTabId, '草稿'))
    await tick(500)
    expect(server.snapshot().layout?.tabs.map(t => t.alias)).toEqual([undefined, '草稿'])
  })

  it('keeps a sidebar interaction during first load without creating an extra blank tab', async () => {
    const initial = { ...createWorkspaceState(), sidebar: { foldedProjects: ['one'] } }
    const api = fakeServer(initial)
    const client = connect(api)
    client.edit({ ...client.current(), sidebar: { width: 312 } })
    await tick(500)
    const sidebar = { foldedProjects: ['one'], width: 312 }
    expect(api.saveWorkspaceLayout).toHaveBeenCalledExactlyOnceWith({ revision: 1, sidebar }, expect.any(AbortSignal))
    expect(client.current()).toEqual({ ...initial, sidebar })
    const second = connect(api)
    await tick(500)
    expect(second.current()).toEqual(client.current())
    second.edit({ ...second.current(), sidebar: { ...sidebar, collapsed: true } })
    await tick(150)
    client.reconcile(api.snapshot().revision)
    await tick(500)
    expect(client.current().sidebar?.collapsed).toBe(true)
    expect(api.saveWorkspaceLayout).toHaveBeenCalledTimes(2)
  })

  it('handles simultaneous changes to a sidebar and a split without either overwriting the other', async () => {
    const server = fakeServer(createWorkspaceState())
    const a = connect(server)
    const b = connect(server)
    await tick()
    a.edit(openResource(a.current(), { kind: 'session', sessionId: 'session' }, 'right'))
    b.edit({ ...b.current(), sidebar: { width: 317 } })
    await tick(500)
    expect(server.snapshot().layout?.sidebar).toEqual({ width: 317 })
    expect(server.snapshot().layout?.tabs[0].root).toEqual(a.current().tabs[0].root)
    expect(server.saveWorkspaceLayout.mock.calls.at(-1)?.[0]).toEqual({ revision: 2, sidebar: { width: 317 } })
  })

  it('selects an explicitly opened session in the saved layout without duplicating it', async () => {
    const resource = { kind: 'session', sessionId: 'requested' } as const
    const initial = openResource(createWorkspaceState(), resource)
    const saved = addTab(openResource(createWorkspaceState(), resource))
    const server = fakeServer(saved)
    const client = connect(server, 'user1', initial)
    await tick(200)
    expect(client.current()).toEqual({ ...saved, activeTabId: saved.tabs[0].id })
    expect(server.saveWorkspaceLayout.mock.calls[0][0]).toEqual({ revision: 1, activeTabId: saved.tabs[0].id })
  })

  it('does not keep sending a rejected update until the user changes the layout', async () => {
    const server = fakeServer(createWorkspaceState())
    const client = connect(server)
    await tick()
    server.saveWorkspaceLayout.mockRejectedValueOnce(new ApiError('too large', 413, 'WORKSPACE_LAYOUT_TOO_LARGE'))
    client.edit(addTab(client.current()))
    await tick(60000)
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(1)
    expect(client.warning).toHaveBeenCalledWith(expect.stringContaining('too large'))
    client.edit(openResource(client.current(), { kind: 'new', projectId: 'o' }))
    await tick(150)
    expect(server.snapshot().layout).toEqual(client.current())
  })

  it('restores the usage pane alongside the overview and syncs closing it to the second client', async () => {
    const server = fakeServer(null)
    const first = connect(server)
    await tick(500)
    const overview = openResource(first.current(), { kind: 'work-overview' })
    const split = openResource(overview, { kind: 'work-usage' }, 'right')
    first.edit(split)
    await tick(150)
    const second = connect(server)
    await tick(500)
    expect(second.current()).toEqual(split)
    first.edit(overview)
    await tick(150)
    second.reconcile(server.snapshot().revision)
    await tick(500)
    expect(second.current()).toEqual(overview)
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(2)
  })

  it('does not save the placeholder or echo reads and coalesces local edits', async () => {
    const server = fakeServer(null)
    const a = connect(server)
    await tick(500)
    expect(server.saveWorkspaceLayout).not.toHaveBeenCalled()
    a.edit(addTab(a.current()))
    a.edit(openResource(a.current(), { kind: 'work-overview' }, 'right'))
    await tick(150)
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(1)
    const b = connect(server)
    await tick(500)
    expect(b.current()).toEqual(a.current())
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(1)
    const next = addTab(b.current())
    server.replace(next)
    b.reconcile(2)
    await tick(500)
    expect(b.current().tabs).toEqual(next.tabs)
    expect(b.current().activeTabId).toEqual(a.current().activeTabId)
    b.edit(closeTab(b.current(), next.activeTabId))
    await tick(150)
    expect(server.snapshot().layout).toEqual(b.current())
    expect(server.saveWorkspaceLayout).toHaveBeenCalledTimes(2)
  })

  it('merges two independent additions after a compare-and-swap conflict', async () => {
    const server = fakeServer(createWorkspaceState())
    const a = connect(server)
    const b = connect(server)
    await tick()
    a.edit(addTab(a.current()))
    b.edit(addTab(b.current()))
    const activeA = a.current().activeTabId, activeB = b.current().activeTabId
    await tick(400)
    expect(server.saveWorkspaceLayout.mock.calls.map(([patch]) => patch.revision)).toEqual([1, 1, 2])
    a.reconcile(3)
    await tick(300)
    expect(a.current().tabs).toHaveLength(3)
    expect(a.current().tabs).toEqual(b.current().tabs)
    expect(a.current().activeTabId).toBe(activeA)
    expect(b.current().activeTabId).toBe(activeB)
    expect(server.snapshot().revision).toBe(3)
  })

  it('keeps a user action and a newer hint while the first read is in flight', async () => {
    const original = createWorkspaceState()
    const server = fakeServer(original)
    const initial = server.snapshot()
    let finish!: () => void
    server.getWorkspaceLayout.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(initial) }))
    const a = connect(server)
    a.edit(openResource(a.current(), { kind: 'session', sessionId: 'local' }))
    const localId = a.current().activeTabId
    server.replace(addTab(original))
    a.reconcile(2)
    finish()
    await tick(500)
    expect(server.getWorkspaceLayout).toHaveBeenCalledTimes(2)
    expect(a.current().tabs).toHaveLength(3)
    expect(a.current().activeTabId).toBe(localId)
    expect(server.snapshot().layout).toEqual(a.current())
  })

  it('does not lose a hint delivered during a GET without any local edits', async () => {
    const original = createWorkspaceState()
    const server = fakeServer(original)
    const a = connect(server)
    server.replace(addTab(original))
    a.reconcile(2)
    await tick(250)
    expect(a.current().tabs).toHaveLength(2)
    expect(server.getWorkspaceLayout).toHaveBeenCalledTimes(2)
    expect(server.saveWorkspaceLayout).not.toHaveBeenCalled()
  })

  it('holds a remote close until the draft is safe and then cleans up only displaced panes', async () => {
    const start = addTab(createWorkspaceState())
    const server = fakeServer(start)
    const a = connect(server)
    await tick()
    a.protectedPane.mockReturnValue(true)
    const next = closeTab(start, start.activeTabId)
    server.replace(next)
    a.reconcile(2)
    await tick(500)
    expect(a.current()).toEqual(start)
    expect(a.warning).toHaveBeenCalledWith(expect.stringContaining('草稿'))
    a.protectedPane.mockReturnValue(false)
    a.resume()
    await tick(500)
    expect(a.apply).toHaveBeenLastCalledWith(next, [start.tabs[1].focusedPaneId])
    expect(server.saveWorkspaceLayout).not.toHaveBeenCalled()
  })

  it('retries a network failure and keeps an edit made during an outstanding write', async () => {
    const server = fakeServer(createWorkspaceState())
    const a = connect(server)
    await tick()
    server.saveWorkspaceLayout.mockRejectedValueOnce(new Error('offline'))
    a.edit(addTab(a.current()))
    await tick(150)
    expect(a.warning).toHaveBeenCalledWith(expect.stringContaining('offline'))
    const save = server.saveWorkspaceLayout.getMockImplementation()!
    let finish!: () => void
    server.saveWorkspaceLayout.mockImplementationOnce(patch => new Promise(resolve => { finish = () => resolve(save(patch)) }))
    await tick(1600)
    a.edit(addTab(a.current()))
    finish()
    await tick(300)
    expect(server.snapshot().layout?.tabs).toHaveLength(3)
    expect(server.snapshot().revision).toBe(3)
    expect(a.warning).toHaveBeenLastCalledWith('')
  })

  it('recovers an immediate reload from a per-account journal, then removes it after saving', async () => {
    const server = fakeServer(createWorkspaceState())
    const a = connect(server)
    await tick()
    server.saveWorkspaceLayout.mockImplementationOnce(() => new Promise(() => {}))
    a.edit(addTab(a.current()))
    a.flush()
    a.stop()
    const other = connect(fakeServer(null), 'user2')
    const reloaded = connect(server)
    await tick(200)
    expect(other.current().tabs).toHaveLength(1)
    expect(reloaded.current()).toEqual(a.current())
    expect(server.snapshot().layout).toEqual(a.current())
    expect(sessionStorage.length).toBe(0)
  })

  it('ignores responses after the account is switched', async () => {
    const client = connect(fakeServer(createWorkspaceState()))
    client.stop()
    await tick(1000)
    expect(client.apply).not.toHaveBeenCalled()
  })

  it('splits a large write into complete, valid intermediate layouts under the request limit', async () => {
    const server = fakeServer(null)
    const tabs = Array.from({ length: 300 }, () =>
      openResource(createWorkspaceState(), { kind: 'new', cwd: 'a'.repeat(4000) }).tabs[0])
    const next = { tabs, activeTabId: tabs.at(-1)!.id }
    for (let i = 0; i < 2; i++) {
      const write = nextLayoutWrite(server.snapshot(), next)!
      expect(new TextEncoder().encode(JSON.stringify(write.patch)).length).toBeLessThan(1 << 20)
      await server.saveWorkspaceLayout(write.patch)
      expect(server.snapshot().layout).toEqual(write.sent)
    }
    expect(nextLayoutWrite(server.snapshot(), next)).toBeNull()
    expect(server.snapshot().layout).toEqual(next)
  })
})
