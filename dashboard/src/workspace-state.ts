export const machineSections = ['details', 'harnesses', 'directories', 'sessions'] as const
export type MachineSection = typeof machineSections[number]
export function resolveMachineSection(value: unknown): MachineSection {
  if (value === undefined) return 'details'
  if (machineSections.includes(value as MachineSection)) return value as MachineSection
  throw new Error('机器视图无效，请重新打开机器详情。')
}
export type DockPosition = 'center' | 'left' | 'right' | 'top' | 'bottom'
export type OpenPlacement = 'focused' | 'tab' | 'left' | 'right' | 'top' | 'bottom'
export type WebsiteResource = { kind: 'website'; sessionId: string; pageId: string }
export type PreviewSessionResource = {
  kind: 'preview-session'
  previewSessionId: string
  pageId: string
  sessionId?: string
  viewId?: string
}

export type RemoteResource =
  | { kind: 'terminal'; sessionId: string }
  | { kind: 'kubernetes-logs'; sessionId: string }
  | { kind: 'kubernetes'; deviceId: string; namespace?: string; target?: import('./remote-contract').WorkloadTarget }
export type Resource = RemoteResource
  | {
      kind: 'new'
      projectId?: string
      machineId?: string
      harnessId?: string
      workspaceId?: string
      cwd?: string
      modelId?: string
      requireModelReview?: boolean
      resumeSessionId?: string
      resumeTitle?: string
    }
  | { kind: 'session'; sessionId: string }
  | WebsiteResource
  | PreviewSessionResource
  | { kind: 'attachment'; sessionId: string; assetId: string; viewId?: string }
  | { kind: 'work-overview' }
  | { kind: 'work-usage' }
  | { kind: 'case'; caseId: string; projectId?: string; title?: string }
  | { kind: 'project'; projectId: string }
  | { kind: 'script-run'; runId: string; title?: string }
  | { kind: 'table'; tableId: string; title?: string }
  | { kind: 'memory'; memoryId: string; title?: string }
  | { kind: 'machines'; machineId?: string }
  | {
      kind: 'machine'
      machineId: string
      section?: MachineSection
      projectId?: string
      harnessId?: string
      cwd?: string
      modelId?: string
    }

export type Pane = { type: 'pane'; id: string; resource: Resource }
export type Split = { type: 'split'; id: string; direction: 'horizontal' | 'vertical'; ratio: number; first: LayoutNode; second: LayoutNode }
export type LayoutNode = Pane | Split
export type WorkspaceTab = { id: string; root: LayoutNode | null; focusedPaneId: string | null; alias?: string; locked?: boolean }
export type WorkspaceSidebar = {
  width?: number
  collapsed?: boolean
  filters?: { projects: boolean; machines: boolean; archived: boolean }
  foldedMachines?: string[]
  foldedProjects?: string[]
  foldedResidentGroups?: string[]
  foldedAgents?: string[]
  foldedDevices?: string[]
  expandedClusters?: string[]
  expandedIdleParents?: string[]
  collapsedActiveParents?: [string, string][]
  unresolvedExpanded?: boolean
  archivedExpanded?: boolean
}
export type WorkspaceState = { tabs: WorkspaceTab[]; activeTabId: string; sidebar?: WorkspaceSidebar }

export const MAX_WORKSPACE_TABS = 1000
export const WORKSPACE_TAB_ALIAS_MAX_LENGTH = 100
export const MAX_WORKSPACE_PANES = 100
export const WORKSPACE_TAB_LIMIT_MESSAGE = `工作区最多可打开 ${MAX_WORKSPACE_TABS} 个标签。请先关闭一个标签。`
export const WORKSPACE_PANE_LIMIT_MESSAGE = `每个标签最多容纳 ${MAX_WORKSPACE_PANES} 个面板。请先减少分屏，或选择其他标签。`

export function canAddWorkspaceTab(state: WorkspaceState): boolean {
  return state.tabs.length < MAX_WORKSPACE_TABS
}

export function canAddWorkspacePanes(tab: WorkspaceTab, additional = 1): boolean {
  return panesOf(tab.root).length + additional <= MAX_WORKSPACE_PANES
}

export function workspaceOpenLimit(state: WorkspaceState, placement: OpenPlacement): string | undefined {
  if (placement === 'tab') return canAddWorkspaceTab(state) ? undefined : WORKSPACE_TAB_LIMIT_MESSAGE
  if (placement !== 'focused' && !canAddWorkspacePanes(activeWorkspace(state))) return WORKSPACE_PANE_LIMIT_MESSAGE
}

// randomUUID is restricted to secure contexts; LAN HTTP still provides getRandomValues.
function createId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

// Only the resource object created by a local click can carry an address.
// Restored layouts and other windows may know the IDs but must start blank.
const websiteEntries = new WeakMap<WebsiteResource, { sessionId: string; identityKey: string; url: string }>()

export function createWebsiteResource(sessionId: string, identityKey: string, url: string): WebsiteResource {
  const resource: WebsiteResource = { kind: 'website', sessionId, pageId: createId() }
  if (url) websiteEntries.set(resource, { sessionId, identityKey, url })
  return resource
}

export function createPreviewSessionResource(previewSessionId: string, sessionId?: string, viewId?: string): PreviewSessionResource {
  return {
    kind: 'preview-session',
    previewSessionId,
    pageId: createId(),
    ...(sessionId ? { sessionId } : {}),
    ...(viewId ? { viewId } : {}),
  }
}

export function websiteAddress(resource: WebsiteResource, identityKey: string): string {
  const entry = websiteEntries.get(resource)
  return entry && entry.identityKey === identityKey && entry.sessionId === resource.sessionId ? entry.url : ''
}

export function updateWebsiteAddress(resource: WebsiteResource, identityKey: string, url: string): void {
  if (!url) {
    websiteEntries.delete(resource)
    return
  }
  websiteEntries.set(resource, { sessionId: resource.sessionId, identityKey, url })
}

function createPane(resource: Resource): Pane { return { type: 'pane', id: createId(), resource } }
function createTab(resource: Resource): WorkspaceTab {
  const pane = createPane(resource)
  return { id: createId(), root: pane, focusedPaneId: pane.id }
}

export function createWorkspaceState(): WorkspaceState {
  const tab = createTab({ kind: 'new' })
  return { tabs: [tab], activeTabId: tab.id }
}

export function activeWorkspace(state: WorkspaceState): WorkspaceTab {
  const active = state.tabs.find((tab) => tab.id === state.activeTabId)
  if (!active) throw new Error('当前工作区不存在。')
  return active
}

export function panesOf(root: LayoutNode | null): Pane[] {
  const panes: Pane[] = []
  const visit = (node: LayoutNode | null) => {
    if (!node) return
    if (node.type === 'pane') panes.push(node)
    else { visit(node.first); visit(node.second) }
  }
  visit(root)
  return panes
}

export function focusedSessionId(tab: WorkspaceTab): string | undefined {
  const focused = panesOf(tab.root).find(pane => pane.id === tab.focusedPaneId)?.resource
  return focused?.kind === 'session' ? focused.sessionId : undefined
}

export type ComposerProjects = Readonly<Record<string, { projectId: string }>>

// A project home shares its pane with a composer. Its current project may have
// changed since the tab opened, and a resume form never shows the Case board.
function projectHomeId({ id, resource }: Pane, composers?: ComposerProjects) {
  if (resource.kind !== 'new' || resource.resumeSessionId) return
  return composers?.[id]?.projectId ?? resource.projectId
}

export function workspaceTitleResource(tab: WorkspaceTab, panes = panesOf(tab.root), composers?: ComposerProjects): Resource | undefined {
  const lead = panes[0]?.resource
  const projectId = panes[0] && projectHomeId(panes[0], composers)
  if (projectId) return { kind: 'project', projectId }
  if (lead?.kind !== 'kubernetes') return lead
  const scoped = (pane: Pane) => pane.resource.kind === 'kubernetes' && Boolean(pane.resource.target || pane.resource.namespace)
  return (panes.find(pane => pane.id === tab.focusedPaneId && scoped(pane)) ?? panes.find(scoped))?.resource ?? lead
}

function updateActive(state: WorkspaceState, update: (tab: WorkspaceTab) => WorkspaceTab): WorkspaceState {
  const active = activeWorkspace(state)
  const next = update(active)
  return next === active ? state : { ...state, tabs: state.tabs.map((tab) => tab.id === active.id ? next : tab) }
}

function replaceNode(root: LayoutNode, id: string, update: (node: LayoutNode) => LayoutNode): LayoutNode {
  if (root.id === id) return update(root)
  if (root.type === 'pane') return root
  const first = replaceNode(root.first, id, update)
  const second = replaceNode(root.second, id, update)
  return first === root.first && second === root.second ? root : { ...root, first, second }
}

function placeNodeAtEdge(
  root: LayoutNode,
  paneId: string,
  inserted: LayoutNode,
  edge: Exclude<DockPosition, 'center'>,
): LayoutNode {
  if (!panesOf(root).some((pane) => pane.id === paneId)) return root
  const direction: Split['direction'] = edge === 'left' || edge === 'right' ? 'horizontal' : 'vertical'
  const insertFirst = edge === 'left' || edge === 'top'
  return replaceNode(root, paneId, (target) => ({
    type: 'split',
    id: createId(),
    direction,
    ratio: 0.5,
    first: insertFirst ? inserted : target,
    second: insertFirst ? target : inserted,
  }))
}

function placeBeside(tab: WorkspaceTab, paneId: string, resource: Resource, edge: Exclude<DockPosition, 'center'>): WorkspaceTab {
  if (!tab.root || !canAddWorkspacePanes(tab) || !panesOf(tab.root).some((pane) => pane.id === paneId)) return tab
  const pane = createPane(resource)
  const root = placeNodeAtEdge(tab.root, paneId, pane, edge)
  return { ...tab, root, focusedPaneId: pane.id }
}

export function openResource(state: WorkspaceState, resource: Resource, placement: OpenPlacement = 'focused'): WorkspaceState {
  if (placement === 'tab') return openResourceAtTabIndex(state, resource)
  return updateActive(state, (tab) => {
    const panes = panesOf(tab.root)
    const focused = panes.find((pane) => pane.id === tab.focusedPaneId) ?? panes[0]
    if (!tab.root || !focused) {
      const pane = createPane(resource)
      return { ...tab, root: pane, focusedPaneId: pane.id }
    }
    if (placement !== 'focused') return placeBeside(tab, focused.id, resource, placement)
    const root = replaceNode(tab.root, focused.id, (node) => node.type === 'pane' ? { ...node, resource } : node)
    return { ...tab, root, focusedPaneId: focused.id }
  })
}

export function openWebsitePane(state: WorkspaceState, sourcePaneId: string, resource: WebsiteResource): WorkspaceState {
  return updateActive(state, tab => {
    const source = panesOf(tab.root).find(pane => pane.id === sourcePaneId)?.resource
    if (source?.kind !== 'session' || source.sessionId !== resource.sessionId) return tab
    return placeBeside(tab, sourcePaneId, resource, 'right')
  })
}

function findAttachmentPane(panes: Pane[], sessionId: string, assetId?: string) {
  return panes.find(({ resource }) => resource.kind === 'attachment' && resource.sessionId === sessionId &&
    (assetId === undefined || resource.assetId === assetId))
}

export function attachmentPaneLimit(state: WorkspaceState, sessionId: string, viewId?: string): string | undefined {
  if (viewId !== undefined) return workspaceOpenLimit(state, 'right')
  const panes = panesOf(activeWorkspace(state).root)
  if (panes.length >= MAX_WORKSPACE_PANES && !findAttachmentPane(panes, sessionId)) return WORKSPACE_PANE_LIMIT_MESSAGE
}

export function openAttachmentPane(state: WorkspaceState, sourcePaneId: string, sessionId: string, assetId: string, viewId?: string): WorkspaceState {
  return updateActive(state, (tab) => {
    if (!tab.root) return tab
    const panes = panesOf(tab.root)
    const source = panes.find(pane => pane.id === sourcePaneId)
    // A comparison belongs beside the exact file that requested it. Do not
    // replace the original or follow a stale menu after the pane changed.
    if (viewId !== undefined) {
      if (source?.resource.kind !== 'attachment' || source.resource.sessionId !== sessionId ||
        source.resource.assetId !== assetId) return tab
      return placeBeside(tab, sourcePaneId, { ...source.resource, viewId }, 'right')
    }
    if (source?.resource.kind !== 'session' || source.resource.sessionId !== sessionId) return tab

    const exact = findAttachmentPane(panes, sessionId, assetId)
    if (exact) return tab.focusedPaneId === exact.id ? tab : { ...tab, focusedPaneId: exact.id }

    const resource: Resource = { kind: 'attachment', sessionId, assetId }
    const existing = findAttachmentPane(panes, sessionId)
    if (!existing) return placeBeside(tab, sourcePaneId, resource, 'right')
    const root = replaceNode(tab.root, existing.id, () => ({ ...existing, resource }))
    return { ...tab, root, focusedPaneId: existing.id }
  })
}

export function activateTab(state: WorkspaceState, id: string): WorkspaceState {
  return id === state.activeTabId || !state.tabs.some((tab) => tab.id === id) ? state : { ...state, activeTabId: id }
}

export function isValidWorkspaceTabAlias(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= WORKSPACE_TAB_ALIAS_MAX_LENGTH * 2 &&
    value === value.trim() && !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value) && [...value].length <= WORKSPACE_TAB_ALIAS_MAX_LENGTH
}

export function renameWorkspaceTab(state: WorkspaceState, id: string, name: string): WorkspaceState {
  const alias = name.trim() || undefined
  if (alias && !isValidWorkspaceTabAlias(alias)) throw new Error(`标签名称最多 ${WORKSPACE_TAB_ALIAS_MAX_LENGTH} 个字符，不能包含换行或控制字符。`)
  const index = state.tabs.findIndex(tab => tab.id === id)
  if (index < 0 || state.tabs[index].alias === alias) return state
  const tabs = state.tabs.slice()
  const tab = { ...tabs[index] }
  if (alias) tab.alias = alias
  else delete tab.alias
  tabs[index] = tab
  return { ...state, tabs }
}

export function setWorkspaceTabLocked(state: WorkspaceState, id: string, locked: boolean): WorkspaceState {
  const index = state.tabs.findIndex(tab => tab.id === id)
  if (index < 0 || Boolean(state.tabs[index].locked) === locked) return state
  const tabs = state.tabs.slice()
  const tab = { ...tabs[index] }
  if (locked) tab.locked = true
  else delete tab.locked
  tabs[index] = tab
  return { ...state, tabs }
}

export function closeTab(state: WorkspaceState, id: string): WorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === id)
  if (index < 0 || state.tabs[index].locked) return state
  if (state.tabs.length === 1) return { ...state, ...createWorkspaceState() }
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  const activeTabId = state.activeTabId === id ? tabs[Math.min(index, tabs.length - 1)].id : state.activeTabId
  return { ...state, tabs, activeTabId }
}

export function focusPane(state: WorkspaceState, paneId: string): WorkspaceState {
  return updateActive(state, (tab) => paneId === tab.focusedPaneId || !panesOf(tab.root).some((pane) => pane.id === paneId) ? tab : { ...tab, focusedPaneId: paneId })
}

export function splitPane(state: WorkspaceState, paneId: string, direction: Split['direction']): WorkspaceState {
  return updateActive(state, (tab) => {
    const pane = panesOf(tab.root).find((item) => item.id === paneId)
    return pane ? placeBeside(tab, paneId, pane.resource, direction === 'horizontal' ? 'right' : 'bottom') : tab
  })
}

function removeMatchingPanes(root: LayoutNode, remove: (pane: Pane) => boolean): LayoutNode | null {
  if (root.type === 'pane') return remove(root) ? null : root
  const first = removeMatchingPanes(root.first, remove)
  const second = removeMatchingPanes(root.second, remove)
  if (!first) return second
  if (!second) return first
  return first === root.first && second === root.second ? root : { ...root, first, second }
}

function removePane(root: LayoutNode, paneId: string): LayoutNode | null {
  return removeMatchingPanes(root, pane => pane.id === paneId)
}

// A deleted session may appear in multiple tabs, including inactive locked ones.
export function removeDeletedSessionViews(state: WorkspaceState, ids: ReadonlySet<string>): WorkspaceState {
  const matches = ({ resource }: Pane) =>
    (resource.kind === 'session' || resource.kind === 'website') && ids.has(resource.sessionId)
  function stripDeletedPreviewSession(node: LayoutNode): LayoutNode {
    if (node.type === 'pane') {
      if (node.resource.kind === 'preview-session' && node.resource.sessionId && ids.has(node.resource.sessionId)) {
        return {
          ...node,
          resource: {
            kind: 'preview-session',
            previewSessionId: node.resource.previewSessionId,
            pageId: node.resource.pageId,
            ...(node.resource.viewId ? { viewId: node.resource.viewId } : {}),
          },
        }
      }
      return node
    }
    const first = stripDeletedPreviewSession(node.first)
    const second = stripDeletedPreviewSession(node.second)
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  const tabs: WorkspaceTab[] = []
  let changed = false
  let nextIndex = 0
  for (const tab of state.tabs) {
    if (tab.id === state.activeTabId) nextIndex = tabs.length
    const pruned = tab.root && removeMatchingPanes(tab.root, matches)
    const root = pruned && stripDeletedPreviewSession(pruned)
    if (root === tab.root) {
      tabs.push(tab)
      continue
    }
    changed = true
    if (!root && !tab.locked) continue
    const remaining = root ?? createPane({ kind: 'new' })
    const panes = panesOf(remaining)
    const focusedPaneId = panes.some(p => p.id === tab.focusedPaneId) ? tab.focusedPaneId : panes[0].id
    tabs.push({ ...tab, root: remaining, focusedPaneId })
  }
  if (!changed) return state
  if (!tabs.length) return { ...state, ...createWorkspaceState() }
  return { ...state, tabs, activeTabId: tabs[Math.min(nextIndex, tabs.length - 1)].id }
}

export function closePane(state: WorkspaceState, paneId: string): WorkspaceState {
  return updateActive(state, (tab) => {
    if (!tab.root || (tab.locked && tab.root.type === 'pane')) return tab
    const root = removePane(tab.root, paneId)
    if (root === tab.root) return tab
    const panes = panesOf(root)
    return { ...tab, root, focusedPaneId: panes.some((pane) => pane.id === tab.focusedPaneId) ? tab.focusedPaneId : panes[0]?.id ?? null }
  })
}

export function resizeSplit(state: WorkspaceState, splitId: string, ratio: number): WorkspaceState {
  if (!Number.isFinite(ratio)) return state
  return updateActive(state, (tab) => {
    if (!tab.root) return tab
    const clamped = Math.max(0.05, Math.min(0.95, ratio))
    const root = replaceNode(tab.root, splitId, (node) => node.type === 'split' && node.ratio !== clamped ? { ...node, ratio: clamped } : node)
    return root === tab.root ? tab : { ...tab, root }
  })
}

export function hasExplicitNewContext(resource: Resource): boolean {
  if (resource.kind !== 'new') return false
  return Boolean(
    resource.projectId ||
    resource.machineId ||
    resource.harnessId ||
    resource.workspaceId ||
    resource.cwd ||
    resource.modelId ||
    resource.requireModelReview ||
    resource.resumeSessionId,
  )
}

function findPaneLocation(state: WorkspaceState, paneId: string): { tabIndex: number; tab: WorkspaceTab; pane: Pane } | null {
  for (let tabIndex = 0; tabIndex < state.tabs.length; tabIndex += 1) {
    const tab = state.tabs[tabIndex]
    const pane = panesOf(tab.root).find((candidate) => candidate.id === paneId)
    if (pane) return { tabIndex, tab, pane }
  }
  return null
}

function orderedTabsFromActive(state: WorkspaceState): WorkspaceTab[] {
  const active = state.tabs.find((tab) => tab.id === state.activeTabId)
  return active ? [active, ...state.tabs.filter((tab) => tab.id !== active.id)] : state.tabs
}

export function findSessionView(state: WorkspaceState, sessionId: string): { tabId: string; paneId: string } | null {
  if (!sessionId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'session' && item.resource.sessionId === sessionId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findPreviewSessionView(state: WorkspaceState, previewSessionId: string): { tabId: string; paneId: string } | null {
  if (!previewSessionId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'preview-session' && item.resource.previewSessionId === previewSessionId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function remoteResourceKey(resource: Resource): string | null {
  if (resource.kind === 'terminal' || resource.kind === 'kubernetes-logs') return `${resource.kind}:${resource.sessionId}`
  if (resource.kind === 'kubernetes') return JSON.stringify([resource.kind, resource.deviceId, resource.namespace ?? '', resource.target?.uid ?? ''])
  return null
}
export function findRemoteView(state: WorkspaceState, resource: RemoteResource): { tabId: string; paneId: string } | null {
  for (const tab of orderedTabsFromActive(state)) { const pane = panesOf(tab.root).find(item => remoteResourceKey(item.resource) === remoteResourceKey(resource)); if (pane) return { tabId: tab.id, paneId: pane.id } }
  return null
}

export function isWorkView(resource: Resource) {
  return resource.kind === 'work-overview' || resource.kind === 'work-usage'
}

type WorkViewKind = 'work-overview' | 'work-usage'

export function findWorkView(state: WorkspaceState, kind: WorkViewKind) {
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === kind)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function openOrFocusWorkView(state: WorkspaceState, kind: WorkViewKind): WorkspaceState {
  const existing = findWorkView(state, kind)
  return existing ? focusView(state, existing.tabId, existing.paneId) : openResource(state, { kind }, 'tab')
}

export function findCaseView(state: WorkspaceState, caseId: string): { tabId: string; paneId: string } | null {
  if (!caseId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'case' && item.resource.caseId === caseId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findProjectHomeView(state: WorkspaceState, target: Extract<Resource, { kind: 'new' }>, composers: ComposerProjects) {
  if (!target.projectId || hasExplicitNewContext({ ...target, projectId: undefined })) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find(item => projectHomeId(item, composers) === target.projectId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findProjectView(state: WorkspaceState, projectId: string): { tabId: string; paneId: string } | null {
  if (!projectId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'project' && item.resource.projectId === projectId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findScriptRunView(state: WorkspaceState, runId: string): { tabId: string; paneId: string } | null {
  if (!runId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'script-run' && item.resource.runId === runId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findTableView(state: WorkspaceState, tableId: string): { tabId: string; paneId: string } | null {
  if (!tableId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'table' && item.resource.tableId === tableId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function findMemoryView(state: WorkspaceState, memoryId: string): { tabId: string; paneId: string } | null {
  if (!memoryId) return null
  for (const tab of orderedTabsFromActive(state)) {
    const pane = panesOf(tab.root).find((item) => item.resource.kind === 'memory' && item.resource.memoryId === memoryId)
    if (pane) return { tabId: tab.id, paneId: pane.id }
  }
  return null
}

export function focusView(state: WorkspaceState, tabId: string, paneId: string): WorkspaceState {
  const targetTab = state.tabs.find((tab) => tab.id === tabId)
  if (!targetTab || !panesOf(targetTab.root).some((pane) => pane.id === paneId)) return state
  if (state.activeTabId === tabId && targetTab.focusedPaneId === paneId) return state
  return {
    ...state,
    activeTabId: tabId,
    tabs: state.tabs.map((tab) => (tab.id === tabId && tab.focusedPaneId !== paneId ? { ...tab, focusedPaneId: paneId } : tab)),
  }
}

export function openResourceAtTabIndex(state: WorkspaceState, resource: Resource, insertIndex?: number): WorkspaceState {
  if (!canAddWorkspaceTab(state)) return state
  const tab = createTab(resource)
  const index = insertIndex === undefined ? state.tabs.length : Math.max(0, Math.min(state.tabs.length, insertIndex))
  const tabs = [...state.tabs.slice(0, index), tab, ...state.tabs.slice(index)]
  return { ...state, tabs, activeTabId: tab.id }
}

export function dockResourceAtPane(
  state: WorkspaceState,
  resource: Resource,
  targetPaneId: string,
  position: DockPosition,
  centerMode: 'replace' | 'new-tab' = 'replace',
): WorkspaceState {
  const target = findPaneLocation(state, targetPaneId)
  if (!target || !target.tab.root) return state
  if (position === 'center') {
    if (
      (target.pane.resource.kind === 'session' && resource.kind === 'session' && target.pane.resource.sessionId === resource.sessionId) ||
      (target.pane.resource.kind === 'preview-session' && resource.kind === 'preview-session' && target.pane.resource.previewSessionId === resource.previewSessionId) ||
      (isWorkView(resource) && target.pane.resource.kind === resource.kind) ||
      (target.pane.resource.kind === 'case' && resource.kind === 'case' && target.pane.resource.caseId === resource.caseId) ||
      (target.pane.resource.kind === 'project' && resource.kind === 'project' && target.pane.resource.projectId === resource.projectId) ||
      (remoteResourceKey(resource) !== null && remoteResourceKey(target.pane.resource) === remoteResourceKey(resource))
    ) {
      return focusView(state, target.tab.id, target.pane.id)
    }
    if (centerMode === 'new-tab') {
      return openResourceAtTabIndex(state, resource, target.tabIndex + 1)
    }
    const nextRoot = replaceNode(target.tab.root, targetPaneId, (node) => (node.type === 'pane' ? { ...node, resource } : node))
    return {
      ...state,
      activeTabId: target.tab.id,
      tabs: state.tabs.map((tab) => (tab.id === target.tab.id ? { ...tab, root: nextRoot, focusedPaneId: targetPaneId } : tab)),
    }
  }
  if (!canAddWorkspacePanes(target.tab)) return state
  const inserted = createPane(resource)
  const nextRoot = placeNodeAtEdge(target.tab.root, targetPaneId, inserted, position)
  if (nextRoot === target.tab.root) return state
  return {
    ...state,
    activeTabId: target.tab.id,
    tabs: state.tabs.map((tab) => (tab.id === target.tab.id ? { ...tab, root: nextRoot, focusedPaneId: inserted.id } : tab)),
  }
}

export function reorderTabs(state: WorkspaceState, tabId: string, toIndex: number): WorkspaceState {
  if (!Number.isInteger(toIndex) || state.tabs.length <= 1) return state
  const fromIndex = state.tabs.findIndex((tab) => tab.id === tabId)
  if (fromIndex < 0) return state
  const clamped = Math.max(0, Math.min(state.tabs.length - 1, toIndex))
  if (fromIndex === clamped) return state
  const tabs = [...state.tabs]
  const [moved] = tabs.splice(fromIndex, 1)
  tabs.splice(clamped, 0, moved)
  return { ...state, tabs }
}

export function detachPaneToTab(state: WorkspaceState, paneId: string, insertIndex?: number): WorkspaceState {
  const source = findPaneLocation(state, paneId)
  if (!source || !source.tab.root) return state
  const sourcePanes = panesOf(source.tab.root)
  if (sourcePanes.length <= 1) {
    const focused = focusView(state, source.tab.id, paneId)
    return insertIndex === undefined ? focused : reorderTabs(focused, source.tab.id, insertIndex)
  }
  if (!canAddWorkspaceTab(state)) return state
  const survivingRoot = removePane(source.tab.root, paneId)
  if (!survivingRoot) return state
  const survivingPanes = panesOf(survivingRoot)
  const updatedSource: WorkspaceTab = {
    ...source.tab,
    root: survivingRoot,
    focusedPaneId: survivingPanes.some((item) => item.id === source.tab.focusedPaneId) ? source.tab.focusedPaneId : survivingPanes[0].id,
  }
  const detachedTab: WorkspaceTab = { id: createId(), root: source.pane, focusedPaneId: source.pane.id }
  const baseTabs = state.tabs.map((tab) => (tab.id === source.tab.id ? updatedSource : tab))
  const at = insertIndex === undefined ? source.tabIndex + 1 : Math.max(0, Math.min(baseTabs.length, insertIndex))
  const tabs = [...baseTabs.slice(0, at), detachedTab, ...baseTabs.slice(at)]
  return { ...state, tabs, activeTabId: detachedTab.id }
}

function swapPaneNodes(root: LayoutNode, firstPane: Pane, secondPane: Pane): LayoutNode {
  if (root.type === 'pane') {
    if (root.id === firstPane.id) return secondPane
    if (root.id === secondPane.id) return firstPane
    return root
  }
  const first = swapPaneNodes(root.first, firstPane, secondPane)
  const second = swapPaneNodes(root.second, firstPane, secondPane)
  return first === root.first && second === root.second ? root : { ...root, first, second }
}

export function movePaneToPane(
  state: WorkspaceState,
  sourcePaneId: string,
  targetPaneId: string,
  position: DockPosition,
): WorkspaceState {
  const source = findPaneLocation(state, sourcePaneId)
  const target = findPaneLocation(state, targetPaneId)
  if (!source || !target || !source.tab.root || !target.tab.root) return state
  if (sourcePaneId === targetPaneId) return focusView(state, target.tab.id, targetPaneId)

  if (position === 'center') {
    const tabs = state.tabs.map((tab) => {
      if (!tab.root || (tab.id !== source.tab.id && tab.id !== target.tab.id)) return tab
      const nextRoot = swapPaneNodes(tab.root, source.pane, target.pane)
      if (nextRoot === tab.root) return tab
      const panes = panesOf(nextRoot)
      const nextFocus =
        tab.id === target.tab.id
          ? source.pane.id
          : panes.some((item) => item.id === tab.focusedPaneId)
            ? tab.focusedPaneId
            : panes[0]?.id ?? null
      return { ...tab, root: nextRoot, focusedPaneId: nextFocus }
    })
    return { ...state, tabs, activeTabId: target.tab.id }
  }

  if (source.tab.id === target.tab.id) {
    const withoutSource = removePane(source.tab.root, sourcePaneId)
    if (!withoutSource) return state
    const nextRoot = placeNodeAtEdge(withoutSource, targetPaneId, source.pane, position)
    if (nextRoot === withoutSource) return state
    return {
      ...state,
      activeTabId: source.tab.id,
      tabs: state.tabs.map((tab) => (tab.id === source.tab.id ? { ...tab, root: nextRoot, focusedPaneId: source.pane.id } : tab)),
    }
  }

  if (!canAddWorkspacePanes(target.tab)) return state
  if (source.tab.locked && source.tab.root.type === 'pane') return state
  const survivingSourceRoot = removePane(source.tab.root, sourcePaneId)
  const nextTargetRoot = placeNodeAtEdge(target.tab.root, targetPaneId, source.pane, position)
  if (nextTargetRoot === target.tab.root) return state
  const tabs: WorkspaceTab[] = []
  for (const tab of state.tabs) {
    if (tab.id === source.tab.id) {
      if (survivingSourceRoot) {
        const survivingPanes = panesOf(survivingSourceRoot)
        tabs.push({
          ...tab,
          root: survivingSourceRoot,
          focusedPaneId: survivingPanes.some((item) => item.id === tab.focusedPaneId) ? tab.focusedPaneId : survivingPanes[0]?.id ?? null,
        })
      }
      continue
    }
    if (tab.id === target.tab.id) {
      tabs.push({ ...tab, root: nextTargetRoot, focusedPaneId: source.pane.id })
      continue
    }
    tabs.push(tab)
  }
  return { ...state, tabs, activeTabId: target.tab.id }
}

export function mergeTabIntoPane(
  state: WorkspaceState,
  sourceTabId: string,
  targetPaneId: string,
  position: DockPosition,
): WorkspaceState {
  const sourceTab = state.tabs.find((tab) => tab.id === sourceTabId)
  const target = findPaneLocation(state, targetPaneId)
  if (!sourceTab || !sourceTab.root || !target || !target.tab.root || sourceTab.id === target.tab.id) return state
  const sourcePanes = panesOf(sourceTab.root)
  if (!sourcePanes.length || sourcePanes.some((pane) => pane.id === targetPaneId)) return state
  if (sourcePanes.length === 1) {
    return movePaneToPane(state, sourcePanes[0].id, targetPaneId, position)
  }
  // Multi-pane tab center drops are rejected to avoid lossy replacement or ambiguous nesting.
  if (sourceTab.locked || position === 'center' || !canAddWorkspacePanes(target.tab, sourcePanes.length)) return state
  const nextFocus = sourceTab.focusedPaneId && sourcePanes.some((item) => item.id === sourceTab.focusedPaneId)
    ? sourceTab.focusedPaneId
    : sourcePanes[0].id
  const nextTargetRoot = placeNodeAtEdge(target.tab.root, targetPaneId, sourceTab.root, position)
  if (nextTargetRoot === target.tab.root) return state
  return {
    ...state,
    activeTabId: target.tab.id,
    tabs: state.tabs
      .filter((tab) => tab.id !== sourceTab.id)
      .map((tab) => (tab.id === target.tab.id ? { ...tab, root: nextTargetRoot, focusedPaneId: nextFocus } : tab)),
  }
}

export function closeOtherTabs(state: WorkspaceState, keepTabId: string): WorkspaceState {
  if (state.tabs.length <= 1) return state
  if (!state.tabs.some(tab => tab.id === keepTabId)) return state
  const tabs = state.tabs.filter(tab => tab.id === keepTabId || tab.locked)
  return tabs.length === state.tabs.length ? state : { ...state, tabs, activeTabId: keepTabId }
}

export type PendingLayoutClose =
  | { kind: 'tab'; tabId: string }
  | { kind: 'pane'; paneId: string }
  | { kind: 'other-tabs'; keepTabId: string }

export function replacePaneResourceInNode(node: LayoutNode, paneId: string, resource: Resource): LayoutNode {
  if (node.type === 'pane') return node.id === paneId ? { ...node, resource } : node
  const first = replacePaneResourceInNode(node.first, paneId, resource)
  const second = replacePaneResourceInNode(node.second, paneId, resource)
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

export function replacePaneResourceIfMatch(
  state: WorkspaceState,
  paneId: string,
  expectedResource: Resource,
  nextResource: Resource,
): WorkspaceState {
  let changed = false
  const tabs = state.tabs.map((tab) => {
    if (!tab.root) return tab
    const visit = (node: LayoutNode): LayoutNode => {
      if (node.type === 'pane') {
        if (node.id === paneId && node.resource === expectedResource) {
          changed = true
          return { ...node, resource: nextResource }
        }
        return node
      }
      const first = visit(node.first)
      const second = visit(node.second)
      return first === node.first && second === node.second ? node : { ...node, first, second }
    }
    const nextRoot = visit(tab.root)
    return nextRoot === tab.root ? tab : { ...tab, root: nextRoot }
  })
  return changed ? { ...state, tabs } : state
}

export function replacePaneResource(state: WorkspaceState, paneId: string, resource: Resource): WorkspaceState {
  let changed = false
  const tabs = state.tabs.map((tab) => {
    if (!tab.root) return tab
    const nextRoot = replacePaneResourceInNode(tab.root, paneId, resource)
    if (nextRoot === tab.root) return tab
    changed = true
    return { ...tab, root: nextRoot }
  })
  return changed ? { ...state, tabs } : state
}

export function computeClosedWorkspace(state: WorkspaceState, action: PendingLayoutClose): WorkspaceState {
  if (action.kind === 'tab') return closeTab(state, action.tabId)
  if (action.kind === 'other-tabs') return closeOtherTabs(state, action.keepTabId)
  const ownerTab = state.tabs.find((tab) => panesOf(tab.root).some((pane) => pane.id === action.paneId))
  if (!ownerTab) return state
  if (panesOf(ownerTab.root).length <= 1) return closeTab(state, ownerTab.id)
  return closePane(state, action.paneId)
}
