import { useCallback, useId, useRef, useState } from 'react'
import type { TableColumn, TablePresenceViewer, TableRow, TableSummary } from '@/table-contract'
import type { CanvasCursorMotion, CanvasHitTarget, CellFlashPulse } from '@/table-canvas-engine'
import type { TableRowDrawerHandle } from '@/table-row-drawer'
import { DEFAULT_ROW_HEIGHT } from '@/table-layout-helpers'
import { useShareTableFocus } from '@/table-presence-bar'
import type {
  CellTargetState,
  ContextMenuState,
  EditingCellState,
  LightboxState,
  RichTextEditorState,
  ScrollGeometry,
  SelectOverlayState,
} from './types'

export function useTableUiState(initialTable: TableSummary) {
  const pageCacheRef = useRef<Map<number, TableRow[]>>(new Map())
  const rowLocationMapRef = useRef<Map<string, { pageIndex: number; index: number }>>(new Map())
  const pageEndCursorsRef = useRef<Map<number, string>>(new Map())
  const inFlightPagesRef = useRef<Set<number>>(new Set())
  const jumpFetchTimerRef = useRef<number | null>(null)
  const scrollBadgeTimerRef = useRef<number | null>(null)
  const remoteReloadTimerRef = useRef<number | null>(null)
  const remoteReloadFirstQueuedAtRef = useRef<number | null>(null)
  const windowAbortRef = useRef<AbortController | null>(null)
  const minRevisionRef = useRef<number>(0)
  const currentCenterPageRef = useRef<number>(0)
  const visiblePageRangeRef = useRef<{ first: number; last: number }>({ first: 0, last: 0 })
  const programmaticScrollTopRef = useRef<number | null>(null)
  const sparseDeltaRef = useRef<number>(0)
  const cellFlashesRef = useRef<Map<string, CellFlashPulse>>(new Map())
  const cursorMotionRef = useRef(new Map<string, CanvasCursorMotion>())
  const gridFrameRef = useRef<HTMLDivElement>(null)
  const theadWrapRef = useRef<HTMLDivElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const toolbarPopoverRef = useRef<HTMLDivElement>(null)
  const filterBtnRef = useRef<HTMLSpanElement>(null)
  const sortBtnRef = useRef<HTMLSpanElement>(null)
  const columnsBtnRef = useRef<HTMLSpanElement>(null)
  const rowHeightBtnRef = useRef<HTMLSpanElement>(null)
  const drawerRef = useRef<TableRowDrawerHandle>(null)
  const overlayFrameRef = useRef<number | null>(null)
  const paintOverlayRef = useRef<(() => void) | null>(null)
  const viewersBridgeRef = useRef<TablePresenceViewer[]>([])
  const reloadRowsBridgeRef = useRef<(explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>>(
    async () => {},
  )

  const requestOverlayDraw = useCallback(() => {
    if (overlayFrameRef.current !== null || !paintOverlayRef.current) return
    overlayFrameRef.current = window.requestAnimationFrame(() => {
      overlayFrameRef.current = null
      paintOverlayRef.current?.()
    })
  }, [])

  const [scrollTop, setScrollTop] = useState(0)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(960)
  const [viewportHeight, setViewportHeight] = useState(540)
  const scrollGeometryRef = useRef<ScrollGeometry>({
    isScaledScroll: false,
    virtualHeight: 0,
    effectiveTotal: initialTable.rowEstimate,
    maxScrollTop: 0,
    maxFirstRowFloat: 0,
    firstRowFloat: 0,
    viewportHeight: 540,
    baseRowHeight: initialTable.defaultRowHeight || DEFAULT_ROW_HEIGHT,
  })

  const [filterOpen, setFilterOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false)
  const [rowHeightPopoverOpen, setRowHeightPopoverOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [hoveredRowIndex, setHoveredRowIndex] = useState<number | null>(null)
  const [hoveredColId, setHoveredColId] = useState<string | null>(null)
  const [hoveredTarget, setHoveredTarget] = useState<CanvasHitTarget | null>(null)
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set())
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null)
  const [focusedColId, setFocusedColId] = useState<string | null>(null)
  const [jumpHighlightRowId, setJumpHighlightRowId] = useState<string | null>(null)
  const [editingCell, setEditingCell] = useState<EditingCellState | null>(null)
  const [selectOverlay, setSelectOverlay] = useState<SelectOverlayState | null>(null)
  const [richTextEditor, setRichTextEditor] = useState<RichTextEditorState | null>(null)
  const [relationPickerTarget, setRelationPickerTarget] = useState<CellTargetState | null>(null)
  const [attachmentPickerTarget, setAttachmentPickerTarget] = useState<CellTargetState | null>(null)
  const [imagePickerTarget, setImagePickerTarget] = useState<CellTargetState | null>(null)
  const [lightboxState, setLightboxState] = useState<LightboxState | null>(null)
  const [drawerTarget, setDrawerTarget] = useState<{ tableId: string; rowId: string } | null>(null)
  const [drawerRefreshKey, setDrawerRefreshKey] = useState(0)
  const [columnModal, setColumnModal] = useState<{ existing?: TableColumn; insertOrd?: number } | null>(null)
  const [deleteColumnTarget, setDeleteColumnTarget] = useState<TableColumn | null>(null)
  const [deleteRowsOpen, setDeleteRowsOpen] = useState(false)
  const [csvImportOpen, setCsvImportOpen] = useState(false)
  const [shareModalOpen, setShareModalOpen] = useState(false)
  const [renameTableOpen, setRenameTableOpen] = useState(false)
  const [renameTableName, setRenameTableName] = useState(initialTable.name)
  const [renameTableDesc, setRenameTableDesc] = useState(initialTable.description)
  const [deleteTableOpen, setDeleteTableOpen] = useState(false)
  const [shareFocus, setShareFocus] = useShareTableFocus()
  const renameFormId = useId()

  const resetUiForTable = useCallback(() => {
    pageCacheRef.current.clear()
    rowLocationMapRef.current.clear()
    pageEndCursorsRef.current.clear()
    inFlightPagesRef.current.clear()
    setFilterOpen(false)
    setSortOpen(false)
    setColumnsPopoverOpen(false)
    setRowHeightPopoverOpen(false)
    setSelectedRowIds(new Set())
    setEditingCell(null)
    setSelectOverlay(null)
    setContextMenu(null)
    cellFlashesRef.current.clear()
    cursorMotionRef.current.clear()
    setFocusedRowId(null)
    setFocusedColId(null)
    setHoveredRowIndex(null)
    setHoveredColId(null)
    setHoveredTarget(null)
    setImagePickerTarget(null)
    setLightboxState(null)
    setDrawerTarget(null)
    if (remoteReloadTimerRef.current !== null) {
      window.clearTimeout(remoteReloadTimerRef.current)
      remoteReloadTimerRef.current = null
    }
    remoteReloadFirstQueuedAtRef.current = null
    windowAbortRef.current?.abort()
    windowAbortRef.current = null
    setScrollTop(0)
    setScrollLeft(0)
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0
      viewportRef.current.scrollLeft = 0
    }
    if (theadWrapRef.current) {
      theadWrapRef.current.scrollLeft = 0
    }
    minRevisionRef.current = 0
  }, [])

  const handleToggleFilterOpen = useCallback(() => {
    setSortOpen(false)
    setColumnsPopoverOpen(false)
    setRowHeightPopoverOpen(false)
    setFilterOpen((open) => !open)
  }, [])
  const handleToggleSortOpen = useCallback(() => {
    setFilterOpen(false)
    setColumnsPopoverOpen(false)
    setRowHeightPopoverOpen(false)
    setSortOpen((open) => !open)
  }, [])
  const handleToggleColumnsOpen = useCallback(() => {
    setFilterOpen(false)
    setSortOpen(false)
    setRowHeightPopoverOpen(false)
    setColumnsPopoverOpen((open) => !open)
  }, [])
  const handleToggleRowHeightOpen = useCallback(() => {
    setFilterOpen(false)
    setSortOpen(false)
    setColumnsPopoverOpen(false)
    setRowHeightPopoverOpen((open) => !open)
  }, [])

  return {
    pageCacheRef, rowLocationMapRef, pageEndCursorsRef, inFlightPagesRef,
    jumpFetchTimerRef, scrollBadgeTimerRef, remoteReloadTimerRef, remoteReloadFirstQueuedAtRef,
    windowAbortRef, minRevisionRef, currentCenterPageRef, visiblePageRangeRef,
    programmaticScrollTopRef, sparseDeltaRef, cellFlashesRef, cursorMotionRef,
    gridFrameRef, theadWrapRef, viewportRef, toolbarPopoverRef,
    filterBtnRef, sortBtnRef, columnsBtnRef, rowHeightBtnRef, drawerRef,
    overlayFrameRef, paintOverlayRef, viewersBridgeRef, reloadRowsBridgeRef,
    requestOverlayDraw,
    scrollTop, setScrollTop, scrollLeft, setScrollLeft,
    viewportWidth, setViewportWidth, viewportHeight, setViewportHeight, scrollGeometryRef,
    filterOpen, setFilterOpen, sortOpen, setSortOpen,
    columnsPopoverOpen, setColumnsPopoverOpen, rowHeightPopoverOpen, setRowHeightPopoverOpen,
    contextMenu, setContextMenu,
    hoveredRowIndex, setHoveredRowIndex, hoveredColId, setHoveredColId, hoveredTarget, setHoveredTarget,
    selectedRowIds, setSelectedRowIds, focusedRowId, setFocusedRowId, focusedColId, setFocusedColId,
    jumpHighlightRowId, setJumpHighlightRowId,
    editingCell, setEditingCell, selectOverlay, setSelectOverlay,
    richTextEditor, setRichTextEditor, relationPickerTarget, setRelationPickerTarget,
    attachmentPickerTarget, setAttachmentPickerTarget, imagePickerTarget, setImagePickerTarget,
    lightboxState, setLightboxState, drawerTarget, setDrawerTarget, drawerRefreshKey, setDrawerRefreshKey,
    columnModal, setColumnModal, deleteColumnTarget, setDeleteColumnTarget,
    deleteRowsOpen, setDeleteRowsOpen, csvImportOpen, setCsvImportOpen,
    shareModalOpen, setShareModalOpen, renameTableOpen, setRenameTableOpen,
    renameTableName, setRenameTableName, renameTableDesc, setRenameTableDesc,
    deleteTableOpen, setDeleteTableOpen, shareFocus, setShareFocus, renameFormId,
    resetUiForTable,
    handleToggleFilterOpen, handleToggleSortOpen, handleToggleColumnsOpen, handleToggleRowHeightOpen,
  }
}
