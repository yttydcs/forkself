import { describe, expect, it, vi } from 'vitest'
import {
  activateTab,
  activeWorkspace,
  closeOtherTabs,
  closePane,
  closeTab,
  createWorkspaceState,
  detachPaneToTab,
  dockResourceAtPane,
  findCaseView,
  findSessionView,
  focusPane,
  focusView,
  mergeTabIntoPane,
  movePaneToPane,
  openOrFocusWorkOverview,
  openResource,
  panesOf,
  reorderTabs,
  resizeSplit,
  resolveMachineSection,
  splitPane,
} from './workspace-state'
import type { Split } from './workspace-state'

describe('workspace layout state', () => {
  it('opens work overview separately and refocuses its pane even after splitting and switching tabs', () => {
    const initial = createWorkspaceState()
    const overview = openOrFocusWorkOverview(initial)
    expect(overview.tabs).toHaveLength(2)
    expect(overview.tabs[0]).toBe(initial.tabs[0])
    const pane = panesOf(activeWorkspace(overview).root)[0]
    expect(pane.resource).toEqual({ kind: 'work-overview' })
    expect(openOrFocusWorkOverview(overview)).toBe(overview)

    const split = openResource(overview, { kind: 'session', sessionId: 'worker' }, 'right')
    const returned = openOrFocusWorkOverview(activateTab(split, initial.activeTabId))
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
