import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import { AppWindow, ArrowLeft, ArrowRight, ExternalLink, Layers, LayoutDashboard, Lock, LockOpen, Menu, Plus, SquarePen, X } from 'lucide-react'
import { ActionMenu, Button, Tooltip } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import {
  panesOf,
  workspaceTitleResource,
} from '@/workspace-state'
import type { OpenPlacement, PendingLayoutClose, Resource, WorkspaceState } from '@/workspace-state'
import { hasNonTextDropPayload, hasWorkspaceDragType } from '@/workspace-window-sync'
import type { RemoteViewEntry } from '@/use-window-sync'
import type { WorkspaceDragSource } from './types'

const TAB_WIDTH = 160
const TAB_GAP = 3
const TAB_STEP = TAB_WIDTH + TAB_GAP
const OVERSCAN = 4

export type WorkspaceTabBarProps = {
  workspace: WorkspaceState
  activeTabId: string
  activeDrag: WorkspaceDragSource | null
  tabDropIndex: number | null
  setTabDropIndex: (idx: number | null) => void
  title: (resource: Resource) => string
  remoteViewList: readonly RemoteViewEntry[]
  onOpenMobileRail: () => void
  onActivateTab: (tabId: string) => void
  onLockTab: (tabId: string, locked: boolean) => void
  onReorderTabs: (tabId: string, nextIdx: number) => void
  onRequestLayoutClose: (action: PendingLayoutClose) => void
  onOpen: (resource: Resource, placement?: OpenPlacement) => void
  onStartWorkspaceDrag: (event: ReactDragEvent<HTMLElement>, source: WorkspaceDragSource) => void
  onEndWorkspaceDrag: () => void
  onTabBarDrop: (event: ReactDragEvent<HTMLElement>, targetIndex?: number) => void
  onFocusRemoteView: (entry: RemoteViewEntry) => void
  onRequestCloseRemoteView: (entry: RemoteViewEntry) => void
}

export const WorkspaceTabBar = memo(function WorkspaceTabBar({
  workspace,
  activeTabId,
  activeDrag,
  tabDropIndex,
  setTabDropIndex,
  title,
  remoteViewList,
  onOpenMobileRail,
  onActivateTab,
  onLockTab,
  onReorderTabs,
  onRequestLayoutClose,
  onOpen,
  onStartWorkspaceDrag,
  onEndWorkspaceDrag,
  onTabBarDrop,
  onFocusRemoteView,
  onRequestCloseRemoteView,
}: WorkspaceTabBarProps) {
  const activeTabIndex = workspace.tabs.findIndex((tab) => tab.id === activeTabId)
  const tabList = useRef<HTMLDivElement>(null)
  const virtual = workspace.tabs.length > 64
  const [viewport, setViewport] = useState({ first: 0, count: 16 })
  const measure = useCallback(() => {
    const list = tabList.current
    if (!list) return
    const first = Math.max(0, Math.floor(list.scrollLeft / TAB_STEP) - OVERSCAN)
    const count = Math.ceil(list.clientWidth / TAB_STEP) + 2 * OVERSCAN + 1
    setViewport(previous => previous.first === first && previous.count === count ? previous : { first, count })
  }, [])
  useLayoutEffect(() => {
    const list = tabList.current
    if (!virtual || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [measure, virtual])
  useLayoutEffect(() => {
    const list = tabList.current
    if (!list || activeTabIndex < 0) return
    const tab = list.querySelector<HTMLElement>('.tab-active')
    if (!tab) return
    const left = tab.getBoundingClientRect().left - list.getBoundingClientRect().left
    if (left < 0) list.scrollLeft += left
    else if (left + tab.offsetWidth > list.clientWidth) list.scrollLeft += left + tab.offsetWidth - list.clientWidth
  }, [activeTabId, activeTabIndex, virtual])
  const tabInfo = useMemo(() => workspace.tabs.map(tab => {
    const panes = panesOf(tab.root)
    const resource = workspaceTitleResource(tab, panes)
    return { id: tab.id, lead: resource ? title(resource) : '空工作区', count: panes.length, locked: Boolean(tab.locked) }
  }), [title, workspace.tabs])

  const switcherItems = useMemo<ActionMenuItem[]>(() => [
    ...tabInfo.map((tab, idx) => {
      const { lead, count } = tab
      const suffix = (count > 1 ? ` · ${count} 分屏` : '') + (tab.locked ? ' · 已锁定' : '')
      return {
        id: `switch-${tab.id}`,
        label: `${idx + 1}. ${lead}${suffix}`,
        ariaLabel: `切换到工作区标签 ${idx + 1}：${lead}${suffix}`,
        onSelect: () => onActivateTab(tab.id),
      }
    }),
    ...(workspace.tabs.length > 1
      ? [
          {
            id: 'move-tab-left',
            label: '向左移动当前标签',
            icon: <ArrowLeft size={13} />,
            disabled: activeTabIndex <= 0,
            dividerBefore: true,
            onSelect: () => onReorderTabs(activeTabId, activeTabIndex - 1),
          },
          {
            id: 'move-tab-right',
            label: '向右移动当前标签',
            icon: <ArrowRight size={13} />,
            disabled: activeTabIndex < 0 || activeTabIndex >= workspace.tabs.length - 1,
            onSelect: () => onReorderTabs(activeTabId, activeTabIndex + 1),
          },
          {
            id: 'close-other-tabs',
            label: '关闭其他工作区标签',
            icon: <X size={13} />,
            dividerBefore: true,
            onSelect: () => onRequestLayoutClose({ kind: 'other-tabs', keepTabId: activeTabId }),
          },
        ]
      : []),
  ], [activeTabId, activeTabIndex, onActivateTab, onReorderTabs, onRequestLayoutClose, tabInfo, workspace.tabs.length])

  const remoteMenuItems = useMemo<ActionMenuItem[]>(
    () =>
      remoteViewList.flatMap((remoteView, index) => [
        {
          id: `focus-${remoteView.windowId}`,
          label: `定位独立视图：${remoteView.label}`,
          icon: <ExternalLink size={13} />,
          dividerBefore: index > 0,
          onSelect: () => onFocusRemoteView(remoteView),
        },
        {
          id: `open-here-${remoteView.windowId}`,
          label: `在此工作区打开：${remoteView.label}`,
          icon: <LayoutDashboard size={13} />,
          onSelect: () => onOpen({ kind: 'session', sessionId: remoteView.sessionId }),
        },
        {
          id: `close-remote-${remoteView.windowId}`,
          label: `请求关闭独立视图：${remoteView.label}`,
          icon: <X size={13} />,
          onSelect: () => onRequestCloseRemoteView(remoteView),
        },
      ]),
    [onFocusRemoteView, onOpen, onRequestCloseRemoteView, remoteViewList],
  )

  // Keep keyboard focus and the drag source mounted even while the strip scrolls away.
  const indexes = tabInfo.flatMap((tab, index) => !virtual || index === activeTabIndex
    || (index >= viewport.first && index < viewport.first + viewport.count)
    || (activeDrag?.kind === 'tab' && activeDrag.tabId === tab.id) ? [index] : [])

  return (
    <div
      className="workspace-tabs"
      onDragOver={(event) => {
        if (activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = activeDrag?.kind === 'rail-session' ? 'copy' : 'move'
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTabDropIndex(null)
      }}
      onDrop={(event) => {
        if (activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
          event.preventDefault()
          onTabBarDrop(event, tabDropIndex ?? undefined)
        }
      }}
    >
      <Button
        variant="quiet"
        className="icon-button mobile-only-btn"
        aria-label="打开工作区导航"
        title="打开工作区导航"
        onClick={onOpenMobileRail}
      >
        <Menu size={18} />
      </Button>
      <div role="tablist" aria-label="工作区标签" ref={tabList} onScroll={virtual ? measure : undefined}>
        <div style={virtual ? { display: 'grid', gridTemplateColumns: `repeat(${tabInfo.length}, ${TAB_WIDTH}px)`, columnGap: TAB_GAP, flex: 'none' } : { display: 'contents' }}>
        {indexes.map(index => {
          const tab = tabInfo[index]
          const baseName = tab.lead
          return (
            <div
              className={`workspace-tab ${tab.id === activeTabId ? 'tab-active' : ''}${tabDropIndex === index ? ' tab-drop-before' : ''}`}
              key={tab.id}
              style={virtual ? { gridColumn: index + 1, gridRow: 1 } : undefined}
              onDragOver={(event) => {
                if (activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
                  event.preventDefault()
                  event.stopPropagation()
                  setTabDropIndex(index)
                }
              }}
              onDrop={(event) => {
                if (activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
                  event.preventDefault()
                  event.stopPropagation()
                  onTabBarDrop(event, index)
                }
              }}
            >
              <Tooltip content={tab.count > 1 ? `${baseName}（${tab.count} 个分屏）` : baseName}>
                <button
                  role="tab"
                  id={`tab-${tab.id}`}
                  draggable
                  aria-description={tab.locked ? '已锁定，从侧栏打开其他会话时会新建标签' : undefined}
                  aria-selected={tab.id === activeTabId}
                  aria-posinset={virtual ? index + 1 : undefined}
                  aria-setsize={virtual ? tabInfo.length : undefined}
                  aria-controls={tab.id === activeTabId ? `panel-${tab.id}` : undefined}
                  tabIndex={tab.id === activeTabId ? 0 : -1}
                  onDragStart={(event) => onStartWorkspaceDrag(event, { kind: 'tab', tabId: tab.id })}
                  onDragEnd={onEndWorkspaceDrag}
                  onClick={() => onActivateTab(tab.id)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                      event.preventDefault()
                      const nextIdx = index + (event.key === 'ArrowRight' ? 1 : -1)
                      if (nextIdx >= 0 && nextIdx < workspace.tabs.length) {
                        onReorderTabs(tab.id, nextIdx)
                        requestAnimationFrame(() => document.getElementById(`tab-${tab.id}`)?.focus())
                      }
                      return
                    }
                    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
                    if (offset) {
                      event.preventDefault()
                      const next = workspace.tabs[(index + offset + workspace.tabs.length) % workspace.tabs.length]
                      onActivateTab(next.id)
                      const target = document.getElementById(`tab-${next.id}`)
                      if (target) target.focus()
                      else requestAnimationFrame(() => document.getElementById(`tab-${next.id}`)?.focus())
                    } else if (event.key === 'Delete') {
                      event.preventDefault()
                      onRequestLayoutClose({ kind: 'tab', tabId: tab.id })
                    }
                  }}
                >
                  {baseName}
                </button>
              </Tooltip>
              <Button
                variant="quiet"
                className="tab-lock"
                aria-label={`锁定工作区标签 ${index + 1}：${baseName}`}
                aria-pressed={tab.locked}
                title={tab.locked ? '解锁标签' : '锁定标签，从侧栏打开其他会话时新建标签'}
                onClick={() => onLockTab(tab.id, !tab.locked)}
              >
                {tab.locked ? <Lock size={13} /> : <LockOpen size={13} />}
              </Button>
              <Button
                variant="quiet"
                className="tab-close"
                aria-label={`关闭工作区 ${index + 1}`}
                title="仅关闭工作区布局"
                onClick={() => onRequestLayoutClose({ kind: 'tab', tabId: tab.id })}
              >
                <X size={13} />
              </Button>
            </div>
          )
        })}
        </div>
      </div>
      {activeDrag && (activeDrag.kind === 'rail-session' || activeDrag.kind === 'pane') ? (
        <div
          data-tab-dropzone="new-tab"
          aria-label="拖放到此处作为新标签打开"
          className={`workspace-tab-dropzone${tabDropIndex === workspace.tabs.length ? ' is-active' : ''}`}
          onDragOver={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setTabDropIndex(workspace.tabs.length)
          }}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onTabBarDrop(event, workspace.tabs.length)
          }}
        >
          + 新标签
        </div>
      ) : null}
      <Button
        variant="quiet"
        className="icon-button workspace-add"
        aria-label="新建工作区"
        title="新建工作区"
        onClick={() => onOpen({ kind: 'new' }, 'tab')}
      >
        <Plus size={16} />
      </Button>
      <div className="workspace-tabs-end">
        {remoteViewList.length > 0 ? (
          <ActionMenu
            label="独立会话视图管理"
            title="管理已打开的独立浏览器视图"
            icon={<AppWindow size={15} />}
            items={remoteMenuItems}
          />
        ) : null}
        {workspace.tabs.length > 1 ? (
          <ActionMenu
            label="工作区标签列表与排序"
            title="切换或整理工作区标签"
            icon={<Layers size={15} />}
            items={switcherItems}
          />
        ) : null}
      </div>
      <Button
        variant="quiet"
        className="icon-button mobile-only-btn mobile-quick-create"
        aria-label="快速新建对话"
        title="新建对话"
        onClick={() => onOpen({ kind: 'new' })}
      >
        <SquarePen size={16} />
      </Button>
    </div>
  )
})
