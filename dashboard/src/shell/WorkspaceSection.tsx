import { memo, useCallback } from 'react'
import type { ComponentProps, Dispatch, DragEvent as ReactDragEvent, ReactNode, SetStateAction } from 'react'
import { Button, Notice } from '@/ui'
import { WorkspaceCanvas } from '@/workspace-canvas'
import type { ActiveCanvasDrag } from '@/workspace-canvas'
import { WorkspaceRail } from '@/workspace-rail'
import {
  activateTab,
  detachPaneToTab,
  focusPane,
  movePaneToPane,
  panesOf,
  remoteResourceKey,
  reorderTabs,
  resizeSplit,
} from '@/workspace-state'
import type {
  DockPosition,
  OpenPlacement,
  Pane,
  PendingLayoutClose,
  RemoteResource,
  Resource,
  WorkspaceState,
} from '@/workspace-state'
import type { RemoteViewEntry } from '@/use-window-sync'
import type { WorkspaceDragSource } from './types'
import { WorkspaceTabBar } from './WorkspaceTabBar'
import { WorkspacePaneContent } from './WorkspacePaneContent'
import type { WorkspacePaneContextProps } from './WorkspacePaneContent'

export type RailSharedProps = Omit<ComponentProps<typeof WorkspaceRail>, 'collapsed' | 'onCollapse'>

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
  const handleActivateTab = useCallback(
    (tabId: string) => setWorkspace((current) => activateTab(current, tabId)),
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
    (paneId: string) => setWorkspace((current) => detachPaneToTab(current, paneId)),
    [setWorkspace],
  )
  const handlePopoutResource = useCallback(
    (resource: Resource) => {
      if (remoteResourceKey(resource)) onPopoutRemote(resource as RemoteResource)
    },
    [onPopoutRemote],
  )
  const renderPane = useCallback(
    (pane: Pane, actions?: ReactNode, isSplit = false, dragHandle?: ReactNode) => (
      <WorkspacePaneContent
        pane={pane}
        actions={actions}
        isSplit={isSplit}
        dragHandle={dragHandle}
        ctx={paneContext}
      />
    ),
    [paneContext],
  )

  return (
    <div className="primary-section" hidden={hidden}>
      <div className="desktop-rail">
        <WorkspaceRail {...railProps} collapsed={railCollapsed} onCollapse={onToggleRailCollapsed} />
      </div>
      <main id="workspace-content" tabIndex={-1} className="workspace-main" aria-label="工作区">
        <WorkspaceTabBar
          workspace={workspace}
          activeTabId={activeTabId}
          activeDrag={activeDrag}
          tabDropIndex={tabDropIndex}
          setTabDropIndex={setTabDropIndex}
          title={title}
          remoteViewList={remoteViewList}
          onOpenMobileRail={onOpenMobileRail}
          onActivateTab={handleActivateTab}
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

        {workspace.tabs.map((tab) => {
          const tabPanes = panesOf(tab.root)
          const adjacentTab = workspace.tabs.find((candidate) => candidate.id !== tab.id && panesOf(candidate.root).length > 0)
          return (
            <section
              className="workspace-surface"
              role="tabpanel"
              aria-labelledby={`tab-${tab.id}`}
              id={`panel-${tab.id}`}
              key={tab.id}
              hidden={tab.id !== activeTabId}
            >
              <WorkspaceCanvas
                workspace={tab}
                title={title}
                render={renderPane}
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
