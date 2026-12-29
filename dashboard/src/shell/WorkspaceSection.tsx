import { memo, useCallback, useMemo, useState } from 'react'
import type { ComponentProps, Dispatch, DragEvent as ReactDragEvent, SetStateAction } from 'react'
import { Button, Notice } from '@/ui'
import { useToast } from '@/toast'
import { DraftSlotContext, previewDraftKey, usePreviewDrafts } from '@/preview-drafts'
import { WorkspaceCanvas } from '@/workspace-canvas'
import type { ActiveCanvasDrag } from '@/workspace-canvas'
import { WorkspaceRail } from '@/workspace-rail'
import {
  activateTab,
  canAddWorkspacePanes,
  canAddWorkspaceTab,
  detachPaneToTab,
  focusPane,
  movePaneToPane,
  panesOf,
  remoteResourceKey,
  renameWorkspaceTab,
  setWorkspaceTabLocked,
  reorderTabs,
  resizeSplit,
  WORKSPACE_PANE_LIMIT_MESSAGE,
  WORKSPACE_TAB_LIMIT_MESSAGE,
} from '@/workspace-state'
import type {
  DockPosition,
  OpenPlacement,
  Pane,
  PendingLayoutClose,
  RemoteResource,
  Resource,
  WorkspaceState,
  WorkspaceTab,
} from '@/workspace-state'
import type { RemoteViewEntry } from '@/use-window-sync'
import type { WorkspaceDragSource } from './types'
import { WorkspaceTabBar } from './WorkspaceTabBar'
import { WorkspacePaneContent } from './WorkspacePaneContent'
import type { WorkspacePaneContextProps } from './WorkspacePaneContent'

export type RailSharedProps = Omit<ComponentProps<typeof WorkspaceRail>, 'collapsed' | 'onCollapse'>

// Mount only visited tabs. Keep live terminals and in-progress editors in addition
// to the recent tabs; switching tabs must not tear down a local interaction.
const RECENT_TABS = 3

function keepMounted(tab: WorkspaceTab, ctx: WorkspacePaneContextProps): boolean {
  const shared = ctx.sessionViewSharedProps
  return panesOf(tab.root).some(({ id, resource }) => {
    if (resource.kind === 'new') {
      return Boolean(ctx.submittingPanes[id] || ctx.newDrafts[id] || ctx.newComposeByPane[id]?.attachments?.length)
    }
    if (resource.kind === 'session') {
      const sid = resource.sessionId
      return Boolean(shared.busyBySession[sid] || shared.sessionDrafts[sid] || shared.reviewDrafts?.[sid]?.length || shared.sessionAttachments[sid]?.length)
    }
    if (resource.kind === 'terminal' || resource.kind === 'kubernetes-logs') {
      return ctx.remote.sessions.some(s => s.id === resource.sessionId && !['closed', 'lost', 'failed'].includes(s.status))
    }
    return false
  })
}

function useMountedTabs(workspace: WorkspaceState, activeTabId: string, ctx: WorkspacePaneContextProps) {
  const [recent, setRecent] = useState({ account: ctx.identityKey, ids: [activeTabId], edited: new Set<string>() })
  const byId = useMemo(() => new Map(workspace.tabs.map(tab => [tab.id, tab])), [workspace.tabs])
  const mounted: WorkspaceTab[] = []
  const remember = (id: string) => {
    const tab = byId.get(id)
    if (tab && (mounted.length < RECENT_TABS || recent.edited.has(id) || keepMounted(tab, ctx))) mounted.push(tab)
  }
  remember(activeTabId)
  if (recent.account === ctx.identityKey) for (const id of recent.ids) if (id !== activeTabId) remember(id)
  if (recent.account !== ctx.identityKey || mounted.length !== recent.ids.length || mounted.some((tab, index) => recent.ids[index] !== tab.id)) {
    const ids = mounted.map(tab => tab.id)
    const edited = new Set(ids.filter(id => recent.account === ctx.identityKey && recent.edited.has(id)))
    setRecent({ account: ctx.identityKey, ids, edited })
  }
  // Local forms (e.g. Case decisions and table cells) have no shared draft store.
  // Once edited, retain their tab until it closes. Composer drafts are tracked above.
  function retainEditor(id: string) {
    if (!recent.edited.has(id)) setRecent(previous => ({ ...previous, edited: new Set(previous.edited).add(id) }))
  }
  return { mounted, retainEditor }
}

export type WorkspaceSectionProps = {
  hidden: boolean
  workspace: WorkspaceState
  setWorkspace: Dispatch<SetStateAction<WorkspaceState>>
  activeTabId: string
  railProps: RailSharedProps
  railCollapsed: boolean
  onToggleRailCollapsed: () => void
  onOpenMobileRail: () => void
  platformError: string | null
  projectsError: string | null
  onRetryPlatform: () => void
  onRetryProjects: () => void
  movingPane: { paneId: string; identity: string } | null
  onCancelMoveMode: () => void
  activeDrag: WorkspaceDragSource | null
  activeCanvasDrag: ActiveCanvasDrag | null
  tabDropIndex: number | null
  setTabDropIndex: (idx: number | null) => void
  title: (resource: Resource) => string
  remoteViewList: readonly RemoteViewEntry[]
  isDisposableNewPane: (pane: Pane | undefined) => boolean
  onRequestLayoutClose: (action: PendingLayoutClose) => void
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onStartWorkspaceDrag: (event: ReactDragEvent<HTMLElement>, source: WorkspaceDragSource) => void
  onEndWorkspaceDrag: () => void
  onPaneDrop: (event: ReactDragEvent<HTMLElement>, targetPaneId: string, position: DockPosition) => void
  onTabBarDrop: (event: ReactDragEvent<HTMLElement>, targetIndex?: number) => void
  onSplitWithDuplicatePreserve: (paneId: string, direction: 'horizontal' | 'vertical') => void
  onStartMovePane: (paneId: string) => void
  onChooseDockPosition: (targetPaneId: string, position: DockPosition) => void
  onPopoutSession: (sessionId: string) => void
  onPopoutRemote: (resource: RemoteResource) => void
  onFocusRemoteView: (entry: RemoteViewEntry) => void
  onRequestCloseRemoteView: (entry: RemoteViewEntry) => void
  paneContext: WorkspacePaneContextProps
}

export const WorkspaceSection = memo(function WorkspaceSection({
  hidden,
  workspace,
  setWorkspace,
  activeTabId,
  railProps,
  railCollapsed,
  onToggleRailCollapsed,
  onOpenMobileRail,
  platformError,
  projectsError,
  onRetryPlatform,
  onRetryProjects,
  movingPane,
  onCancelMoveMode,
  activeDrag,
  activeCanvasDrag,
  tabDropIndex,
  setTabDropIndex,
  title,
  remoteViewList,
  isDisposableNewPane,
  onRequestLayoutClose,
  onOpen,
  onStartWorkspaceDrag,
  onEndWorkspaceDrag,
  onPaneDrop,
  onTabBarDrop,
  onSplitWithDuplicatePreserve,
  onStartMovePane,
  onChooseDockPosition,
  onPopoutSession,
  onPopoutRemote,
  onFocusRemoteView,
  onRequestCloseRemoteView,
  paneContext,
}: WorkspaceSectionProps) {
  const toast = useToast()
  const { mounted, retainEditor } = useMountedTabs(workspace, activeTabId, paneContext)
  const handleActivateTab = useCallback(
    (tabId: string) => setWorkspace((current) => activateTab(current, tabId)),
    [setWorkspace],
  )
  const handleRenameTab = useCallback(
    (tabId: string, alias: string) => setWorkspace((current) => renameWorkspaceTab(current, tabId, alias)),
    [setWorkspace],
  )
  const handleLockTab = useCallback(
    (tabId: string, locked: boolean) => setWorkspace((current) => setWorkspaceTabLocked(current, tabId, locked)),
    [setWorkspace],
  )
  const handleReorderTabs = useCallback(
    (tabId: string, nextIdx: number) => setWorkspace((current) => reorderTabs(current, tabId, nextIdx)),
    [setWorkspace],
  )
  const handleFocusPane = useCallback(
    (id: string) => setWorkspace((current) => focusPane(current, id)),
    [setWorkspace],
  )
  const handleClosePane = useCallback(
    (id: string) => onRequestLayoutClose({ kind: 'pane', paneId: id }),
    [onRequestLayoutClose],
  )
  const handleResizeSplit = useCallback(
    (id: string, ratio: number) => setWorkspace((current) => resizeSplit(current, id, ratio)),
    [setWorkspace],
  )
  const handleDetachPane = useCallback(
    (paneId: string) => {
      if (!canAddWorkspaceTab(workspace) && workspace.tabs.some(tab => tab.root?.type === 'split' && panesOf(tab.root).some(pane => pane.id === paneId))) {
        toast.warning(WORKSPACE_TAB_LIMIT_MESSAGE)
        return
      }
      setWorkspace((current) => detachPaneToTab(current, paneId))
    },
    [setWorkspace, toast, workspace],
  )
  const handlePopoutResource = useCallback(
    (resource: Resource) => {
      if (remoteResourceKey(resource)) onPopoutRemote(resource as RemoteResource)
    },
    [onPopoutRemote],
  )
  const drafts = usePreviewDrafts(workspace.tabs, paneContext.identityKey)
  const renderPane = useMemo(() => {
    const renderer = (tabActive: boolean): ComponentProps<typeof WorkspaceCanvas>['render'] =>
      (pane, actions, isSplit, dragHandle) => {
        const content = <WorkspacePaneContent
          pane={pane} actions={actions} isSplit={isSplit} dragHandle={dragHandle}
          tabActive={tabActive} ctx={paneContext} />
        const key = previewDraftKey(pane)
        return key ? <DraftSlotContext.Provider key={key} value={{ key, drafts }}>{content}</DraftSlotContext.Provider> : content
      }
    return { active: renderer(true), hidden: renderer(false) }
  }, [paneContext, drafts])

  return (
    <div className="primary-section" hidden={hidden}>
      <div className="desktop-rail">
        <WorkspaceRail {...railProps} collapsed={railCollapsed} onCollapse={onToggleRailCollapsed} />
      </div>
      <main id="workspace-content" tabIndex={-1} className="workspace-main" aria-label="工作区">
        <WorkspaceTabBar
          key={paneContext.identityKey}
          workspace={workspace}
          composers={paneContext.newComposeByPane}
          activeTabId={activeTabId}
          activeDrag={activeDrag}
          tabDropIndex={tabDropIndex}
          setTabDropIndex={setTabDropIndex}
          title={title}
          remoteViewList={remoteViewList}
          onOpenMobileRail={onOpenMobileRail}
          onActivateTab={handleActivateTab}
          onRenameTab={handleRenameTab}
          onLockTab={handleLockTab}
          onReorderTabs={handleReorderTabs}
          onRequestLayoutClose={onRequestLayoutClose}
          onOpen={onOpen}
          onStartWorkspaceDrag={onStartWorkspaceDrag}
          onEndWorkspaceDrag={onEndWorkspaceDrag}
          onTabBarDrop={onTabBarDrop}
          onFocusRemoteView={onFocusRemoteView}
          onRequestCloseRemoteView={onRequestCloseRemoteView}
        />

        {platformError ? (
          <div className="page-error">
            <Notice tone="error">
              {platformError}
              <Button variant="quiet" size="sm" onClick={onRetryPlatform}>重试连接</Button>
            </Notice>
          </div>
        ) : null}
        {projectsError ? (
          <div className="page-error">
            <Notice tone="error">
              项目同步失败：{projectsError}
              <Button variant="quiet" size="sm" onClick={onRetryProjects}>重试加载项目</Button>
            </Notice>
          </div>
        ) : null}
        {movingPane ? (
          <div className="workspace-move-mode" role="status">
            <span>选择目标位置，可先切换标签</span>
            <Button variant="quiet" size="sm" onClick={onCancelMoveMode}>取消移动</Button>
          </div>
        ) : null}

        {mounted.map((tab) => {
          const tabPanes = panesOf(tab.root)
          const adjacentTab = tabPanes.length === 1 ? workspace.tabs.find(candidate => candidate.id !== tab.id && candidate.root) : undefined
          return (
            <section
              className="workspace-surface"
              role="tabpanel"
              aria-labelledby={`tab-${tab.id}`}
              id={`panel-${tab.id}`}
              key={`${paneContext.identityKey}:${tab.id}`}
              hidden={tab.id !== activeTabId}
              onChangeCapture={event => {
                if (!(event.target instanceof HTMLElement && event.target.classList.contains('composer-input'))) retainEditor(tab.id)
              }}
              onDropCapture={event => { if (event.dataTransfer?.files?.length) retainEditor(tab.id) }}
              onPasteCapture={event => { if (event.clipboardData?.files?.length) retainEditor(tab.id) }}
            >
              <WorkspaceCanvas
                workspace={tab}
                title={title}
                render={tab.id === activeTabId ? renderPane.active : renderPane.hidden}
                onFocus={handleFocusPane}
                onSplit={onSplitWithDuplicatePreserve}
                onClose={handleClosePane}
                onResize={handleResizeSplit}
                activeDrag={tab.id === activeTabId ? activeCanvasDrag : null}
                canReplaceCenter={isDisposableNewPane}
                onPaneDragStart={(event, pane) => onStartWorkspaceDrag(event, { kind: 'pane', tabId: tab.id, paneId: pane.id })}
                onPaneDragEnd={onEndWorkspaceDrag}
                onPaneDrop={onPaneDrop}
                onMovePane={onStartMovePane}
                onChooseDockPosition={onChooseDockPosition}
                onDetachPane={handleDetachPane}
                onSwapWithSibling={tabPanes.length > 1 ? (paneId) => {
                  const idx = tabPanes.findIndex((item) => item.id === paneId)
                  const sibling = tabPanes[(idx + 1) % tabPanes.length]
                  if (sibling && sibling.id !== paneId) {
                    setWorkspace((current) => movePaneToPane(current, paneId, sibling.id, 'center'))
                  }
                } : undefined}
                onCombineIntoAdjacentTab={tabPanes.length === 1 && adjacentTab ? (paneId) => {
                  if (!canAddWorkspacePanes(adjacentTab)) {
                    toast.warning(WORKSPACE_PANE_LIMIT_MESSAGE)
                    return
                  }
                  const targetPane = panesOf(adjacentTab.root)[0]
                  if (targetPane) setWorkspace((current) => movePaneToPane(current, paneId, targetPane.id, 'right'))
                } : undefined}
                onPopoutSession={onPopoutSession}
                onPopoutResource={handlePopoutResource}
              />
            </section>
          )
        })}
      </main>
    </div>
  )
})
