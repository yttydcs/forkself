import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  Dispatch,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from 'react'
import { Plus } from 'lucide-react'
import type {
  TableColumn,
  TableCursorPos,
  TableNumberFormat,
  TablePresenceViewer,
  TableRow,
  TableSortSpec,
  TableSummary,
} from '@/table-contract'
import {
  CanvasImagePool,
  CanvasTextCache,
  columnScreenX,
  drawTableCanvas,
  drawTableOverlayCanvas,
  resolveCanvasTheme,
} from '@/table-canvas-engine'
import type {
  ActiveColumnDragVisual,
  CanvasCursorMotion,
  CanvasGridRenderParams,
  CanvasHitTarget,
  CanvasRect,
  CanvasVisibleRow,
  CellFlashPulse,
  ColumnVisualMetric,
  PendingCellSave,
} from '@/table-canvas-engine'
import { TableCellEditorOverlay, TableSelectCapsuleOverlay } from '@/table-cell-overlay'
import { Button } from '@/ui'
import { errorMessage } from '@/use-platform'
import type {
  ActiveColDragState,
  CellTargetState,
  ContextMenuState,
  EditingCellState,
  LightboxState,
  PublicTableShareAdapter,
  RichTextEditorState,
  SelectOverlayState,
} from './types'
import { resolveCanvasCursorStyle } from './table-view-helpers'
import { TableGridHeader } from './TableGridHeader'
import { useTableCanvasInteractions } from './use-table-canvas-interactions'

type ToastLike = {
  success: (message: string) => void
  info: (message: string) => void
  error: (message: string) => void
}

export type TableCanvasViewportProps = {
  apiOrigin: string
  table: TableSummary
  publicShare?: PublicTableShareAdapter
  isPublic: boolean
  isSnapshot: boolean
  canWriteRows: boolean
  canManageSchema: boolean
  loading: boolean
  mutating: boolean
  hasActiveFilter: boolean
  columns: readonly TableColumn[]
  visibleColumns: readonly TableColumn[]
  columnVisualMetrics: readonly ColumnVisualMetric[]
  localColumnWidths: Record<string, number>
  numberFormats: Record<string, TableNumberFormat>
  savingCells: Record<string, PendingCellSave>
  customRowHeights: Record<string, number>
  appliedSort: readonly TableSortSpec[]
  cachedRows: readonly TableRow[]
  canvasVisibleRows: readonly CanvasVisibleRow[]
  effectiveTotal: number
  virtualHeight: number
  visibleCapacity: number
  firstRowFloat: number
  baseRowHeight: number
  viewportWidth: number
  viewportHeight: number
  scrollLeft: number
  gutterWidth: number
  mobileGutterWidth: number
  totalGridWidth: number
  scrollbarSpacerWidth: number
  scrollBadgeVisible: boolean
  allLoadedSelected: boolean
  selectedRowIds: Set<string>
  setSelectedRowIds: Dispatch<SetStateAction<Set<string>>>
  focusedRowId: string | null
  setFocusedRowId: Dispatch<SetStateAction<string | null>>
  focusedColId: string | null
  setFocusedColId: Dispatch<SetStateAction<string | null>>
  jumpHighlightRowId: string | null
  editingCell: EditingCellState | null
  setEditingCell: Dispatch<SetStateAction<EditingCellState | null>>
  selectOverlay: SelectOverlayState | null
  setSelectOverlay: Dispatch<SetStateAction<SelectOverlayState | null>>
  setRichTextEditor: Dispatch<SetStateAction<RichTextEditorState | null>>
  setRelationPickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  setAttachmentPickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  setImagePickerTarget: Dispatch<SetStateAction<CellTargetState | null>>
  setLightboxState: Dispatch<SetStateAction<LightboxState | null>>
  setDrawerTarget: Dispatch<SetStateAction<{ tableId: string; rowId: string } | null>>
  setColumnModal: Dispatch<SetStateAction<{ existing?: TableColumn; insertOrd?: number } | null>>
  setDeleteColumnTarget: Dispatch<SetStateAction<TableColumn | null>>
  setDeleteRowsOpen: Dispatch<SetStateAction<boolean>>
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>
  activeColDrag: ActiveColDragState | null
  activeColDragVisual: ActiveColumnDragVisual | null
  settlingColId: string | null
  activeColResizeId: string | null
  hoveredColResizeId: string | null
  setHoveredColResizeId: Dispatch<SetStateAction<string | null>>
  selfViewerId?: string
  viewersRef: MutableRefObject<TablePresenceViewer[]>
  cellFlashesRef: MutableRefObject<Map<string, CellFlashPulse>>
  cursorMotionRef: MutableRefObject<Map<string, CanvasCursorMotion>>
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  gridFrameRef: RefObject<HTMLDivElement | null>
  theadWrapRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLDivElement | null>
  overlayFrameRef: MutableRefObject<number | null>
  paintOverlayRef: MutableRefObject<(() => void) | null>
  requestOverlayDraw: () => void
  hoveredRowIndex: number | null
  setHoveredRowIndex: Dispatch<SetStateAction<number | null>>
  hoveredColId: string | null
  setHoveredColId: Dispatch<SetStateAction<string | null>>
  hoveredTarget: CanvasHitTarget | null
  setHoveredTarget: Dispatch<SetStateAction<CanvasHitTarget | null>>
  rowHeightFor: (rowIndex: number, row?: TableRow) => number
  findGlobalRowIndex: (targetRowId: string) => { globalIndex: number; row: TableRow } | null
  scrollViewportToRowIndex: (targetIndex: number) => void
  onViewportScroll: () => void
  onStartHeaderColumnDrag: (event: ReactPointerEvent<HTMLDivElement>, column: TableColumn) => void
  onStartColumnResize: (event: ReactPointerEvent<HTMLDivElement>, column: TableColumn, initialWidth: number) => void
  onStartColumnResizeAtClientX: (startX: number, column: TableColumn, initialWidth: number) => void
  onResetColumnWidth: (column: TableColumn) => void
  onStartCanvasRowResize: (startClientY: number, row: TableRow, rowIndex: number, initialHeight: number) => void
  onResetSingleRowHeight: (rowId: string) => void
  onMoveColumn: (colId: string, direction: -1 | 1) => void
  onToggleColumnVisibility: (colId: string) => void
  onApplyQuickColumnSort: (columnId: string, direction: 'asc' | 'desc') => void
  onOpenColumnFilter: (column: TableColumn) => void
  onUpdateLocalCursor: (cursor: TableCursorPos | undefined) => void
  onPatchRow: (rowId: string, cells: Record<string, unknown>, expectedVersion?: number) => Promise<void>
  onCommitInlineEdit: (row: TableRow, column: TableColumn, rawValue: string) => Promise<void>
  onAppendRow: () => Promise<void>
  onDuplicateRow: (sourceRow: TableRow) => Promise<void>
  onClearAllFiltersAndSearch: () => void
  toast: ToastLike
}

export const TableCanvasViewport = memo(function TableCanvasViewport(props: TableCanvasViewportProps) {
  const {
    apiOrigin, table, publicShare, isPublic, isSnapshot, canWriteRows, canManageSchema,
    loading, mutating, hasActiveFilter, columns, visibleColumns, columnVisualMetrics,
    localColumnWidths, numberFormats, savingCells, customRowHeights, appliedSort,
    cachedRows, canvasVisibleRows, effectiveTotal, virtualHeight, visibleCapacity,
    firstRowFloat, baseRowHeight, viewportWidth, viewportHeight, scrollLeft, gutterWidth,
    mobileGutterWidth, totalGridWidth, scrollbarSpacerWidth, scrollBadgeVisible,
    allLoadedSelected, selectedRowIds, setSelectedRowIds, focusedRowId, setFocusedRowId,
    focusedColId, setFocusedColId, jumpHighlightRowId, editingCell, setEditingCell,
    selectOverlay, setSelectOverlay, setRichTextEditor, setRelationPickerTarget,
    setAttachmentPickerTarget, setImagePickerTarget, setLightboxState, setDrawerTarget,
    setColumnModal, setDeleteColumnTarget, setDeleteRowsOpen, setContextMenu,
    activeColDrag, activeColDragVisual, settlingColId, activeColResizeId, hoveredColResizeId,
    setHoveredColResizeId, selfViewerId, viewersRef, cellFlashesRef, cursorMotionRef,
    pageCacheRef, gridFrameRef, theadWrapRef, viewportRef, overlayFrameRef, paintOverlayRef,
    requestOverlayDraw, hoveredRowIndex, setHoveredRowIndex, hoveredColId, setHoveredColId,
    hoveredTarget, setHoveredTarget, rowHeightFor, findGlobalRowIndex, scrollViewportToRowIndex,
    onViewportScroll, onStartHeaderColumnDrag, onStartColumnResize, onStartColumnResizeAtClientX,
    onResetColumnWidth, onStartCanvasRowResize, onResetSingleRowHeight, onMoveColumn,
    onToggleColumnVisibility, onApplyQuickColumnSort, onOpenColumnFilter, onUpdateLocalCursor,
    onPatchRow, onCommitInlineEdit, onAppendRow, onDuplicateRow, onClearAllFiltersAndSearch, toast,
  } = props

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null)
  const textCacheRef = useRef<CanvasTextCache | null>(null)
  if (!textCacheRef.current) textCacheRef.current = new CanvasTextCache()
  const [canvasAssetTick, setCanvasAssetTick] = useState(0)
  const imagePoolRef = useRef<CanvasImagePool | null>(null)
  if (!imagePoolRef.current) {
    imagePoolRef.current = new CanvasImagePool(() => setCanvasAssetTick((n) => n + 1))
  }
  const [themeTick, setThemeTick] = useState(0)

  useEffect(() => {
    let observer: MutationObserver | undefined
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(() => setThemeTick((t) => t + 1))
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    }
    return () => observer?.disconnect()
  }, [])

  const { shareToken, viewToken, visitorId } = publicShare ?? {}
  const publicAssetScopeBase = useMemo(
    () => shareToken && viewToken && visitorId ? { shareToken, viewToken, visitorId } : undefined,
    [shareToken, viewToken, visitorId],
  )

  const editingOverlayKey = editingCell
    ? `${editingCell.rowId}:${editingCell.colId}`
    : selectOverlay
      ? `${selectOverlay.rowId}:${selectOverlay.colId}`
      : null

  const canvasRenderParams = useMemo<CanvasGridRenderParams>(
    () => ({
      viewportWidth, viewportHeight, scrollLeft, gutterWidth,
      columns: columnVisualMetrics, rows: canvasVisibleRows,
      selectedRowIds, focusedRowId, focusedColId, editingCellKey: editingOverlayKey,
      hoveredRowIndex, hoveredColId, hoveredTarget, jumpHighlightRowId,
      canWriteRows, isPublic, apiOrigin, publicAssetScopeBase, numberFormats,
      savingCells, activeColumnDrag: activeColDragVisual, settlingColId, activeColResizeId,
    }),
    [
      viewportWidth, viewportHeight, scrollLeft, gutterWidth, columnVisualMetrics,
      canvasVisibleRows, selectedRowIds, focusedRowId, focusedColId, editingOverlayKey,
      hoveredRowIndex, hoveredColId, hoveredTarget, jumpHighlightRowId, canWriteRows,
      isPublic, apiOrigin, publicAssetScopeBase, numberFormats, savingCells,
      activeColDragVisual, settlingColId, activeColResizeId,
    ],
  )

  const showCanvas = effectiveTotal > 0 && (!loading || cachedRows.length > 0)

  useEffect(() => {
    void canvasAssetTick
    const canvas = canvasRef.current
    const overlay = overlayCanvasRef.current
    const host = gridFrameRef.current
    if (!showCanvas || !canvas || !overlay || !host) return

    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    const pxW = Math.max(1, Math.round(viewportWidth * dpr))
    const pxH = Math.max(1, Math.round(viewportHeight * dpr))
    for (const layer of [canvas, overlay]) {
      if (layer.width !== pxW) layer.width = pxW
      if (layer.height !== pxH) layer.height = pxH
    }

    const theme = resolveCanvasTheme(host, themeTick)
    const textCache = textCacheRef.current!
    const imagePool = imagePoolRef.current!
    const ctx = canvas.getContext('2d')
    if (ctx) drawTableCanvas(ctx, dpr, theme, canvasRenderParams, textCache, imagePool)

    const overlayCtx = overlay.getContext('2d')
    if (!overlayCtx) return
    const paintOverlay = () => {
      const animating = drawTableOverlayCanvas(overlayCtx, dpr, theme, {
        grid: canvasRenderParams,
        collaborators: viewersRef.current,
        selfViewerId,
        cellFlashes: cellFlashesRef.current,
        cursors: cursorMotionRef.current,
        firstRowFloat,
        baseRowHeight,
        nowMs: performance.now(),
      }, textCache, imagePool)
      if (animating) requestOverlayDraw()
    }
    paintOverlayRef.current = paintOverlay
    paintOverlay()
    return () => {
      paintOverlayRef.current = null
      if (overlayFrameRef.current !== null) {
        window.cancelAnimationFrame(overlayFrameRef.current)
        overlayFrameRef.current = null
      }
    }
  }, [
    showCanvas, canvasRenderParams, viewportWidth, viewportHeight, canvasAssetTick, themeTick,
    viewersRef, selfViewerId, firstRowFloat, baseRowHeight, requestOverlayDraw,
    cellFlashesRef, cursorMotionRef, gridFrameRef, overlayFrameRef, paintOverlayRef,
  ])

  const interactions = useTableCanvasInteractions({
    table, isPublic, canWriteRows, visibleColumns, columnVisualMetrics, numberFormats,
    customRowHeights, canvasVisibleRows, canvasRenderParams, activeColDragVisual,
    effectiveTotal, visibleCapacity, firstRowFloat, viewportWidth, scrollLeft, gutterWidth,
    selectedRowIds, setSelectedRowIds, focusedRowId, setFocusedRowId, focusedColId,
    setFocusedColId, hoveredRowIndex, setHoveredRowIndex, hoveredColId, setHoveredColId,
    setHoveredTarget, editingCell, setEditingCell, selectOverlay, setSelectOverlay,
    setRichTextEditor, setRelationPickerTarget, setAttachmentPickerTarget,
    setImagePickerTarget, setLightboxState, setDrawerTarget, setDeleteRowsOpen,
    setContextMenu, canvasRef, gridFrameRef, viewportRef, pageCacheRef, textCacheRef,
    findGlobalRowIndex, scrollViewportToRowIndex, onStartColumnResizeAtClientX,
    onResetColumnWidth, onStartCanvasRowResize, onResetSingleRowHeight,
    onUpdateLocalCursor, onPatchRow, onAppendRow, onDuplicateRow, toast,
  })

  const resolveCellViewportRect = (rowId: string, colId: string): { row: TableRow; col: TableColumn; rect: CanvasRect } | null => {
    const found = findGlobalRowIndex(rowId)
    const colMetric = columnVisualMetrics.find((c) => c.column.id === colId)
    if (!found || !colMetric) return null
    const visRow = canvasVisibleRows.find((r) => r.row?.id === rowId)
    const sx = columnScreenX(colMetric, scrollLeft, activeColDragVisual)
    const vy = visRow ? visRow.viewportY : Math.max(0, Math.min(viewportHeight - baseRowHeight, 0))
    const h = visRow ? visRow.height : rowHeightFor(found.globalIndex, found.row)
    return {
      row: found.row,
      col: colMetric.column,
      rect: { x: sx, y: vy, width: colMetric.width, height: h },
    }
  }

  const activeEditorResolved = editingCell ? resolveCellViewportRect(editingCell.rowId, editingCell.colId) : null
  const activeSelectResolved = selectOverlay ? resolveCellViewportRect(selectOverlay.rowId, selectOverlay.colId) : null
  const canvasCursorStyle = useMemo(
    () => resolveCanvasCursorStyle(hoveredTarget, activeColResizeId),
    [hoveredTarget, activeColResizeId],
  )

  const resizeGuideColId = activeColDrag
    ? null
    : activeColResizeId ?? hoveredColResizeId ?? (hoveredTarget?.kind === 'col-resize' ? hoveredTarget.col.id : null)
  const resizeGuideLeftPx = useMemo<number | null>(() => {
    if (!resizeGuideColId) return null
    const metric = columnVisualMetrics.find((c) => c.column.id === resizeGuideColId)
    if (!metric) return null
    const rightEdge = Math.round(columnScreenX(metric, scrollLeft, null) + metric.width)
    if (rightEdge < gutterWidth || rightEdge > viewportWidth + 1) return null
    return rightEdge - 1
  }, [resizeGuideColId, columnVisualMetrics, scrollLeft, gutterWidth, viewportWidth])

  const hoverTooltipSpec = useMemo<{ text: string; left: number; top: number } | null>(() => {
    if (!hoveredTarget || editingCell || selectOverlay || activeColDrag) return null
    if (
      hoveredTarget.kind === 'relation-chip' ||
      hoveredTarget.kind === 'relation-overflow' ||
      hoveredTarget.kind === 'image-thumb' ||
      hoveredTarget.kind === 'cell-action'
    ) {
      const r = hoveredTarget.rect
      const top = r.y >= 32 ? r.y - 28 : r.y + r.height + 5
      const left = Math.max(8, Math.min(viewportWidth - 220, r.x))
      return { text: hoveredTarget.tooltip, left, top }
    }
    return null
  }, [hoveredTarget, editingCell, selectOverlay, activeColDrag, viewportWidth])

  const handleToggleSelectAll = useCallback(
    (checked: boolean) => {
      if (checked) setSelectedRowIds(new Set(cachedRows.map((r) => r.id)))
      else setSelectedRowIds(new Set())
    },
    [cachedRows, setSelectedRowIds],
  )

  return (
    <div
      ref={gridFrameRef}
      className="data-table-grid-frame"
      role="grid"
      tabIndex={0}
      aria-label={table.name}
      aria-rowcount={effectiveTotal}
      aria-colcount={visibleColumns.length + 1}
      onKeyDown={interactions.handleGridKeyDown}
      onPaste={interactions.handleGridPaste}
      style={
        {
          '--table-gutter-width': `${gutterWidth}px`,
          '--table-gutter-mobile-width': `${mobileGutterWidth}px`,
        } as CSSProperties
      }
    >
      {resizeGuideLeftPx !== null ? (
        <div
          aria-hidden="true"
          className={`data-table-col-resize-rail${activeColResizeId ? ' is-dragging' : ''}`}
          style={{ transform: `translate3d(${resizeGuideLeftPx}px, 0, 0)` }}
        />
      ) : null}

      <TableGridHeader
        theadWrapRef={theadWrapRef}
        viewportRef={viewportRef}
        totalGridWidth={totalGridWidth}
        scrollbarSpacerWidth={scrollbarSpacerWidth}
        gutterWidth={gutterWidth}
        primaryColId={table.primaryColId}
        columns={columns}
        visibleColumns={visibleColumns}
        columnVisualMetrics={columnVisualMetrics}
        localColumnWidths={localColumnWidths}
        activeColDrag={activeColDrag}
        activeColDragVisual={activeColDragVisual}
        settlingColId={settlingColId}
        focusedColId={focusedColId}
        activeColResizeId={activeColResizeId}
        setHoveredColResizeId={setHoveredColResizeId}
        appliedSort={appliedSort}
        cachedRows={cachedRows}
        allLoadedSelected={allLoadedSelected}
        canWriteRows={canWriteRows}
        canManageSchema={canManageSchema}
        isPublic={isPublic}
        isSnapshot={isSnapshot}
        onToggleSelectAll={handleToggleSelectAll}
        onStartHeaderColumnDrag={onStartHeaderColumnDrag}
        onStartColumnResize={onStartColumnResize}
        onResetColumnWidth={onResetColumnWidth}
        onMoveColumn={onMoveColumn}
        onToggleColumnVisibility={onToggleColumnVisibility}
        onApplyQuickColumnSort={onApplyQuickColumnSort}
        onOpenColumnFilter={onOpenColumnFilter}
        onOpenColumnModal={setColumnModal}
        onRequestDeleteColumn={setDeleteColumnTarget}
        onOpenContextMenu={setContextMenu}
        onUpdateLocalCursor={onUpdateLocalCursor}
      />

      <div ref={viewportRef} className="data-table-viewport" onScroll={onViewportScroll}>
        <div className="data-table-canvas" style={{ width: totalGridWidth }}>
          {loading && cachedRows.length === 0 ? (
            <div className="data-table-grid-empty" role="status">正在加载数据行…</div>
          ) : effectiveTotal === 0 ? (
            <div className="data-table-grid-empty">
              <p>{hasActiveFilter ? '没有符合当前筛选条件的记录。' : '此表格尚无数据行。'}</p>
              {hasActiveFilter ? (
                <Button variant="quiet" size="sm" onClick={onClearAllFiltersAndSearch}>清空筛选条件</Button>
              ) : canWriteRows ? (
                <Button variant="primary" size="sm" disabled={mutating} onClick={() => void onAppendRow()}>
                  <Plus size={14} />新增第一行
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              <div
                className="data-table-canvas-sticky"
                onPointerMove={interactions.handleStickySurfacePointerMove}
                onPointerLeave={() => onUpdateLocalCursor(undefined)}
              >
                <canvas
                  ref={canvasRef}
                  className="data-table-canvas-surface"
                  style={{ width: viewportWidth, height: viewportHeight, cursor: canvasCursorStyle }}
                  onPointerMove={interactions.handleCanvasPointerMove}
                  onPointerDown={interactions.handleCanvasPointerDown}
                  onPointerLeave={() => {
                    setHoveredRowIndex(null)
                    setHoveredColId(null)
                    setHoveredTarget(null)
                  }}
                  onClick={interactions.handleCanvasClick}
                  onDoubleClick={interactions.handleCanvasDoubleClick}
                  onContextMenu={interactions.handleCanvasContextMenu}
                />

                <canvas
                  ref={overlayCanvasRef}
                  className="data-table-canvas-overlay"
                  aria-hidden="true"
                  style={{ width: viewportWidth, height: viewportHeight }}
                />

                {editingCell && activeEditorResolved && canWriteRows ? (
                  <TableCellEditorOverlay
                    key={`${editingCell.rowId}:${editingCell.colId}`}
                    row={activeEditorResolved.row}
                    column={activeEditorResolved.col}
                    rect={activeEditorResolved.rect}
                    initialDraft={editingCell.draft}
                    selectAllOnMount={editingCell.selectAll}
                    onDraftChange={(nextDraft) => {
                      setEditingCell((cur) => (cur ? { ...cur, draft: nextDraft } : cur))
                    }}
                    onCommit={(finalDraft, move) => {
                      void onCommitInlineEdit(activeEditorResolved.row, activeEditorResolved.col, finalDraft)
                      interactions.handleOverlayAfterCommitMove(move)
                    }}
                    onCancel={() => {
                      setEditingCell(null)
                      gridFrameRef.current?.focus({ preventScroll: true })
                    }}
                  />
                ) : null}

                {selectOverlay && activeSelectResolved && canWriteRows ? (
                  <TableSelectCapsuleOverlay
                    key={`${selectOverlay.rowId}:${selectOverlay.colId}`}
                    row={activeSelectResolved.row}
                    column={activeSelectResolved.col}
                    rect={activeSelectResolved.rect}
                    viewportWidth={viewportWidth}
                    viewportHeight={viewportHeight}
                    onCommitSingle={(nextOptionId, move) => {
                      setSelectOverlay(null)
                      void onPatchRow(
                        activeSelectResolved.row.id,
                        { [activeSelectResolved.col.id]: nextOptionId },
                        activeSelectResolved.row.version,
                      ).catch((caught) => toast.error(errorMessage(caught)))
                      interactions.handleOverlayAfterCommitMove(move)
                    }}
                    onCommitMulti={(nextOptionIds, move) => {
                      setSelectOverlay(null)
                      const prevArr = Array.isArray(activeSelectResolved.row.cells[activeSelectResolved.col.id])
                        ? (activeSelectResolved.row.cells[activeSelectResolved.col.id] as unknown[]).map(String)
                        : []
                      const unchanged =
                        prevArr.length === nextOptionIds.length &&
                        prevArr.every((v, i) => v === nextOptionIds[i])
                      if (!unchanged) {
                        void onPatchRow(
                          activeSelectResolved.row.id,
                          { [activeSelectResolved.col.id]: nextOptionIds.length > 0 ? nextOptionIds : null },
                          activeSelectResolved.row.version,
                        ).catch((caught) => toast.error(errorMessage(caught)))
                      }
                      interactions.handleOverlayAfterCommitMove(move)
                    }}
                    onClose={() => {
                      setSelectOverlay(null)
                      gridFrameRef.current?.focus({ preventScroll: true })
                    }}
                  />
                ) : null}

                {hoverTooltipSpec ? (
                  <div
                    className="data-table-canvas-tooltip"
                    style={{ left: hoverTooltipSpec.left, top: hoverTooltipSpec.top }}
                  >
                    {hoverTooltipSpec.text}
                  </div>
                ) : null}
              </div>

              <div className="data-table-tbody" role="rowgroup" style={{ height: virtualHeight }} />
            </>
          )}
        </div>
      </div>

      {scrollBadgeVisible && effectiveTotal > 0 ? (
        <div className="data-table-scroll-indicator" aria-hidden="true">
          第 {(Math.min(effectiveTotal, Math.max(1, Math.floor(firstRowFloat) + 1))).toLocaleString('zh-CN')} / {effectiveTotal.toLocaleString('zh-CN')} 行
        </div>
      ) : null}
    </div>
  )
})
