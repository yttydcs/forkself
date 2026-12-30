import { describe, expect, it, vi } from 'vitest'
import {
  activateTab,
  activeWorkspace,
  attachmentPaneLimit,
  closeOtherTabs,
  closePane,
  closeTab,
  computeClosedWorkspace,
  createPreviewSessionResource,
  createWebsiteResource,
  createWorkspaceState,
  detachPaneToTab,
  dockResourceAtPane,
  findCaseView,
  findPreviewSessionView,
  findSessionView,
  focusPane,
  focusView,
  MAX_WORKSPACE_PANES,
  MAX_WORKSPACE_TABS,
  mergeTabIntoPane,
  movePaneToPane,
  openAttachmentPane,
  openWebsitePane,
  openOrFocusWorkView,
  openResource,
  openResourceAtTabIndex,
  panesOf,
  removeDeletedSessionViews,
  renameWorkspaceTab,
  reorderTabs,
  resizeSplit,
  resolveMachineSection,
  setWorkspaceTabLocked,
  splitPane,
  websiteAddress,
  workspaceOpenLimit,
} from './workspace-state'
import type { LayoutNode, Split, WorkspaceState, WorkspaceTab } from './workspace-state'

describe('locked workspace tabs', () => {
  const session = { kind: 'session', sessionId: 'one' } as const

  it('protects the final pane and tab until an explicit unlock', () => {
    const state = createWorkspaceState()
    const id = state.activeTabId
    const locked = setWorkspaceTabLocked(state, id, true)
    const paneId = locked.tabs[0].focusedPaneId!
    expect(closeTab(locked, id)).toBe(locked)
    expect(closePane(locked, paneId)).toBe(locked)
    expect(computeClosedWorkspace(locked, { kind: 'pane', paneId })).toBe(locked)
    const split = splitPane(locked, paneId, 'horizontal')
    expect(panesOf(computeClosedWorkspace(split, { kind: 'pane', paneId }).tabs[0].root)).toHaveLength(1)
    expect(closeTab(setWorkspaceTabLocked(locked, id, false), id).activeTabId).not.toBe(id)
  })

  it('keeps locked tabs in order on bulk close and prevents merges consuming a locked tab', () => {
    const first = createWorkspaceState()
    const locked = setWorkspaceTabLocked(first, first.activeTabId, true)
    const second = openResource(locked, session, 'tab')
    const third = openResource(second, { kind: 'new' }, 'tab')
    const result = closeOtherTabs(third, third.activeTabId)
    expect(result.tabs).toEqual([third.tabs[0], third.tabs[2]])
    expect(result.activeTabId).toBe(third.activeTabId)
    expect(closeOtherTabs(result, result.activeTabId)).toBe(result)
    const source = first.tabs[0].focusedPaneId!
    const target = second.tabs[1].focusedPaneId!
    expect(movePaneToPane(second, source, target, 'right')).toBe(second)
    expect(mergeTabIntoPane(second, first.activeTabId, target, 'bottom')).toBe(second)
    const split = splitPane(activateTab(second, first.activeTabId), source, 'horizontal')
    expect(mergeTabIntoPane(split, first.activeTabId, target, 'bottom')).toBe(split)
  })

  it('cleans deleted sessions across tabs without closing the locked tab or losing focus', () => {
    const first = openResource(createWorkspaceState(), session)
    const locked = setWorkspaceTabLocked(first, first.activeTabId, true)
    const split = openResource(openResource(locked, session, 'tab'), { kind: 'session', sessionId: 'keep' }, 'right')
    const state = openResource(split, { kind: 'new' }, 'tab')
    const next = removeDeletedSessionViews(state, new Set(['one']))
    expect(next.activeTabId).toBe(state.activeTabId)
    expect(next.tabs[0]).toMatchObject({ id: first.activeTabId, locked: true, root: { resource: { kind: 'new' } } })
    expect(panesOf(next.tabs[1].root).map(p => p.resource)).toEqual([{ kind: 'session', sessionId: 'keep' }])
    expect(removeDeletedSessionViews(next, new Set(['one']))).toBe(next)
    expect(removeDeletedSessionViews(next, new Set(['keep'])).tabs).toEqual([next.tabs[0], next.tabs[2]])
  })
})

it('keeps a tab alias independent of the active tab, session and pane resources', () => {
  const base = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'one' })
  const two = openResource(base, { kind: 'new' }, 'tab')
  const id = base.activeTabId
  const renamed = renameWorkspaceTab(two, id, '  线上问题 🐛  ')
  expect(renamed.tabs[0]).toEqual({ ...two.tabs[0], alias: '线上问题 🐛' })
  expect(renamed.tabs[0].root).toBe(base.tabs[0].root)
  expect(renamed.tabs[1]).toBe(two.tabs[1])
  expect(renamed.activeTabId).toBe(two.activeTabId)
  expect(renameWorkspaceTab(renamed, id, '线上问题 🐛')).toBe(renamed)
  expect(renameWorkspaceTab(renamed, 'closed', 'name')).toBe(renamed)
  expect(renameWorkspaceTab(renamed, id, '  ')).toStrictEqual(two)
  expect(() => renameWorkspaceTab(renamed, id, 'a\nb')).toThrow()
})

it('preserves sidebar preferences when changing tabs, moving panes, and closing the last tab', () => {
  const sidebar = { collapsed: true, width: 345, foldedProjects: ['project-1'] }
  const first = { ...createWorkspaceState(), sidebar }
  const second = openResourceAtTabIndex(first, { kind: 'session', sessionId: 'test' })
  const split = openResource(second, { kind: 'attachment', sessionId: 'test', assetId: 'img' }, 'right')
  const detached = detachPaneToTab(split, activeWorkspace(split).focusedPaneId!)
  const focus = focusView(detached, first.activeTabId, first.tabs[0].focusedPaneId!)
  const last = closeOtherTabs(focus, first.activeTabId)
  expect(detached.tabs).toHaveLength(3)
  for (const state of [second, split, detached, focus, last, closeTab(last, last.activeTabId)]) expect(state.sidebar).toBe(sidebar)
})

function workspaceTab(id: string, count = 1): WorkspaceTab {
  let root: LayoutNode = { type: 'pane', id: id + '-0', resource: { kind: 'new' } }
  for (let i = 1; i < count; i++) {
    root = { type: 'split', id: id + '-s' + i, direction: 'horizontal', ratio: 0.5, first: root,
      second: { type: 'pane', id: id + '-' + i, resource: { kind: 'session', sessionId: id + '-' + i } } }
  }
  return { id, root, focusedPaneId: id + '-0' }
}

describe('workspace capacity', () => {
  it('allows exactly 1000 tabs, refuses new tabs and non-destructively detaches or reorders single panes', () => {
    expect(MAX_WORKSPACE_TABS).toBe(1000)
    const initial = { tabs: Array.from({ length: MAX_WORKSPACE_TABS - 1 }, (_, i) => workspaceTab('t' + i, i ? 1 : 2)), activeTabId: 't0' }
    const full = openResourceAtTabIndex(initial, { kind: 'session', sessionId: 'last' }, 17)
    expect(full.tabs).toHaveLength(MAX_WORKSPACE_TABS)
    expect(workspaceOpenLimit(full, 'tab')).toContain('1000')
    expect(openResourceAtTabIndex(full, { kind: 'new' })).toBe(full)
    expect(openResource(full, { kind: 'new' }, 'tab')).toBe(full)
    expect(openOrFocusWorkView(full, 'work-overview')).toBe(full)
    expect(openOrFocusWorkView(full, 'work-usage')).toBe(full)
    expect(detachPaneToTab(full, 't0-0')).toBe(full)
    expect(dockResourceAtPane(full, { kind: 'new' }, 't0-0', 'center', 'new-tab')).toBe(full)
    expect(detachPaneToTab(full, 't3-0', 0).tabs[0].id).toBe('t3')
    expect(reorderTabs(full, 't7', 1).tabs[1].id).toBe('t7')
    const withOverview = openResource(full, { kind: 'work-overview' })
    const focused = openOrFocusWorkView(activateTab(withOverview, 't0'), 'work-overview')
    expect(focused.activeTabId).toBe(full.activeTabId)
    expect(focused.tabs).toHaveLength(MAX_WORKSPACE_TABS)
    expect(openResource(closeTab(full, 't7'), { kind: 'new' }, 'tab').tabs).toHaveLength(MAX_WORKSPACE_TABS)
  })

  it('counts only leaves and permits replacement, same-tab moves and cross-tab swaps at 100 panes', () => {
    expect(MAX_WORKSPACE_PANES).toBe(100)
    const initial: WorkspaceState = { tabs: [workspaceTab('a', MAX_WORKSPACE_PANES - 1), workspaceTab('b', MAX_WORKSPACE_PANES)], activeTabId: 'a' }
    const full = splitPane(initial, 'a-0', 'horizontal')
    expect(panesOf(activeWorkspace(full).root)).toHaveLength(MAX_WORKSPACE_PANES)
    expect(workspaceOpenLimit(full, 'right')).toContain('100')
    expect(workspaceOpenLimit(full, 'focused')).toBeUndefined()
    expect(openResource(full, { kind: 'new' }, 'right')).toBe(full)
    expect(splitPane(full, 'a-0', 'vertical')).toBe(full)
    expect(dockResourceAtPane(full, { kind: 'new' }, 'a-0', 'top')).toBe(full)
    expect(movePaneToPane(full, 'b-0', 'a-0', 'left')).toBe(full)
    const swapped = movePaneToPane(full, 'b-0', 'a-0', 'center')
    expect(panesOf(swapped.tabs[0].root)[0].id).toBe('b-0')
    expect(panesOf(swapped.tabs[1].root)[0].id).toBe('a-0')
    const moved = movePaneToPane(full, 'a-1', 'a-0', 'top')
    expect(panesOf(moved.tabs[0].root)[0].id).toBe('a-1')
    expect(panesOf(moved.tabs[0].root)).toHaveLength(MAX_WORKSPACE_PANES)
    const replaced = dockResourceAtPane(full, { kind: 'work-overview' }, 'a-0', 'center')
    expect(panesOf(replaced.tabs[0].root)[0].resource.kind).toBe('work-overview')
    expect(focusPane(full, 'a-88').tabs[0].focusedPaneId).toBe('a-88')
  })

  it('checks the entire source before merging and preserves the original tab, focus and layout on refusal', () => {
    const state: WorkspaceState = { tabs: [workspaceTab('target', 98), workspaceTab('source', 3)], activeTabId: 'source' }
    const snapshot = JSON.stringify(state)
    expect(mergeTabIntoPane(state, 'source', 'target-0', 'right')).toBe(state)
    expect(JSON.stringify(state)).toBe(snapshot)
    const fits = mergeTabIntoPane(closePane(state, 'source-2'), 'source', 'target-0', 'bottom')
    expect(fits.tabs).toHaveLength(1)
    expect(panesOf(activeWorkspace(fits).root)).toHaveLength(MAX_WORKSPACE_PANES)
    expect(activeWorkspace(fits).focusedPaneId).toBe('source-0')
    const singleSource: WorkspaceState = { ...fits, tabs: [...fits.tabs, workspaceTab('third')] }
    expect(mergeTabIntoPane(singleSource, 'third', 'target-0', 'right')).toBe(singleSource)
    expect(mergeTabIntoPane(singleSource, 'third', 'target-0', 'center')).not.toBe(singleSource)
  })
})

describe('session website panes', () => {
  it('opens beside the source session, rejects stale clicks and keeps the URL out of synced layouts', () => {
    const state = { tabs: [workspaceTab('a', 3)], activeTabId: 'a' }
    const url = 'https://example.test/private?token=sensitive#part'
    const page = createWebsiteResource('a-1', 'owner:1', url)
    const manual = createWebsiteResource('a-1', 'owner:1', '')
    expect(page.pageId).toMatch(/^[0-9a-f]{32}$/)
    expect(page.pageId).not.toBe(manual.pageId)
    expect(websiteAddress(page, 'owner:1')).toBe(url)
    expect(websiteAddress(manual, 'owner:1')).toBe('')
    expect(websiteAddress(page, 'other:2')).toBe('')
    expect(websiteAddress(structuredClone(page), 'owner:1')).toBe('')
    expect(openWebsitePane(state, 'a-2', page)).toBe(state)
    const opened = openWebsitePane(state, 'a-1', page)
    const active = activeWorkspace(opened)
    const panes = panesOf(active.root)
    expect(panes.map(pane => pane.id)).toEqual(['a-0', 'a-1', active.focusedPaneId, 'a-2'])
    expect(panes[2].resource).toBe(page)
    expect(JSON.stringify(opened)).not.toContain('sensitive')
    const removed = removeDeletedSessionViews(opened, new Set(['a-1']))
    expect(panesOf(activeWorkspace(removed).root).map(pane => pane.id)).toEqual(['a-0', 'a-2'])
  })

  it('keeps saved sidebar preview sessions open and clears only stale session bindings when a session is deleted', () => {
    const savedId = 'psess_0123456789abcdef0123456789abcdef'
    const resource = createPreviewSessionResource(savedId, 'a-1', 'image')
    const base = { tabs: [workspaceTab('a', 2)], activeTabId: 'a' }
    const withPreview = openResource(base, resource, 'right')
    const found = findPreviewSessionView(withPreview, savedId)
    expect(found?.tabId).toBe('a')
    const afterDelete = removeDeletedSessionViews(withPreview, new Set(['a-1']))
    const surviving = panesOf(activeWorkspace(afterDelete).root)
    const previewPane = surviving.find(p => p.resource.kind === 'preview-session')
    expect(previewPane?.resource).toEqual({
      kind: 'preview-session',
      pageId: resource.pageId,
      previewSessionId: savedId,
      viewId: 'image',
    })
  })
})

describe('session attachment panes', () => {
  it('opens an independent view beside its originating file without replacing a pane or following stale actions', () => {
    const state = { tabs: [workspaceTab('a', 3)], activeTabId: 'a' }
    const opened = openAttachmentPane(state, 'a-1', 'a-1', 'report')
    const file = activeWorkspace(opened).focusedPaneId!
    const other = focusPane(opened, 'a-2')
    const compared = openAttachmentPane(other, file, 'a-1', 'report', 'source')
    const panes = panesOf(activeWorkspace(compared).root)
    expect(panes.map(p => p.id)).toEqual(['a-0', 'a-1', file, activeWorkspace(compared).focusedPaneId, 'a-2'])
    expect(panes[2]).toBe(panesOf(activeWorkspace(opened).root)[2])
    expect(panes[3].resource).toEqual({ kind: 'attachment', sessionId: 'a-1', assetId: 'report', viewId: 'source' })
    const focused = openAttachmentPane(compared, 'a-1', 'a-1', 'report')
    expect(activeWorkspace(focused).focusedPaneId).toBe(file)
    expect(activeWorkspace(focused).root).toBe(activeWorkspace(compared).root)
    expect(openAttachmentPane(focused, 'a-1', 'a-1', 'report', 'source')).toBe(focused)
    expect(openAttachmentPane(focused, file, 'a-2', 'report', 'source')).toBe(focused)
    const changed = openAttachmentPane(focused, 'a-1', 'a-1', 'chart')
    expect(openAttachmentPane(changed, file, 'a-1', 'report', 'source')).toBe(changed)
    expect(panesOf(activeWorkspace(changed).root)[3]).toBe(panes[3])
  })

  it('opens to the right of the source and replaces a moved preview in place without touching other sessions', () => {
    const initial = { tabs: [workspaceTab('a', 3)], activeTabId: 'a' }
    const first = openAttachmentPane(initial, 'a-1', 'a-1', 'report')
    const preview = activeWorkspace(first).focusedPaneId!
    const originalRoot = activeWorkspace(initial).root as Split
    const root = activeWorkspace(first).root as Split
    expect((root.first as Split).second).toMatchObject({
      direction: 'horizontal', first: { id: 'a-1' },
      second: { id: preview, resource: { kind: 'attachment', sessionId: 'a-1', assetId: 'report' } },
    })
    expect(root.second).toBe(originalRoot.second)
    expect(openAttachmentPane(first, 'a-1', 'a-1', 'report')).toBe(first)
    const moved = movePaneToPane(first, preview, 'a-0', 'bottom')
    const resized = resizeSplit(moved, activeWorkspace(moved).root!.id, 0.62)
    const other = openAttachmentPane(resized, 'a-2', 'a-2', 'report')
    const updated = openAttachmentPane(other, 'a-1', 'a-1', 'chart')
    const before = activeWorkspace(other).root as Split
    const after = activeWorkspace(updated).root as Split
    expect(after.ratio).toBe(0.62)
    expect(after.second).toBe(before.second)
    expect(activeWorkspace(updated).focusedPaneId).toBe(preview)
    expect(panesOf(after).map(pane => pane.id)).toEqual(panesOf(before).map(pane => pane.id))
    expect(panesOf(after).filter(pane => pane.resource.kind === 'attachment').map(pane => pane.resource))
      .toEqual([{ kind: 'attachment', sessionId: 'a-1', assetId: 'chart' }, { kind: 'attachment', sessionId: 'a-2', assetId: 'report' }])
  })

  it('focuses the exact file before reusing another preview, only from a matching source in the active tab', () => {
    const state = { tabs: [workspaceTab('a', 3)], activeTabId: 'a' }
    const opened = openAttachmentPane(state, 'a-1', 'a-1', 'report')
    const second = openResource(opened, { kind: 'attachment', sessionId: 'a-1', assetId: 'chart' }, 'right')
    const focused = openAttachmentPane(focusPane(second, 'a-1'), 'a-1', 'a-1', 'chart')
    expect(activeWorkspace(focused).root).toBe(activeWorkspace(second).root)
    expect(activeWorkspace(focused).focusedPaneId).toBe(activeWorkspace(second).focusedPaneId)
    for (const id of ['a-0', 'a-2', 'missing', activeWorkspace(focused).focusedPaneId!]) {
      expect(openAttachmentPane(focused, id, 'a-1', 'report')).toBe(focused)
    }
    const other = openResource(focused, { kind: 'session', sessionId: 'a-1' }, 'tab')
    expect(openAttachmentPane(other, 'a-1', 'a-1', 'report')).toBe(other)
    const next = openAttachmentPane(other, activeWorkspace(other).focusedPaneId!, 'a-1', 'report')
    expect(next.activeTabId).toBe(other.activeTabId)
    expect(next.tabs[0]).toBe(other.tabs[0])
    expect(panesOf(activeWorkspace(next).root)).toHaveLength(2)
  })

  it('allows reuse at the pane limit but refuses a new preview for a different session', () => {
    const state = { tabs: [workspaceTab('a', MAX_WORKSPACE_PANES - 1)], activeTabId: 'a' }
    expect(attachmentPaneLimit(state, 'a-1')).toBeUndefined()
    const full = openAttachmentPane(state, 'a-1', 'a-1', 'one')
    expect(attachmentPaneLimit(full, 'a-1')).toBeUndefined()
    expect(attachmentPaneLimit(full, 'a-1', 'source')).toBe(workspaceOpenLimit(full, 'right'))
    expect(openAttachmentPane(full, activeWorkspace(full).focusedPaneId!, 'a-1', 'one', 'source')).toBe(full)
    expect(attachmentPaneLimit(full, 'a-2')).toBe(workspaceOpenLimit(full, 'right'))
    expect(attachmentPaneLimit(full, 'a-2')).toContain('100')
    expect(openAttachmentPane(full, 'a-2', 'a-2', 'one')).toBe(full)
    const next = openAttachmentPane(full, 'a-1', 'a-1', 'two')
    expect(panesOf(activeWorkspace(next).root)).toHaveLength(MAX_WORKSPACE_PANES)
    expect(panesOf(activeWorkspace(next).root).find(pane => pane.id === activeWorkspace(full).focusedPaneId)?.resource)
      .toEqual({ kind: 'attachment', sessionId: 'a-1', assetId: 'two' })
  })
})

describe('workspace layout state', () => {
  it.each(['work-overview', 'work-usage'] as const)('opens %s separately and refocuses its pane after splitting and switching tabs', kind => {
    const initial = createWorkspaceState()
    const overview = openOrFocusWorkView(initial, kind)
    expect(overview.tabs).toHaveLength(2)
    expect(overview.tabs[0]).toBe(initial.tabs[0])
    const pane = panesOf(activeWorkspace(overview).root)[0]
    expect(pane.resource).toEqual({ kind })
    expect(openOrFocusWorkView(overview, kind)).toBe(overview)

    const split = openResource(overview, { kind: 'session', sessionId: 'worker' }, 'right')
    const returned = openOrFocusWorkView(activateTab(split, initial.activeTabId), kind)
    expect(returned.activeTabId).toBe(overview.activeTabId)
    expect(activeWorkspace(returned).focusedPaneId).toBe(pane.id)
    expect(returned.tabs).toHaveLength(2)
    expect(panesOf(activeWorkspace(returned).root)).toHaveLength(2)
  })

  it('finds a case tab from a worker tab without replacing the source conversation', () => {
    const source = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'source' })
    const room = openResource(source, { kind: 'case', caseId: 'm1' }, 'tab')
    const worker = openResource(room, { kind: 'session', sessionId: 'worker' }, 'tab')
    expect(findCaseView(worker, 'm1')?.tabId).toBe(room.activeTabId)
    expect(findSessionView(worker, 'source')?.tabId).toBe(source.activeTabId)
    expect(findCaseView(worker, 'm2')).toBeNull()
  })

  it('defaults old unspecified machine views to details and preserves all explicit legacy sections', () => {
    expect(resolveMachineSection(undefined)).toBe('details')
    for (const section of ['details', 'harnesses', 'directories', 'sessions'] as const) expect(resolveMachineSection(section)).toBe(section)
    expect(() => resolveMachineSection('unexpected')).toThrow('机器视图无效')
  })
  it('preserves a typed machine section and project context across tabs and nested splits', () => {
    const resource = { kind: 'machine', machineId: 'remote', section: 'directories', projectId: 'project', cwd: '/allowed' } as const
    const original = openResource(createWorkspaceState(), resource)
    const split = openResource(original, { ...resource, section: 'harnesses' }, 'right')
    const next = openResource(split, { ...resource, section: 'sessions' }, 'tab')
    expect(panesOf(activeWorkspace(next).root)[0].resource).toEqual({ ...resource, section: 'sessions' })
    expect(panesOf(activeWorkspace(activateTab(next, original.activeTabId)).root).map((pane) => pane.resource)).toEqual([resource, { ...resource, section: 'harnesses' }])
  })

  it('opens independent tabs starting on new conversation and preserves layouts on switch', () => {
    const initial = createWorkspaceState()
    const firstId = initial.activeTabId
    const withSession = openResource(initial, { kind: 'session', sessionId: 'session-a' })
    const state = openResource(withSession, { kind: 'session', sessionId: 'session-b' }, 'tab')
    expect(state.tabs).toHaveLength(2)
    expect(panesOf(activeWorkspace(state).root)[0].resource).toEqual({ kind: 'session', sessionId: 'session-b' })
    const restored = activateTab(state, firstId)
    expect(panesOf(activeWorkspace(restored).root)[0].resource).toEqual({ kind: 'session', sessionId: 'session-a' })
    expect(initial.tabs[0].root).toEqual(expect.objectContaining({ resource: { kind: 'new' } }))
  })

  it('opens resources beside and below the focused pane as nested splits', () => {
    const initial = createWorkspaceState()
    const right = openResource(initial, { kind: 'session', sessionId: 'right' }, 'right')
    const bottom = openResource(right, { kind: 'session', sessionId: 'bottom' }, 'bottom')
    const root = activeWorkspace(bottom).root as Split
    expect(root.direction).toBe('horizontal')
    expect(root.second).toEqual(expect.objectContaining({ type: 'split', direction: 'vertical' }))
    expect(panesOf(root).map((pane) => pane.resource)).toEqual([
      { kind: 'new' },
      { kind: 'session', sessionId: 'right' },
      { kind: 'session', sessionId: 'bottom' },
    ])
    expect(activeWorkspace(bottom).focusedPaneId).toBe(panesOf(root)[2].id)
    expect(panesOf(activeWorkspace(initial).root)).toHaveLength(1)
  })

  it('duplicates a pane for splitting and focuses it without changing the original resource', () => {
    const state = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'session-a' })
    const original = panesOf(activeWorkspace(state).root)[0]
    const split = splitPane(state, original.id, 'vertical')
    const panes = panesOf(activeWorkspace(split).root)
    expect(panes).toHaveLength(2)
    expect(panes[0]).toBe(original)
    expect(panes[1].resource).toEqual(original.resource)
    expect(panes[1].id).not.toBe(original.id)
    expect(activeWorkspace(split).focusedPaneId).toBe(panes[1].id)
    expect(activeWorkspace(focusPane(split, original.id)).focusedPaneId).toBe(original.id)
  })

  it('collapses a removed pane to the surviving sibling while keeping its identity and focus', () => {
    const initial = createWorkspaceState()
    const original = panesOf(activeWorkspace(initial).root)[0]
    const split = splitPane(initial, original.id, 'horizontal')
    const second = panesOf(activeWorkspace(split).root)[1]
    const closed = closePane(split, original.id)
    expect(activeWorkspace(closed).root).toBe(second)
    expect(activeWorkspace(closed).focusedPaneId).toBe(second.id)
    expect(panesOf(activeWorkspace(split).root)).toHaveLength(2)
    const empty = closePane(closed, second.id)
    expect(activeWorkspace(empty).root).toBeNull()
    expect(activeWorkspace(empty).focusedPaneId).toBeNull()
    expect(panesOf(activeWorkspace(openResource(empty, { kind: 'machines', machineId: 'machine-a' })).root)[0].resource).toEqual({ kind: 'machines', machineId: 'machine-a' })
  })

  it('resizes only known splits and clamps both sides to a usable minimum', () => {
    const initial = createWorkspaceState()
    const split = splitPane(initial, activeWorkspace(initial).focusedPaneId!, 'horizontal')
    const root = activeWorkspace(split).root as Split
    expect((activeWorkspace(resizeSplit(split, root.id, 0)).root as Split).ratio).toBe(0.05)
    expect((activeWorkspace(resizeSplit(split, root.id, 1)).root as Split).ratio).toBe(0.95)
    expect((activeWorkspace(resizeSplit(split, root.id, 0.65)).root as Split).ratio).toBe(0.65)
    expect(resizeSplit(split, root.id, NaN)).toBe(split)
    expect(resizeSplit(split, panesOf(root)[0].id, 0.65)).toBe(split)
  })

  it('closes tabs without closing or changing the resources in surviving tabs', () => {
    const initial = createWorkspaceState()
    const second = openResource(initial, { kind: 'session', sessionId: 'session-a' }, 'tab')
    const third = openResource(second, { kind: 'session', sessionId: 'session-b' }, 'tab')
    const selected = activateTab(third, second.activeTabId)
    const closed = closeTab(selected, second.activeTabId)
    expect(closed.activeTabId).toBe(third.activeTabId)
    expect(closed.tabs).toEqual([third.tabs[0], third.tabs[2]])
    expect(closeTab(third, initial.activeTabId).activeTabId).toBe(third.activeTabId)
    const last = closeTab(initial, initial.activeTabId)
    expect(last.tabs).toHaveLength(1)
    expect(panesOf(activeWorkspace(last).root)[0].resource).toEqual({ kind: 'new' })
    expect(last.activeTabId).not.toBe(initial.activeTabId)
  })

  it('does not alter state for unknown tab, pane or split identifiers', () => {
    const state = createWorkspaceState()
    expect(activateTab(state, 'unknown')).toBe(state)
    expect(closeTab(state, 'unknown')).toBe(state)
    expect(focusPane(state, 'unknown')).toBe(state)
    expect(splitPane(state, 'unknown', 'horizontal')).toBe(state)
    expect(closePane(state, 'unknown')).toBe(state)
    expect(resizeSplit(state, 'unknown', 0.3)).toBe(state)
  })

  it('fails explicitly if the active workspace no longer exists', () => {
    expect(() => activeWorkspace({ tabs: [], activeTabId: 'missing' })).toThrow('当前工作区不存在。')
  })

  it('creates distinct tab, pane and split IDs when randomUUID is unavailable on LAN HTTP', () => {
    let counter = 0
    const getRandomValues = vi.fn((bytes: Uint8Array) => { bytes.fill(++counter); return bytes })
    vi.stubGlobal('crypto', { getRandomValues })
    try {
      const split = openResource(createWorkspaceState(), { kind: 'session', sessionId: 'session-a' }, 'right')
      const state = openResource(split, { kind: 'session', sessionId: 'session-b' }, 'tab')
      const splitId = state.tabs[0].root!.id
      const ids = [...state.tabs.map((tab) => tab.id), ...state.tabs.flatMap((tab) => panesOf(tab.root).map((pane) => pane.id)), splitId]
      expect(ids.every((id) => /^[a-f0-9]{32}$/.test(id))).toBe(true)
      expect(new Set(ids).size).toBe(ids.length)
      expect(getRandomValues).toHaveBeenCalledTimes(ids.length)
    } finally { vi.unstubAllGlobals() }
  })

  it('docks resources at left/right/top/bottom/center while protecting non-disposable new panes', () => {
    const initial = createWorkspaceState()
    const basePane = panesOf(activeWorkspace(initial).root)[0]
    const dockedLeft = dockResourceAtPane(initial, { kind: 'session', sessionId: 'left-s' }, basePane.id, 'left')
    const rootAfterLeft = activeWorkspace(dockedLeft).root as Split
    expect(rootAfterLeft.direction).toBe('horizontal')
    expect(panesOf(rootAfterLeft).map((pane) => pane.resource)).toEqual([
      { kind: 'session', sessionId: 'left-s' },
      { kind: 'new' },
    ])

    // Center new-tab mode opens a new tab instead of replacing the target pane
    const protectedCenter = dockResourceAtPane(
      dockedLeft,
      { kind: 'session', sessionId: 'protected-target' },
      basePane.id,
      'center',
      'new-tab',
    )
    expect(protectedCenter.tabs).toHaveLength(2)
    expect(panesOf(protectedCenter.tabs[0].root).some((pane) => pane.id === basePane.id)).toBe(true)
    expect(panesOf(activeWorkspace(protectedCenter).root)[0].resource).toEqual({ kind: 'session', sessionId: 'protected-target' })
  })

  it('moves, swaps, detaches, merges and reorders panes/tabs while preserving pane IDs and pruning emptied tabs', () => {
    const first = openResource(createWorkspaceState(), { kind: 'session', sessionId: 's-1' })
    const paneOne = panesOf(activeWorkspace(first).root)[0]
    const withSecondTab = openResource(first, { kind: 'new', machineId: 'm-1' }, 'tab')
    const tabOneId = withSecondTab.tabs[0].id
    const tabTwoId = withSecondTab.tabs[1].id
    const paneTwo = panesOf(withSecondTab.tabs[1].root)[0]

    // Reorder tabs
    const reordered = reorderTabs(withSecondTab, tabTwoId, 0)
    expect(reordered.tabs.map((tab) => tab.id)).toEqual([tabTwoId, tabOneId])
    expect(reorderTabs(reordered, 'missing', 0)).toBe(reordered)
    expect(reorderTabs(reordered, tabTwoId, 0)).toBe(reordered)

    // Merge second tab into first tab's right split: preserves exact paneTwo.id and removes emptied tab shell
    const merged = mergeTabIntoPane(reordered, tabTwoId, paneOne.id, 'right')
    expect(merged.tabs).toHaveLength(1)
    expect(merged.activeTabId).toBe(tabOneId)
    expect(panesOf(activeWorkspace(merged).root).map((pane) => pane.id)).toEqual([paneOne.id, paneTwo.id])
    expect(activeWorkspace(merged).focusedPaneId).toBe(paneTwo.id)

    // Self-drop and unknown IDs are safe no-ops
    expect(movePaneToPane(merged, paneTwo.id, paneTwo.id, 'left')).toBe(merged)
    expect(movePaneToPane(merged, 'stale-pane', paneOne.id, 'left')).toBe(merged)

    // Multi-pane tab center drop onto another tab is explicitly rejected as a pure no-op
    const withThirdTab = openResource(merged, { kind: 'session', sessionId: 's-3' }, 'tab')
    const paneThree = panesOf(activeWorkspace(withThirdTab).root)[0]
    expect(mergeTabIntoPane(withThirdTab, tabOneId, paneThree.id, 'center')).toBe(withThirdTab)
    // Multi-pane tab edge drop preserves untouched split ratios and unique leaf IDs
    const resizedMerged = resizeSplit(activateTab(withThirdTab, tabOneId), (withThirdTab.tabs[0].root as Split).id, 0.7)
    const edgeMerged = mergeTabIntoPane(resizedMerged, tabOneId, paneThree.id, 'bottom')
    expect(edgeMerged.tabs).toHaveLength(1)
    const allIds = edgeMerged.tabs.flatMap((tab) => panesOf(tab.root).map((pane) => pane.id))
    expect(new Set(allIds).size).toBe(3)
    expect(((edgeMerged.tabs[0].root as Split).second as Split).ratio).toBe(0.7)

    // Center drop swaps pane slots while preserving both pane IDs
    const swapped = movePaneToPane(merged, paneTwo.id, paneOne.id, 'center')
    expect(panesOf(activeWorkspace(swapped).root).map((pane) => pane.id)).toEqual([paneTwo.id, paneOne.id])

    // Detach split pane back to standalone tab preserving exact paneTwo.id
    const detached = detachPaneToTab(swapped, paneTwo.id)
    expect(detached.tabs).toHaveLength(2)
    expect(panesOf(activeWorkspace(detached).root)[0].id).toBe(paneTwo.id)
    expect(panesOf(detached.tabs[0].root)[0].id).toBe(paneOne.id)

    // Find and focus existing session view
    const located = findSessionView(detached, 's-1')
    expect(located).toEqual({ tabId: tabOneId, paneId: paneOne.id })
    const focused = focusView(detached, located!.tabId, located!.paneId)
    expect(focused.activeTabId).toBe(tabOneId)
    expect(activeWorkspace(focused).focusedPaneId).toBe(paneOne.id)

    // Close other tabs keeps only target tab
    const single = closeOtherTabs(focused, tabOneId)
    expect(single.tabs.map((tab) => tab.id)).toEqual([tabOneId])
  })
})
