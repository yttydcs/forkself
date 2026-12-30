import { isValidPreviewSessionId } from './preview-session-contract'
import { remoteId, remoteText } from './remote-contract'
import { parseRemoteResource } from './remote-navigation'
import { isPlainObject } from './shared/contract-validators'
import {
  createWorkspaceState, isValidWorkspaceTabAlias, MAX_WORKSPACE_PANES, MAX_WORKSPACE_TABS, panesOf, resolveMachineSection,
  WORKSPACE_PANE_LIMIT_MESSAGE, WORKSPACE_TAB_LIMIT_MESSAGE,
} from './workspace-state'
import type { LayoutNode, Resource, WorkspaceSidebar, WorkspaceState, WorkspaceTab } from './workspace-state'

export type LayoutSnapshot = { revision: number; layout: WorkspaceState | null }
export type LayoutPatch = { revision: number; order?: string[]; activeTabId?: string; tabs?: WorkspaceTab[]; sidebar?: WorkspaceSidebar }

const maxTabBytes = 256 * 1024
const maxLayoutBytes = 64 * 1024 * 1024
const maxWriteBytes = 1024 * 1024
const encoder = new TextEncoder()
const idPattern = /^[0-9a-f]{32}$/
const tabBytes = (tab: unknown) => encoder.encode(JSON.stringify(tab)).byteLength

function requireLayout(valid: unknown, message = '工作区布局格式无效。'): asserts valid {
  if (!valid) throw new Error(message)
}

function record(value: unknown, keys?: readonly string[]) {
  requireLayout(isPlainObject(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null))
  if (keys) requireLayout(Object.keys(value).every(key => keys.includes(key)), '工作区布局含有未知字段。')
  return value
}

function revision(value: unknown) {
  requireLayout(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, '工作区布局版本无效。')
  return value
}

function layoutId(value: unknown) {
  requireLayout(typeof value === 'string' && idPattern.test(value), '工作区标签或面板 ID 无效。')
  return value
}

function uniqueId(value: unknown, ids: Set<string>) {
  const id = layoutId(value)
  requireLayout(!ids.has(id), '工作区标签或面板 ID 重复。')
  ids.add(id)
  return id
}

type Check = (value: unknown) => void
const optional = (check: Check): Check => value => { if (value !== undefined) check(value) }
const optionalId = optional(remoteId)
const text = (max: number) => optional(value => remoteText(value, max))
const contextFields = { projectId: optionalId, harnessId: text(128), cwd: text(4096), modelId: text(512) }
const checkPreviewViewId: Check = value => requireLayout(typeof value === 'string' &&
  (['web', 'graphic', 'markdown', 'table', 'tree', 'formatted', 'source', 'image', 'pdf', 'docx', 'xlsx', 'pptx', 'audio', 'video', 'model', 'archive'].includes(value)
    || value === 'choose' || /^personal:[a-f0-9]{64}$/.test(value)), '附件预览视图无效。')

const resourceFields = {
  new: {
    ...contextFields, machineId: optionalId, workspaceId: optionalId, resumeSessionId: text(512), resumeTitle: text(512),
    requireModelReview: optional(value => requireLayout(typeof value === 'boolean', '模型确认标记无效。')),
  },
  session: { sessionId: remoteId },
  website: { sessionId: remoteId, pageId: layoutId },
  'preview-session': {
    previewSessionId: value => requireLayout(isValidPreviewSessionId(value), '预览会话 ID 无效。'),
    pageId: layoutId,
    sessionId: optionalId,
    viewId: optional(checkPreviewViewId),
  },
  attachment: {
    sessionId: remoteId, assetId: remoteId,
    viewId: optional(checkPreviewViewId),
  },
  'work-overview': {},
  'work-usage': {},
  case: { caseId: remoteId, projectId: optionalId, title: text(512) },
  project: { projectId: remoteId },
  'script-run': { runId: remoteId, title: text(512) },
  table: { tableId: remoteId, title: text(512) },
  memory: { memoryId: remoteId, title: text(512) },
  machines: { machineId: optionalId },
  machine: { ...contextFields, machineId: remoteId, section: resolveMachineSection },
  terminal: { sessionId: remoteId },
  'kubernetes-logs': { sessionId: remoteId },
  kubernetes: {
    deviceId: remoteId, namespace: text(253),
    target: optional(value => record(value, ['kind', 'namespace', 'name', 'uid', 'resourceVersion'])),
  },
} satisfies { [K in Resource['kind']]: Record<Exclude<keyof Extract<Resource, { kind: K }>, 'kind'>, Check> }

function checkResource(value: unknown) {
  const data = record(value)
  requireLayout(typeof data.kind === 'string' && Object.hasOwn(resourceFields, data.kind), '工作区资源类型无效。')
  const rules: Record<string, Check> = resourceFields[data.kind as Resource['kind']]
  requireLayout(Object.keys(data).every(key => key === 'kind' || Object.hasOwn(rules, key)), '工作区资源含有未允许的字段。')
  for (const [key, check] of Object.entries(rules)) check(data[key])
  if (data.kind === 'kubernetes') parseRemoteResource(data)
}

function checkTab(raw: unknown, ids: Set<string>) {
  const tab = record(raw, ['id', 'root', 'focusedPaneId', 'alias', 'locked'])
  uniqueId(tab.id, ids)
  if ('locked' in tab) requireLayout(typeof tab.locked === 'boolean', '工作区标签锁定状态无效。')
  if ('alias' in tab) requireLayout(isValidWorkspaceTabAlias(tab.alias), '工作区标签名称无效。')
  let leaves = 0
  let focused = false
  function visit(value: unknown, depth: number) {
    requireLayout(depth <= MAX_WORKSPACE_PANES, WORKSPACE_PANE_LIMIT_MESSAGE)
    const node = record(value)
    const id = uniqueId(node.id, ids)
    if (node.type === 'pane') {
      record(node, ['type', 'id', 'resource'])
      requireLayout(++leaves <= MAX_WORKSPACE_PANES, WORKSPACE_PANE_LIMIT_MESSAGE)
      checkResource(node.resource)
      if (tab.focusedPaneId === id) focused = true
      return
    }
    requireLayout(node.type === 'split', '工作区分屏类型无效。')
    record(node, ['type', 'id', 'direction', 'ratio', 'first', 'second'])
    requireLayout(node.direction === 'horizontal' || node.direction === 'vertical', '工作区分屏方向无效。')
    requireLayout(typeof node.ratio === 'number' && node.ratio >= 0.05 && node.ratio <= 0.95, '工作区分屏比例无效。')
    visit(node.first, depth + 1)
    visit(node.second, depth + 1)
  }
  if (tab.root !== null) visit(tab.root, 1)
  requireLayout(tab.root === null ? tab.focusedPaneId === null : focused, '工作区焦点必须指向当前标签中的面板。')
  const bytes = tabBytes(tab)
  requireLayout(bytes <= maxTabBytes, '单个工作区标签不能超过 256 KiB。')
  return bytes
}

function checkCount(count: number) {
  requireLayout(count > 0, '工作区至少需要一个标签。')
  requireLayout(count <= MAX_WORKSPACE_TABS, WORKSPACE_TAB_LIMIT_MESSAGE)
}

function visitTree(node: LayoutNode | null, visit: (item: LayoutNode) => void) {
  if (!node) return
  visit(node)
  if (node.type === 'split') {
    visitTree(node.first, visit)
    visitTree(node.second, visit)
  }
}

const sidebarLists = ['foldedMachines', 'foldedProjects', 'foldedResidentGroups', 'foldedAgents', 'foldedDevices', 'expandedClusters', 'expandedIdleParents'] as const
const sidebarFlags = ['collapsed', 'unresolvedExpanded', 'archivedExpanded'] as const
const filterKeys = ['projects', 'machines', 'archived'] as const

function sidebarKey(value: unknown): string {
  requireLayout(typeof value === 'string' && value.length > 0 && encoder.encode(value).length <= 1024 &&
    !/[\s\p{Cc}]/u.test(value), '侧栏节点标识无效。')
  return value
}

function checkSidebar(value: unknown) {
  const data = record(value, [...sidebarLists, ...sidebarFlags, 'width', 'filters', 'collapsedActiveParents'])
  if ('width' in data) {
    requireLayout(typeof data.width === 'number' && Number.isInteger(data.width) && data.width >= 220 && data.width <= 420, '侧栏宽度无效。')
  }
  for (const flag of sidebarFlags) {
    if (flag in data) requireLayout(typeof data[flag] === 'boolean', '侧栏开关无效。')
  }
  if ('filters' in data) {
    const filters = record(data.filters, filterKeys)
    requireLayout(filterKeys.every(key => typeof filters[key] === 'boolean'), '侧栏筛选无效。')
  }
  for (const field of [...sidebarLists, 'collapsedActiveParents']) {
    if (!(field in data)) continue
    const list = data[field]
    requireLayout(Array.isArray(list) && list.length <= 4096, '侧栏节点列表无效或超过 4096 项。')
    const keys = new Set<string>()
    for (const item of list) {
      let key: string
      if (field === 'collapsedActiveParents') {
        requireLayout(Array.isArray(item) && item.length === 2, '侧栏子会话折叠状态无效。')
        key = sidebarKey(item[0])
        if (item[1] !== '') sidebarKey(item[1])
      } else key = sidebarKey(item)
      requireLayout(!keys.has(key), '侧栏节点重复。')
      keys.add(key)
    }
  }
  requireLayout(tabBytes(value) <= 256 * 1024, '侧栏布局不能超过 256 KiB。')
}

function checkWorkspace(raw: unknown, baseline?: WorkspaceState | null): asserts raw is WorkspaceState {
  const state = record(raw, ['tabs', 'activeTabId', 'sidebar'])
  if (state.sidebar !== undefined && state.sidebar !== baseline?.sidebar) checkSidebar(state.sidebar)
  requireLayout(Array.isArray(state.tabs))
  checkCount(state.tabs.length)
  const trusted = new Set(baseline?.tabs)
  // A focus change, reorder or close cannot change the size or IDs of a retained tree.
  if (state.tabs.every(tab => trusted.has(tab))) {
    requireLayout(new Set(state.tabs).size === state.tabs.length, '工作区标签 ID 重复。')
    requireLayout(state.tabs.some(tab => tab.id === state.activeTabId), '工作区的当前标签不存在。')
    return
  }
  const ids = new Set<string>()
  let bytes = 0
  for (const tab of state.tabs) {
    if (trusted.has(tab)) {
      // Moving a pane can create a collision even with a tab omitted from the delta.
      uniqueId(tab.id, ids)
      visitTree(tab.root, node => uniqueId(node.id, ids))
      if (state.tabs.length * maxTabBytes > maxLayoutBytes) bytes += tabBytes(tab)
    } else {
      bytes += checkTab(tab, ids)
    }
    requireLayout(bytes <= maxLayoutBytes, '工作区布局不能超过 64 MiB。')
  }
  requireLayout(state.tabs.some(tab => tab.id === state.activeTabId), '工作区的当前标签不存在。')
}

export function parseLayoutSnapshot(raw: unknown): LayoutSnapshot {
  const data = record(raw, ['revision', 'layout'])
  const rev = revision(data.revision)
  const layout = data.layout
  requireLayout((rev === 0) === (layout === null), '工作区布局与版本不匹配。')
  if (layout !== null) checkWorkspace(layout)
  return { revision: rev, layout }
}

// Optional fields set to undefined are absent on the wire. Object property order is immaterial.
function equivalent(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => equivalent(item, b[i]))
  if (!isPlainObject(a) || !isPlainObject(b)) return false
  return Object.keys(a).every(key => equivalent(a[key], b[key])) &&
    Object.keys(b).every(key => Object.hasOwn(a, key) || b[key] === undefined)
}

function tabIndex(state: WorkspaceState | null) {
  return new Map(state?.tabs.map(tab => [tab.id, tab]))
}

// Pane identity survives a resize, a split and even a move to another tab.
function shareWorkspace(previous: WorkspaceState | null, next: WorkspaceState): WorkspaceState {
  if (!previous || next === previous) return next
  const byId = tabIndex(previous)
  const nodes = new Map<string, LayoutNode>()
  const unchanged = new Set(next.tabs)
  for (const tab of previous.tabs) {
    if (!unchanged.has(tab)) visitTree(tab.root, node => nodes.set(node.id, node))
  }
  function reuse(node: LayoutNode): LayoutNode {
    const prior = nodes.get(node.id)
    if (prior === node) return node
    if (node.type === 'pane') {
      return prior?.type === 'pane' && equivalent(prior.resource, node.resource) ? prior : node
    }
    const first = reuse(node.first)
    const second = reuse(node.second)
    if (prior?.type === 'split' && prior.first === first && prior.second === second &&
        prior.direction === node.direction && prior.ratio === node.ratio) return prior
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  const tabs = next.tabs.map(tab => {
    const prior = byId.get(tab.id)
    if (prior === tab) return tab
    const root = tab.root && reuse(tab.root)
    if (prior && prior.root === root && prior.focusedPaneId === tab.focusedPaneId && prior.alias === tab.alias && prior.locked === tab.locked) return prior
    return root === tab.root ? tab : { ...tab, root }
  })
  const sameTabs = previous.tabs.length === tabs.length && tabs.every((tab, i) => tab === previous.tabs[i])
  const sameSidebar = equivalent(previous.sidebar, next.sidebar)
  if (sameTabs && sameSidebar && previous.activeTabId === next.activeTabId) return previous
  return { ...next, tabs: sameTabs ? previous.tabs : tabs, ...(sameSidebar && previous.sidebar && { sidebar: previous.sidebar }) }
}

export function layoutPatch(base: LayoutSnapshot, next: WorkspaceState): LayoutPatch | null {
  const rev = revision(base.revision)
  const before = base.layout
  if (next === before) return null
  checkWorkspace(next, before)
  const old = tabIndex(before)
  const tabs = next.tabs.filter(tab => !equivalent(old.get(tab.id), tab))
  const reordered = !before || before.tabs.length !== next.tabs.length || next.tabs.some((tab, i) => before.tabs[i].id !== tab.id)
  const activated = next.activeTabId !== before?.activeTabId
  const sidebarChanged = !equivalent(before?.sidebar, next.sidebar)
  if (!tabs.length && !reordered && !activated && !sidebarChanged) return null
  requireLayout(rev < Number.MAX_SAFE_INTEGER, '工作区布局版本已达上限，无法保存新的改动。')
  return {
    revision: rev,
    ...(reordered && { order: next.tabs.map(tab => tab.id) }),
    ...(activated && { activeTabId: next.activeTabId }),
    ...(tabs.length && { tabs }),
    ...(sidebarChanged && { sidebar: next.sidebar ?? {} }),
  }
}

export function applyLayoutDelta(base: LayoutSnapshot, raw: unknown): LayoutSnapshot {
  const data = record(raw, ['revision', 'layout', 'order', 'activeTabId', 'tabs', 'sidebar'])
  if (Object.hasOwn(data, 'layout')) {
    const snapshot = parseLayoutSnapshot(data)
    return snapshot.layout ? { ...snapshot, layout: shareWorkspace(base.layout, snapshot.layout) } : snapshot
  }
  const rev = revision(data.revision)
  if (rev === base.revision) {
    requireLayout(Object.keys(data).length === 1, '同一版本不能包含工作区布局变更。')
    return base
  }
  requireLayout(rev > base.revision && Array.isArray(data.order) && Array.isArray(data.tabs), '工作区增量版本或内容无效。')
  checkCount(data.order.length)
  requireLayout(data.tabs.length <= data.order.length, '工作区增量包含多余的标签。')
  const wanted = new Set<string>()
  for (const id of data.order) uniqueId(id, wanted)
  const entries = tabIndex(base.layout)
  for (const rawTab of data.tabs) {
    const id = layoutId(record(rawTab).id)
    requireLayout(wanted.delete(id), '工作区增量标签重复或不在最终顺序中。')
    entries.set(id, rawTab)
  }
  const tabs = data.order.map(id => {
    const tab = entries.get(id)
    requireLayout(tab, '工作区增量缺少新增标签的内容。')
    return tab
  })
  const sidebar = data.sidebar === undefined ? base.layout?.sidebar : data.sidebar
  const layout = { tabs, activeTabId: layoutId(data.activeTabId), ...(sidebar !== undefined && { sidebar }) }
  checkWorkspace(layout, base.layout)
  return { revision: rev, layout: shareWorkspace(base.layout, layout) }
}

// Combine independent permutations of the original tabs. At a block boundary
// both clients have seen the same set of IDs, though possibly in different order.
function mergedOrder(base: WorkspaceState, local: WorkspaceState, remote: WorkspaceState, kept: Map<string, WorkspaceTab>) {
  const ids = (state: WorkspaceState) => state.tabs.map(tab => tab.id).filter(id => kept.has(id))
  const ours = ids(local)
  const theirs = ids(remote)
  const common = new Set(theirs)
  const presentLocally = new Set(ours)
  const original = ids(base).filter(id => common.has(id) && presentLocally.has(id))
  const positions = new Map(original.map((id, i) => [id, i]))
  const left = ours.filter(id => positions.has(id))
  const right = theirs.filter(id => positions.has(id))
  const sorted: string[] = []
  let start = 0, end = 0, moved = false
  for (let i = 0; i < original.length; i++) {
    end = Math.max(end, positions.get(left[i])!, positions.get(right[i])!)
    if (left[i] !== original[i]) moved = true
    if (end === i) {
      sorted.push(...(moved ? left : right).slice(start, i + 1))
      start = i + 1
      moved = false
    }
  }
  // Insert new runs after the nearest surviving predecessor from the same client.
  function insertNew(order: string[], source: string[]) {
    const existing = new Set(order)
    const after = new Map<string, string[]>()
    let anchor = ''
    for (const id of source) {
      if (existing.has(id)) anchor = id
      else {
        const group = after.get(anchor) ?? []
        group.push(id)
        after.set(anchor, group)
      }
    }
    const result = after.get('') ?? []
    for (const id of order) result.push(id, ...(after.get(id) ?? []))
    return result
  }
  return insertNew(insertNew(sorted, theirs), ours)
}

function sameTopology(a: LayoutNode, b: LayoutNode): boolean {
  if (a === b) return true
  if (a.id !== b.id) return false
  return a.type === 'pane' ? b.type === 'pane'
    : b.type === 'split' && sameTopology(a.first, b.first) && sameTopology(a.second, b.second)
}

function mergeRoot(base: LayoutNode | null, local: LayoutNode | null, remote: LayoutNode | null): LayoutNode | null {
  if (equivalent(local, base)) return remote
  if (equivalent(remote, base) || equivalent(local, remote)) return local
  // Even with unchanged split IDs, a drag can swap leaves between two subtrees.
  if (!base || !local || !remote || !sameTopology(base, local) || !sameTopology(base, remote)) return local
  return mergeAligned(base, local, remote)
}

function mergeAligned(base: LayoutNode, local: LayoutNode, remote: LayoutNode): LayoutNode {
  if (local === base) return remote
  if (remote === base || local === remote) return local
  if (base.type !== 'split' || local.type !== 'split' || remote.type !== 'split') {
    return equivalent(local, base) ? remote : local
  }
  return {
    ...local,
    ratio: local.ratio !== base.ratio ? local.ratio : remote.ratio,
    direction: local.direction !== base.direction ? local.direction : remote.direction,
    first: mergeAligned(base.first, local.first, remote.first),
    second: mergeAligned(base.second, local.second, remote.second),
  }
}

// Moves, swaps and chained drags must be applied at both ends together.
function moveLinks(prior: Map<string, WorkspaceTab>, incoming: Map<string, WorkspaceTab>) {
  const owners = new Map<string, string>()
  for (const [id, tab] of prior) {
    if (incoming.get(id)?.root !== tab.root) visitTree(tab.root, node => owners.set(node.id, id))
  }
  const links = new Map<string, Set<string>>()
  function connect(from: string, to: string) {
    const neighbours = links.get(from) ?? new Set<string>()
    neighbours.add(to)
    links.set(from, neighbours)
  }
  for (const [id, tab] of incoming) {
    if (prior.get(id)?.root === tab.root) continue
    visitTree(tab.root, node => {
      const from = owners.get(node.id)
      if (!from || from === id) return
      connect(from, id)
      connect(id, from)
    })
  }
  return links
}

function expandMoves(links: Map<string, Set<string>>, ids: Set<string>) {
  for (const id of ids) for (const peer of links.get(id) ?? []) ids.add(peer)
  return ids
}

// A close based on an unlocked snapshot must not erase a concurrent lock.
// Restore both ends of a stale drag so the same pane cannot appear twice.
function protectNewLocks(prior: Map<string, WorkspaceTab>, edits: Map<string, WorkspaceTab>, peer: Map<string, WorkspaceTab>) {
  const closed = new Set<string>()
  for (const [id, tab] of peer) {
    const old = prior.get(id)
    if (old && !old.locked && tab.locked && !edits.has(id)) closed.add(id)
  }
  if (!closed.size) return
  for (const id of expandMoves(moveLinks(prior, edits), closed)) {
    const old = prior.get(id)
    if (old) edits.set(id, old)
    else edits.delete(id)
  }
}

function conflictingMoves(prior: Map<string, WorkspaceTab>, ours: Map<string, WorkspaceTab>, incoming: Map<string, WorkspaceTab>) {
  const links = moveLinks(prior, incoming)
  const conflicts = new Set<string>()
  for (const id of links.keys()) {
    if (!equivalent(ours.get(id)?.root, prior.get(id)?.root)) conflicts.add(id)
  }
  return expandMoves(links, conflicts)
}

export function nextLayoutWrite(base: LayoutSnapshot, local: WorkspaceState): { patch: LayoutPatch; sent: WorkspaceState } | null {
  const patch = layoutPatch(base, local)
  if (!patch) return null
  if (!patch.tabs || patch.tabs.length < (patch.sidebar ? 3 : 4)) return { patch, sent: local }

  const before = tabIndex(base.layout)
  const desired = tabIndex(local)
  const updates = new Map(patch.tabs.map(tab => [tab.id, tab]))
  const changed = new Set(updates.keys())
  for (const id of before.keys()) if (!desired.has(id)) changed.add(id)
  // Reserve the envelope including a possible activeTabId override, and 35
  // bytes per quoted 32-hex ID plus separator in the intermediate order.
  const maxCount = Math.min(MAX_WORKSPACE_TABS, new Set([...before.keys(), ...desired.keys()]).size)
  const budget = maxWriteBytes - 128 - (patch.order ? maxCount * 35 : 0)
  const sizes = new Map(patch.tabs.map(tab => [tab.id, tabBytes(tab)]))
  const cost = patch.tabs.reduce((n, tab) => n + sizes.get(tab.id)! + 1, 0)
  if (cost + (patch.sidebar ? tabBytes(patch.sidebar) + 12 : 0) <= budget) return { patch, sent: local }
  // Keep linked pane moves atomic. A large sidebar can follow the first batch.
  if (patch.sidebar) return nextLayoutWrite(base, { ...local, sidebar: base.layout?.sidebar })

  const previous = new Map([...before].filter(([id]) => changed.has(id)))
  const links = moveLinks(previous, updates)
  const oldSizes = new Map([...before].map(([id, tab]) => [id, tabBytes(tab)]))
  const groups = []
  for (const id of changed) {
    const ids = expandMoves(links, new Set([id]))
    let count = 0, growth = 0, cost = 0
    for (const member of ids) {
      changed.delete(member)
      count += Number(updates.has(member)) - Number(previous.has(member))
      growth += (sizes.get(member) ?? 0) - (oldSizes.get(member) ?? 0)
      if (updates.has(member)) cost += sizes.get(member)! + 1
    }
    requireLayout(cost <= budget, '关联移动的标签超过单次 1 MiB 写入上限，请减少同时移动的面板。')
    groups.push({ ids, count, growth, cost })
  }
  // Free capacity first. A valid final layout can otherwise exceed a limit
  // halfway through a large offline replacement.
  groups.sort((a, b) => a.count - b.count || a.growth - b.growth)
  let count = before.size, bytes = 0, remaining = budget
  for (const size of oldSizes.values()) bytes += size
  const selected = new Set<string>()
  for (const group of groups) {
    if (group.cost > remaining || count + group.count > MAX_WORKSPACE_TABS || bytes + group.growth > maxLayoutBytes) continue
    count += group.count
    bytes += group.growth
    remaining -= group.cost
    for (const id of group.ids) selected.add(id)
  }
  const tabs: WorkspaceTab[] = []
  for (const tab of local.tabs) {
    const item = selected.has(tab.id) ? tab : before.get(tab.id)
    if (item) tabs.push(item)
  }
  // A closed source of a deferred move must stay until its destination is saved.
  for (const [id, tab] of before) if (!desired.has(id) && !selected.has(id)) tabs.push(tab)
  requireLayout(tabs.length && selected.size, '无法分批保存工作区，请减少同时移动的面板。')
  const activeTabId = tabs.some(tab => tab.id === local.activeTabId) ? local.activeTabId : tabs[0].id
  const sent = { ...local, tabs, activeTabId }
  const partial = layoutPatch(base, sent)
  requireLayout(partial, '工作区分批保存未产生有效变更。')
  return { patch: partial, sent }
}

// Tree preferences are per node. A concurrent click on another branch must
// survive even when both clients changed the same list.
export function mergeSidebar(base?: WorkspaceSidebar, local?: WorkspaceSidebar, remote?: WorkspaceSidebar): WorkspaceSidebar | undefined {
  if (equivalent(local, base)) return remote
  if (equivalent(remote, base) || equivalent(local, remote)) return local
  const next = { ...remote }
  for (const field of sidebarFlags) {
    if (local?.[field] !== base?.[field]) next[field] = local?.[field]
  }
  if (local?.width !== base?.width) next.width = local?.width
  if (local?.filters && !equivalent(local.filters, base?.filters)) {
    const before = base?.filters ?? { projects: true, machines: false, archived: false }
    next.filters = { ...remote?.filters ?? before }
    for (const key of filterKeys) {
      if (local.filters[key] !== before[key]) next.filters[key] = local.filters[key]
    }
  }
  for (const field of sidebarLists) {
    if (equivalent(local?.[field], base?.[field])) continue
    const before = new Set(base?.[field])
    const ours = new Set(local?.[field])
    const merged = new Set(remote?.[field])
    for (const id of before) if (!ours.has(id)) merged.delete(id)
    for (const id of ours) if (!before.has(id)) merged.add(id)
    next[field] = [...merged]
  }
  if (!equivalent(local?.collapsedActiveParents, base?.collapsedActiveParents)) {
    const before = new Map(base?.collapsedActiveParents)
    const ours = new Map(local?.collapsedActiveParents)
    const merged = new Map(remote?.collapsedActiveParents)
    for (const id of before.keys()) if (!ours.has(id)) merged.delete(id)
    for (const [id, child] of ours) if (before.get(id) !== child) merged.set(id, child)
    next.collapsedActiveParents = [...merged]
  }
  return next
}

export function rebaseWorkspace(base: WorkspaceState, local: WorkspaceState, remote: WorkspaceState): WorkspaceState {
  const sidebar = mergeSidebar(base.sidebar, local.sidebar, remote.sidebar)
  const prior = tabIndex(base)
  const ours = tabIndex(local)
  const incoming = tabIndex(remote)
  if (base !== local && base !== remote) {
    protectNewLocks(prior, ours, incoming)
    protectNewLocks(prior, incoming, ours)
  }
  const conflicts = base !== local ? conflictingMoves(prior, ours, incoming) : new Set<string>()
  const kept = new Map<string, WorkspaceTab>()
  for (const tab of ours.values()) {
    const old = prior.get(tab.id)
    const other = incoming.get(tab.id)
    // Merge each tab preference independently of pane moves, focus and other preferences.
    const locked = old && other && Boolean(tab.locked) === Boolean(old.locked) ? other.locked : tab.locked
    const alias = old && other && tab.alias === old.alias ? other.alias : tab.alias
    const mergedTab = (root: LayoutNode | null, focusedPaneId: string | null): WorkspaceTab =>
      root === tab.root && focusedPaneId === tab.focusedPaneId && alias === tab.alias && locked === tab.locked
        ? tab : { id: tab.id, root, focusedPaneId, ...(alias && { alias }), ...(locked !== undefined && { locked }) }
    if (tab === other || conflicts.has(tab.id)) {
      kept.set(tab.id, mergedTab(tab.root, tab.focusedPaneId))
      continue
    }
    if (!old || !other) {
      // Viewing, focusing or moving a tab is not an edit that can undo a remote close.
      if (!old || !equivalent(tab.root, old.root)) kept.set(tab.id, tab)
      continue
    }
    const root = mergeRoot(old.root, tab.root, other.root)
    const localFocus = tab.id === local.activeTabId || tab.focusedPaneId !== old.focusedPaneId
    const panes = panesOf(root)
    const preferred = localFocus ? tab.focusedPaneId : other.focusedPaneId
    const fallback = localFocus ? other.focusedPaneId : tab.focusedPaneId
    const focusedPaneId = panes.find(p => p.id === preferred)?.id ?? panes.find(p => p.id === fallback)?.id ?? panes[0]?.id ?? null
    kept.set(tab.id, mergedTab(root, focusedPaneId))
  }
  for (const tab of incoming.values()) {
    if (!prior.has(tab.id) && !kept.has(tab.id) && !conflicts.has(tab.id)) kept.set(tab.id, tab)
  }
  if (!kept.size) return { ...createWorkspaceState(), ...(sidebar && { sidebar }) }
  checkCount(kept.size)
  const tabs = mergedOrder(base, local, remote, kept).map(id => kept.get(id)!)
  const activeTabId = kept.has(local.activeTabId) ? local.activeTabId
    : kept.has(remote.activeTabId) ? remote.activeTabId : tabs[0].id
  const next = { tabs, activeTabId, ...(sidebar && { sidebar }) }
  checkWorkspace(next, local)
  return shareWorkspace(local, next)
}
