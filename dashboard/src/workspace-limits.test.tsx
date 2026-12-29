import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import type { DragEvent } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceSection } from './shell/WorkspaceSection'
import type { WorkspaceSectionProps } from './shell/WorkspaceSection'
import { useWorkspaceRouting } from './shell/use-shell-navigation'
import { useShellViewProps } from './shell/use-shell-view-props'
import { useShellSessionSubscriptions } from './shell/use-shell-lifecycle'
import { MAX_STREAM_SESSIONS } from './platform-stream'
import type { PlatformApi } from './api'
import { useResidentAndCaseActions } from './shell/use-resident-and-case-actions'
import type { ResidentAgent } from './types'
import { useSessionActions } from './shell/use-session-actions'
import type { UseSessionActionsParams } from './shell/use-session-actions'
import { useWorkspaceDnd } from './use-workspace-dnd'
import {
  activeWorkspace, MAX_WORKSPACE_PANES, MAX_WORKSPACE_TABS, panesOf, WORKSPACE_PANE_LIMIT_MESSAGE, WORKSPACE_TAB_LIMIT_MESSAGE,
  workspaceTitleResource,
} from './workspace-state'
import type { LayoutNode, Pane, Resource, WorkspaceState, WorkspaceTab } from './workspace-state'
import type { WorkspaceDragSource } from './workspace-window-sync'

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }))
vi.mock('./toast', () => ({ useToast: () => toast }))
vi.mock('./workspace-rail', () => ({ WorkspaceRail: () => null }))
vi.mock('./shell/WorkspacePaneContent', () => ({
  WorkspacePaneContent: ({ pane }: { pane: Pane }) => <input data-testid={pane.id} />,
}))
beforeEach(() => vi.clearAllMocks())

function tab(id: string, count = 1, resource: Resource = { kind: 'new' }): WorkspaceTab {
  let root: LayoutNode = { type: 'pane', id: id + '-0', resource }
  for (let n = 1; n < count; n++) root = { type: 'split', id: id + '-split-' + n, direction: 'horizontal', ratio: 0.5,
    first: root, second: { type: 'pane', id: id + '-' + n, resource: { kind: 'session', sessionId: id + '-' + n } } }
  return { id, root, focusedPaneId: id + '-0' }
}

function full(): WorkspaceState {
  return { activeTabId: 't0', tabs: Array.from({ length: MAX_WORKSPACE_TABS }, (_, i) =>
    tab('t' + i, i === 0 ? MAX_WORKSPACE_PANES : i === 1 ? 2 : 1)) }
}

function controls(workspace: WorkspaceState) {
  const workspaceRef = { current: workspace }
  const setWorkspace = vi.fn((next: WorkspaceState | ((previous: WorkspaceState) => WorkspaceState)) => {
    workspaceRef.current = typeof next === 'function' ? next(workspaceRef.current) : next
  })
  const args = {
    workspace, workspaceRef, setWorkspace, api: { identityKey: 'owner', confirmAccountActor: async () => true },
    dragAccountScope: 'scope', section: 'workspace', allSessions: [{ id: 'external' }], projects: [], authorizedRemote: () => true,
    isDisposableNewPane: () => false, submittingPaneLocksRef: { current: new Set() }, newDraftsRef: { current: { 't0-0': '草稿' } },
    newComposeRef: { current: {} }, cleanupRemovedPanes: vi.fn(), bumpPaneRevision: vi.fn(), setNewDrafts: vi.fn(),
    setNewComposeByPane: vi.fn(), setSection: vi.fn(), setVisitedSections: vi.fn(), setMobileRail: vi.fn(), toast,
  }
  const { result } = renderHook(() => ({
    dnd: useWorkspaceDnd(args as unknown as Parameters<typeof useWorkspaceDnd>[0]),
    routing: useWorkspaceRouting(args as unknown as Parameters<typeof useWorkspaceRouting>[0]),
  }))
  const drag = (source: WorkspaceDragSource) => {
    let payload = ''
    const event = { dataTransfer: { setData: (_: string, value: string) => { payload = value }, getData: () => payload } } as unknown as DragEvent<HTMLElement>
    act(() => result.current.dnd.startWorkspaceDrag(event, source))
    return event
  }
  return { args, result, drag }
}

function residentRail(workspace: WorkspaceState) {
  const { args, result: routing } = controls(workspace)
  const ensureResidentAgentSession = vi.fn()
  const api = { ...args.api, ensureResidentAgentSession }
  const open = routing.current.routing.open
  const { result } = renderHook(() => {
    const { handleOpenResidentAgent } = useResidentAndCaseActions({
      ...args, api, openRef: { current: open }, setResidentAgents: vi.fn(), updatePlatformSession: vi.fn(),
    } as unknown as Parameters<typeof useResidentAndCaseActions>[0])
    return useShellViewProps({
      ...args, api, open, handleOpenResidentAgent,
    } as unknown as Parameters<typeof useShellViewProps>[0]).railProps
  })
  return { ...args, ensureResidentAgentSession, click: result.current.onOpenResidentAgent! }
}

describe('workspace capacity and lazy surfaces', () => {
  it('routes website previews into the originating split and respects the pane limit', () => {
    const resource = { kind: 'website' as const, sessionId: 's', pageId: 'a'.repeat(32) }
    const workspace = { tabs: [tab('t0', MAX_WORKSPACE_PANES - 1, { kind: 'session', sessionId: 's' })], activeTabId: 't0' }
    const { args, result } = controls(workspace)
    const open = () => act(() => { result.current.routing.open(resource, 'right', 't0-0') })
    open()
    const full = activeWorkspace(args.workspaceRef.current)
    const panes = panesOf(full.root)
    expect(panes[1].resource).toBe(resource)
    expect(full.focusedPaneId).toBe(panes[1].id)
    open()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(WORKSPACE_PANE_LIMIT_MESSAGE)
    expect(activeWorkspace(args.workspaceRef.current)).toBe(full)
  })

  it('routes a comparison to the file pane and warns when no more independent views fit', () => {
    const file = { kind: 'attachment' as const, sessionId: 's', assetId: 'a', viewId: 'web' }
    const workspace = { tabs: [tab('t0', MAX_WORKSPACE_PANES - 1, file)], activeTabId: 't0' }
    const { args, result } = controls(workspace)
    const compare = () => act(() => { result.current.routing.open({ ...file, viewId: 'source' }, 'right', 't0-0') })
    compare()
    const full = activeWorkspace(args.workspaceRef.current)
    const panes = panesOf(full.root)
    expect(panes[0].resource).toBe(file)
    expect(panes[1].resource).toEqual({ ...file, viewId: 'source' })
    expect(full.focusedPaneId).toBe(panes[1].id)
    compare()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(WORKSPACE_PANE_LIMIT_MESSAGE)
    expect(activeWorkspace(args.workspaceRef.current)).toBe(full)
  })

  it.each(['before', 'after'])('protects the tab locked %s a resident session resolves across a tab switch', async when => {
    const a = tab('a', 2, { kind: 'session', sessionId: 's' })
    const b = tab('b', 2, { kind: 'session', sessionId: 'u' })
    const locked = when === 'before' ? a : b
    locked.locked = true
    const target = locked.id + '-1'
    const agent = { id: 'resident', activeSessionId: target } as ResidentAgent
    const { workspaceRef, ensureResidentAgentSession, click } = residentRail({ tabs: [a, b], activeTabId: a.id })
    ensureResidentAgentSession.mockResolvedValue({ agent, session: { id: target } })
    await act(async () => {
      click(agent)
      expect(ensureResidentAgentSession).toHaveBeenCalledExactlyOnceWith(agent.id)
      workspaceRef.current = { ...workspaceRef.current, activeTabId: b.id }
    })
    const next = workspaceRef.current
    expect(next.tabs).toHaveLength(3)
    expect(next.tabs[0]).toBe(a)
    expect(next.tabs[1]).toBe(b)
    expect(activeWorkspace(next)).toBe(next.tabs[2])
    expect(next.tabs[2].locked).toBeFalsy()
    expect(panesOf(next.tabs[2].root)[0].resource).toEqual({ kind: 'session', sessionId: target })
  })

  it('warns before creating a resident conversation from a full locked workspace', () => {
    const workspace = full()
    workspace.tabs[0].locked = true
    const { ensureResidentAgentSession, setWorkspace, click } = residentRail(workspace)
    act(() => click({ id: 'no-session' } as ResidentAgent))
    expect(ensureResidentAgentSession).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(setWorkspace).not.toHaveBeenCalled()
  })

  it('allows the current resident and an explicit split at the tab limit', async () => {
    const workspace = full()
    workspace.activeTabId = 't1'
    workspace.tabs[1].locked = true
    workspace.tabs[1].focusedPaneId = 't1-1'
    const { workspaceRef, ensureResidentAgentSession, click } = residentRail(workspace)
    const agent = { id: 'resident', activeSessionId: 't1-1' } as ResidentAgent
    act(() => click(agent))
    expect(ensureResidentAgentSession).not.toHaveBeenCalled()
    expect(workspaceRef.current).toBe(workspace)
    ensureResidentAgentSession.mockResolvedValue({ agent, session: { id: 't1-1' } })
    await act(async () => click(agent, 'right'))
    expect(panesOf(activeWorkspace(workspaceRef.current).root)).toHaveLength(3)
    expect(activeWorkspace(workspaceRef.current).locked).toBe(true)
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('rechecks capacity when the last slot was taken while resolving a resident', async () => {
    const workspace = full()
    workspace.tabs[0].locked = true
    const { workspaceRef, setWorkspace, ensureResidentAgentSession, click } = residentRail({ ...workspace, tabs: workspace.tabs.slice(0, -1) })
    const agent = { id: 'resident' } as ResidentAgent
    ensureResidentAgentSession.mockResolvedValue({ agent, session: { id: 't0-1' } })
    await act(async () => {
      click(agent)
      workspaceRef.current = workspace
    })
    expect(ensureResidentAgentSession).toHaveBeenCalledOnce()
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(setWorkspace).not.toHaveBeenCalled()
  })

  it('bounds background subscriptions and always includes every visible conversation', () => {
    const tabs = Array.from({ length: 1000 }, (_, i) => tab('t' + i, 1, { kind: 'session', sessionId: 's' + i }))
    tabs[0] = tab('t0', 100, { kind: 'session', sessionId: 's0' })
    const { result, rerender } = renderHook((activeTabId: string) => useShellSessionSubscriptions({
      api: {} as PlatformApi,
      workspace: { tabs, activeTabId },
      section: 'workspace',
      isPopoutMode: false,
      popoutSessionId: null,
      sharedOpenState: {},
      setSharedOpenState: vi.fn(),
      setRetainedSharedSessions: vi.fn(),
      openSessionIdSetRef: { current: new Set<string>() },
    }), { initialProps: 't999' })
    expect(result.current.openSessionIdSet.size).toBe(1099)
    expect(result.current.pollableSubscribedIds).toHaveLength(MAX_STREAM_SESSIONS)
    expect(result.current.pollableSubscribedIds[0]).toBe('s999')
    rerender('t0')
    expect(result.current.pollableSubscribedIds).toHaveLength(100)
    expect(result.current.pollableSubscribedIds).toEqual(result.current.foregroundSessionIds)
  })

  it('checks capacity before starting an SSH or Kubernetes process from a restored tree', async () => {
    const workspaceRef = { current: full() }
    const start = vi.fn().mockResolvedValue({ id: 'created' })
    const { result } = renderHook(() => useShellViewProps({
      api: {}, workspaceRef, remote: { start },
    } as unknown as Parameters<typeof useShellViewProps>[0]))
    const remote = result.current.paneContext.remote
    const device = { id: 'device' } as Parameters<typeof remote.start>[0]
    await expect(result.current.railProps.remote!.start(device, 'ssh')).rejects.toThrow(WORKSPACE_TAB_LIMIT_MESSAGE)
    await expect(remote.start(device, 'kubernetes_exec')).rejects.toThrow(WORKSPACE_TAB_LIMIT_MESSAGE)
    await expect(remote.start(device, 'kubernetes_logs')).rejects.toThrow(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(start).not.toHaveBeenCalled()
    workspaceRef.current = { ...workspaceRef.current, tabs: workspaceRef.current.tabs.slice(0, -1) }
    await expect(remote.start(device, 'ssh')).resolves.toEqual({ id: 'created' })
    expect(start).toHaveBeenCalledOnce()
  })

  it('opens a share only on first foreground access, keeps the token until close and protects drafts at capacity', async () => {
    const platformSessions = ['first', 'second', 'unseen'].map(id => ({ id, ownerId: 'other', updatedAt: id }))
    const api = { identityKey: 'owner', openSharedSession: vi.fn().mockResolvedValue({}), clearShareViewToken: vi.fn() }
    const workspaceRef = { current: full() }
    const openSessionIdSetRef = { current: new Set(platformSessions.map(s => s.id)) }
    const setWorkspace = vi.fn()
    const { result, rerender } = renderHook((foregroundSessionIds: string[]) => {
      const [sharedOpenState, setSharedOpenState] = useState<UseSessionActionsParams['sharedOpenState']>({})
      const [retainedSharedSessions, setRetainedSharedSessions] = useState<UseSessionActionsParams['retainedSharedSessions']>({})
      return useSessionActions({
        api, activeUser: { id: 'owner' }, authPhase: 'authenticated', platformSessions, workspaceRef, setWorkspace, toast,
        openSessionIdSet: openSessionIdSetRef.current, openSessionIdSetRef, foregroundSessionIds, sharedOpenState,
        setSharedOpenState, retainedSharedSessions, setRetainedSharedSessions,
      } as unknown as UseSessionActionsParams)
    }, { initialProps: [] as string[] })
    expect(api.openSharedSession).not.toHaveBeenCalled()
    await act(async () => rerender(['first', 'first']))
    await act(async () => rerender(['second']))
    await act(async () => rerender(['first']))
    expect(api.openSharedSession.mock.calls).toEqual([['first'], ['second']])
    expect(api.clearShareViewToken).not.toHaveBeenCalled()
    expect(result.current.sharedOpenState).toEqual({ first: 'ready', second: 'ready' })
    openSessionIdSetRef.current = new Set(['first', 'unseen'])
    rerender(['first'])
    expect(api.clearShareViewToken.mock.calls).toEqual([['second']])
    act(() => result.current.setNewDrafts({ 't0-0': '草稿' }))
    act(() => result.current.reopenConversation(result.current.allSessions[0]))
    expect(toast.warning).toHaveBeenCalledWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(setWorkspace).not.toHaveBeenCalled()
    expect(result.current.newDrafts).toEqual({ 't0-0': '草稿' })
  })

  it('renders just one active tab at 1000 x 100 panes and rejects detaching before removing the source', () => {
    const tabs = Array.from({ length: MAX_WORKSPACE_TABS }, (_, i) => tab('t' + i, MAX_WORKSPACE_PANES))
    const setWorkspace = vi.fn()
    const props = {
      workspace: { tabs, activeTabId: 't999' }, activeTabId: 't999', railProps: {}, title: () => '工作区',
      remoteViewList: [], setWorkspace, paneContext: { identityKey: 'owner' },
    } as unknown as WorkspaceSectionProps
    const { container } = render(<WorkspaceSection {...props} />)
    expect(container.querySelectorAll('.workspace-surface')).toHaveLength(1)
    expect(container.querySelectorAll('.workspace-pane-content')).toHaveLength(MAX_WORKSPACE_PANES)
    expect(container.querySelectorAll('[role="tab"]').length).toBeLessThan(50)
    expect(screen.getByTestId('t999-99')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('当前面板：将 工作区 移为独立标签'))
    expect(toast.warning).toHaveBeenCalledWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(setWorkspace).not.toHaveBeenCalled()
  })

  it('does not mount background tabs on restore, bounds recent tabs and retains a typed draft', () => {
    const tabs = Array.from({ length: MAX_WORKSPACE_TABS }, (_, i) => tab('t' + i))
    const paneContext = { identityKey: 'owner', newDrafts: { 't0-0': '草稿' }, submittingPanes: {}, newComposeByPane: {} }
    function section(activeTabId: string) {
      const props = { workspace: { tabs, activeTabId }, activeTabId, railProps: {}, paneContext, title: () => '新对话',
        remoteViewList: [], setWorkspace: vi.fn() } as unknown as WorkspaceSectionProps
      return <WorkspaceSection {...props} />
    }
    const { container, rerender } = render(section('t0'))
    expect(container.querySelectorAll('.workspace-surface')).toHaveLength(1)
    expect(container.querySelectorAll('[role="tab"]').length).toBeLessThan(50)
    const original = screen.getByTestId('t0-0')
    for (const id of ['t1', 't2', 't3', 't999']) rerender(section(id))
    expect(container.querySelectorAll('.workspace-surface')).toHaveLength(4)
    expect(screen.queryByTestId('t1-0')).toBeNull()
    expect(screen.getByTestId('t999-0')).toBeTruthy()
    expect(container.querySelector('#tab-t999')?.getAttribute('aria-selected')).toBe('true')
    rerender(section('t0'))
    expect(screen.getByTestId('t0-0')).toBe(original)
    const list = screen.getByRole('tablist')
    fireEvent.scroll(list, { target: { scrollLeft: 163 * 500 } })
    expect(container.querySelector('#tab-t500')).toBeTruthy()
    expect(container.querySelector('#tab-t0')).toBeTruthy()
  })

  it('retains local edits, pending uploads and live interactions, but evicts inactive readers and clears the cache on account change', () => {
    const tabs = [
      tab('reader', 1, { kind: 'memory', memoryId: 'memo' }),
      tab('editor', 1, { kind: 'table', tableId: 'data' }),
      tab('upload'), tab('remote', 1, { kind: 'terminal', sessionId: 'live' }),
      tab('busy', 1, { kind: 'session', sessionId: 'busy' }), tab('recent1'), tab('recent2'), tab('recent3'),
    ]
    function section(activeTabId: string, identityKey = 'owner') {
      const props = {
        workspace: { tabs, activeTabId }, activeTabId, railProps: {}, title: () => '工作区', remoteViewList: [],
        paneContext: { identityKey, newDrafts: {}, submittingPanes: {}, newComposeByPane: { 'upload-0': { attachments: [{}] } },
          remote: { sessions: [{ id: 'live', status: 'active' }] }, sessionViewSharedProps: {
            busyBySession: { busy: true }, sessionDrafts: {}, sessionAttachments: {},
          } },
      } as unknown as WorkspaceSectionProps
      return <WorkspaceSection {...props} />
    }
    const { container, rerender } = render(section('reader'))
    rerender(section('editor'))
    const editor = screen.getByTestId('editor-0')
    fireEvent.change(editor, { target: { value: '尚未提交' } })
    for (const next of tabs.slice(2)) rerender(section(next.id))
    expect(screen.queryByTestId('reader-0')).toBeNull()
    expect(screen.getByTestId('editor-0')).toBe(editor)
    expect(screen.getByTestId('upload-0')).toBeTruthy()
    expect(screen.getByTestId('remote-0')).toBeTruthy()
    expect(screen.getByTestId('busy-0')).toBeTruthy()
    rerender(section('recent3', 'other'))
    expect(container.querySelectorAll('.workspace-surface')).toHaveLength(1)
    expect(screen.queryByTestId('editor-0')).toBeNull()
  })

  it('protects a locked tab at capacity while leaving explicit navigation and pane limits intact', () => {
    const workspace = full()
    workspace.tabs[0].locked = true
    const { args, result } = controls(workspace)
    const session = { kind: 'session', sessionId: 't0-1' } as const
    act(() => { result.current.routing.open(session, { source: 'rail', lockedAtClick: true }) })
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(args.setWorkspace).not.toHaveBeenCalled()
    expect(args.cleanupRemovedPanes).not.toHaveBeenCalled()
    act(() => { result.current.routing.open(session, 'right') })
    expect(toast.warning).toHaveBeenLastCalledWith(WORKSPACE_PANE_LIMIT_MESSAGE)
    expect(args.workspaceRef.current).toBe(workspace)
    act(() => { result.current.routing.open(session) })
    expect(activeWorkspace(args.workspaceRef.current).focusedPaneId).toBe('t0-1')
  })

  it('opens usage separately, refocuses it and preserves both work views when following a session', () => {
    const overview = tab('overview', 1, { kind: 'work-overview' })
    const { args, result } = controls({ tabs: [overview], activeTabId: overview.id })
    const open = (kind: 'work-overview' | 'work-usage') => act(() => { result.current.routing.open({ kind }) })
    open('work-usage')
    const usage = activeWorkspace(args.workspaceRef.current)
    expect(panesOf(usage.root)[0].resource).toEqual({ kind: 'work-usage' })
    open('work-overview')
    expect(activeWorkspace(args.workspaceRef.current).id).toBe(overview.id)
    open('work-usage')
    expect(activeWorkspace(args.workspaceRef.current).id).toBe(usage.id)
    act(() => { result.current.routing.open({ kind: 'session', sessionId: 'worker' }) })
    expect(args.workspaceRef.current.tabs.map(t => panesOf(t.root)[0].resource.kind)).toEqual(['work-overview', 'work-usage', 'session'])
    expect(args.cleanupRemovedPanes).not.toHaveBeenCalled()
  })

  it('keeps project, Case and session tabs open and refocuses them on repeat navigation', () => {
    const home = tab('home', 1, { kind: 'new', projectId: 'p' })
    const { args, result } = controls({ tabs: [home], activeTabId: home.id })
    const visit = (resource: Resource) => act(() => { result.current.routing.open(resource) })
    const room = { kind: 'case', caseId: 'c', projectId: 'p' } as const
    const session = { kind: 'session', sessionId: 'worker' } as const
    visit(room)
    const roomId = args.workspaceRef.current.activeTabId
    visit(session)
    visit({ kind: 'project', projectId: 'p' })
    visit({ kind: 'new', projectId: 'p' })
    expect(args.workspaceRef.current.activeTabId).toBe('home')
    visit(room)
    expect(args.workspaceRef.current.activeTabId).toBe(roomId)
    visit(session)
    expect(args.workspaceRef.current.tabs.map(t => panesOf(t.root)[0].resource.kind)).toEqual(['new', 'case', 'session', 'project'])
    expect(args.cleanupRemovedPanes).not.toHaveBeenCalled()
    act(() => { result.current.routing.open({ kind: 'new', projectId: 'p' }, 'tab') })
    expect(args.workspaceRef.current.tabs).toHaveLength(5)
    act(() => { result.current.routing.open(session, 'right') })
    expect(panesOf(activeWorkspace(args.workspaceRef.current).root)).toHaveLength(2)
  })

  it('matches the current draft project without stealing resume or configured new chat tabs', () => {
    const home = tab('home', 1, { kind: 'new', projectId: 'p' })
    const resume = tab('resume', 1, { kind: 'new', projectId: 'p', resumeSessionId: 'r' })
    const { args, result } = controls({ tabs: [home, resume], activeTabId: resume.id })
    args.newComposeRef.current = { 'home-0': { projectId: 'other' } }
    expect(workspaceTitleResource(home, panesOf(home.root), args.newComposeRef.current)).toEqual({ kind: 'project', projectId: 'other' })
    expect(workspaceTitleResource(resume)).toEqual(panesOf(resume.root)[0].resource)
    act(() => { result.current.routing.open({ kind: 'new', projectId: 'p' }) })
    expect(args.workspaceRef.current.tabs).toHaveLength(3)
    act(() => { result.current.routing.open({ kind: 'new', projectId: 'other' }) })
    expect(args.workspaceRef.current.activeTabId).toBe(home.id)
    act(() => { result.current.routing.open({ kind: 'new', projectId: 'other', machineId: 'm' }) })
    expect(args.workspaceRef.current.tabs).toHaveLength(4)
    expect(args.cleanupRemovedPanes).not.toHaveBeenCalled()
  })

  it('can focus an existing usage tab at capacity but cannot create an extra one', () => {
    const state = full()
    const { args, result } = controls(state)
    act(() => { result.current.routing.open({ kind: 'work-usage' }) })
    expect(toast.warning).toHaveBeenCalledWith(WORKSPACE_TAB_LIMIT_MESSAGE)
    expect(args.setWorkspace).not.toHaveBeenCalled()
    args.workspaceRef.current = { ...state, tabs: [...state.tabs.slice(0, -1), tab('usage', 1, { kind: 'work-usage' })] }
    act(() => { result.current.routing.open({ kind: 'work-usage' }) })
    expect(activeWorkspace(args.workspaceRef.current).id).toBe('usage')
    expect(toast.warning).toHaveBeenCalledTimes(1)
  })

  it('denies opening into a protected draft and splitting at capacity but can focus an existing session', () => {
    const state = full()
    const { args, result } = controls(state)
    act(() => {
      result.current.routing.open({ kind: 'case', caseId: 'unopened' })
      result.current.routing.open({ kind: 'new' })
      result.current.routing.open({ kind: 'work-overview' })
      result.current.routing.open({ kind: 'session', sessionId: 'external' }, 'bottom')
      result.current.dnd.handleSplitWithDuplicatePreserve('t0-0', 'horizontal')
    })
    expect(toast.warning.mock.calls.map(([message]) => message)).toEqual([
      WORKSPACE_TAB_LIMIT_MESSAGE, WORKSPACE_TAB_LIMIT_MESSAGE, WORKSPACE_TAB_LIMIT_MESSAGE, WORKSPACE_PANE_LIMIT_MESSAGE, WORKSPACE_PANE_LIMIT_MESSAGE,
    ])
    expect(args.setWorkspace).not.toHaveBeenCalled()
    expect(args.setNewDrafts).not.toHaveBeenCalled()
    expect(args.cleanupRemovedPanes).not.toHaveBeenCalled()
    expect(args.bumpPaneRevision).not.toHaveBeenCalled()
    expect(args.setSection).not.toHaveBeenCalled()
    act(() => { result.current.routing.open({ kind: 'session', sessionId: 't1-1' }) })
    expect(activeWorkspace(args.workspaceRef.current).focusedPaneId).toBe('t1-1')
    expect(toast.warning).toHaveBeenCalledTimes(5)
  })

  it('rejects oversized drops without consuming the source and keeps manual move mode available for swapping', async () => {
    const state = full()
    const { args, result, drag } = controls(state)
    const source = { kind: 'pane', tabId: 't1', paneId: 't1-0' } as const
    const edge = async (item: WorkspaceDragSource) => {
      const event = drag(item)
      await act(() => result.current.dnd.handlePaneDrop(event, 't0-0', 'right'))
    }
    await edge(source)
    await edge({ kind: 'tab', tabId: 't1' })
    await edge({ kind: 'rail-session', sessionId: 'external' })
    const detach = drag(source)
    await act(() => result.current.dnd.handleTabBarDrop(detach))
    expect(toast.warning.mock.calls.at(-1)?.[0]).toBe(WORKSPACE_TAB_LIMIT_MESSAGE)
    act(() => result.current.dnd.startMovePane(source.paneId))
    await act(() => result.current.dnd.chooseDockPosition('t0-0', 'left'))
    expect(toast.warning.mock.calls.at(-1)?.[0]).toBe(WORKSPACE_PANE_LIMIT_MESSAGE)
    expect(args.setWorkspace).not.toHaveBeenCalled()
    expect(args.workspaceRef.current).toBe(state)
    expect(result.current.dnd.movingPane?.paneId).toBe(source.paneId)
    await act(() => result.current.dnd.chooseDockPosition('t0-0', 'center'))
    expect(result.current.dnd.movingPane).toBeNull()
    expect(panesOf(args.workspaceRef.current.tabs[0].root)[0].id).toBe(source.paneId)
    expect(panesOf(args.workspaceRef.current.tabs[1].root)[0].id).toBe('t0-0')
    expect(toast.error).not.toHaveBeenCalled()
  })
})
