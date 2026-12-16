import { useCallback } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from 'react'
import {
  ClipboardPaste,
  Copy,
  Edit3,
  Maximize2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react'
import {
  coerceImportedCellValue,
  formatCellDisplayText,
} from '@/table-contract'
import type {
  TableColumn,
  TableCursorPos,
  TableNumberFormat,
  TableRow,
  TableSummary,
} from '@/table-contract'
import {
  columnScreenX,
  hitTestTableCanvas,
} from '@/table-canvas-engine'
import type {
  ActiveColumnDragVisual,
  CanvasGridRenderParams,
  CanvasHitTarget,
  CanvasTextCache,
  CanvasVisibleRow,
  ColumnVisualMetric,
} from '@/table-canvas-engine'
import type { OverlayMoveDirection, TableContextMenuEntry } from '@/table-cell-overlay'
import { errorMessage } from '@/use-platform'
import { PAGE_LIMIT } from './types'
import type {
  CellTargetState,
  ContextMenuState,
  EditingCellState,
  LightboxState,
  RichTextEditorState,
  SelectOverlayState,
} from './types'
import { isoToDatetimeLocal, sameCanvasHitTarget } from './table-view-helpers'

type ToastLike = {
  success: (message: string) => void
  info: (message: string) => void
  error: (message: string) => void
}

export type UseTableCanvasInteractionsParams = {
  table: TableSummary
  isPublic: boolean
  canWriteRows: boolean
  visibleColumns: readonly TableColumn[]
  columnVisualMetrics: readonly ColumnVisualMetric[]
  numberFormats: Record<string, TableNumberFormat>
  customRowHeights: Record<string, number>
  canvasVisibleRows: readonly CanvasVisibleRow[]
  canvasRenderParams: CanvasGridRenderParams
  activeColDragVisual: ActiveColumnDragVisual | null
  effectiveTotal: number
  visibleCapacity: number
  firstRowFloat: number
  viewportWidth: number
  scrollLeft: number
  gutterWidth: number
  selectedRowIds: Set<string>
  setSelectedRowIds: Dispatch<SetStateAction<Set<string>>>
  focusedRowId: string | null
  setFocusedRowId: Dispatch<SetStateAction<string | null>>
  focusedColId: string | null
  setFocusedColId: Dispatch<SetStateAction<string | null>>
  hoveredRowIndex: number | null
  setHoveredRowIndex: Dispatch<SetStateAction<number | null>>
  hoveredColId: string | null
  setHoveredColId: Dispatch<SetStateAction<string | null>>
  setHoveredTarget: Dispatch<SetStateAction<CanvasHitTarget | null>>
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
  setDeleteRowsOpen: Dispatch<SetStateAction<boolean>>
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>
  canvasRef: RefObject<HTMLCanvasElement | null>
  gridFrameRef: RefObject<HTMLDivElement | null>
  viewportRef: RefObject<HTMLDivElement | null>
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  textCacheRef: MutableRefObject<CanvasTextCache | null>
  findGlobalRowIndex: (targetRowId: string) => { globalIndex: number; row: TableRow } | null
  scrollViewportToRowIndex: (targetIndex: number) => void
  onStartColumnResizeAtClientX: (startX: number, column: TableColumn, initialWidth: number) => void
  onResetColumnWidth: (column: TableColumn) => void
  onStartCanvasRowResize: (startClientY: number, row: TableRow, rowIndex: number, initialHeight: number) => void
  onResetSingleRowHeight: (rowId: string) => void
  onUpdateLocalCursor: (cursor: TableCursorPos | undefined) => void
  onPatchRow: (rowId: string, cells: Record<string, unknown>, expectedVersion?: number) => Promise<void>
  onAppendRow: () => Promise<void>
  onDuplicateRow: (sourceRow: TableRow) => Promise<void>
  toast: ToastLike
}

export function useTableCanvasInteractions({
  table,
  isPublic,
  canWriteRows,
  visibleColumns,
  columnVisualMetrics,
  numberFormats,
  customRowHeights,
  canvasVisibleRows,
  canvasRenderParams,
  activeColDragVisual,
  effectiveTotal,
  visibleCapacity,
  firstRowFloat,
  viewportWidth,
  scrollLeft,
  gutterWidth,
  selectedRowIds,
  setSelectedRowIds,
  focusedRowId,
  setFocusedRowId,
  focusedColId,
  setFocusedColId,
  hoveredRowIndex,
  setHoveredRowIndex,
  hoveredColId,
  setHoveredColId,
  setHoveredTarget,
  editingCell,
  setEditingCell,
  selectOverlay,
  setSelectOverlay,
  setRichTextEditor,
  setRelationPickerTarget,
  setAttachmentPickerTarget,
  setImagePickerTarget,
  setLightboxState,
  setDrawerTarget,
  setDeleteRowsOpen,
  setContextMenu,
  canvasRef,
  gridFrameRef,
  viewportRef,
  pageCacheRef,
  textCacheRef,
  findGlobalRowIndex,
  scrollViewportToRowIndex,
  onStartColumnResizeAtClientX,
  onResetColumnWidth,
  onStartCanvasRowResize,
  onResetSingleRowHeight,
  onUpdateLocalCursor,
  onPatchRow,
  onAppendRow,
  onDuplicateRow,
  toast,
}: UseTableCanvasInteractionsParams) {
  const startInlineEdit = useCallback(
    (row: TableRow, column: TableColumn, options?: { seedChar?: string; selectAll?: boolean }) => {
      setFocusedRowId(row.id)
      setFocusedColId(column.id)
      if (!canWriteRows) return
      if (column.type === 'lookup') return
      if (column.type === 'boolean') {
        const cur = row.cells[column.id] === true
        void onPatchRow(row.id, { [column.id]: !cur }, row.version).catch((caught) =>
          toast.error(errorMessage(caught)),
        )
        return
      }
      if (column.type === 'relation') {
        if (!isPublic && column.config.targetTableId) setRelationPickerTarget({ row, col: column })
        return
      }
      if (column.type === 'image') {
        if (!isPublic) setImagePickerTarget({ row, col: column })
        return
      }
      if (column.type === 'attachment') {
        if (!isPublic) setAttachmentPickerTarget({ row, col: column })
        return
      }
      if (column.type === 'single_select' || column.type === 'multi_select') {
        setEditingCell(null)
        setSelectOverlay({ rowId: row.id, colId: column.id })
        return
      }
      if (column.type === 'json') {
        const val = row.cells[column.id]
        setRichTextEditor({
          row,
          col: column,
          draft: val !== undefined && val !== null ? (typeof val === 'string' ? val : JSON.stringify(val, null, 2)) : '{}',
        })
        return
      }
      const raw = row.cells[column.id]
      const draft =
        options?.seedChar !== undefined
          ? options.seedChar
          : column.type === 'datetime'
            ? isoToDatetimeLocal(raw)
            : raw === undefined || raw === null
              ? ''
              : String(raw)
      setSelectOverlay(null)
      setEditingCell({
        rowId: row.id,
        colId: column.id,
        draft,
        selectAll: options?.selectAll ?? options?.seedChar === undefined,
      })
    },
    [
      canWriteRows,
      isPublic,
      onPatchRow,
      setAttachmentPickerTarget,
      setEditingCell,
      setFocusedColId,
      setFocusedRowId,
      setImagePickerTarget,
      setRelationPickerTarget,
      setRichTextEditor,
      setSelectOverlay,
      toast,
    ],
  )

  const moveFocusRelative = useCallback(
    (dRow: number, dCol: number) => {
      if (visibleColumns.length === 0 || effectiveTotal <= 0) return
      const curFound = focusedRowId ? findGlobalRowIndex(focusedRowId) : null
      const curRowIdx = curFound ? curFound.globalIndex : Math.max(0, Math.floor(firstRowFloat))
      const curColIdx = Math.max(
        0,
        focusedColId ? visibleColumns.findIndex((c) => c.id === focusedColId) : 0,
      )

      let nextColIdx = curColIdx + dCol
      let nextRowIdx = curRowIdx + dRow
      if (nextColIdx >= visibleColumns.length) {
        nextColIdx = 0
        nextRowIdx += 1
      } else if (nextColIdx < 0) {
        nextColIdx = visibleColumns.length - 1
        nextRowIdx -= 1
      }
      nextRowIdx = Math.max(0, Math.min(effectiveTotal - 1, nextRowIdx))

      const nextCol = visibleColumns[nextColIdx]
      if (nextCol) {
        setFocusedColId(nextCol.id)
        const vp = viewportRef.current
        const metric = columnVisualMetrics[nextColIdx]
        const pinnedW = columnVisualMetrics[0]?.isPinnedFirst
          ? gutterWidth + columnVisualMetrics[0].width
          : gutterWidth
        if (vp && metric && !metric.isPinnedFirst) {
          if (metric.targetLeft - vp.scrollLeft < pinnedW) {
            vp.scrollLeft = Math.max(0, metric.targetLeft - pinnedW)
          } else if (metric.targetLeft + metric.width - vp.scrollLeft > viewportWidth) {
            vp.scrollLeft = metric.targetLeft + metric.width - viewportWidth + 12
          }
        }
      }

      const pageIdx = Math.floor(nextRowIdx / PAGE_LIMIT)
      const targetRow = pageCacheRef.current.get(pageIdx)?.[nextRowIdx % PAGE_LIMIT]
      if (targetRow) {
        setFocusedRowId(targetRow.id)
      }
      if (nextRowIdx < Math.ceil(firstRowFloat) || nextRowIdx >= Math.floor(firstRowFloat + visibleCapacity) - 1) {
        scrollViewportToRowIndex(nextRowIdx)
      }
    },
    [
      columnVisualMetrics,
      effectiveTotal,
      findGlobalRowIndex,
      firstRowFloat,
      focusedColId,
      focusedRowId,
      gutterWidth,
      pageCacheRef,
      scrollViewportToRowIndex,
      setFocusedColId,
      setFocusedRowId,
      viewportRef,
      viewportWidth,
      visibleCapacity,
      visibleColumns,
    ],
  )

  const handleOverlayAfterCommitMove = useCallback(
    (move: OverlayMoveDirection) => {
      if (move === 'down') moveFocusRelative(1, 0)
      else if (move === 'next') moveFocusRelative(0, 1)
      else if (move === 'prev') moveFocusRelative(0, -1)
      gridFrameRef.current?.focus({ preventScroll: true })
    },
    [gridFrameRef, moveFocusRelative],
  )

  function resolveCanvasLocalCoords(event: ReactMouseEvent<HTMLElement>): { vx: number; vy: number } {
    const el = canvasRef.current ?? event.currentTarget
    const rect = el.getBoundingClientRect()
    return {
      vx: event.clientX - rect.left,
      vy: event.clientY - rect.top,
    }
  }

  function reportCursorAtViewportXY(vx: number, vy: number, hit: ReturnType<typeof hitTestTableCanvas>) {
    if (hit.kind === 'empty') {
      onUpdateLocalCursor(undefined)
    } else if (hit.kind === 'gutter' || hit.kind === 'row-checkbox' || hit.kind === 'row-expand' || hit.kind === 'row-resize') {
      const visRow = canvasVisibleRows.find((r) => r.rowIndex === hit.rowIndex)
      onUpdateLocalCursor({
        ...(visRow?.row ? { rowId: visRow.row.id } : {}),
        rowIndex: hit.rowIndex,
        colId: '__gutter__',
        relX: Math.max(0, Math.min(1, vx / Math.max(1, gutterWidth))),
        relY: visRow ? Math.max(0, Math.min(1, (vy - visRow.viewportY) / Math.max(1, visRow.height))) : 0.5,
      })
    } else if ('col' in hit && 'rowIndex' in hit) {
      const visRow = canvasVisibleRows.find((r) => r.rowIndex === hit.rowIndex)
      const colMetric = columnVisualMetrics.find((c) => c.column.id === hit.col.id)
      const sx = colMetric ? columnScreenX(colMetric, scrollLeft, activeColDragVisual) : 0
      const cw = colMetric?.width ?? 160
      onUpdateLocalCursor({
        ...(visRow?.row ? { rowId: visRow.row.id } : {}),
        rowIndex: hit.rowIndex,
        colId: hit.col.id,
        relX: Math.max(0, Math.min(1, (vx - sx) / Math.max(1, cw))),
        relY: visRow ? Math.max(0, Math.min(1, (vy - visRow.viewportY) / Math.max(1, visRow.height))) : 0.5,
      })
    }
  }

  function handleCanvasPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)

    let nextRowIdx: number | null = null
    let nextColId: string | null = null
    if (hit.kind !== 'empty' && hit.kind !== 'col-resize') {
      nextRowIdx = hit.rowIndex
      if ('col' in hit) nextColId = hit.col.id
    }
    if (nextRowIdx !== hoveredRowIndex) setHoveredRowIndex(nextRowIdx)
    if (nextColId !== hoveredColId) setHoveredColId(nextColId)
    const nextTarget = hit.kind === 'empty' ? null : hit
    setHoveredTarget((prev) => (sameCanvasHitTarget(prev, nextTarget) ? prev : nextTarget))
    if (hit.kind !== 'col-resize') {
      reportCursorAtViewportXY(vx, vy, hit)
    }
  }

  function handleStickySurfacePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.target === canvasRef.current) return
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)
    reportCursorAtViewportXY(vx, vy, hit)
  }

  function handleCanvasPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)
    if (hit.kind === 'col-resize') {
      event.preventDefault()
      onStartColumnResizeAtClientX(event.clientX, hit.col, hit.initialWidth)
      return
    }
    if (hit.kind === 'row-resize') {
      event.preventDefault()
      onStartCanvasRowResize(event.clientY, hit.row, hit.rowIndex, hit.initialHeight)
    }
  }

  function handleCanvasClick(event: ReactMouseEvent<HTMLCanvasElement>) {
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)

    if (hit.kind === 'empty' || hit.kind === 'row-resize' || hit.kind === 'col-resize') return

    if (hit.kind === 'row-checkbox') {
      setSelectedRowIds((prev) => {
        const next = new Set(prev)
        if (next.has(hit.row.id)) next.delete(hit.row.id)
        else next.add(hit.row.id)
        return next
      })
      gridFrameRef.current?.focus({ preventScroll: true })
      return
    }

    if (hit.kind === 'row-expand') {
      setFocusedRowId(hit.row.id)
      setDrawerTarget({ tableId: table.id, rowId: hit.row.id })
      return
    }

    if (hit.kind === 'gutter') {
      if (hit.row) setFocusedRowId(hit.row.id)
      gridFrameRef.current?.focus({ preventScroll: true })
      return
    }

    if (hit.kind === 'boolean-toggle') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      const cur = hit.row.cells[hit.col.id] === true
      void onPatchRow(hit.row.id, { [hit.col.id]: !cur }, hit.row.version).catch((caught) =>
        toast.error(errorMessage(caught)),
      )
      gridFrameRef.current?.focus({ preventScroll: true })
      return
    }

    if (hit.kind === 'relation-chip') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      const targetTableId = hit.link.tableId ?? hit.col.config.targetTableId ?? table.id
      if (hit.link.id) {
        setDrawerTarget({ tableId: targetTableId, rowId: hit.link.id })
      }
      return
    }

    if (hit.kind === 'relation-overflow') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      setDrawerTarget({ tableId: table.id, rowId: hit.row.id })
      return
    }

    if (hit.kind === 'image-thumb') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      setLightboxState({
        refs: hit.refs,
        index: hit.thumbIndex,
        columnName: hit.col.name,
        rowId: hit.row.id,
      })
      return
    }

    if (hit.kind === 'attachment-chip' || hit.kind === 'url-link') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      window.open(hit.href, '_blank', 'noopener,noreferrer')
      return
    }

    if (hit.kind === 'cell-action') {
      setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      if (hit.action === 'edit-relation') setRelationPickerTarget({ row: hit.row, col: hit.col })
      else if (hit.action === 'edit-image') setImagePickerTarget({ row: hit.row, col: hit.col })
      else if (hit.action === 'edit-attachment') setAttachmentPickerTarget({ row: hit.row, col: hit.col })
      else if (hit.action === 'edit-multi-select') setSelectOverlay({ rowId: hit.row.id, colId: hit.col.id })
      else if (hit.action === 'edit-long-text') {
        const text = typeof hit.row.cells[hit.col.id] === 'string' ? String(hit.row.cells[hit.col.id]) : ''
        setRichTextEditor({ row: hit.row, col: hit.col, draft: text })
      } else if (hit.action === 'edit-json') {
        const val = hit.row.cells[hit.col.id]
        setRichTextEditor({
          row: hit.row,
          col: hit.col,
          draft: val !== undefined && val !== null ? (typeof val === 'string' ? val : JSON.stringify(val, null, 2)) : '{}',
        })
      }
      return
    }

    if (hit.kind === 'cell') {
      const alreadyFocused = Boolean(hit.row && focusedRowId === hit.row.id && focusedColId === hit.col.id)
      if (hit.row) setFocusedRowId(hit.row.id)
      setFocusedColId(hit.col.id)
      setEditingCell(null)
      if (
        alreadyFocused &&
        hit.row &&
        canWriteRows &&
        (hit.col.type === 'single_select' || hit.col.type === 'multi_select')
      ) {
        setSelectOverlay({ rowId: hit.row.id, colId: hit.col.id })
        return
      }
      setSelectOverlay(null)
      gridFrameRef.current?.focus({ preventScroll: true })
    }
  }

  function handleCanvasDoubleClick(event: ReactMouseEvent<HTMLCanvasElement>) {
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)
    if (hit.kind === 'col-resize') {
      onResetColumnWidth(hit.col)
      return
    }
    if (hit.kind === 'row-resize') {
      onResetSingleRowHeight(hit.row.id)
      return
    }
    if ('row' in hit && hit.row && 'col' in hit) {
      startInlineEdit(hit.row, hit.col)
    }
  }

  function handleCanvasContextMenu(event: ReactMouseEvent<HTMLCanvasElement>) {
    event.preventDefault()
    event.stopPropagation()
    const { vx, vy } = resolveCanvasLocalCoords(event)
    const ctx = canvasRef.current?.getContext('2d')
    const hit = hitTestTableCanvas(vx, vy, canvasRenderParams, textCacheRef.current!, ctx)

    const hitRow: TableRow | undefined = 'row' in hit ? hit.row : undefined
    const hitCol: TableColumn | undefined = 'col' in hit ? hit.col : visibleColumns[0]

    if (hitRow) setFocusedRowId(hitRow.id)
    if (hitCol) setFocusedColId(hitCol.id)
    setEditingCell(null)
    setSelectOverlay(null)

    const entries: TableContextMenuEntry[] = []

    if (hitRow && hitCol) {
      const displayVal = formatCellDisplayText(hitCol, hitRow.cells[hitCol.id], numberFormats[hitCol.id])
      const hasVal = hitRow.cells[hitCol.id] !== undefined && hitRow.cells[hitCol.id] !== null && hitRow.cells[hitCol.id] !== ''

      if (canWriteRows && hitCol.type !== 'lookup') {
        entries.push({
          id: 'ctx-edit-cell',
          label: `编辑「${hitCol.name}」`,
          icon: <Edit3 size={14} />,
          shortcut: 'Enter',
          onSelect: () => startInlineEdit(hitRow, hitCol),
        })
      }
      if (!isPublic) {
        entries.push({
          id: 'ctx-open-drawer',
          label: '展开记录详情',
          icon: <Maximize2 size={14} />,
          onSelect: () => setDrawerTarget({ tableId: table.id, rowId: hitRow.id }),
        })
      }
      if (entries.length > 0) {
        entries.push({ kind: 'divider', id: 'div-cell-clip' })
      }
      entries.push({
        id: 'ctx-copy-cell',
        label: '复制单元格内容',
        icon: <Copy size={14} />,
        shortcut: 'Ctrl+C',
        onSelect: () => {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(displayVal).then(() => toast.success('已复制单元格内容'))
          }
        },
      })
      if (canWriteRows && hitCol.type !== 'lookup' && hitCol.type !== 'relation') {
        entries.push({
          id: 'ctx-paste-cell',
          label: '粘贴到单元格',
          icon: <ClipboardPaste size={14} />,
          shortcut: 'Ctrl+V',
          onSelect: () => {
            if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
              toast.info('请直接使用快捷键 Ctrl+V 粘贴')
              return
            }
            void navigator.clipboard
              .readText()
              .then((txt) => {
                const coerced = txt.trim() === '' ? null : coerceImportedCellValue(hitCol, txt)
                if (coerced === undefined && txt.trim() !== '') {
                  toast.error(`剪贴板内容与列「${hitCol.name}」类型不匹配`)
                  return
                }
                return onPatchRow(hitRow.id, { [hitCol.id]: coerced ?? null }, hitRow.version)
              })
              .catch(() => toast.info('浏览器未授权剪贴板读取，请使用 Ctrl+V 粘贴'))
          },
        })
      }
      if (canWriteRows && hitCol.type !== 'lookup' && hitCol.id !== table.primaryColId && hasVal) {
        entries.push({
          id: 'ctx-clear-cell',
          label: '清空单元格',
          icon: <X size={14} />,
          shortcut: 'Del',
          onSelect: () => {
            void onPatchRow(hitRow.id, { [hitCol.id]: null }, hitRow.version).catch((caught) =>
              toast.error(errorMessage(caught)),
            )
          },
        })
      }
    }

    if (canWriteRows) {
      if (entries.length > 0) entries.push({ kind: 'divider', id: 'div-row-ops' })
      if (hitRow) {
        entries.push({
          id: 'ctx-dup-row',
          label: '复制此行（创建副本）',
          icon: <Copy size={14} />,
          onSelect: () => void onDuplicateRow(hitRow),
        })
      }
      entries.push({
        id: 'ctx-append-row',
        label: '新增一行',
        icon: <Plus size={14} />,
        onSelect: () => void onAppendRow(),
      })
    }

    if (hitRow && customRowHeights[hitRow.id] !== undefined) {
      entries.push({
        id: 'ctx-reset-row-h',
        label: '恢复此行默认高度',
        icon: <RotateCcw size={14} />,
        onSelect: () => onResetSingleRowHeight(hitRow.id),
      })
    }

    if (hitRow && canWriteRows && !isPublic) {
      entries.push({ kind: 'divider', id: 'div-row-danger' })
      const multiSelected = selectedRowIds.has(hitRow.id) && selectedRowIds.size > 1
      entries.push({
        id: 'ctx-delete-row',
        label: multiSelected ? `删除已选的 ${selectedRowIds.size} 行` : '删除此行',
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => {
          if (!multiSelected) {
            setSelectedRowIds(new Set([hitRow.id]))
          }
          setDeleteRowsOpen(true)
        },
      })
    }

    if (entries.length === 0) return
    const rowIdxLabel = 'rowIndex' in hit && typeof hit.rowIndex === 'number' ? `第 ${hit.rowIndex + 1} 行` : undefined
    const headerLabel = rowIdxLabel && hitCol ? `${rowIdxLabel} · ${hitCol.name}` : rowIdxLabel
    setContextMenu({
      clientX: event.clientX,
      clientY: event.clientY,
      headerLabel,
      entries,
    })
  }

  function handleGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (editingCell || selectOverlay) return
    const targetTag = (event.target as HTMLElement | null)?.tagName
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') return
    if (event.target !== gridFrameRef.current && (event.target as HTMLElement | null)?.closest('button, .data-table-popover')) {
      return
    }

    const found = focusedRowId ? findGlobalRowIndex(focusedRowId) : null
    const activeRow = found?.row
    const activeCol = focusedColId ? visibleColumns.find((c) => c.id === focusedColId) : visibleColumns[0]

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocusRelative(1, 0)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocusRelative(-1, 0)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveFocusRelative(0, 1)
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveFocusRelative(0, -1)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      moveFocusRelative(0, event.shiftKey ? -1 : 1)
      return
    }
    if ((event.key === 'Enter' || event.key === 'F2') && activeRow && activeCol) {
      event.preventDefault()
      startInlineEdit(activeRow, activeCol)
      return
    }
    if (event.key === ' ' && activeRow && activeCol && canWriteRows) {
      if (activeCol.type === 'boolean' || activeCol.type === 'single_select' || activeCol.type === 'multi_select') {
        event.preventDefault()
        startInlineEdit(activeRow, activeCol)
        return
      }
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && activeRow && activeCol && canWriteRows) {
      if (activeCol.type !== 'lookup' && activeCol.id !== table.primaryColId) {
        event.preventDefault()
        void onPatchRow(activeRow.id, { [activeCol.id]: null }, activeRow.version).catch((caught) =>
          toast.error(errorMessage(caught)),
        )
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && activeRow && activeCol) {
      const text = formatCellDisplayText(activeCol, activeRow.cells[activeCol.id], numberFormats[activeCol.id])
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        event.preventDefault()
        void navigator.clipboard.writeText(text)
      }
      return
    }
    if (
      canWriteRows &&
      activeRow &&
      activeCol &&
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      ['primary_text', 'text', 'long_text', 'number', 'url', 'email'].includes(activeCol.type)
    ) {
      if (activeCol.type === 'number' && !/^[0-9.-]$/.test(event.key)) return
      event.preventDefault()
      startInlineEdit(activeRow, activeCol, { seedChar: event.key, selectAll: false })
    }
  }

  function handleGridPaste(event: ReactClipboardEvent<HTMLDivElement>) {
    if (editingCell || selectOverlay || !canWriteRows) return
    const targetTag = (event.target as HTMLElement | null)?.tagName
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA') return
    const found = focusedRowId ? findGlobalRowIndex(focusedRowId) : null
    const activeRow = found?.row
    const activeCol = focusedColId ? visibleColumns.find((c) => c.id === focusedColId) : undefined
    if (!activeRow || !activeCol || activeCol.type === 'lookup' || activeCol.type === 'relation') return

    const pasted = event.clipboardData?.getData('text/plain')
    if (pasted === undefined) return
    event.preventDefault()
    const coerced = pasted.trim() === '' ? null : coerceImportedCellValue(activeCol, pasted)
    if (coerced === undefined && pasted.trim() !== '') {
      toast.error(`粘贴内容与列「${activeCol.name}」类型不匹配`)
      return
    }
    void onPatchRow(activeRow.id, { [activeCol.id]: coerced ?? null }, activeRow.version).catch((caught) =>
      toast.error(errorMessage(caught)),
    )
  }

  return {
    handleOverlayAfterCommitMove,
    handleCanvasPointerMove,
    handleStickySurfacePointerMove,
    handleCanvasPointerDown,
    handleCanvasClick,
    handleCanvasDoubleClick,
    handleCanvasContextMenu,
    handleGridKeyDown,
    handleGridPaste,
  }
}
