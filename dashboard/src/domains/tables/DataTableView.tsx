import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Edit3, Loader2, Trash2 } from 'lucide-react'
import { columnSupportsSort, operatorsForColumnType } from '@/table-contract'
import type { TableNumberFormat, TablePermissions, TableSummary } from '@/table-contract'
import { Notice } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import { useToast } from '@/toast'
import { TableGalleryView } from '@/table-gallery-view'
import { useTableCollab } from '@/use-table-collab'
import '@/data-table.css'
import type { DataTableViewProps } from './types'
import { readStoredNumberFormats } from './table-view-helpers'
import { useTableUiState } from './use-table-ui-state'
import { useTableLayoutState } from './use-table-layout-state'
import { useTableDataSource } from './use-table-data-source'
import { useTableVirtualViewport } from './use-table-virtual-viewport'
import { useTableMutations } from './use-table-mutations'
import { TableHeaderBar } from './TableHeaderBar'
import { TableFilterSortPopovers } from './TableFilterSortPopovers'
import { TableCanvasViewport } from './TableCanvasViewport'
import { TableModalsAndDrawer } from './TableModalsAndDrawer'

const EMPTY_TABLES: readonly TableSummary[] = []
const EMPTY_MEMBERS: readonly NonNullable<DataTableViewProps['projectMembers']>[number][] = []

export const DataTableView = memo(function DataTableView({
  api,
  table: initialTable,
  permissions: initialPermissions,
  availableTables = EMPTY_TABLES,
  projectMembers = EMPTY_MEMBERS,
  currentUserId,
  active = true,
  publicShare,
  hideHeader = false,
  hidePresenceBar = false,
  onTableChanged,
  onTableDeleted,
  onOpenDrawer,
  onNavigateToTable,
  onBatchRun,
}: DataTableViewProps) {
  const toast = useToast()
  const isPublic = Boolean(publicShare)
  const isSnapshot = Boolean(publicShare?.isSnapshot)
  const actorStorageKey = publicShare ? `public:${publicShare.visitorId}` : currentUserId || 'anon'
  const selfViewerId = publicShare ? `public:${publicShare.visitorId}` : currentUserId

  const [table, setTable] = useState<TableSummary>(initialTable)
  const [permissions, setPermissions] = useState<TablePermissions>(
    initialPermissions ?? {
      canWriteRows: !publicShare?.readOnly,
      canManageSchema: !isPublic,
      canShare: !isPublic,
    },
  )
  const canWriteRows = isPublic ? !publicShare?.readOnly && !isSnapshot : permissions.canWriteRows
  const canManageSchema = !isPublic && permissions.canManageSchema
  const canShare = !isPublic && permissions.canShare
  const [numberFormats, setNumberFormats] = useState<Record<string, TableNumberFormat>>(() =>
    readStoredNumberFormats(initialTable.id),
  )
  const [effectiveTotalState, setEffectiveTotalState] = useState(initialTable.rowEstimate)

  const ui = useTableUiState(initialTable)
  const { resetUiForTable } = ui

  const layout = useTableLayoutState({
    api, table, setTable, initialTableId: initialTable.id, actorStorageKey, canManageSchema,
    viewportWidth: ui.viewportWidth, scrollLeft: ui.scrollLeft, setScrollLeft: ui.setScrollLeft,
    effectiveTotal: effectiveTotalState, viewportRef: ui.viewportRef, theadWrapRef: ui.theadWrapRef,
    reloadRowsRef: ui.reloadRowsBridgeRef, onTableChanged,
    setContextMenu: ui.setContextMenu, setEditingCell: ui.setEditingCell,
    setSelectOverlay: ui.setSelectOverlay, setRowHeightPopoverOpen: ui.setRowHeightPopoverOpen,
    toast,
  })
  const { resetLayoutForTable } = layout

  const dataSource = useTableDataSource({
    api, table, setTable, initialTable, initialPermissions, setPermissions,
    active, isPublic, isSnapshot, publicShare, selfViewerId,
    selectColumnsRef: layout.selectColumnsRef, omittedColsInCacheRef: layout.omittedColsInCacheRef,
    pageCacheRef: ui.pageCacheRef, rowLocationMapRef: ui.rowLocationMapRef,
    pageEndCursorsRef: ui.pageEndCursorsRef, inFlightPagesRef: ui.inFlightPagesRef,
    jumpFetchTimerRef: ui.jumpFetchTimerRef, remoteReloadTimerRef: ui.remoteReloadTimerRef,
    remoteReloadFirstQueuedAtRef: ui.remoteReloadFirstQueuedAtRef, windowAbortRef: ui.windowAbortRef,
    minRevisionRef: ui.minRevisionRef, currentCenterPageRef: ui.currentCenterPageRef,
    visiblePageRangeRef: ui.visiblePageRangeRef, programmaticScrollTopRef: ui.programmaticScrollTopRef,
    sparseDeltaRef: ui.sparseDeltaRef, scrollGeometryRef: ui.scrollGeometryRef,
    viewportRef: ui.viewportRef, cellFlashesRef: ui.cellFlashesRef,
    drawerRef: ui.drawerRef, drawerTarget: ui.drawerTarget,
    setDrawerRefreshKey: ui.setDrawerRefreshKey, setScrollTop: ui.setScrollTop,
    setFilterOpen: ui.setFilterOpen, setSortOpen: ui.setSortOpen,
    requestOverlayDraw: ui.requestOverlayDraw, onTableChanged, toast,
  })
  const { resetQueryStateForTable } = dataSource
  ui.reloadRowsBridgeRef.current = dataSource.reloadRows

  const viewport = useTableVirtualViewport({
    active, loading: dataSource.loading, total: dataSource.total,
    baseRowHeight: layout.baseRowHeight, customRowHeights: layout.customRowHeights,
    rowIndicesMap: layout.rowIndicesMap, cacheVersion: dataSource.cacheVersion,
    pageCacheRef: ui.pageCacheRef, pageEndCursorsRef: ui.pageEndCursorsRef,
    inFlightPagesRef: ui.inFlightPagesRef, jumpFetchTimerRef: ui.jumpFetchTimerRef,
    scrollBadgeTimerRef: ui.scrollBadgeTimerRef, scrollGeometryRef: ui.scrollGeometryRef,
    currentCenterPageRef: ui.currentCenterPageRef, visiblePageRangeRef: ui.visiblePageRangeRef,
    programmaticScrollTopRef: ui.programmaticScrollTopRef, sparseDeltaRef: ui.sparseDeltaRef,
    viewportRef: ui.viewportRef, theadWrapRef: ui.theadWrapRef,
    scrollTop: ui.scrollTop, setScrollTop: ui.setScrollTop,
    scrollLeft: ui.scrollLeft, setScrollLeft: ui.setScrollLeft,
    viewportWidth: ui.viewportWidth, setViewportWidth: ui.setViewportWidth,
    viewportHeight: ui.viewportHeight, setViewportHeight: ui.setViewportHeight,
    fetchWindowPage: dataSource.fetchWindowPage, findGlobalRowIndex: dataSource.findGlobalRowIndex,
    setFocusedRowId: ui.setFocusedRowId, setJumpHighlightRowId: ui.setJumpHighlightRowId, toast,
  })

  if (effectiveTotalState !== viewport.effectiveTotal) {
    setEffectiveTotalState(viewport.effectiveTotal)
  }

  const mutations = useTableMutations({
    api, table, setTable, canWriteRows, canManageSchema, isPublic, publicShare,
    total: dataSource.total, setTotal: dataSource.setTotal, setTotalExact: dataSource.setTotalExact,
    setError: dataSource.setError, setCacheVersion: dataSource.setCacheVersion,
    cachedRows: dataSource.cachedRows, visibleColumns: layout.visibleColumns,
    effectiveHiddenIds: layout.effectiveHiddenIds, numberFormats,
    appliedFilter: dataSource.appliedFilter, setAppliedFilter: dataSource.setAppliedFilter,
    setAppliedSort: dataSource.setAppliedSort, debouncedSearch: dataSource.debouncedSearch,
    baseRowHeight: layout.baseRowHeight, viewportHeight: ui.viewportHeight,
    selectedRowIds: ui.selectedRowIds, setSelectedRowIds: ui.setSelectedRowIds,
    renameTableName: ui.renameTableName, renameTableDesc: ui.renameTableDesc,
    setRenameTableOpen: ui.setRenameTableOpen, setDeleteTableOpen: ui.setDeleteTableOpen,
    setDeleteColumnTarget: ui.setDeleteColumnTarget, setDeleteRowsOpen: ui.setDeleteRowsOpen,
    setEditingCell: ui.setEditingCell, setFocusedRowId: ui.setFocusedRowId,
    setFocusedColId: ui.setFocusedColId, setJumpHighlightRowId: ui.setJumpHighlightRowId,
    setDrawerTarget: ui.setDrawerTarget, setScrollTop: ui.setScrollTop,
    viewportRef: ui.viewportRef, pageCacheRef: ui.pageCacheRef,
    rowLocationMapRef: ui.rowLocationMapRef, pageEndCursorsRef: ui.pageEndCursorsRef,
    inFlightPagesRef: ui.inFlightPagesRef, minRevisionRef: ui.minRevisionRef,
    cellFlashesRef: ui.cellFlashesRef, scalarPatchColumnsRef: dataSource.scalarPatchColumnsRef,
    viewersRef: ui.viewersBridgeRef, reloadRowsRef: dataSource.reloadRowsRef,
    executeQuery: dataSource.executeQuery, putCachedPage: dataSource.putCachedPage,
    reloadRows: dataSource.reloadRows, findGlobalRowIndex: dataSource.findGlobalRowIndex,
    requestOverlayDraw: ui.requestOverlayDraw, onTableChanged, onTableDeleted, toast,
  })
  const { resetMutationsForTable, rowPatchQueueRef } = mutations

  useEffect(() => {
    setTable(initialTable)
    setPermissions(
      initialPermissions ?? {
        canWriteRows: !publicShare?.readOnly,
        canManageSchema: !isPublic,
        canShare: !isPublic,
      },
    )
    resetLayoutForTable(initialTable.id, actorStorageKey)
    resetUiForTable()
    resetQueryStateForTable(initialTable.rowEstimate)
    resetMutationsForTable()
    setNumberFormats(readStoredNumberFormats(initialTable.id))
  }, [initialTable.id, resetLayoutForTable, resetMutationsForTable, resetQueryStateForTable, resetUiForTable])

  const { jumpFetchTimerRef, scrollBadgeTimerRef, remoteReloadTimerRef, windowAbortRef } = ui
  useEffect(() => {
    return () => {
      rowPatchQueueRef.current = { draining: false, pending: new Map() }
      if (jumpFetchTimerRef.current !== null) window.clearTimeout(jumpFetchTimerRef.current)
      if (scrollBadgeTimerRef.current !== null) window.clearTimeout(scrollBadgeTimerRef.current)
      if (remoteReloadTimerRef.current !== null) window.clearTimeout(remoteReloadTimerRef.current)
      windowAbortRef.current?.abort()
    }
  }, [jumpFetchTimerRef, remoteReloadTimerRef, rowPatchQueueRef, scrollBadgeTimerRef, windowAbortRef])

  const columns = layout.orderedColumns
  const filterableColumns = useMemo(
    () => columns.filter((col) => operatorsForColumnType(col.type).length > 0),
    [columns],
  )
  const sortableColumns = useMemo(() => columns.filter((col) => columnSupportsSort(col)), [columns])

  const { findGlobalRowIndex } = dataSource
  const rowLabelForId = useCallback(
    (rowId: string) => {
      void dataSource.cacheVersion
      const found = findGlobalRowIndex(rowId)
      if (!found) return undefined
      const title = found.row.cells[table.primaryColId]
      return typeof title === 'string' && title.trim() ? `第 ${found.globalIndex + 1} 行 · ${title}` : `第 ${found.globalIndex + 1} 行`
    },
    [dataSource.cacheVersion, findGlobalRowIndex, table.primaryColId],
  )
  const colLabelForId = useCallback((colId: string) => columns.find((c) => c.id === colId)?.name, [columns])

  const { viewers, viewersRef, updateLocalCursor } = useTableCollab({
    api,
    tableId: table.id,
    active,
    shareFocus: ui.shareFocus,
    focusedRowId: ui.focusedRowId,
    focusedColId: ui.focusedColId,
    editing: Boolean(ui.editingCell || ui.selectOverlay || ui.richTextEditor || ui.relationPickerTarget || ui.imagePickerTarget || ui.attachmentPickerTarget),
    viewportFirstRow: Math.max(0, Math.floor(viewport.firstRowFloat)),
    publicShare: publicShare
      ? {
          shareToken: publicShare.shareToken,
          viewToken: publicShare.viewToken,
          visitorId: publicShare.visitorId,
          visitorName: publicShare.visitorName,
          isSnapshot: publicShare.isSnapshot,
          onExpired: publicShare.onExpired,
          onViewersChange: publicShare.onViewersChange,
        }
      : undefined,
    onRemoteMutation: dataSource.handleRemoteMutation,
    onWelcomeRevision: dataSource.handleWelcomeRevision,
    onOverlayPresenceChange: ui.requestOverlayDraw,
  })
  ui.viewersBridgeRef.current = viewers

  const presenceCallbacksRef = useRef({
    rowLabelForId,
    colLabelForId,
    handleJumpToRow: viewport.handleJumpToRow,
    handleJumpToRowIndex: viewport.handleJumpToRowIndex,
  })
  presenceCallbacksRef.current = {
    rowLabelForId,
    colLabelForId,
    handleJumpToRow: viewport.handleJumpToRow,
    handleJumpToRowIndex: viewport.handleJumpToRowIndex,
  }

  useEffect(() => {
    const reg = publicShare?.onRegisterPresenceActions
    if (!reg) return
    reg({
      rowLabelForId: (rowId: string) => presenceCallbacksRef.current.rowLabelForId(rowId),
      colLabelForId: (colId: string) => presenceCallbacksRef.current.colLabelForId(colId),
      jumpToRow: (rowId: string) => presenceCallbacksRef.current.handleJumpToRow(rowId),
      jumpToRowIndex: (rowIndex: number) => presenceCallbacksRef.current.handleJumpToRowIndex(rowIndex),
    })
    return () => { reg(null) }
  }, [publicShare?.onRegisterPresenceActions])

  const { setRenameTableName, setRenameTableDesc, setRenameTableOpen, setDeleteTableOpen, setShareModalOpen, setCsvImportOpen, setDeleteRowsOpen } = ui
  const tableActionItems = useMemo<ActionMenuItem[]>(() => {
    if (!canManageSchema) return []
    return [
      {
        id: 'rename-table',
        label: '重命名 / 编辑说明',
        icon: <Edit3 size={14} />,
        onSelect: () => {
          setRenameTableName(table.name)
          setRenameTableDesc(table.description)
          setRenameTableOpen(true)
        },
      },
      {
        id: 'delete-table',
        label: '删除表格',
        icon: <Trash2 size={14} />,
        danger: true,
        onSelect: () => setDeleteTableOpen(true),
      },
    ]
  }, [canManageSchema, setDeleteTableOpen, setRenameTableDesc, setRenameTableName, setRenameTableOpen, table.description, table.name])

  const allLoadedSelected = dataSource.cachedRows.length > 0 && ui.selectedRowIds.size === dataSource.cachedRows.length
  const savingCellCount = Object.keys(mutations.savingCells).length

  const { reloadRows, setQuickSearch, setDebouncedSearch, clearAllFilters } = dataSource
  const { handleAppendRow } = mutations
  const { setGalleryCoverColumnId, setGalleryCompareColumnId, setGalleryImageFit, galleryCompareColumnId, galleryImageFit } = layout

  const handleReload = useCallback(() => { void reloadRows() }, [reloadRows])
  const handleOpenShareModal = useCallback(() => setShareModalOpen(true), [setShareModalOpen])
  const handleOpenCsvImport = useCallback(() => setCsvImportOpen(true), [setCsvImportOpen])
  const handleAppendRowClick = useCallback(() => { void handleAppendRow() }, [handleAppendRow])
  const handleOpenDeleteRows = useCallback(() => setDeleteRowsOpen(true), [setDeleteRowsOpen])
  const handleClearQuickSearch = useCallback(() => {
    setQuickSearch('')
    setDebouncedSearch('')
  }, [setDebouncedSearch, setQuickSearch])
  const handleClearAllFiltersAndSearch = useCallback(() => {
    setQuickSearch('')
    setDebouncedSearch('')
    clearAllFilters()
  }, [clearAllFilters, setDebouncedSearch, setQuickSearch])
  const handleChangeGalleryCoverCol = useCallback((colId: string) => {
    setGalleryCoverColumnId(colId)
    if (galleryCompareColumnId === colId) setGalleryCompareColumnId(undefined)
  }, [galleryCompareColumnId, setGalleryCompareColumnId, setGalleryCoverColumnId])
  const handleToggleGalleryImageFit = useCallback(() => {
    setGalleryImageFit(galleryImageFit === 'cover' ? 'contain' : 'cover')
  }, [galleryImageFit, setGalleryImageFit])

  return (
    <section
      className="data-table-shell"
      aria-label={`数据表格 · ${table.name}`}
      data-saving-count={savingCellCount > 0 ? savingCellCount : undefined}
    >
      <TableHeaderBar
        table={table} hideHeader={hideHeader} hidePresenceBar={hidePresenceBar}
        isPublic={isPublic} isSnapshot={isSnapshot} canWriteRows={canWriteRows} canShare={canShare}
        loading={dataSource.loading} mutating={mutations.mutating} cachedRowCount={dataSource.cachedRows.length}
        viewMode={layout.viewMode} onSwitchViewMode={layout.handleSwitchViewMode}
        onOpenDrawer={onOpenDrawer} onReload={handleReload} onOpenShareModal={handleOpenShareModal}
        onOpenCsvImport={handleOpenCsvImport} onExportCsv={mutations.handleExportCsv}
        onBatchRun={onBatchRun} onAppendRow={handleAppendRowClick} tableActionItems={tableActionItems}
        viewers={viewers} selfViewerId={selfViewerId} shareFocus={ui.shareFocus}
        onShareFocusChange={ui.setShareFocus} rowLabelForId={rowLabelForId} colLabelForId={colLabelForId}
        onJumpToRow={viewport.handleJumpToRow} onJumpToRowIndex={viewport.handleJumpToRowIndex}
        quickSearch={dataSource.quickSearch} onQuickSearchChange={setQuickSearch}
        onClearQuickSearch={handleClearQuickSearch} filterBtnRef={ui.filterBtnRef}
        sortBtnRef={ui.sortBtnRef} columnsBtnRef={ui.columnsBtnRef} rowHeightBtnRef={ui.rowHeightBtnRef}
        filterOpen={ui.filterOpen} sortOpen={ui.sortOpen} columnsPopoverOpen={ui.columnsPopoverOpen}
        rowHeightPopoverOpen={ui.rowHeightPopoverOpen} onToggleFilterOpen={ui.handleToggleFilterOpen}
        onToggleSortOpen={ui.handleToggleSortOpen} onToggleColumnsOpen={ui.handleToggleColumnsOpen}
        onToggleRowHeightOpen={ui.handleToggleRowHeightOpen} appliedFilter={dataSource.appliedFilter}
        appliedSort={dataSource.appliedSort} effectiveHiddenCount={layout.effectiveHiddenIds.size}
        visibleColumnCount={layout.visibleColumns.length} totalColumnCount={columns.length}
        baseRowHeight={layout.baseRowHeight} customRowCount={layout.customRowCount}
        selectedRowCount={ui.selectedRowIds.size} onOpenDeleteRows={handleOpenDeleteRows}
        galleryImageColumns={layout.galleryImageColumns} activeGalleryCoverCol={layout.activeGalleryCoverCol}
        galleryCompareCandidates={layout.galleryCompareCandidates} activeGalleryCompareCol={layout.activeGalleryCompareCol}
        showGalleryCompare={layout.showGalleryCompare} galleryCompareColumnId={layout.galleryCompareColumnId}
        galleryCardSize={layout.galleryCardSize} galleryImageFit={layout.galleryImageFit}
        onChangeGalleryCoverCol={handleChangeGalleryCoverCol} onToggleGalleryCompare={layout.setGalleryCompare}
        onChangeGalleryCompareCol={layout.setGalleryCompareColumnId}
        onToggleGalleryImageFit={handleToggleGalleryImageFit} onChangeGalleryCardSize={layout.setGalleryCardSize}
      />

      {dataSource.error ? (
        <div className="data-table-feedback"><Notice tone="error">{dataSource.error}</Notice></div>
      ) : null}

      {layout.viewMode === 'gallery' ? (
        <TableGalleryView
          origin={api.origin} table={table} rows={dataSource.cachedRows}
          visibleColumns={layout.visibleColumns} allColumns={layout.orderedColumns}
          numberFormats={numberFormats} effectiveTotal={viewport.effectiveTotal}
          loading={dataSource.loading} loadingMore={dataSource.galleryLoadingMore}
          hasActiveFilters={dataSource.hasActiveFilter} canWriteRows={canWriteRows} isPublic={isPublic}
          publicScopeBase={publicShare ? { shareToken: publicShare.shareToken, viewToken: publicShare.viewToken, visitorId: publicShare.visitorId } : undefined}
          selectedRowIds={ui.selectedRowIds} coverCol={layout.activeGalleryCoverCol}
          compareCol={layout.activeGalleryCompareCol} showCompare={layout.showGalleryCompare}
          cardSize={layout.galleryCardSize} imageFit={layout.galleryImageFit}
          onToggleRowSelect={(rowId, checked) => {
            ui.setSelectedRowIds((prev) => {
              const next = new Set(prev)
              if (checked) next.add(rowId)
              else next.delete(rowId)
              return next
            })
          }}
          onOpenRowDrawer={(rowId) => ui.setDrawerTarget({ tableId: table.id, rowId })}
          onOpenLightbox={(payload) => ui.setLightboxState(payload)}
          onLoadMore={() => void dataSource.handleLoadMoreGalleryRows()}
          onAppendRow={canWriteRows ? handleAppendRowClick : undefined}
        />
      ) : (
        <TableCanvasViewport
          apiOrigin={api.origin} table={table} publicShare={publicShare} isPublic={isPublic}
          isSnapshot={isSnapshot} canWriteRows={canWriteRows} canManageSchema={canManageSchema}
          loading={dataSource.loading} mutating={mutations.mutating} hasActiveFilter={dataSource.hasActiveFilter}
          columns={columns} visibleColumns={layout.visibleColumns} columnVisualMetrics={layout.columnVisualMetrics}
          localColumnWidths={layout.localColumnWidths} numberFormats={numberFormats}
          savingCells={mutations.savingCells} customRowHeights={layout.customRowHeights}
          appliedSort={dataSource.appliedSort} cachedRows={dataSource.cachedRows}
          canvasVisibleRows={viewport.canvasVisibleRows} effectiveTotal={viewport.effectiveTotal}
          virtualHeight={viewport.virtualHeight} visibleCapacity={viewport.visibleCapacity}
          firstRowFloat={viewport.firstRowFloat} baseRowHeight={layout.baseRowHeight}
          viewportWidth={ui.viewportWidth} viewportHeight={ui.viewportHeight} scrollLeft={ui.scrollLeft}
          gutterWidth={layout.gutterWidth} mobileGutterWidth={layout.mobileGutterWidth}
          totalGridWidth={layout.totalGridWidth} scrollbarSpacerWidth={viewport.scrollbarSpacerWidth}
          scrollBadgeVisible={viewport.scrollBadgeVisible} allLoadedSelected={allLoadedSelected}
          selectedRowIds={ui.selectedRowIds} setSelectedRowIds={ui.setSelectedRowIds}
          focusedRowId={ui.focusedRowId} setFocusedRowId={ui.setFocusedRowId}
          focusedColId={ui.focusedColId} setFocusedColId={ui.setFocusedColId}
          jumpHighlightRowId={ui.jumpHighlightRowId} editingCell={ui.editingCell}
          setEditingCell={ui.setEditingCell} selectOverlay={ui.selectOverlay} setSelectOverlay={ui.setSelectOverlay}
          setRichTextEditor={ui.setRichTextEditor} setRelationPickerTarget={ui.setRelationPickerTarget}
          setAttachmentPickerTarget={ui.setAttachmentPickerTarget} setImagePickerTarget={ui.setImagePickerTarget}
          setLightboxState={ui.setLightboxState} setDrawerTarget={ui.setDrawerTarget}
          setColumnModal={ui.setColumnModal} setDeleteColumnTarget={ui.setDeleteColumnTarget}
          setDeleteRowsOpen={ui.setDeleteRowsOpen} setContextMenu={ui.setContextMenu}
          activeColDrag={layout.activeColDrag} activeColDragVisual={layout.activeColDragVisual}
          settlingColId={layout.settlingColId} activeColResizeId={layout.activeColResizeId}
          hoveredColResizeId={layout.hoveredColResizeId} setHoveredColResizeId={layout.setHoveredColResizeId}
          selfViewerId={selfViewerId} viewersRef={viewersRef} cellFlashesRef={ui.cellFlashesRef}
          cursorMotionRef={ui.cursorMotionRef} pageCacheRef={ui.pageCacheRef}
          gridFrameRef={ui.gridFrameRef} theadWrapRef={ui.theadWrapRef} viewportRef={ui.viewportRef}
          overlayFrameRef={ui.overlayFrameRef} paintOverlayRef={ui.paintOverlayRef}
          requestOverlayDraw={ui.requestOverlayDraw} hoveredRowIndex={ui.hoveredRowIndex}
          setHoveredRowIndex={ui.setHoveredRowIndex} hoveredColId={ui.hoveredColId}
          setHoveredColId={ui.setHoveredColId} hoveredTarget={ui.hoveredTarget} setHoveredTarget={ui.setHoveredTarget}
          rowHeightFor={viewport.rowHeightFor} findGlobalRowIndex={dataSource.findGlobalRowIndex}
          scrollViewportToRowIndex={viewport.scrollViewportToRowIndex} onViewportScroll={viewport.handleViewportScroll}
          onStartHeaderColumnDrag={layout.startHeaderColumnDrag} onStartColumnResize={layout.startColumnResize}
          onStartColumnResizeAtClientX={layout.startColumnResizeAtClientX} onResetColumnWidth={layout.resetColumnWidth}
          onStartCanvasRowResize={layout.startCanvasRowResize} onResetSingleRowHeight={layout.resetSingleRowHeight}
          onMoveColumn={layout.handleMoveColumn} onToggleColumnVisibility={layout.handleToggleColumnVisibility}
          onApplyQuickColumnSort={dataSource.applyQuickColumnSort} onOpenColumnFilter={dataSource.openColumnFilter}
          onUpdateLocalCursor={updateLocalCursor} onPatchRow={mutations.handlePatchRow}
          onCommitInlineEdit={mutations.commitInlineEdit} onAppendRow={mutations.handleAppendRow}
          onDuplicateRow={mutations.handleDuplicateRow}
          onClearAllFiltersAndSearch={handleClearAllFiltersAndSearch} toast={toast}
        />
      )}

      <footer className="data-table-footer">
        <div className="data-table-footer-meta">
          <span>
            {dataSource.hasActiveFilter ? '已筛选' : '共'} <strong>{dataSource.total.toLocaleString('zh-CN')}{dataSource.totalExact ? '' : '+'}</strong> 行
          </span>
          {layout.viewMode === 'table' && viewport.effectiveTotal > 0 ? (
            <span>
              当前第 {(Math.min(viewport.effectiveTotal, Math.max(1, Math.floor(viewport.firstRowFloat) + 1))).toLocaleString('zh-CN')}–
              {(Math.min(viewport.effectiveTotal, Math.max(1, Math.ceil(viewport.firstRowFloat + viewport.visibleCapacity)))).toLocaleString('zh-CN')} 行
            </span>
          ) : null}
          {layout.viewMode === 'gallery' && dataSource.cachedRows.length > 0 ? (
            <span>画册已加载 {dataSource.cachedRows.length.toLocaleString('zh-CN')} 张</span>
          ) : null}
          {dataSource.cachedRows.length > 0 && dataSource.cachedRows.length < dataSource.total ? (
            <span>缓存 {dataSource.cachedRows.length.toLocaleString('zh-CN')} 行</span>
          ) : null}
          <span>
            {layout.effectiveHiddenIds.size > 0 ? `显示 ${layout.visibleColumns.length}/${columns.length} 列` : `${columns.length} 列`}
          </span>
        </div>
        {savingCellCount > 0 ? (
          <span className="data-table-saving-pill" role="status">
            <Loader2 size={12} className="is-spinning" aria-hidden="true" />
            正在保存修改…
          </span>
        ) : null}
      </footer>

      <TableFilterSortPopovers
        toolbarPopoverRef={ui.toolbarPopoverRef} filterBtnRef={ui.filterBtnRef} sortBtnRef={ui.sortBtnRef}
        columnsBtnRef={ui.columnsBtnRef} rowHeightBtnRef={ui.rowHeightBtnRef}
        filterOpen={ui.filterOpen} setFilterOpen={ui.setFilterOpen} sortOpen={ui.sortOpen}
        setSortOpen={ui.setSortOpen} columnsPopoverOpen={ui.columnsPopoverOpen}
        setColumnsPopoverOpen={ui.setColumnsPopoverOpen} rowHeightPopoverOpen={ui.rowHeightPopoverOpen}
        setRowHeightPopoverOpen={ui.setRowHeightPopoverOpen} columns={columns}
        filterableColumns={filterableColumns} sortableColumns={sortableColumns}
        effectiveHiddenIds={layout.effectiveHiddenIds} filterLogic={dataSource.filterLogic}
        setFilterLogic={dataSource.setFilterLogic} filterDrafts={dataSource.filterDrafts}
        setFilterDrafts={dataSource.setFilterDrafts} onApplyFilterDrafts={dataSource.applyFilterDrafts}
        onClearAllFilters={dataSource.clearAllFilters} sortDrafts={dataSource.sortDrafts}
        setSortDrafts={dataSource.setSortDrafts} setAppliedSort={dataSource.setAppliedSort}
        onApplySortDrafts={dataSource.applySortDrafts} onToggleColumnVisibility={layout.handleToggleColumnVisibility}
        onShowAllColumns={layout.handleShowAllColumns} onMoveColumn={layout.handleMoveColumn}
        baseRowHeight={layout.baseRowHeight} customRowCount={layout.customRowCount}
        canManageSchema={canManageSchema} onChangeDefaultRowHeight={layout.handleChangeDefaultRowHeight}
        onCommitDefaultRowHeight={(px) => void layout.handleCommitDefaultRowHeight(px)}
        onResetCustomRowHeights={layout.handleResetCustomRowHeights}
      />

      <TableModalsAndDrawer
        api={api} table={table} setTable={setTable} availableTables={availableTables}
        projectMembers={projectMembers} currentUserId={currentUserId} publicShare={publicShare}
        isPublic={isPublic} canWriteRows={canWriteRows} canShare={canShare} mutating={mutations.mutating}
        columns={columns} cachedRows={dataSource.cachedRows} numberFormats={numberFormats}
        setNumberFormats={setNumberFormats} selectedRowCount={ui.selectedRowIds.size}
        minRevisionRef={ui.minRevisionRef} drawerRef={ui.drawerRef} drawerRefreshKey={ui.drawerRefreshKey}
        renameFormId={ui.renameFormId} contextMenu={ui.contextMenu} setContextMenu={ui.setContextMenu}
        columnModal={ui.columnModal} setColumnModal={ui.setColumnModal} richTextEditor={ui.richTextEditor}
        setRichTextEditor={ui.setRichTextEditor} relationPickerTarget={ui.relationPickerTarget}
        setRelationPickerTarget={ui.setRelationPickerTarget} attachmentPickerTarget={ui.attachmentPickerTarget}
        setAttachmentPickerTarget={ui.setAttachmentPickerTarget} imagePickerTarget={ui.imagePickerTarget}
        setImagePickerTarget={ui.setImagePickerTarget} lightboxState={ui.lightboxState}
        setLightboxState={ui.setLightboxState} drawerTarget={ui.drawerTarget}
        setDrawerTarget={ui.setDrawerTarget} csvImportOpen={ui.csvImportOpen}
        setCsvImportOpen={ui.setCsvImportOpen} shareModalOpen={ui.shareModalOpen}
        setShareModalOpen={ui.setShareModalOpen} renameTableOpen={ui.renameTableOpen}
        setRenameTableOpen={ui.setRenameTableOpen} renameTableName={ui.renameTableName}
        setRenameTableName={ui.setRenameTableName} renameTableDesc={ui.renameTableDesc}
        setRenameTableDesc={ui.setRenameTableDesc} deleteColumnTarget={ui.deleteColumnTarget}
        setDeleteColumnTarget={ui.setDeleteColumnTarget} deleteRowsOpen={ui.deleteRowsOpen}
        setDeleteRowsOpen={ui.setDeleteRowsOpen} deleteTableOpen={ui.deleteTableOpen}
        setDeleteTableOpen={ui.setDeleteTableOpen} setFocusedRowId={ui.setFocusedRowId}
        onTableChanged={onTableChanged} onNavigateToTable={onNavigateToTable}
        onReloadRows={dataSource.reloadRows} onPatchRow={mutations.handlePatchRow}
        onImportRows={mutations.handleImportRows} onRenameTable={mutations.handleRenameTable}
        onDeleteColumn={mutations.handleDeleteColumn} onBulkDeleteRows={mutations.handleBulkDeleteRows}
        onDeleteTable={mutations.handleDeleteTable} toast={toast}
      />
    </section>
  )
})
