import { memo } from 'react'
import type { Dispatch, PointerEvent as ReactPointerEvent, RefObject, SetStateAction } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Edit3,
  EyeOff,
  Filter,
  GripVertical,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { columnSupportsSort, operatorsForColumnType } from '@/table-contract'
import type { TableColumn, TableCursorPos, TableRow, TableSortSpec } from '@/table-contract'
import type { ActiveColumnDragVisual, ColumnVisualMetric } from '@/table-canvas-engine'
import type { TableContextMenuEntry } from '@/table-cell-overlay'
import { defaultColumnWidth, effectiveColumnWidth } from '@/table-layout-helpers'
import { ActionMenu, Tooltip } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import { Checkbox } from '@/components/ui'
import type { ActiveColDragState, ContextMenuState } from './types'
import { columnIcon } from './table-view-helpers'

export type TableGridHeaderProps = {
  theadWrapRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLDivElement | null>
  totalGridWidth: number
  scrollbarSpacerWidth: number
  gutterWidth: number
  primaryColId: string
  columns: readonly TableColumn[]
  visibleColumns: readonly TableColumn[]
  columnVisualMetrics: readonly ColumnVisualMetric[]
  localColumnWidths: Record<string, number>
  activeColDrag: ActiveColDragState | null
  activeColDragVisual: ActiveColumnDragVisual | null
  settlingColId: string | null
  focusedColId: string | null
  activeColResizeId: string | null
  setHoveredColResizeId: Dispatch<SetStateAction<string | null>>
  appliedSort: readonly TableSortSpec[]
  cachedRows: readonly TableRow[]
  allLoadedSelected: boolean
  canWriteRows: boolean
  canManageSchema: boolean
  isPublic: boolean
  isSnapshot: boolean
  onToggleSelectAll: (checked: boolean) => void
  onStartHeaderColumnDrag: (event: ReactPointerEvent<HTMLDivElement>, column: TableColumn) => void
  onStartColumnResize: (event: ReactPointerEvent<HTMLDivElement>, column: TableColumn, initialWidth: number) => void
  onResetColumnWidth: (column: TableColumn) => void
  onMoveColumn: (colId: string, direction: -1 | 1) => void
  onToggleColumnVisibility: (colId: string) => void
  onApplyQuickColumnSort: (columnId: string, direction: 'asc' | 'desc') => void
  onOpenColumnFilter: (column: TableColumn) => void
  onOpenColumnModal: (modal: { existing?: TableColumn; insertOrd?: number }) => void
  onRequestDeleteColumn: (column: TableColumn) => void
  onOpenContextMenu: (menu: ContextMenuState) => void
  onUpdateLocalCursor: (cursor: TableCursorPos | undefined) => void
}

export const TableGridHeader = memo(function TableGridHeader({
  theadWrapRef,
  viewportRef,
  totalGridWidth,
  scrollbarSpacerWidth,
  gutterWidth,
  primaryColId,
  columns,
  visibleColumns,
  columnVisualMetrics,
  localColumnWidths,
  activeColDrag,
  activeColDragVisual,
  settlingColId,
  focusedColId,
  activeColResizeId,
  setHoveredColResizeId,
  appliedSort,
  cachedRows,
  allLoadedSelected,
  canWriteRows,
  canManageSchema,
  isPublic,
  isSnapshot,
  onToggleSelectAll,
  onStartHeaderColumnDrag,
  onStartColumnResize,
  onResetColumnWidth,
  onMoveColumn,
  onToggleColumnVisibility,
  onApplyQuickColumnSort,
  onOpenColumnFilter,
  onOpenColumnModal,
  onRequestDeleteColumn,
  onOpenContextMenu,
  onUpdateLocalCursor,
}: TableGridHeaderProps) {
  return (
    <div
      ref={theadWrapRef}
      className="data-table-thead-wrap"
      onWheel={(event) => {
        if (event.deltaX !== 0 && viewportRef.current) {
          viewportRef.current.scrollLeft += event.deltaX
        }
      }}
    >
      <div className="data-table-thead" role="row" style={{ width: totalGridWidth + scrollbarSpacerWidth }}>
        <div className="data-table-th data-table-th-gutter" role="columnheader">
          <Checkbox
            aria-label="全选已缓存行"
            checked={allLoadedSelected}
            disabled={cachedRows.length === 0 || !canWriteRows || isPublic}
            onCheckedChange={(checked) => onToggleSelectAll(checked === true)}
          />
          <span>#</span>
        </div>

        {activeColDragVisual ? (
          <div
            aria-hidden="true"
            className="data-table-th-drop-slot"
            style={{
              width: Math.round(activeColDragVisual.width),
              transform: `translate3d(${Math.round(activeColDragVisual.targetLogicalLeft)}px, 0, 0)`,
            }}
          />
        ) : null}

        {visibleColumns.map((column, colIndex) => {
          const isPinnedFirst = colIndex === 0
          const colMetric = columnVisualMetrics[colIndex]
          const width = colMetric?.width ?? effectiveColumnWidth(column, localColumnWidths)
          const baseLeft = colMetric?.baseLeft ?? gutterWidth
          const targetLeft = colMetric?.targetLeft ?? baseLeft
          const visualLeft = colMetric?.visualLeft ?? baseLeft
          const isColDragging = activeColDrag?.colId === column.id
          const isColSettling = !isColDragging && settlingColId === column.id
          const isColShifting = !isColDragging && !isColSettling && Math.abs(visualLeft - targetLeft) > 0.6
          const isColFocused = focusedColId === column.id
          const isColResizing = activeColResizeId === column.id
          const translateX = isColDragging
            ? Math.round(activeColDrag.liveLogicalLeft) - baseLeft
            : Math.round(visualLeft) - baseLeft

          const fullIdx = columns.findIndex((c) => c.id === column.id)
          const sortIndex = appliedSort.findIndex((s) => s.columnId === column.id)
          const sortSpec = sortIndex >= 0 ? appliedSort[sortIndex] : undefined

          const colMenuItems: ActionMenuItem[] = []
          if (canManageSchema) {
            colMenuItems.push(
              {
                id: `edit-${column.id}`,
                label: '编辑列配置 / 重命名',
                icon: <Edit3 size={14} />,
                onSelect: () => onOpenColumnModal({ existing: column }),
              },
              {
                id: `insert-before-${column.id}`,
                label: '前插列',
                icon: <Plus size={14} />,
                onSelect: () => onOpenColumnModal({ insertOrd: Math.max(0, column.ord) }),
              },
              {
                id: `insert-after-${column.id}`,
                label: '后插列',
                icon: <Plus size={14} />,
                onSelect: () => onOpenColumnModal({ insertOrd: column.ord + 1 }),
              },
            )
          }
          if (fullIdx > 0) {
            colMenuItems.push({
              id: `move-left-${column.id}`,
              label: '左移一列',
              icon: <ArrowLeft size={14} />,
              onSelect: () => onMoveColumn(column.id, -1),
            })
          }
          if (fullIdx >= 0 && fullIdx < columns.length - 1) {
            colMenuItems.push({
              id: `move-right-${column.id}`,
              label: '右移一列',
              icon: <ArrowRight size={14} />,
              onSelect: () => onMoveColumn(column.id, 1),
            })
          }
          if (visibleColumns.length > 1) {
            colMenuItems.push({
              id: `hide-${column.id}`,
              label: '隐藏此列',
              icon: <EyeOff size={14} />,
              onSelect: () => onToggleColumnVisibility(column.id),
            })
          }
          if (width !== defaultColumnWidth(column.type)) {
            colMenuItems.push({
              id: `reset-width-${column.id}`,
              label: '恢复默认列宽',
              icon: <RotateCcw size={14} />,
              onSelect: () => onResetColumnWidth(column),
            })
          }
          if (!isSnapshot && columnSupportsSort(column)) {
            colMenuItems.push(
              {
                id: `sort-asc-${column.id}`,
                label: '按此列升序',
                icon: <ArrowUp size={14} />,
                onSelect: () => onApplyQuickColumnSort(column.id, 'asc'),
              },
              {
                id: `sort-desc-${column.id}`,
                label: '按此列降序',
                icon: <ArrowDown size={14} />,
                onSelect: () => onApplyQuickColumnSort(column.id, 'desc'),
              },
            )
          }
          if (!isSnapshot && operatorsForColumnType(column.type).length > 0) {
            colMenuItems.push({
              id: `filter-${column.id}`,
              label: '按此列筛选',
              icon: <Filter size={14} />,
              onSelect: () => onOpenColumnFilter(column),
            })
          }
          if (canManageSchema && column.id !== primaryColId) {
            colMenuItems.push({
              id: `delete-${column.id}`,
              label: '删除列',
              icon: <Trash2 size={14} />,
              danger: true,
              onSelect: () => onRequestDeleteColumn(column),
            })
          }

          return (
            <div
              key={column.id}
              role="columnheader"
              onPointerDown={(event) => onStartHeaderColumnDrag(event, column)}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                if (colMenuItems.length === 0) return
                const ctxEntries: TableContextMenuEntry[] = []
                colMenuItems.forEach((item, idx) => {
                  if (item.danger && idx > 0) {
                    ctxEntries.push({ kind: 'divider', id: `div-${item.id}` })
                  }
                  ctxEntries.push({
                    id: item.id,
                    label: item.label,
                    icon: item.icon,
                    danger: item.danger,
                    disabled: item.disabled,
                    onSelect: () => item.onSelect?.(),
                  })
                })
                onOpenContextMenu({
                  clientX: event.clientX,
                  clientY: event.clientY,
                  headerLabel: `列 · ${column.name}`,
                  entries: ctxEntries,
                })
              }}
              onPointerMove={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                onUpdateLocalCursor({
                  rowIndex: -1,
                  colId: column.id,
                  relX: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width))),
                  relY: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height))),
                })
              }}
              onPointerLeave={() => onUpdateLocalCursor(undefined)}
              className={`data-table-th${isPinnedFirst && !isColDragging && !isColSettling ? ' data-table-th-primary' : ''}${isColDragging ? ' is-col-dragging' : ''}${isColSettling ? ' is-col-settling' : ''}${isColShifting ? ' is-col-shifting' : ''}${isColFocused ? ' is-col-focused' : ''}${isColResizing ? ' is-col-resizing' : ''}`}
              style={{
                width,
                ...(Math.abs(translateX) > 0.25 || isColDragging || isColSettling
                  ? { transform: `translate3d(${translateX}px, 0, 0)` }
                  : {}),
              }}
            >
              <GripVertical size={12} className="data-table-th-grip" aria-hidden="true" />
              <span className="data-table-th-icon">{columnIcon(column.type)}</span>
              <Tooltip content={`${column.name}${column.unique ? ' · 唯一' : ''}`}>
                <span className="data-table-th-label">{column.name}</span>
              </Tooltip>
              {sortSpec ? (
                <span className="data-table-th-sort" aria-label={sortSpec.direction === 'asc' ? '升序' : '降序'}>
                  {sortSpec.direction === 'asc' ? <ArrowUp size={11} aria-hidden="true" /> : <ArrowDown size={11} aria-hidden="true" />}
                  {appliedSort.length > 1 ? sortIndex + 1 : null}
                </span>
              ) : null}
              {colMenuItems.length > 0 ? (
                <ActionMenu
                  label={`列 ${column.name} 操作`}
                  title="列操作"
                  className="data-table-th-menu"
                  icon={<MoreHorizontal size={13} />}
                  items={colMenuItems}
                />
              ) : null}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={`调整列 ${column.name} 宽度`}
                className={`data-table-col-resize-handle${activeColResizeId === column.id ? ' is-active' : ''}`}
                onPointerEnter={() => setHoveredColResizeId(column.id)}
                onPointerLeave={() => setHoveredColResizeId((cur) => (cur === column.id ? null : cur))}
                onPointerDown={(event) => onStartColumnResize(event, column, width)}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  onResetColumnWidth(column)
                }}
                onClick={(event) => event.stopPropagation()}
              />
            </div>
          )
        })}

        {canManageSchema ? (
          <div className="data-table-th-add" role="columnheader">
            <button
              type="button"
              className="data-table-add-col-btn"
              onClick={() => onOpenColumnModal({})}
            >
              <Plus size={13} aria-hidden="true" />
              <span>添加列</span>
            </button>
          </div>
        ) : null}

        {scrollbarSpacerWidth > 0 ? (
          <div className="data-table-th-scrollbar-spacer" aria-hidden="true" style={{ width: scrollbarSpacerWidth }} />
        ) : null}
      </div>
    </div>
  )
})
