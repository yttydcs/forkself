import { memo, useEffect, useId, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { ArrowLeftRight, Columns2, ExternalLink, GripVertical, PanelBottomOpen, PanelRightOpen, SquareArrowOutUpRight, X } from 'lucide-react'
import { ActionMenu, Button, Tooltip } from './ui'
import type { ActionMenuItem } from './ui'
import { SelectControl } from './select-control'
import { panesOf } from './workspace-state'
import type { DockPosition, LayoutNode, Pane, Resource, Split, WorkspaceTab } from './workspace-state'
import { hasNonTextDropPayload, hasWorkspaceDragType } from './workspace-window-sync'

export type ActiveCanvasDrag = {
  kind: 'rail-session' | 'rail-preview' | 'rail-resource' | 'pane' | 'tab'
  sessionId?: string
  previewSessionId?: string
  sourceTabId?: string
  sourcePaneId?: string
  multiPaneTab?: boolean
}

type CanvasProps = {
  workspace: WorkspaceTab
  title: (resource: Resource) => string
  render: (pane: Pane, actions?: ReactNode, isSplit?: boolean, dragHandle?: ReactNode) => ReactNode
  onFocus: (id: string) => void
  onSplit: (id: string, direction: Split['direction']) => void
  onClose: (id: string) => void
  onResize: (id: string, ratio: number) => void
  activeDrag?: ActiveCanvasDrag | null
  canReplaceCenter?: (pane: Pane) => boolean
  onPaneDragStart?: (event: ReactDragEvent<HTMLElement>, pane: Pane) => void
  onPaneDragEnd?: () => void
  onPaneDrop?: (event: ReactDragEvent<HTMLElement>, targetPaneId: string, position: DockPosition) => void
  onDetachPane?: (paneId: string) => void
  onSwapWithSibling?: (paneId: string) => void
  onCombineIntoAdjacentTab?: (paneId: string) => void
  onPopoutSession?: (sessionId: string) => void
  onPopoutResource?: (resource: Resource) => void
  onMovePane?: (paneId: string) => void
  onChooseDockPosition?: (targetPaneId: string, position: DockPosition) => void
}

function inferPositionFromPointer(event: ReactDragEvent<HTMLElement>, element: HTMLElement): DockPosition {
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return 'center'
  const relX = (event.clientX - rect.left) / rect.width
  const relY = (event.clientY - rect.top) / rect.height
  if (relX >= 0 && relX <= 1 && relY >= 0 && relY <= 1) {
    if (relX < 0.24) return 'left'
    if (relX > 0.76) return 'right'
    if (relY < 0.24) return 'top'
    if (relY > 0.76) return 'bottom'
  }
  return 'center'
}

export const WorkspaceCanvas = memo(function WorkspaceCanvas(props: CanvasProps) {
  const panes = panesOf(props.workspace.root)
  const isSplit = panes.length > 1
  const focusedPane = panes.find((pane) => pane.id === props.workspace.focusedPaneId) ?? panes[0]
  const focusedTitle = focusedPane ? props.title(focusedPane.resource) : ''
  return (
    <section
      className="workspace-canvas"
      aria-label="工作区布局"
      data-split={isSplit ? 'true' : 'false'}
      onDragOver={(event) => {
        if (props.activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
          event.preventDefault()
        }
      }}
      onDrop={(event) => {
        if (!props.onPaneDrop || !focusedPane) return
        if (props.activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
          event.preventDefault()
          props.onPaneDrop(event, focusedPane.id, 'center')
        }
      }}
    >
      {isSplit ? (
        <div className="mobile-pane-picker">
          <div style={{ flex: 1, minWidth: 0, display: 'flex' }}>
            <SelectControl
              compact
              inlineLabel
              label="当前面板"
              value={focusedPane?.id ?? ''}
              options={panes.map((pane, index) => ({
                value: pane.id,
                label: `${index + 1}. ${props.title(pane.resource)}`,
              }))}
              onChange={(next) => props.onFocus(next)}
            />
          </div>
          {focusedPane && focusedPane.resource.kind !== 'attachment' && focusedPane.resource.kind !== 'website' && focusedPane.resource.kind !== 'preview-session' ? <div className="workspace-pane-actions mobile-pane-actions">
            {props.onMovePane ? <Button variant="quiet" className="icon-button" aria-label={`移动或组合当前面板 ${focusedTitle}`} title="移动或组合" onClick={() => props.onMovePane?.(focusedPane.id)}><GripVertical size={14} /></Button> : null}
            {props.onDetachPane ? (
              <Button variant="quiet" className="icon-button" aria-label={`当前面板：将 ${focusedTitle} 移为独立标签`} title="移为独立标签" onClick={() => props.onDetachPane?.(focusedPane.id)}>
                <SquareArrowOutUpRight size={14} />
              </Button>
            ) : null}
            <Button variant="quiet" className="icon-button" aria-label={`当前面板：在 ${focusedTitle} 右侧拆分`} title="在右侧拆分当前面板" onClick={() => props.onSplit(focusedPane.id, 'horizontal')}><PanelRightOpen size={14} /></Button>
            <Button variant="quiet" className="icon-button" aria-label={`当前面板：在 ${focusedTitle} 下方拆分`} title="在下方拆分当前面板" onClick={() => props.onSplit(focusedPane.id, 'vertical')}><PanelBottomOpen size={14} /></Button>
            <Button variant="quiet" className="icon-button" aria-label={`当前面板：关闭面板 ${focusedTitle}`} title="仅关闭当前面板（不结束会话）" onClick={() => props.onClose(focusedPane.id)}><X size={14} /></Button>
          </div> : null}
        </div>
      ) : null}
      <div className="workspace-canvas-inner">
        {props.workspace.root ? (
          <Layout {...props} node={props.workspace.root} isSplit={isSplit} />
        ) : (
          <div className="workspace-empty">
            <p>工作区里还没有面板</p>
            <span>从工作区导航打开机器或会话。</span>
          </div>
        )}
      </div>
    </section>
  )
})

function contains(node: LayoutNode, id: string | null): boolean {
  return node.type === 'pane' ? node.id === id : contains(node.first, id) || contains(node.second, id)
}

function DockZones({
  pane,
  paneName,
  activeDrag,
  canReplaceCenter,
  onDropZone,
  onChoosePosition,
}: {
  pane: Pane
  paneName: string
  activeDrag: ActiveCanvasDrag
  canReplaceCenter?: (pane: Pane) => boolean
  onDropZone?: (event: ReactDragEvent<HTMLElement>, targetPaneId: string, position: DockPosition) => void
  onChoosePosition?: (targetPaneId: string, position: DockPosition) => void
}) {
  const [hovered, setHovered] = useState<DockPosition | null>(null)
  const isChatPane = pane.resource.kind === 'new' || pane.resource.kind === 'session'
  const isRailSource = activeDrag.kind === 'rail-session' || activeDrag.kind === 'rail-preview' || activeDrag.kind === 'rail-resource'
  const isSameSession =
    activeDrag.kind === 'rail-session' &&
    pane.resource.kind === 'session' &&
    Boolean(activeDrag.sessionId) &&
    pane.resource.sessionId === activeDrag.sessionId
  const isRefDrop = (activeDrag.kind === 'rail-session' || activeDrag.kind === 'rail-resource') && isChatPane
  const centerBlocked = (activeDrag.kind === 'tab' && Boolean(activeDrag.multiPaneTab)) || (isRefDrop && isSameSession)
  const centerText = isRefDrop
    ? (isSameSession ? '当前对话' : '@ 引用到当前对话')
    : isRailSource
      ? (canReplaceCenter?.(pane) ? '在此打开' : '在新标签打开')
      : centerBlocked
        ? '多面板标签请拖至边缘分屏'
        : '交换位置'

  const zones: { id: DockPosition; label: string; ariaLabel: string; disabled?: boolean }[] = [
    { id: 'top', label: '上方分屏', ariaLabel: `在 ${paneName} 上方分屏放置` },
    { id: 'left', label: '左侧分屏', ariaLabel: `在 ${paneName} 左侧分屏放置` },
    {
      id: 'center',
      label: centerText,
      ariaLabel: isRefDrop
        ? (isSameSession ? '当前对话无需引用自身' : `作为 @ 引用添加到 ${paneName}`)
        : isRailSource
          ? (canReplaceCenter?.(pane) ? `在 ${paneName} 打开` : `在 ${paneName} 旁新建标签打开`)
          : centerBlocked
            ? `${paneName} 不支持多面板标签中心覆盖`
            : `与 ${paneName} 交换位置`,
      disabled: centerBlocked,
    },
    { id: 'right', label: '右侧分屏', ariaLabel: `在 ${paneName} 右侧分屏放置` },
    { id: 'bottom', label: '下方分屏', ariaLabel: `在 ${paneName} 下方分屏放置` },
  ]

  return (
    <div
      className={`pane-dock-overlay${hovered ? ` dock-preview-${hovered}` : ''}`}
      aria-label={`${paneName} 拖放分屏区域`}
      onDragEnter={(event) => {
        if (!isRefDrop) return
        event.preventDefault()
        event.stopPropagation()
        if (!centerBlocked) setHovered('center')
      }}
      onDragOver={(event) => {
        if (!isRefDrop) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = centerBlocked ? 'none' : 'copy'
        if (!centerBlocked && hovered !== 'center') setHovered('center')
      }}
      onDrop={(event) => {
        if (!isRefDrop) return
        event.preventDefault()
        event.stopPropagation()
        setHovered(null)
        if (centerBlocked) return
        onDropZone?.(event, pane.id, 'center')
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setHovered(null)
        }
      }}
    >
      <div className="pane-dock-compass">
        {zones.map((zone) => (
          <button
            type="button"
            disabled={zone.disabled}
            key={zone.id}
            data-dock-zone={zone.id}
            data-dock-disabled={zone.disabled ? 'true' : undefined}
            aria-label={zone.ariaLabel}
            className={`pane-dock-zone pane-dock-zone-${zone.id}${hovered === zone.id ? ' is-dock-active' : ''}${zone.disabled ? ' is-dock-disabled' : ''}`}
            onClick={() => { if (!zone.disabled) onChoosePosition?.(pane.id, zone.id) }}
            onDragEnter={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!zone.disabled) setHovered(zone.id)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = zone.disabled ? 'none' : isRailSource ? 'copy' : 'move'
              if (!zone.disabled && hovered !== zone.id) setHovered(zone.id)
            }}
            onDrop={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setHovered(null)
              if (zone.disabled) return
              onDropZone?.(event, pane.id, zone.id)
            }}
          >
            <span>{zone.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

// A split's local drag preview changes only its flex sizes. Keep both child
// trees and their inline toolbar elements stable until their own props change.
const Layout = memo(function Layout(props: CanvasProps & { node: LayoutNode; isSplit: boolean }) {
  const focusDescriptionId = useId()
  const {
    node,
    workspace,
    title,
    render,
    isSplit,
    onFocus,
    onSplit,
    onClose,
    activeDrag,
    canReplaceCenter,
    onPaneDragStart,
    onPaneDragEnd,
    onPaneDrop,
    onDetachPane,
    onSwapWithSibling,
    onCombineIntoAdjacentTab,
    onPopoutSession,
    onPopoutResource,
    onMovePane,
    onChooseDockPosition,
  } = props
  if (node.type === 'split') return <SplitLayout {...props} node={node} />
  const name = title(node.resource)
  const focused = workspace.focusedPaneId === node.id
  const isSelfDrag = Boolean(
    activeDrag &&
    ((activeDrag.kind === 'pane' && activeDrag.sourcePaneId === node.id) ||
      (activeDrag.kind === 'tab' && activeDrag.sourceTabId === workspace.id)),
  )
  const showDockZones = Boolean(activeDrag && !isSelfDrag)
  const sessionResourceId = node.resource.kind === 'session' ? node.resource.sessionId : null
  const popout = sessionResourceId && onPopoutSession ? () => onPopoutSession(sessionResourceId) : ['terminal', 'kubernetes', 'kubernetes-logs'].includes(node.resource.kind) && onPopoutResource ? () => onPopoutResource(node.resource) : null

  const handleArticleDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!onPaneDrop) return
    if (activeDrag || hasNonTextDropPayload(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
      onPaneDrop(event, node.id, inferPositionFromPointer(event, event.currentTarget))
    }
  }

  const handleArticleDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (activeDrag || hasWorkspaceDragType(event.dataTransfer)) {
      event.preventDefault()
    }
  }

  const integratedHeader = ['new', 'project', 'session', 'attachment', 'website', 'preview-session', 'work-overview', 'work-usage', 'terminal', 'kubernetes', 'kubernetes-logs', 'script-run', 'table', 'memory'].includes(node.resource.kind)
  if (!isSplit || integratedHeader) {
    const singleItems: ActionMenuItem[] = [
      ...(onMovePane ? [{ id: 'move-pane', label: '移动或组合…', ariaLabel: `移动或组合面板 ${name}`, icon: <GripVertical size={14} />, onSelect: () => onMovePane(node.id) }] : []),
      ...(isSplit && onDetachPane ? [{ id: 'detach-tab', label: '移为独立标签', ariaLabel: `将 ${name} 移为独立标签`, icon: <SquareArrowOutUpRight size={14} />, onSelect: () => onDetachPane(node.id) }] : []),
      ...(isSplit && onSwapWithSibling ? [{ id: 'swap-sibling', label: '交换相邻分屏位置', ariaLabel: `交换 ${name} 与相邻分屏位置`, icon: <ArrowLeftRight size={14} />, onSelect: () => onSwapWithSibling(node.id) }] : []),
      {
        id: 'split-right',
        label: '在右侧拆分',
        ariaLabel: `在 ${name} 右侧拆分`,
        icon: <PanelRightOpen size={14} />,
        onSelect: () => onSplit(node.id, 'horizontal'),
      },
      {
        id: 'split-bottom',
        label: '在下方拆分',
        ariaLabel: `在 ${name} 下方拆分`,
        icon: <PanelBottomOpen size={14} />,
        onSelect: () => onSplit(node.id, 'vertical'),
      },
      ...(onCombineIntoAdjacentTab && !workspace.locked
        ? [{
            id: 'combine-adjacent',
            label: '并入相邻标签右侧',
            ariaLabel: `将 ${name} 并入相邻标签右侧分屏`,
            icon: <Columns2 size={14} />,
            onSelect: () => onCombineIntoAdjacentTab(node.id),
          }]
        : []),
      ...(popout
        ? [{
            id: 'popout-session',
            label: '在独立窗口打开',
            ariaLabel: `在独立窗口打开 ${name}`,
            icon: <ExternalLink size={14} />,
            dividerBefore: true,
            onSelect: popout,
          }]
        : []),
      ...(isSplit || !workspace.locked ? [{
        id: 'close-pane',
        label: '关闭面板',
        ariaLabel: `关闭面板 ${name}`,
        icon: <X size={14} />,
        dividerBefore: true,
        onSelect: () => onClose(node.id),
      }] : []),
    ]

    const dragHandle = onPaneDragStart ? (
      <Button
        variant="quiet"
        draggable
        className="icon-button pane-action-btn pane-drag-handle"
        aria-label={`拖动面板 ${name}`}
        title="拖动以组合或移动面板"
        onDragStart={(event) => onPaneDragStart(event, node)}
        onDragEnd={onPaneDragEnd}
      >
        <GripVertical size={14} />
      </Button>
    ) : null
    const leadingAction = dragHandle || isSplit ? (
      <span className="pane-leading-controls">
        {dragHandle}
        {isSplit ? <i className="pane-focus-dot" aria-hidden="true" /> : null}
      </span>
    ) : undefined

    const inlineActions = (
      <div className="workspace-pane-actions workspace-pane-actions-inline">
        <Button
          variant="quiet"
          className="icon-button pane-action-btn"
          aria-label={`在 ${name} 右侧拆分`}
          title="在右侧拆分面板"
          onClick={() => onSplit(node.id, 'horizontal')}
        >
          <PanelRightOpen size={14} />
        </Button>
        <ActionMenu
          label={`${name} 面板布局`}
          title="面板布局选项"
          triggerClassName="pane-action-btn"
          items={singleItems}
        />
        {isSplit ? (
          <Button
            variant="quiet"
            className="icon-button pane-action-btn"
            aria-label={`关闭面板 ${name}`}
            title="仅关闭此分屏面板（不结束会话）"
            onClick={() => onClose(node.id)}
          >
            <X size={14} />
          </Button>
        ) : null}
      </div>
    )
    return (
      <article
        id={`workspace-${node.id}`}
        tabIndex={-1}
        className={`workspace-pane ${isSplit ? 'workspace-pane-split workspace-pane-integrated-header' : 'workspace-pane-single'} ${focused ? 'pane-focused' : ''}`}
        aria-label={`面板 ${name}`}
        aria-describedby={focusDescriptionId}
        onFocusCapture={() => { if (!focused) onFocus(node.id) }}
        onPointerDownCapture={() => { if (!focused) onFocus(node.id) }}
        onDragOver={handleArticleDragOver}
        onDrop={handleArticleDrop}
      >
        <span className="sr-only" id={focusDescriptionId}>{focused ? '当前聚焦面板' : '非当前聚焦面板'}</span>
        <div className="workspace-pane-content">{render(node, inlineActions, isSplit, leadingAction)}</div>
        {showDockZones && activeDrag ? (
          <DockZones pane={node} paneName={name} activeDrag={activeDrag} canReplaceCenter={canReplaceCenter} onDropZone={onPaneDrop} onChoosePosition={onChooseDockPosition} />
        ) : null}
      </article>
    )
  }

  const splitMenuItems: ActionMenuItem[] = [
    ...(onMovePane ? [{ id: 'move-pane', label: '移动或组合…', ariaLabel: `移动或组合面板 ${name}`, icon: <GripVertical size={14} />, onSelect: () => onMovePane(node.id) }] : []),
    ...(onDetachPane
      ? [{
          id: 'detach-tab',
          label: '移为独立标签',
          ariaLabel: `将 ${name} 移为独立标签`,
          icon: <SquareArrowOutUpRight size={14} />,
          onSelect: () => onDetachPane(node.id),
        }]
      : []),
    ...(onSwapWithSibling
      ? [{
          id: 'swap-sibling',
          label: '交换相邻分屏位置',
          ariaLabel: `交换 ${name} 与相邻分屏位置`,
          icon: <ArrowLeftRight size={14} />,
          onSelect: () => onSwapWithSibling(node.id),
        }]
      : []),
    ...(popout
      ? [{
          id: 'popout-session',
          label: '在独立窗口打开',
          ariaLabel: `在独立窗口打开 ${name}`,
          icon: <ExternalLink size={14} />,
          dividerBefore: Boolean(onDetachPane || onSwapWithSibling),
          onSelect: popout,
        }]
      : []),
  ]

  return (
    <article
      id={`workspace-${node.id}`}
      tabIndex={-1}
      className={`workspace-pane workspace-pane-split ${focused ? 'pane-focused' : ''}`}
      aria-label={`面板 ${name}`}
      aria-describedby={focusDescriptionId}
      onFocusCapture={() => { if (!focused) onFocus(node.id) }}
      onPointerDownCapture={() => { if (!focused) onFocus(node.id) }}
      onDragOver={handleArticleDragOver}
      onDrop={handleArticleDrop}
    >
      <span className="sr-only" id={focusDescriptionId}>{focused ? '当前聚焦面板' : '非当前聚焦面板'}</span>
      <header className="workspace-pane-header">
        <Tooltip content={name}>
          <span
            className={`workspace-pane-title${onPaneDragStart ? ' is-draggable' : ''}`}
            draggable={Boolean(onPaneDragStart)}
            onDragStart={(event) => onPaneDragStart?.(event, node)}
            onDragEnd={onPaneDragEnd}
          >
            {onPaneDragStart ? <GripVertical size={13} className="pane-grip-icon" aria-hidden="true" /> : null}
            <i className="pane-focus-dot" aria-hidden="true" />
            <span>{name}</span>
          </span>
        </Tooltip>
        <div className="workspace-pane-actions">
          <Button
            variant="quiet"
            className="icon-button"
            aria-label={`在 ${name} 右侧拆分`}
            title="在右侧拆分面板"
            onClick={() => onSplit(node.id, 'horizontal')}
          >
            <PanelRightOpen size={14} />
          </Button>
          <Button
            variant="quiet"
            className="icon-button"
            aria-label={`在 ${name} 下方拆分`}
            title="在下方拆分面板"
            onClick={() => onSplit(node.id, 'vertical')}
          >
            <PanelBottomOpen size={14} />
          </Button>
          {splitMenuItems.length > 0 ? (
            <ActionMenu
              label={`${name} 面板布局`}
              title="面板移动与视图选项"
              items={splitMenuItems}
            />
          ) : null}
          <Button
            variant="quiet"
            className="icon-button"
            aria-label={`关闭面板 ${name}`}
            title="仅关闭此分屏面板（不结束会话）"
            onClick={() => onClose(node.id)}
          >
            <X size={14} />
          </Button>
        </div>
      </header>
      <div className="workspace-pane-content">{render(node, undefined, true)}</div>
      {showDockZones && activeDrag ? (
        <DockZones pane={node} paneName={name} activeDrag={activeDrag} canReplaceCenter={canReplaceCenter} onDropZone={onPaneDrop} onChoosePosition={onChooseDockPosition} />
      ) : null}
    </article>
  )
})

function SplitLayout(props: CanvasProps & { node: Split; isSplit: boolean }) {
  const { node, workspace, onResize } = props
  const container = useRef<HTMLDivElement>(null)
  const cleanup = useRef<(() => void) | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  useEffect(() => () => cleanup.current?.(), [])
  const ratio = preview ?? node.ratio
  function begin(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    cleanup.current?.()
    const bounds = container.current?.getBoundingClientRect()
    if (!bounds) return
    const horizontal = node.direction === 'horizontal'
    const divider = event.currentTarget.getBoundingClientRect()
    const extent = (horizontal ? bounds.width - divider.width : bounds.height - divider.height)
    if (extent <= 0) return
    const start = horizontal ? event.clientX : event.clientY
    const pointerId = event.pointerId
    const handle = event.currentTarget
    const nextRatio = (next: PointerEvent) => Math.min(.95, Math.max(.05, node.ratio + ((horizontal ? next.clientX : next.clientY) - start) / extent))
    const move = (next: PointerEvent) => { if (next.pointerId === pointerId) setPreview(nextRatio(next)) }
    const finish = (next: PointerEvent) => { if (next.pointerId === pointerId) { stop(); setPreview(null); onResize(node.id, nextRatio(next)) } }
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) { stop(); setPreview(null) } }
    const blur = () => { stop(); setPreview(null) }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', blur)
      handle.removeEventListener('lostpointercapture', cancel)
      try { if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId) } catch { /* The pointer may already have been released by the browser. */ }
      cleanup.current = null
    }
    cleanup.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', blur)
    handle.addEventListener('lostpointercapture', cancel)
    try { handle.setPointerCapture(pointerId) } catch { /* Window listeners retain cancellation support when capture is unavailable. */ }
  }
  return (
    <div ref={container} className={`workspace-split split-${node.direction}`}>
      <div className="workspace-split-child" data-mobile-visible={contains(node.first, workspace.focusedPaneId)} style={{ flexGrow: ratio }}>
        <Layout {...props} node={node.first} />
      </div>
      <div
        className="workspace-resizer"
        role="separator"
        tabIndex={0}
        aria-label="调整面板大小"
        aria-orientation={node.direction === 'horizontal' ? 'vertical' : 'horizontal'}
        aria-valuemin={5}
        aria-valuemax={95}
        aria-valuenow={Math.round(ratio * 100)}
        data-resizing={preview !== null}
        onPointerDown={begin}
        onKeyDown={(event) => {
          const decreasing = node.direction === 'horizontal' ? event.key === 'ArrowLeft' : event.key === 'ArrowUp'
          const increasing = node.direction === 'horizontal' ? event.key === 'ArrowRight' : event.key === 'ArrowDown'
          if (decreasing || increasing) {
            event.preventDefault()
            onResize(node.id, node.ratio + (decreasing ? -1 : 1) * (event.shiftKey ? .1 : .025))
          }
        }}
      />
      <div className="workspace-split-child" data-mobile-visible={contains(node.second, workspace.focusedPaneId)} style={{ flexGrow: 1 - ratio }}>
        <Layout {...props} node={node.second} />
      </div>
    </div>
  )
}
