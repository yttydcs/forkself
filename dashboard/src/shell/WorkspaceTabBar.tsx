import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import { AppWindow, ArrowLeft, ArrowRight, ExternalLink, Layers, LayoutDashboard, Lock, LockOpen, Menu, Plus, SquarePen, X } from 'lucide-react'
import { ScrollArea } from 'radix-ui'
import { ActionMenu, Button, Tooltip } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import { useToast } from '@/toast'
import { InlineTabTitleInput } from '@/inline-title-editor'
import {
  isValidWorkspaceTabAlias,
  panesOf,
  WORKSPACE_TAB_ALIAS_MAX_LENGTH,
  workspaceTitleResource,
} from '@/workspace-state'
import type { ComposerProjects, OpenPlacement, PendingLayoutClose, Resource, WorkspaceState } from '@/workspace-state'
import { hasNonTextDropPayload, hasWorkspaceDragType } from '@/workspace-window-sync'
import type { RemoteViewEntry } from '@/use-window-sync'
import type { WorkspaceDragSource } from './types'
import { TAB_GAP, TAB_STEP, TAB_WIDTH, useTabReorderPreview } from './use-tab-reorder-preview'

const OVERSCAN = 4
const SETTLE_DURATION_MS = 200

function attachTabDragImage(event: ReactDragEvent<HTMLElement>): number {
  const tabShell = event.currentTarget.closest<HTMLElement>('.workspace-tab')
  if (!tabShell) return 0
  const rect = tabShell.getBoundingClientRect()
  const offsetX = Math.max(0, Math.min(rect.width, Math.round(event.clientX - rect.left)))
  const offsetY = Math.max(0, Math.min(rect.height, Math.round(event.clientY - rect.top)))
  if (typeof event.dataTransfer?.setDragImage !== 'function') return offsetX
  // The source is hidden during drag. Keep a visible copy for the native snapshot.
  const clone = tabShell.cloneNode(true) as HTMLElement
  clone.classList.remove('is-drag-source', 'is-moving', 'tab-drop-before', 'is-renaming')
  clone.classList.add('workspace-tab-drag-image')
  clone.setAttribute('aria-hidden', 'true')
  clone.style.transform = ''
  clone.style.gridColumn = ''
  clone.style.gridRow = ''
  clone.style.width = `${rect.width}px`
  clone.style.height = `${rect.height}px`
  clone.removeAttribute('id')
  clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'))
  document.body.appendChild(clone)
  requestAnimationFrame(() => clone.remove())
  event.dataTransfer.setDragImage(clone, offsetX, offsetY)
  return offsetX
}

export type WorkspaceTabBarProps = {
  workspace: WorkspaceState
  composers?: ComposerProjects
  activeTabId: string
  activeDrag: WorkspaceDragSource | null
  tabDropIndex: number | null
  setTabDropIndex: (idx: number | null) => void
  title: (resource: Resource) => string
  remoteViewList: readonly RemoteViewEntry[]
  onOpenMobileRail: () => void
  onActivateTab: (tabId: string) => void
  onLockTab: (tabId: string, locked: boolean) => void
  onRenameTab: (tabId: string, alias: string) => void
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
  composers,
  activeTabId,
  activeDrag,
  tabDropIndex,
  setTabDropIndex,
  title,
  remoteViewList,
  onOpenMobileRail,
  onActivateTab,
  onLockTab,
  onRenameTab,
  onReorderTabs,
  onRequestLayoutClose,
  onOpen,
  onStartWorkspaceDrag,
  onEndWorkspaceDrag,
  onTabBarDrop,
  onFocusRemoteView,
  onRequestCloseRemoteView,
}: WorkspaceTabBarProps) {
  const toast = useToast()
  const [editing, setEditing] = useState<{ id: string; lead: string; hasAlias: boolean } | null>(null)
  const [settling, setSettling] = useState(false)
  const settleTimerRef = useRef<number | null>(null)
  const droppedRef = useRef(false)
  const clearSettling = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    setSettling(false)
  }, [])
  const triggerSettling = useCallback(() => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current)
    setSettling(true)
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      setSettling(false)
    }, SETTLE_DURATION_MS)
  }, [])
  useEffect(() => {
    clearSettling()
    return clearSettling
  }, [clearSettling, workspace.tabs])

  const activeTabIndex = workspace.tabs.findIndex((tab) => tab.id === activeTabId)
  const tabStrip = useRef<HTMLDivElement>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const virtual = workspace.tabs.length > 64
  const draggingTab = activeDrag?.kind === 'tab'
  const reorder = useTabReorderPreview(tabList, workspace.tabs, draggingTab ? activeDrag.tabId : undefined, virtual)
  const dragging = !!activeDrag || reorder.source !== undefined
  useEffect(() => {
    const strip = tabStrip.current
    const list = tabList.current
    if (!strip || !list || dragging) return
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const max = list.scrollWidth - list.clientWidth
      if (max <= 0) return
      const before = list.scrollLeft
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1
      list.scrollLeft = Math.max(0, Math.min(max, before + event.deltaY * unit))
      if (list.scrollLeft !== before) event.preventDefault()
    }
    strip.addEventListener('wheel', wheel, { passive: false })
    return () => strip.removeEventListener('wheel', wheel)
  }, [dragging])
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
    const resource = workspaceTitleResource(tab, panes, composers)
    return {
      id: tab.id,
      lead: tab.alias ?? (resource ? title(resource) : '空工作区'),
      locked: Boolean(tab.locked),
      hasAlias: Boolean(tab.alias),
      count: panes.length,
    }
  }), [title, workspace.tabs, composers])
  const activeEditing = editing && tabInfo.some((tab) => tab.id === editing.id) ? editing : null

  function commitEdit(value: string, restoreFocus: boolean): boolean {
    if (!activeEditing) return true
    const alias = value.trim()
    if (alias !== activeEditing.lead) {
      if (alias && !isValidWorkspaceTabAlias(alias)) {
        toast.warning(`标签名称最多 ${WORKSPACE_TAB_ALIAS_MAX_LENGTH} 个字符，不能包含换行或控制字符。`)
        if (restoreFocus) return false
      } else if (alias || activeEditing.hasAlias) {
        onRenameTab(activeEditing.id, alias)
      }
    }
    const id = activeEditing.id
    setEditing(null)
    if (restoreFocus) requestAnimationFrame(() => document.getElementById(`tab-${id}`)?.focus())
    return true
  }

  function cancelEdit(restoreFocus: boolean) {
    if (!activeEditing) return
    const id = activeEditing.id
    setEditing(null)
    if (restoreFocus) requestAnimationFrame(() => document.getElementById(`tab-${id}`)?.focus())
  }

  const switcherItems = useMemo<ActionMenuItem[]>(() => [
    {
      id: 'rename-tab',
      label: '重命名当前标签',
      icon: <SquarePen size={13} />,
      onSelect: () => {
        const current = tabInfo[activeTabIndex]
        if (current) setEditing({ id: current.id, lead: current.lead, hasAlias: current.hasAlias })
      },
    },
    ...tabInfo.map((tab, idx) => {
      const { lead, count } = tab
      const suffix = (count > 1 ? ` · ${count} 分屏` : '') + (tab.locked ? ' · 已锁定' : '')
      return {
        id: `switch-${tab.id}`,
        dividerBefore: idx === 0,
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
            disabled: !tabInfo.some(tab => tab.id !== activeTabId && !tab.locked),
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
  const indexes = tabInfo.flatMap((tab, index) => !virtual || index === activeTabIndex || activeEditing?.id === tab.id
    || (index >= viewport.first && index < viewport.first + viewport.count)
    || (activeDrag?.kind === 'tab' && activeDrag.tabId === tab.id) ? [index] : [])

  const tabBarClassName = [
    'workspace-tabs',
    draggingTab ? 'is-dragging-tab' : '',
    reorder.source !== undefined ? 'is-reordering' : '',
    settling && reorder.source === undefined ? 'is-settling' : '',
  ].filter(Boolean).join(' ')

  const tabViewport = (
    <ScrollArea.Viewport
      disableImplicitContentElement
      role="tablist"
      aria-label="工作区标签"
      ref={tabList}
      onScroll={virtual ? measure : undefined}
    >
      <ScrollArea.Content
        style={{
          display: virtual ? 'grid' : 'flex',
          gridTemplateColumns: virtual ? `repeat(${tabInfo.length}, ${TAB_WIDTH}px)` : undefined,
          columnGap: TAB_GAP,
          width: 'max-content',
          height: '100%',
        }}
      >
        {indexes.map(index => {
          const tab = tabInfo[index]
          const baseName = tab.lead
          const renaming = activeEditing?.id === tab.id
          const isDragSource = draggingTab && activeDrag.tabId === tab.id
          const offset = reorder.offset(index)
          const tabClassName = [
            'workspace-tab',
            tab.locked ? 'is-locked' : '',
            tab.id === activeTabId ? 'tab-active' : '',
            tabDropIndex === index && !draggingTab ? 'tab-drop-before' : '',
            isDragSource ? 'is-drag-source' : '',
            reorder.source === index ? 'is-moving' : '',
            renaming ? 'is-renaming' : '',
          ].filter(Boolean).join(' ')
          return (
            <div
              className={tabClassName}
              key={tab.id}
              style={{
                ...(virtual && { gridColumn: index + 1, gridRow: 1 }),
                transform: offset ? `translateX(${offset}px)` : undefined,
              }}
              onDragOver={(event) => {
                if (draggingTab) return
                if (activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
                  event.preventDefault()
                  event.stopPropagation()
                  setTabDropIndex(index)
                }
              }}
              onDrop={(event) => {
                if (draggingTab) return
                if (activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
                  event.preventDefault()
                  event.stopPropagation()
                  onTabBarDrop(event, index)
                }
              }}
            >
              <Tooltip
                disabled={renaming || draggingTab}
                onlyWhenTruncated={tab.count === 1}
                content={tab.count > 1 ? `${baseName}（${tab.count} 个分屏）` : baseName}
              >
                <button
                  role="tab"
                  id={`tab-${tab.id}`}
                  draggable={!renaming}
                  aria-keyshortcuts="F2"
                  aria-description={tab.locked ? '已锁定，解锁后才能关闭。从侧栏打开其他会话时会新建标签。' : undefined}
                  aria-selected={tab.id === activeTabId}
                  aria-posinset={virtual ? index + 1 : undefined}
                  aria-setsize={virtual ? tabInfo.length : undefined}
                  aria-controls={tab.id === activeTabId ? `panel-${tab.id}` : undefined}
                  tabIndex={tab.id === activeTabId ? 0 : -1}
                  onDragStart={(event) => {
                    droppedRef.current = false
                    clearSettling()
                    onStartWorkspaceDrag(event, { kind: 'tab', tabId: tab.id })
                    reorder.begin(attachTabDragImage(event))
                  }}
                  onDragEnd={() => {
                    if (!droppedRef.current && reorder.source !== undefined) {
                      triggerSettling()
                    }
                    droppedRef.current = false
                    reorder.clear()
                    onEndWorkspaceDrag()
                  }}
                  onClick={() => onActivateTab(tab.id)}
                  onDoubleClick={() => setEditing({ id: tab.id, lead: tab.lead, hasAlias: tab.hasAlias })}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                    if (event.key === 'F2') {
                      event.preventDefault()
                      setEditing({ id: tab.id, lead: tab.lead, hasAlias: tab.hasAlias })
                      return
                    }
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
                      if (!tab.locked) onRequestLayoutClose({ kind: 'tab', tabId: tab.id })
                    }
                  }}
                >
                  {baseName}
                </button>
              </Tooltip>
              {renaming && (
                <InlineTabTitleInput
                  key={activeEditing.id}
                  initialValue={activeEditing.lead}
                  ariaLabel="工作区标签名称"
                  placeholder="清空恢复默认"
                  onCommit={commitEdit}
                  onCancel={cancelEdit}
                />
              )}
              <Button
                variant="quiet"
                className="tab-lock"
                aria-label={`锁定工作区标签 ${index + 1}：${baseName}`}
                aria-pressed={tab.locked}
                title={tab.locked ? '解锁标签后可关闭' : '锁定标签，防止误关或被侧栏打开的会话替换'}
                onClick={() => onLockTab(tab.id, !tab.locked)}
              >
                {tab.locked ? <Lock size={13} /> : <LockOpen size={13} />}
              </Button>
              {!tab.locked && (
                <Button
                  variant="quiet"
                  className="tab-close"
                  aria-label={`关闭工作区 ${index + 1}`}
                  title="仅关闭工作区布局"
                  onClick={() => onRequestLayoutClose({ kind: 'tab', tabId: tab.id })}
                >
                  <X size={13} />
                </Button>
              )}
            </div>
          )
        })}
      </ScrollArea.Content>
    </ScrollArea.Viewport>
  )

  return (
    <div
      className={tabBarClassName}
      onDragOver={(event) => {
        if (activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
          event.preventDefault()
          event.dataTransfer.dropEffect = activeDrag?.kind === 'rail-session' || activeDrag?.kind === 'rail-preview' ? 'copy' : 'move'
          if (draggingTab) {
            if (settling) clearSettling()
            reorder.hover(event.clientX)
          }
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          if (draggingTab && reorder.source !== undefined) triggerSettling()
          reorder.clear()
          setTabDropIndex(null)
        }
      }}
      onDrop={(event) => {
        if (activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
          event.preventDefault()
          droppedRef.current = true
          clearSettling()
          if (draggingTab) void reorder.drop(event, onTabBarDrop)
          else onTabBarDrop(event, tabDropIndex ?? undefined)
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
      <ScrollArea.Root className="workspace-tab-strip" ref={tabStrip} type="hover" scrollHideDelay={100}>
        {tabViewport}
        <ScrollArea.Scrollbar orientation="horizontal" className="workspace-tab-scrollbar">
          <ScrollArea.Thumb className="workspace-tab-thumb" />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
      {activeDrag && (activeDrag.kind === 'rail-session' || activeDrag.kind === 'rail-preview' || activeDrag.kind === 'pane') ? (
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
        <ActionMenu
          label="工作区标签列表与排序"
          title="切换、重命名或整理工作区标签"
          icon={<Layers size={15} />}
          items={switcherItems}
        />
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
