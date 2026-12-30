import { describe, expect, it } from 'vitest'
import { applyLayoutDelta, layoutPatch, nextLayoutWrite, parseLayoutSnapshot, rebaseWorkspace } from './workspace-layout'
import type { LayoutSnapshot } from './workspace-layout'
import { MAX_WORKSPACE_PANES, MAX_WORKSPACE_TABS, panesOf } from './workspace-state'
import type { LayoutNode, Pane, Resource, Split, WorkspaceState, WorkspaceTab } from './workspace-state'

const id = (n: number) => n.toString(16).padStart(32, '0')
const pane = (n: number, resource: Resource = { kind: 'session', sessionId: 'session-' + n }): Pane =>
  ({ type: 'pane', id: id(n), resource })
const split = (n: number, first: LayoutNode, second: LayoutNode, ratio = 0.5): Split =>
  ({ type: 'split', id: id(n), first, second, ratio, direction: 'horizontal' })
const tab = (n: number, root: LayoutNode | null = pane(n + 10000)): WorkspaceTab =>
  ({ id: id(n), root, focusedPaneId: panesOf(root)[0]?.id ?? null })
const workspace = (...tabs: WorkspaceTab[]): WorkspaceState => ({ tabs, activeTabId: tabs[0].id })
const snapshot = (...tabs: WorkspaceTab[]) => ({ revision: 1, layout: workspace(...tabs) })
const empty = { revision: 0, layout: null }
const a = tab(1), b = tab(2), c = tab(3), d = tab(4)
const target = { kind: 'Deployment', namespace: 'uat', name: 'api', uid: 'uid', resourceVersion: '18' }
const kube: Resource = { kind: 'kubernetes', deviceId: 'device_1', namespace: target.namespace, target }

describe('workspace layout snapshots', () => {
  it('validates locks and merges them independently of aliases, splits and remote closes', () => {
    const locked = { ...a, locked: true }
    const edited = { ...a, alias: '排查', root: split(25, a.root!, pane(26)) }
    const both = { ...edited, locked: true }
    for (const [base, change, other, merged] of [[a, locked, edited, both], [locked, a, both, edited]]) {
      expect(rebaseWorkspace(workspace(base), workspace(change), workspace(other))).toStrictEqual(workspace(merged))
      expect(rebaseWorkspace(workspace(base), workspace(other), workspace(change))).toStrictEqual(workspace(merged))
    }
    for (const stale of [workspace(b), workspace({ ...b, root: split(66, a.root!, b.root!) })]) {
      expect(rebaseWorkspace(workspace(a, b), workspace(locked, b), stale).tabs).toEqual([locked, b])
      expect(rebaseWorkspace(workspace(a, b), stale, workspace(locked, b)).tabs).toEqual([locked, b])
    }
    // Unlocking and closing may be sent together as a single revision.
    expect(rebaseWorkspace(workspace(locked, b), workspace(locked, b), workspace(b))).toEqual(workspace(b))
    expect(rebaseWorkspace(workspace(locked, b), workspace(b), workspace(locked, b))).toEqual(workspace(b))
    const delta = { revision: 2, order: [a.id], activeTabId: a.id }
    for (const value of [true, false]) {
      const tab = { ...a, locked: value }
      expect(parseLayoutSnapshot(snapshot(tab))).toEqual(snapshot(tab))
      const applied = applyLayoutDelta(snapshot(a), { ...delta, tabs: [structuredClone(tab)] })
      expect(applied.layout?.tabs[0].locked).toBe(value)
      expect(applied.layout?.tabs[0].root).toBe(a.root)
    }
    for (const locked of [null, 'true', 1, [], {}]) {
      const tabs = [{ ...a, locked }]
      expect(() => parseLayoutSnapshot({ revision: 1, layout: { activeTabId: a.id, tabs } })).toThrow()
      expect(() => applyLayoutDelta(snapshot(a), { ...delta, tabs })).toThrow()
    }
  })

  it('validates tab aliases in snapshots and deltas and keeps pane identity across a rename', () => {
    const alias = '🍋'.repeat(100)
    const renamed = { ...a, alias }
    const base = snapshot(a, b)
    expect(layoutPatch(base, workspace(renamed, b))).toEqual({ revision: 1, tabs: [renamed] })
    const delta = { revision: 2, order: [a.id, b.id], activeTabId: a.id, tabs: [structuredClone(renamed)] }
    const applied = applyLayoutDelta(base, delta)
    expect(applied.layout?.tabs[0].alias).toBe(alias)
    expect(applied.layout?.tabs[0].root).toBe(a.root)
    expect(applied.layout?.tabs[1]).toBe(b)
    expect(layoutPatch(applied, workspace(a, b))).toEqual({ revision: 2, tabs: [a] })
    for (const name of [null, false, 123, [], {}, '', ' ', ' a', 'b ', 'a\nb', 'a\u0085b', 'a\u2028b', '\ud800', alias + 'x']) {
      const bad = { ...a, alias: name }
      expect(() => parseLayoutSnapshot({ revision: 1, layout: { ...base.layout, tabs: [bad] } })).toThrow()
      expect(() => applyLayoutDelta(base, { ...delta, tabs: [bad] })).toThrow()
    }
  })

  it('merges a rename or reset with another device’s split, and never reopens a remotely closed tab', () => {
    const named = { ...a, alias: '对比' }
    const divided = { ...a, root: split(25, a.root!, pane(26)) }
    const both = { ...divided, alias: '对比' }
    for (const [base, edited, other, merged] of [[a, named, divided, both], [named, a, both, divided]]) {
      expect(rebaseWorkspace(workspace(base), workspace(edited), workspace(other))).toEqual(workspace(merged))
      expect(rebaseWorkspace(workspace(base), workspace(other), workspace(edited))).toEqual(workspace(merged))
    }
    expect(rebaseWorkspace(workspace(a, b), workspace(named, b), workspace(b))).toEqual(workspace(b))
  })

  it('sends only sidebar changes, retaining references and omitting credentials or transient UI state', () => {
    const initial = snapshot(a, b)
    const sidebar = {
      width: 310, collapsed: false, filters: { projects: true, machines: true, archived: false },
      foldedProjects: ['proj-1'], expandedClusters: ['k8s'], collapsedActiveParents: [['project:p', '']] as [string, string][],
    }
    const changed = { ...initial.layout, sidebar }
    expect(layoutPatch(initial, changed)).toEqual({ revision: 1, sidebar })
    const applied = applyLayoutDelta(initial, { revision: 2, order: [a.id, b.id], activeTabId: a.id, tabs: [], sidebar })
    expect(applied.layout?.tabs).toBe(initial.layout.tabs)
    expect(applied.layout?.sidebar).toEqual(sidebar)
    expect(layoutPatch(applied, structuredClone(changed))).toBeNull()
    const later = applyLayoutDelta(applied, { revision: 3, order: [b.id, a.id], activeTabId: b.id, tabs: [] })
    expect(later.layout?.sidebar).toBe(applied.layout?.sidebar)
    for (const invalid of [
      null, { width: 421 }, { width: 219 }, { width: 312.5 }, { collapsed: 0 }, { search: 'sensitive' },
      { filters: { ...sidebar.filters, token: 'secret' } }, { filters: { projects: true } },
      { foldedProjects: ['a', 'a'] }, { foldedProjects: ['a b'] }, { foldedDevices: ['字'.repeat(342)] },
      { expandedClusters: [''] }, { collapsedActiveParents: [['one']] }, { collapsedActiveParents: [['a', ''], ['a', 'b']] },
      { foldedMachines: Array.from({ length: 4097 }, (_, i) => String(i)) },
      { foldedAgents: Array.from({ length: 300 }, (_, i) => 'x'.repeat(1000) + i) },
    ]) {
      expect(() => parseLayoutSnapshot({ revision: 1, layout: { ...initial.layout, sidebar: invalid } })).toThrow()
    }
  })

  it('merges independent tree toggles and filter changes across devices', () => {
    const base = { ...workspace(a), sidebar: {
      width: 310, foldedMachines: ['off'], filters: { projects: true, machines: false, archived: false },
    } }
    const local = { ...base, sidebar: { ...base.sidebar, foldedMachines: ['local'], filters: { ...base.sidebar.filters, machines: true } } }
    const remote = { ...base, sidebar: { ...base.sidebar, width: 320, foldedMachines: ['off', 'remote'], filters: { ...base.sidebar.filters, archived: true } } }
    const merged = rebaseWorkspace(base, local, remote)
    expect(merged.sidebar).toEqual({ width: 320, foldedMachines: ['remote', 'local'], filters: { projects: true, machines: true, archived: true } })
    expect(merged.tabs).toBe(local.tabs)
  })

  it('retains every supported view, optional context, empty tabs and split focus', () => {
    const resources: Resource[] = [
      { kind: 'new', projectId: 'p', machineId: 'm', workspaceId: 'w', cwd: '/work/app', harnessId: 'codex',
        modelId: 'provider/model', requireModelReview: false, resumeSessionId: 'thread:1', resumeTitle: '继续对话' },
      { kind: 'work-overview' }, { kind: 'work-usage' }, { kind: 'session', sessionId: 'abc.123' }, { kind: 'project', projectId: 'p' },
      { kind: 'case', caseId: 'c', projectId: 'p', title: '验收' }, { kind: 'script-run', runId: 'r', title: '脚本' },
      { kind: 'table', tableId: 't', title: '表格' }, { kind: 'memory', memoryId: 'm', title: '记忆' },
      { kind: 'attachment', sessionId: 'session_abc', assetId: 'asset-123' },
      { kind: 'website', sessionId: 'session_abc', pageId: id(61) },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef', pageId: id(62) },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef', pageId: id(63), sessionId: 'session_abc', viewId: 'image' },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef', pageId: id(64), viewId: 'personal:' + 'a'.repeat(64) },
      ...['web', 'graphic', 'markdown', 'table', 'tree', 'formatted', 'source', 'image', 'pdf', 'docx', 'xlsx', 'pptx', 'audio', 'video', 'model', 'archive', 'choose', 'personal:' + 'a'.repeat(64)].map(viewId =>
        ({ kind: 'attachment' as const, sessionId: 's', assetId: 'a', viewId })),
      { kind: 'machines' }, { kind: 'machine', machineId: 'm', section: 'directories', harnessId: 'pi', cwd: '/work' },
      { kind: 'terminal', sessionId: 'ssh' }, { kind: 'kubernetes-logs', sessionId: 'logs' }, kube,
    ]
    const state = snapshot(tab(1, null), tab(2, split(30, pane(31), pane(32), 0.05)),
      ...resources.map((resource, i) => tab(40 + i, pane(100 + i, resource))))
    expect(parseLayoutSnapshot(empty)).toEqual(empty)
    expect(parseLayoutSnapshot(structuredClone(state))).toStrictEqual(state)
  })

  it('rejects unknown resource fields, drafts, actions, secrets and invalid remote targets on read and write', () => {
    const invalid = [
      { kind: 'new', draft: 'private' }, { kind: 'new', requireModelReview: 'no' },
      { kind: 'work-usage', projectId: 'private' }, { kind: 'work-usage', rows: [] },
      { kind: 'attachment', sessionId: 's' }, { kind: 'attachment', assetId: 'a' },
      { kind: 'website', sessionId: 's' }, { kind: 'website', pageId: id(9) },
      { kind: 'website', sessionId: '../s', pageId: id(9) },
      { kind: 'website', sessionId: 's', pageId: 'https://example.test/private' },
      { kind: 'website', sessionId: 's', pageId: id(9), url: 'https://example.test/private' },
      { kind: 'website', sessionId: 's', pageId: id(9), title: 'private' },
      { kind: 'preview-session', previewSessionId: 'invalid', pageId: id(9) },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef' },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef', pageId: id(9), url: 'https://example.test' },
      { kind: 'preview-session', previewSessionId: 'psess_0123456789abcdef0123456789abcdef', pageId: id(9), viewId: 'personal:wrong' },
      { kind: 'attachment', sessionId: 's', assetId: '../a' }, { kind: 'attachment', sessionId: '.', assetId: 'a' },
      { kind: 'attachment', sessionId: 's', assetId: 'a', url: 'blob:private' },
      { kind: 'attachment', sessionId: 's', assetId: 'a', viewToken: 'secret' },
      { kind: 'attachment', sessionId: 's', assetId: 'a', title: 'report' },
      ...[null, 1, true, {}, [], '', 'WEB', 'personal:wrong', 'personal:' + 'g'.repeat(64), 'blob:private'].map(viewId =>
        ({ kind: 'attachment', sessionId: 's', assetId: 'a', viewId })),
      { kind: 'attachment', sessionId: 's', assetId: 'a', viewId: 'source', viewToken: 'secret' },
      { kind: 'new', cwd: 'a'.repeat(4097) }, { kind: 'machine', machineId: 'm', section: 'delete' },
      { kind: 'table', tableId: '..' }, { kind: 'project', projectId: 'p/q' }, { kind: 'session' },
      { kind: 'case', caseId: 'c', title: 'title\n' }, { kind: 'terminal', sessionId: 's', command: ['ls'] },
      { kind: 'script-run', runId: 'r', execute: true }, { kind: 'restart' }, { kind: 'toString' },
      { ...kube, target: { ...target, token: 'x' } }, { ...kube, namespace: 'other' },
    ]
    for (const value of invalid) {
      const raw = snapshot(tab(1, pane(2, value as Resource)))
      expect(() => parseLayoutSnapshot(raw)).toThrow()
      expect(() => layoutPatch(empty, raw.layout)).toThrow()
    }
  })

  it('validates revision, shape, focus, global identifier uniqueness and ratio', () => {
    const raw = snapshot(a)
    for (const bad of [
      null, { revision: 0 }, { ...empty, revision: 1 }, { ...raw, revision: 0 }, { ...raw, revision: 0.1 },
      { ...raw, revision: Number.MAX_SAFE_INTEGER + 1 }, { ...raw, draft: {} }, { ...raw, layout: { tabs: [], activeTabId: '' } },
      { ...raw, layout: { ...raw.layout, activeTabId: b.id } }, snapshot({ ...a, id: 'A'.repeat(32) }),
      snapshot(a, a), snapshot(a, tab(2, a.root)), snapshot(a, tab(2, pane(1))),
      snapshot({ ...a, root: null }), snapshot({ ...a, focusedPaneId: null }), snapshot({ ...a, focusedPaneId: b.focusedPaneId }, b),
      snapshot({ ...tab(1, split(3, pane(4), pane(5))), focusedPaneId: id(3) }),
      snapshot(tab(1, split(3, pane(4), pane(5), 0.951))), snapshot(tab(1, split(3, pane(4), pane(5), NaN))),
    ]) expect(() => parseLayoutSnapshot(bad)).toThrow()
  })

  it('accepts the exact caps and rejects a further tab, pane or oversized UTF-8 tab', () => {
    const tabs = Array.from({ length: MAX_WORKSPACE_TABS }, (_, i) => tab(i))
    expect(parseLayoutSnapshot(snapshot(...tabs)).layout?.tabs).toHaveLength(MAX_WORKSPACE_TABS)
    expect(() => parseLayoutSnapshot(snapshot(...tabs, tab(2000)))).toThrow(/标签/)
    function many(count: number, resource: Resource): LayoutNode {
      let root: LayoutNode = pane(100, resource)
      for (let i = 1; i < count; i++) root = split(500 + i, root, pane(100 + i, resource))
      return root
    }
    const resource: Resource = { kind: 'new' }
    expect(parseLayoutSnapshot(snapshot(tab(1, many(MAX_WORKSPACE_PANES, resource)))).revision).toBe(1)
    expect(() => parseLayoutSnapshot(snapshot(tab(1, many(MAX_WORKSPACE_PANES + 1, resource))))).toThrow(/面板/)
    expect(() => layoutPatch(empty, workspace(tab(1, many(30, { kind: 'new', cwd: '岛'.repeat(4000) }))))).toThrow(/256 KiB/)
  })
})

describe('workspace layout synchronization', () => {
  it('emits only changed fields, and uses the order for tab creation, reordering and deletion', () => {
    const base = snapshot(a, b)
    const next = tab(2, pane(10, kube))
    expect(layoutPatch(empty, base.layout)).toEqual({ revision: 0, tabs: [a, b], order: [a.id, b.id], activeTabId: a.id })
    expect(layoutPatch(base, structuredClone(base.layout))).toBeNull()
    expect(layoutPatch(base, { ...base.layout, activeTabId: b.id })).toEqual({ revision: 1, activeTabId: b.id })
    expect(layoutPatch(base, workspace(a, next))).toEqual({ revision: 1, tabs: [next] })
    expect(layoutPatch(base, workspace(b, c))).toEqual({ revision: 1, order: [b.id, c.id], tabs: [c], activeTabId: b.id })
    expect(layoutPatch(base, { ...workspace(b, a), activeTabId: a.id })).toEqual({ revision: 1, order: [b.id, a.id] })
    expect(() => layoutPatch(base, workspace(b, b))).toThrow(/重复/)
    expect(() => layoutPatch({ ...base, revision: Number.MAX_SAFE_INTEGER }, workspace(a))).toThrow(/版本/)
    const old = tab(1, pane(10, { kind: 'new', machineId: 'dev', modelId: undefined }))
    expect(layoutPatch(snapshot(old), workspace(tab(1, pane(10, { machineId: 'dev', kind: 'new' }))))).toBeNull()
  })

  it('applies sparse updates, removes absent tabs and reuses unchanged panes even across a move', () => {
    const first = pane(101, kube)
    const base = snapshot(tab(1, split(3, first, pane(102))), b)
    const replacement = tab(4, structuredClone(first))
    const raw = { revision: 3, activeTabId: b.id, order: [b.id, replacement.id], tabs: [replacement] }
    const next = applyLayoutDelta(base, raw)
    expect(next.layout?.tabs[0]).toBe(b)
    expect(next.layout?.tabs[1].root).toBe(first)
    expect(applyLayoutDelta(next, { revision: 3 })).toBe(next)
    expect(applyLayoutDelta(next, { ...structuredClone(next), revision: 1 }).layout).toBe(next.layout)
    expect(applyLayoutDelta(next, empty)).toEqual(empty)
    expect(applyLayoutDelta(empty, { ...raw, tabs: [replacement, b] })).toEqual(next)
  })

  it('persists and merges independent view changes for two panes of the same attachment', () => {
    const file = { kind: 'attachment' as const, sessionId: 's', assetId: 'a' }
    const pair = (left: string, right: string) => tab(1, split(2,
      pane(3, { ...file, viewId: left }), pane(4, { ...file, viewId: right })))
    const base = snapshot(pair('tree', 'source'))
    const local = workspace(pair('formatted', 'source'))
    const remote = workspace(pair('tree', 'formatted'))
    const patch = layoutPatch(base, local)
    expect(patch).toEqual({ revision: 1, tabs: local.tabs })
    const next = applyLayoutDelta(base, { ...patch, revision: 2, activeTabId: id(1), order: [id(1)] })
    expect(next.layout).toEqual(local)
    expect(panesOf(next.layout!.tabs[0].root)[1]).toBe(panesOf(base.layout.tabs[0].root)[1])
    expect(rebaseWorkspace(base.layout, local, remote)).toEqual(workspace(pair('formatted', 'formatted')))
  })

  it('syncs a replacement attachment while retaining the original conversation and split position', () => {
    const layout = (assetId: string) => ({ ...tab(1, split(3, pane(4),
      pane(5, { kind: 'attachment', sessionId: 'session-4', assetId }), 0.61)), focusedPaneId: id(5) })
    const base = snapshot(layout('first'))
    const updated = layout('second')
    const patch = layoutPatch(base, workspace(updated))
    expect(patch).toEqual({ revision: 1, tabs: [updated] })
    const next = applyLayoutDelta(base, { ...patch, revision: 2, activeTabId: id(1), order: [id(1)] })
    expect(next.layout).toEqual(workspace(updated))
    expect(panesOf(next.layout!.tabs[0].root)[0]).toBe(panesOf(base.layout.tabs[0].root)[0])
  })

  it('rejects malformed deltas and collisions with omitted but retained tabs', () => {
    const raw = { revision: 2, activeTabId: a.id, order: [a.id, b.id], tabs: [] }
    for (const change of [
      { revision: 2 }, { ...raw, revision: 1 }, { ...raw, revision: 0 }, { ...raw, tabs: [c] },
      { ...raw, order: [a.id, a.id] }, { ...raw, order: [a.id, c.id] }, { ...raw, tabs: [a, a] },
      { ...raw, tabs: [tab(2, a.root)] }, { ...raw, activeTabId: c.id }, { ...raw, draft: 'text' },
    ]) expect(() => applyLayoutDelta(snapshot(a, b), change)).toThrow()
  })
})

describe('batched workspace writes', () => {
  function largeTab(n: number, moved: Pane, fill = '新') {
    const resource: Resource = { kind: 'new', cwd: fill.repeat(4000) }
    let root: LayoutNode = moved
    for (let i = 0; i < 20; i++) {
      const start = 50000 + n * 100 + i
      root = split(start, root, pane(start + 50, resource))
    }
    return tab(n, root)
  }

  function save(base: LayoutSnapshot, local: WorkspaceState) {
    const { patch, sent } = nextLayoutWrite(base, local)!
    expect(new TextEncoder().encode(JSON.stringify(patch)).length).toBeLessThan(1 << 20)
    const result = applyLayoutDelta(base, {
      revision: base.revision + 1, order: patch.order ?? base.layout?.tabs.map(t => t.id),
      activeTabId: patch.activeTabId ?? base.layout?.activeTabId, tabs: patch.tabs ?? [],
    })
    expect(result.layout).toEqual(sent)
    return result
  }

  it('saves both ends of a swap in the same revision and finishes on the desired tab', () => {
    const panes = Array.from({ length: 8 }, (_, i) => pane(200 + i))
    const before = snapshot(...panes.map((p, i) => largeTab(i, p, '旧')))
    const next = workspace(...panes.map((p, i) => largeTab(i, i === 0 ? panes[7] : i === 7 ? panes[0] : p)))
    next.activeTabId = id(6)
    const partial = save(before, next)
    const tabs = partial.layout!.tabs
    expect(tabs[0].focusedPaneId === panes[7].id).toBe(tabs[7].focusedPaneId === panes[0].id)
    const last = save(partial, next)
    expect(last.layout).toEqual(next)
    expect(nextLayoutWrite(last, next)).toBeNull()
  })

  it('retains a closed source tab while the large destination is deferred', () => {
    const moving = pane(200)
    const tabs = [1, 2, 3, 4]
    const before = snapshot(tab(8, moving), ...tabs.map(n => largeTab(n, pane(200 + n), '旧')))
    const next = workspace(largeTab(9, moving), ...tabs.map(n => largeTab(n, pane(200 + n))))
    const partial = save(before, next)
    expect(partial.layout?.tabs.map(t => t.id)).toContain(id(8))
    expect(partial.layout?.tabs.map(t => t.id)).not.toContain(id(9))
    expect(save(partial, next).layout).toEqual(next)
  })

  it('rejects a connected rotation larger than one request before writing any changes', () => {
    const panes = Array.from({ length: 5 }, (_, i) => pane(200 + i))
    const before = snapshot(...panes.map((p, i) => tab(i, p)))
    const next = workspace(...panes.map((_, i) => largeTab(i, panes[(i + 1) % panes.length])))
    expect(() => nextLayoutWrite(before, next)).toThrow(/1 MiB/)
  })
})

describe('three-way workspace rebase', () => {
  it('keeps the local selection and resource references on remote focus changes and resizes', () => {
    const first = pane(20, kube)
    const second = pane(21)
    const base = workspace(tab(1, split(30, first, second)), b)
    const remote = structuredClone(base)
    remote.activeTabId = b.id
    remote.tabs[0].focusedPaneId = second.id
    expect(rebaseWorkspace(base, base, remote)).toBe(base)
    const changed = remote.tabs[0].root as Split
    changed.ratio = 0.7
    const result = rebaseWorkspace(base, base, remote)
    expect(result.activeTabId).toBe(a.id)
    expect(result.tabs[0].focusedPaneId).toBe(first.id)
    expect((result.tabs[0].root as Split).ratio).toBe(0.7)
    expect((result.tabs[0].root as Split).first).toBe(first)
    expect(result.tabs[1]).toBe(b)
    expect(rebaseWorkspace(base, base, workspace(tab(1, second))).tabs[0].focusedPaneId).toBe(second.id)
  })

  it('keeps real local edits, merges independent changes, and does not revive closed tabs for focus alone', () => {
    const left = pane(10), right = pane(11)
    const pair = tab(1, split(12, left, right))
    const localB = tab(2, pane(22)), remoteC = tab(3, pane(33))
    const result = rebaseWorkspace(workspace(pair, b, c, d),
      workspace({ ...pair, focusedPaneId: right.id }, localB, c),
      workspace(remoteC, tab(2, pane(24)), d))
    expect(result).toEqual(workspace(remoteC, localB))
    expect(result.tabs[1]).toBe(localB)
    expect(rebaseWorkspace(workspace(a, b), workspace(a, localB), workspace(a))).toEqual(workspace(a, localB))
    const blank = rebaseWorkspace(workspace(a, b), workspace(a), workspace(b))
    expect(blank.tabs).toHaveLength(1)
    expect([a.id, b.id]).not.toContain(blank.activeTabId)
    expect(panesOf(blank.tabs[0].root)[0].resource.kind).toBe('new')
  })

  it('combines different panes in one stable split and prioritizes a locally edited pane on conflict', () => {
    const left = pane(10), right = pane(11)
    const base = workspace(tab(1, split(12, left, right)))
    const ours = pane(10, { kind: 'project', projectId: 'app' })
    const theirs = pane(11, { kind: 'work-overview' })
    const local = workspace(tab(1, split(12, ours, right)))
    const remote = workspace(tab(1, split(12, pane(10, kube), theirs, 0.6)))
    expect(rebaseWorkspace(base, local, remote)).toEqual(workspace(tab(1, split(12, ours, theirs, 0.6))))
  })

  it('keeps moves atomic when a local change conflicts with a remote drag, swap or detach', () => {
    const x = pane(10), y = pane(11), z = pane(12)
    const first = tab(1, x), second = tab(2, y), third = tab(3, z)
    const base = workspace(first, second, third)
    const edited = tab(1, pane(10, kube))
    const local = workspace(edited, second, third)
    const moved = workspace(tab(2, split(22, y, x)), third, d)
    expect(rebaseWorkspace(base, local, moved)).toEqual(workspace(edited, second, third, d))
    expect(rebaseWorkspace(base, workspace(second, third), moved)).toEqual(workspace(second, third, d))
    const swapped = workspace(tab(1, y), tab(2, z), tab(3, x))
    expect(rebaseWorkspace(base, local, swapped)).toBe(local)
    const pair = tab(1, split(23, x, y))
    const detached = workspace(tab(1, y), tab(4, x))
    const changed = workspace(tab(1, split(23, edited.root!, y)))
    expect(rebaseWorkspace(workspace(pair), changed, detached)).toEqual(changed)
  })

  it('does not apply half of a nested pane swap when a moved pane also has a local edit', () => {
    const nested = (first: Pane, last: Pane) => workspace(tab(1,
      split(30, split(31, first, pane(11)), split(32, pane(12), last))))
    const local = nested(pane(10, kube), pane(13))
    expect(rebaseWorkspace(nested(pane(10), pane(13)), local, nested(pane(13), pane(10)))).toBe(local)
  })

  it('retains insertions, remote moves and independent permutations from both clients', () => {
    const x = tab(5), y = tab(6)
    const base = workspace(a, b, c, d)
    const merged = rebaseWorkspace(base, workspace(b, x, a, c, d), workspace(a, b, d, y, c))
    expect(merged.tabs).toEqual([b, x, a, d, y, c])
    expect(merged.activeTabId).toBe(b.id)
    expect(rebaseWorkspace(base, workspace(a, x, b, c), workspace(c, b, a, d)).tabs).toEqual([c, b, a, x])
    expect(rebaseWorkspace(base, workspace(c, a, b, d), workspace(b, c, a, d)).tabs).toEqual([c, a, b, d])
  })

  it('rejects concurrent additions over the cap rather than dropping one', () => {
    const tabs = Array.from({ length: MAX_WORKSPACE_TABS - 1 }, (_, i) => tab(i))
    expect(() => rebaseWorkspace(workspace(...tabs), workspace(...tabs, tab(2000)), workspace(...tabs, tab(2001)))).toThrow(/标签/)
  })
})
