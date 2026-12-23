import { ApiError, type PlatformApi } from './api'
import { mergeSidebar, nextLayoutWrite, parseLayoutSnapshot, rebaseWorkspace } from './workspace-layout'
import type { LayoutPatch, LayoutSnapshot } from './workspace-layout'
import { findSessionView, focusView, hasExplicitNewContext, MAX_WORKSPACE_TABS, panesOf, renameWorkspaceTab, setWorkspaceTabLocked } from './workspace-state'
import type { Pane, WorkspaceSidebar, WorkspaceState, WorkspaceTab } from './workspace-state'

type Transport = Pick<PlatformApi, 'getWorkspaceLayout' | 'saveWorkspaceLayout'>
type Client = {
  api: Transport
  scope: string
  initial: WorkspaceState
  legacySidebar?: WorkspaceSidebar
  apply: (state: WorkspaceState, removed: string[]) => void
  protected: (pane: Pane) => boolean
  warning: (message: string) => void
}

function initialBlank(tab: WorkspaceTab) {
  return !tab.locked && !tab.alias && tab.root?.type === 'pane' && tab.root.resource.kind === 'new' && !hasExplicitNewContext(tab.root.resource)
}

// The first GET may finish after a user has already opened something.
function joinFirstLayout(initial: WorkspaceState, local: WorkspaceState, remote: WorkspaceState) {
  const sidebar = mergeSidebar(initial.sidebar, local.sidebar, remote.sidebar)
  const saved = sidebar === remote.sidebar ? remote : { ...remote, sidebar }
  const first = local.tabs[0].root
  if (local.tabs.length === 1 && first?.type === 'pane' && first.resource.kind === 'session') {
    const found = findSessionView(remote, first.resource.sessionId)
    if (found) {
      const focused = focusView(saved, found.tabId, found.paneId)
      const { alias, locked } = local.tabs[0]
      const named = alias && alias !== initial.tabs[0].alias ? renameWorkspaceTab(focused, found.tabId, alias) : focused
      return Boolean(locked) === Boolean(initial.tabs[0].locked) ? named : setWorkspaceTabLocked(named, found.tabId, Boolean(locked))
    }
  }
  const known = new Set(remote.tabs.map(tab => tab.id))
  const extras = local.tabs.filter(tab => !known.has(tab.id) &&
    !(tab.id === initial.tabs[0].id && initialBlank(tab)))
  if (extras.length === 0) return saved
  if (remote.tabs.length + extras.length > MAX_WORKSPACE_TABS) throw new Error('合并后超过标签上限，请先关闭部分标签。')
  const activeTabId = extras.some(tab => tab.id === local.activeTabId) ? local.activeTabId : remote.activeTabId
  return { ...saved, tabs: [...remote.tabs, ...extras], activeTabId }
}

function displacedPanes(before: WorkspaceState, after: WorkspaceState): Pane[] {
  const previous = new Set(before.tabs)
  const retained = new Set(after.tabs)
  const changed = new Map<string, Pane>()
  for (const tab of after.tabs) {
    if (!previous.has(tab)) for (const pane of panesOf(tab.root)) changed.set(pane.id, pane)
  }
  const removed: Pane[] = []
  for (const tab of before.tabs) {
    if (retained.has(tab)) continue
    for (const pane of panesOf(tab.root)) {
      const next = changed.get(pane.id)
      if (!next || (next.resource !== pane.resource && JSON.stringify(next.resource) !== JSON.stringify(pane.resource))) removed.push(pane)
    }
  }
  return removed
}

function acknowledged(server: LayoutSnapshot, revision: number, patch: LayoutPatch, sent: WorkspaceState): LayoutSnapshot {
  if (!server.layout) return { revision, layout: sent }
  const changed = new Set(patch.tabs?.map(tab => tab.id))
  const saved = new Map(server.layout.tabs.map(tab => [tab.id, tab]))
  const tabs = sent.tabs.map(tab => changed.has(tab.id) ? tab : saved.get(tab.id) ?? tab)
  const activeTabId = patch.activeTabId ?? server.layout.activeTabId
  const sidebar = patch.sidebar ?? server.layout.sidebar
  return { revision, layout: { tabs, activeTabId: tabs.some(tab => tab.id === activeTabId) ? activeTabId : sent.activeTabId, ...(sidebar && { sidebar }) } }
}

export function startWorkspaceSync(client: Client) {
  const abort = new AbortController()
  const { signal } = abort
  const key = 'forkself:pending-workspace:' + client.scope
  let server: LayoutSnapshot | undefined
  // The local baseline can have a different focus from the server. Reading a
  // remote change must never send that difference back as a new edit.
  let baseline: WorkspaceState | null = null
  let current = client.initial
  // An explicit session URL or a popout returning to the main workspace may
  // have already selected a conversation before synchronization can start.
  const first = current.tabs[0].root
  let edited = current.tabs.length === 1 && first?.type === 'pane' && first.resource.kind === 'session'
  let running = false
  let refresh = true
  let hinted = 0
  let retryMs = 0
  let blockedWrite = false
  let timer: number | undefined
  let deferred: LayoutSnapshot | undefined
  let hasJournal = false
  let warning = ''

  function warn(message: string) {
    if (warning !== message) client.warning(message)
    warning = message
  }

  // Only unsent edits survive a same-window reload. Do not mirror a user's
  // normal workspace into persistent browser storage.
  function journal() {
    try {
      if (edited) {
        const value = JSON.stringify({ baseline, current })
        sessionStorage.setItem(key, value)
        hasJournal = true
      } else if (hasJournal) {
        sessionStorage.removeItem(key)
        hasJournal = false
      }
    } catch {
      warn('浏览器无法暂存尚未同步的工作区，请在关闭页面前确认网络连接。')
    }
  }

  function recover() {
    if (current.tabs.length !== 1 || !initialBlank(current.tabs[0])) return
    try {
      const raw = sessionStorage.getItem(key)
      if (!raw) return
      hasJournal = true
      const pending = JSON.parse(raw)
      const state = parseLayoutSnapshot({ revision: 1, layout: pending.current }).layout
      const base = pending.baseline === null ? null : parseLayoutSnapshot({ revision: 1, layout: pending.baseline }).layout
      if (state) {
        baseline = base
        current = state
        edited = true
        client.apply(state, [])
      }
    } catch {
      warn('无法读取上次未同步的工作区，将重新从服务器加载。')
    }
  }

  function receive(snapshot: LayoutSnapshot) {
    const remote = snapshot.layout
    // Never let preferences cached by a different browser replace an existing account layout.
    const migrate = !server && !baseline && !remote?.sidebar && client.legacySidebar
    if (remote) {
      const clean = baseline ? rebaseWorkspace(baseline, baseline, remote) : remote
      let next = !edited ? clean : baseline ? rebaseWorkspace(baseline, current, remote) : joinFirstLayout(client.initial, current, remote)
      const removed = displacedPanes(current, next)
      if (removed.some(client.protected)) {
        deferred = snapshot
        warn('另一端更改了正在编辑的面板。发送或清空草稿后将继续同步。')
        return
      }
      baseline = clean
      if (migrate) {
        next = { ...next, sidebar: { ...migrate, ...next.sidebar } }
        edited = true
      }
      if (next !== current) {
        current = next
        client.apply(next, removed.map(pane => pane.id))
      }
    } else {
      baseline = null
      if (migrate) {
        current = { ...current, sidebar: { ...migrate, ...current.sidebar } }
        client.apply(current, [])
        edited = true
      }
    }
    server = snapshot
    deferred = undefined
  }

  function schedule(ms: number) {
    if (signal.aborted || running || timer !== undefined) return
    timer = window.setTimeout(() => { timer = undefined; void sync() }, ms)
  }

  async function sync() {
    if (running || signal.aborted) return
    running = true
    try {
      if (refresh || (!server && !deferred) || hinted > (deferred?.revision ?? server?.revision ?? 0)) {
        refresh = false
        hinted = 0
        const incoming = await client.api.getWorkspaceLayout(server, signal)
        if (signal.aborted) return
        if (deferred || !server || incoming.revision !== server.revision) {
          blockedWrite = false
          receive(incoming)
        }
      } else if (deferred) {
        receive(deferred)
      }
      if (deferred || !server || blockedWrite) return
      if (edited) {
        const write = nextLayoutWrite({ revision: server.revision, layout: baseline }, current)
        if (write) {
          // Another device can be focused on the tab this device just closed.
          if (server.layout && write.patch.order && !write.patch.order.includes(server.layout.activeTabId)) {
            write.patch.activeTabId = write.sent.activeTabId
          }
          const revision = await client.api.saveWorkspaceLayout(write.patch, signal)
          if (signal.aborted) return
          server = acknowledged(server, revision, write.patch, write.sent)
          baseline = write.sent
          edited = current !== write.sent
        } else {
          edited = false
        }
      }
      retryMs = 0
      warn('')
      if (hasJournal && !edited) journal()
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && error.code === 'WORKSPACE_LAYOUT_CONFLICT') {
        refresh = true
        retryMs = Math.min(2000, retryMs * 2 || 40)
      } else if (error instanceof ApiError && [400, 413, 422].includes(error.status)) {
        blockedWrite = true
        warn('工作区未能保存，请调整后重试。' + error.message)
      } else {
        refresh = true
        retryMs = Math.min(30000, retryMs * 2 || 1500)
        warn('工作区尚未同步，将自动重试。' + (error instanceof Error ? error.message : '请检查网络连接。'))
      }
    } finally {
      running = false
      if (refresh || hinted > (deferred?.revision ?? server?.revision ?? 0) || (edited && !deferred && !blockedWrite)) schedule(retryMs || 80)
    }
  }

  function reconcile(revision?: number) {
    if (revision === undefined) refresh = true
    else if (revision <= (server?.revision ?? 0)) return
    else hinted = Math.max(hinted, revision)
    window.clearTimeout(timer)
    timer = undefined
    schedule(0)
  }

  recover()
  void sync()
  return {
    change(state: WorkspaceState) {
      if (current === state) return
      current = state
      edited = true
      blockedWrite = false
      schedule(120)
    },
    resume() { if (deferred) schedule(0) },
    reconcile,
    flush() {
      if (edited) {
        journal()
        void sync()
      }
    },
    stop() {
      abort.abort()
      window.clearTimeout(timer)
    },
  }
}
