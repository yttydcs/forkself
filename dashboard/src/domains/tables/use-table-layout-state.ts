import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type { TableColumn, TableRow, TableSummary } from '@/table-contract'
import {
  computeColumnTargetPositions,
  resolvePreviewOrderForDrag,
  stepColumnSprings,
} from '@/table-canvas-engine'
import type { ActiveColumnDragVisual, ColumnVisualMetric } from '@/table-canvas-engine'
import {
  DEFAULT_ROW_HEIGHT,
  clampColWidth,
  clampRowHeight,
  defaultColumnWidth,
  effectiveColumnWidth,
  readStoredTableLayout,
  writeStoredTableLayout,
} from '@/table-layout-helpers'
import type { GalleryCardSize, GalleryImageFit, TableViewMode } from '@/table-layout-helpers'
import { errorMessage } from '@/use-platform'
import type { ActiveColDragState, ContextMenuState, EditingCellState, SelectOverlayState } from './types'

type ToastLike = {
  info: (message: string) => void
  error: (message: string) => void
}

export type UseTableLayoutStateParams = {
  api: PlatformApi
  table: TableSummary
  setTable: Dispatch<SetStateAction<TableSummary>>
  initialTableId: string
  actorStorageKey: string
  canManageSchema: boolean
  viewportWidth: number
  scrollLeft: number
  setScrollLeft: Dispatch<SetStateAction<number>>
  effectiveTotal: number
  viewportRef: RefObject<HTMLDivElement | null>
  theadWrapRef: RefObject<HTMLDivElement | null>
  reloadRowsRef: MutableRefObject<(explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>>
  onTableChanged?: (table: TableSummary) => void
  setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>
  setEditingCell: Dispatch<SetStateAction<EditingCellState | null>>
  setSelectOverlay: Dispatch<SetStateAction<SelectOverlayState | null>>
  setRowHeightPopoverOpen: Dispatch<SetStateAction<boolean>>
  toast: ToastLike
}

export function useTableLayoutState({
  api,
  table,
  setTable,
  initialTableId,
  actorStorageKey,
  canManageSchema,
  viewportWidth,
  scrollLeft,
  setScrollLeft,
  effectiveTotal,
  viewportRef,
  theadWrapRef,
  reloadRowsRef,
  onTableChanged,
  setContextMenu,
  setEditingCell,
  setSelectOverlay,
  setRowHeightPopoverOpen,
  toast,
}: UseTableLayoutStateParams) {
  const initialStoredLayout = useMemo(
    () => readStoredTableLayout(initialTableId, actorStorageKey),
    [initialTableId, actorStorageKey],
  )
  const [localDefaultRowHeight, setLocalDefaultRowHeight] = useState<number | undefined>(() => initialStoredLayout.defaultRowHeight)
  const [customRowHeights, setCustomRowHeights] = useState<Record<string, number>>(() => initialStoredLayout.rowHeights ?? {})
  const [rowIndicesMap, setRowIndicesMap] = useState<Record<string, number>>(() => initialStoredLayout.rowIndices ?? {})
  const [hiddenColumnIds, setHiddenColumnIds] = useState<Set<string>>(() => new Set(initialStoredLayout.hiddenColumnIds ?? []))
  const [localColumnWidths, setLocalColumnWidths] = useState<Record<string, number>>(() => initialStoredLayout.columnWidths ?? {})
  const [localColumnOrder, setLocalColumnOrder] = useState<string[]>(() => initialStoredLayout.columnOrder ?? [])
  const [viewMode, setViewMode] = useState<TableViewMode>(() =>
    initialStoredLayout.viewMode === 'gallery' ? 'gallery' : 'table',
  )
  const [galleryCoverColumnId, setGalleryCoverColumnId] = useState<string | undefined>(
    () => initialStoredLayout.galleryCoverColumnId,
  )
  const [galleryCompare, setGalleryCompare] = useState<boolean>(() => Boolean(initialStoredLayout.galleryCompare))
  const [galleryCompareColumnId, setGalleryCompareColumnId] = useState<string | undefined>(
    () => initialStoredLayout.galleryCompareColumnId,
  )
  const [galleryCardSize, setGalleryCardSize] = useState<GalleryCardSize>(() =>
    initialStoredLayout.galleryCardSize === 'sm' || initialStoredLayout.galleryCardSize === 'lg'
      ? initialStoredLayout.galleryCardSize
      : 'md',
  )
  const [galleryImageFit, setGalleryImageFit] = useState<GalleryImageFit>(() =>
    initialStoredLayout.galleryImageFit === 'contain' ? 'contain' : 'cover',
  )

  const [activeColDrag, setActiveColDrag] = useState<ActiveColDragState | null>(null)
  const [settlingColId, setSettlingColId] = useState<string | null>(null)
  const [colAnimTick, setColAnimTick] = useState(0)
  const colSpringRef = useRef<{
    x: Record<string, number>
    v: Record<string, number>
    prevGutter: number
    prevWidthsKey: string
  }>({ x: {}, v: {}, prevGutter: 0, prevWidthsKey: '' })
  const [activeColResizeId, setActiveColResizeId] = useState<string | null>(null)
  const [hoveredColResizeId, setHoveredColResizeId] = useState<string | null>(null)
  const isDraggingLayoutRef = useRef(false)
  const [layoutCommitTick, setLayoutCommitTick] = useState(0)

  const resetLayoutForTable = useCallback((tableId: string, actorKey: string) => {
    const stored = readStoredTableLayout(tableId, actorKey)
    setLocalDefaultRowHeight(stored.defaultRowHeight)
    setCustomRowHeights(stored.rowHeights ?? {})
    setRowIndicesMap(stored.rowIndices ?? {})
    setHiddenColumnIds(new Set(stored.hiddenColumnIds ?? []))
    setLocalColumnWidths(stored.columnWidths ?? {})
    setLocalColumnOrder(stored.columnOrder ?? [])
    setViewMode(stored.viewMode === 'gallery' ? 'gallery' : 'table')
    setGalleryCoverColumnId(stored.galleryCoverColumnId)
    setGalleryCompare(Boolean(stored.galleryCompare))
    setGalleryCompareColumnId(stored.galleryCompareColumnId)
    setGalleryCardSize(
      stored.galleryCardSize === 'sm' || stored.galleryCardSize === 'lg' ? stored.galleryCardSize : 'md',
    )
    setGalleryImageFit(stored.galleryImageFit === 'contain' ? 'contain' : 'cover')
    setActiveColDrag(null)
    setSettlingColId(null)
    setHoveredColResizeId(null)
    colSpringRef.current = { x: {}, v: {}, prevGutter: 0, prevWidthsKey: '' }
  }, [])

  // Persist local layout preferences whenever they change (deferred until pointerup while dragging)
  useEffect(() => {
    if (isDraggingLayoutRef.current) return
    writeStoredTableLayout(table.id, actorStorageKey, {
      ...(localDefaultRowHeight !== undefined ? { defaultRowHeight: localDefaultRowHeight } : {}),
      rowHeights: customRowHeights,
      rowIndices: rowIndicesMap,
      hiddenColumnIds: [...hiddenColumnIds],
      columnWidths: localColumnWidths,
      columnOrder: localColumnOrder,
      viewMode,
      ...(galleryCoverColumnId ? { galleryCoverColumnId } : {}),
      galleryCompare,
      ...(galleryCompareColumnId ? { galleryCompareColumnId } : {}),
      galleryCardSize,
      galleryImageFit,
    })
  }, [
    table.id,
    actorStorageKey,
    localDefaultRowHeight,
    customRowHeights,
    rowIndicesMap,
    hiddenColumnIds,
    localColumnWidths,
    localColumnOrder,
    viewMode,
    galleryCoverColumnId,
    galleryCompare,
    galleryCompareColumnId,
    galleryCardSize,
    galleryImageFit,
    layoutCommitTick,
  ])

  const orderedColumns = useMemo<TableColumn[]>(() => {
    const base = [...table.columns]
    if (localColumnOrder.length === 0) return base
    const rank = new Map<string, number>()
    localColumnOrder.forEach((id, idx) => rank.set(id, idx))
    return base.sort((a, b) => {
      const ra = rank.get(a.id)
      const rb = rank.get(b.id)
      if (ra !== undefined && rb !== undefined) return ra - rb
      if (ra !== undefined) return -1
      if (rb !== undefined) return 1
      return a.ord !== b.ord ? a.ord - b.ord : a.id.localeCompare(b.id)
    })
  }, [table.columns, localColumnOrder])

  const effectiveHiddenIds = useMemo<Set<string>>(() => {
    if (orderedColumns.length === 0 || hiddenColumnIds.size === 0) return new Set()
    const valid = new Set(orderedColumns.filter((c) => hiddenColumnIds.has(c.id)).map((c) => c.id))
    if (valid.size >= orderedColumns.length && orderedColumns[0]) {
      valid.delete(orderedColumns[0].id)
    }
    return valid
  }, [orderedColumns, hiddenColumnIds])

  const visibleColumns = useMemo<TableColumn[]>(
    () => orderedColumns.filter((col) => !effectiveHiddenIds.has(col.id)),
    [orderedColumns, effectiveHiddenIds],
  )

  const selectColumnsRef = useRef<string[] | undefined>(undefined)
  const omittedColsInCacheRef = useRef<Set<string>>(new Set())
  selectColumnsRef.current = (() => {
    if (effectiveHiddenIds.size === 0 || visibleColumns.length === 0) return undefined
    const ids = new Set(visibleColumns.map((col) => col.id))
    if (viewMode === 'gallery') {
      if (table.primaryColId) ids.add(table.primaryColId)
      for (const col of orderedColumns) {
        if (col.type === 'image') ids.add(col.id)
      }
      if (ids.size >= orderedColumns.length) return undefined
    }
    return [...ids]
  })()

  const baseRowHeight = clampRowHeight(
    canManageSchema
      ? (table.defaultRowHeight ?? localDefaultRowHeight ?? DEFAULT_ROW_HEIGHT)
      : (localDefaultRowHeight ?? table.defaultRowHeight ?? DEFAULT_ROW_HEIGHT),
  )

  const isCompactGutter = viewportWidth > 0 && viewportWidth < 560
  const gutterWidth = isCompactGutter
    ? (effectiveTotal >= 1_000_000 ? 84 : effectiveTotal >= 10_000 ? 72 : 58)
    : (effectiveTotal >= 1_000_000 ? 102 : effectiveTotal >= 10_000 ? 86 : 72)
  const mobileGutterWidth = gutterWidth

  const totalGridWidth = useMemo(
    () =>
      gutterWidth +
      visibleColumns.reduce((sum, col) => sum + effectiveColumnWidth(col, localColumnWidths), 0) +
      (canManageSchema ? 116 : 0),
    [gutterWidth, visibleColumns, localColumnWidths, canManageSchema],
  )

  const handleSwitchViewMode = useCallback(
    (nextMode: TableViewMode) => {
      setViewMode(nextMode)
      if (nextMode === 'gallery') {
        setRowHeightPopoverOpen(false)
        setEditingCell(null)
        setSelectOverlay(null)
        const missingImage = orderedColumns.some(
          (col) => col.type === 'image' && omittedColsInCacheRef.current.has(col.id),
        )
        if (missingImage) {
          window.setTimeout(() => void reloadRowsRef.current(), 0)
        }
      }
    },
    [orderedColumns, reloadRowsRef, setEditingCell, setRowHeightPopoverOpen, setSelectOverlay],
  )

  const handleChangeDefaultRowHeight = useCallback(
    (nextPx: number) => {
      const clamped = clampRowHeight(nextPx)
      setLocalDefaultRowHeight(clamped)
      if (canManageSchema) {
        setTable((prev) => ({ ...prev, defaultRowHeight: clamped }))
      }
    },
    [canManageSchema, setTable],
  )

  const handleCommitDefaultRowHeight = useCallback(
    async (nextPx: number) => {
      const clamped = clampRowHeight(nextPx)
      setLocalDefaultRowHeight(clamped)
      if (!canManageSchema) return
      try {
        const res = await api.updateTable(table.id, { defaultRowHeight: clamped })
        setTable(res.table)
        onTableChanged?.(res.table)
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
    },
    [api, canManageSchema, onTableChanged, setTable, table.id, toast],
  )

  const handleResetCustomRowHeights = useCallback(() => {
    setCustomRowHeights({})
    setRowIndicesMap({})
  }, [])

  const startCanvasRowResize = useCallback((startClientY: number, row: TableRow, rowIndex: number, initialHeight: number) => {
    isDraggingLayoutRef.current = true
    setRowIndicesMap((prev) => (prev[row.id] === rowIndex ? prev : { ...prev, [row.id]: rowIndex }))
    const onMove = (moveEv: PointerEvent) => {
      const nextH = clampRowHeight(initialHeight + (moveEv.clientY - startClientY))
      setCustomRowHeights((prev) => (prev[row.id] === nextH ? prev : { ...prev, [row.id]: nextH }))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      isDraggingLayoutRef.current = false
      setLayoutCommitTick((t) => t + 1)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [])

  const resetSingleRowHeight = useCallback((rowId: string) => {
    setCustomRowHeights((prev) => {
      if (prev[rowId] === undefined) return prev
      const next = { ...prev }
      delete next[rowId]
      return next
    })
  }, [])

  const startColumnResizeAtClientX = useCallback(
    (startX: number, column: TableColumn, initialWidth: number) => {
      let latestWidth = initialWidth
      isDraggingLayoutRef.current = true
      setContextMenu(null)
      setActiveColResizeId(column.id)

      const onMove = (moveEv: PointerEvent) => {
        latestWidth = clampColWidth(initialWidth + (moveEv.clientX - startX))
        setLocalColumnWidths((prev) => (prev[column.id] === latestWidth ? prev : { ...prev, [column.id]: latestWidth }))
      }
      const onUp = () => {
        setActiveColResizeId(null)
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        isDraggingLayoutRef.current = false
        setLayoutCommitTick((t) => t + 1)
        if (canManageSchema && latestWidth !== initialWidth) {
          void api
            .updateTable(table.id, { columnWidths: { [column.id]: latestWidth } })
            .then((res) => {
              setTable(res.table)
              onTableChanged?.(res.table)
            })
            .catch((caught) => toast.error(errorMessage(caught)))
        }
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [api, canManageSchema, onTableChanged, setContextMenu, setTable, table.id, toast],
  )

  const startColumnResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, column: TableColumn, initialWidth: number) => {
      event.preventDefault()
      event.stopPropagation()
      startColumnResizeAtClientX(event.clientX, column, initialWidth)
    },
    [startColumnResizeAtClientX],
  )

  const resetColumnWidth = useCallback(
    (column: TableColumn) => {
      const defW = defaultColumnWidth(column.type)
      setLocalColumnWidths((prev) => {
        if (prev[column.id] === undefined) return prev
        const next = { ...prev }
        delete next[column.id]
        return next
      })
      if (canManageSchema && column.config.width) {
        setTable((prev) => ({
          ...prev,
          columns: prev.columns.map((c) => (c.id === column.id ? { ...c, config: { ...c.config, width: undefined } } : c)),
        }))
        void api
          .updateTable(table.id, { columnWidths: { [column.id]: 0 } })
          .then((res) => {
            setTable(res.table)
            onTableChanged?.(res.table)
          })
          .catch((caught) => toast.error(errorMessage(caught)))
      } else if (!canManageSchema) {
        setLocalColumnWidths((prev) => ({ ...prev, [column.id]: defW }))
      }
    },
    [api, canManageSchema, onTableChanged, setTable, table.id, toast],
  )

  const applyColumnOrder = useCallback(
    (nextOrderIds: string[]) => {
      setLocalColumnOrder(nextOrderIds)
      const rank = new Map<string, number>()
      nextOrderIds.forEach((id, idx) => rank.set(id, idx))
      setTable((prev) => ({
        ...prev,
        columns: [...prev.columns]
          .map((c) => ({ ...c, ord: rank.get(c.id) ?? c.ord }))
          .sort((a, b) => (a.ord !== b.ord ? a.ord - b.ord : a.id.localeCompare(b.id))),
      }))
      if (canManageSchema) {
        void api
          .updateTable(table.id, { columnOrder: nextOrderIds })
          .then((res) => {
            setTable(res.table)
            onTableChanged?.(res.table)
          })
          .catch((caught) => toast.error(errorMessage(caught)))
      }
    },
    [api, canManageSchema, onTableChanged, setTable, table.id, toast],
  )

  const handleMoveColumn = useCallback(
    (colId: string, direction: -1 | 1) => {
      const ids = orderedColumns.map((c) => c.id)
      const idx = ids.indexOf(colId)
      const targetIdx = idx + direction
      if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return
      const next = [...ids]
      const [moved] = next.splice(idx, 1)
      next.splice(targetIdx, 0, moved)
      applyColumnOrder(next)
    },
    [applyColumnOrder, orderedColumns],
  )

  const handleToggleColumnVisibility = useCallback(
    (colId: string) => {
      const currentlyHidden = effectiveHiddenIds.has(colId)
      if (!currentlyHidden && visibleColumns.length <= 1) {
        toast.info('至少需保留一列处于显示状态。')
        return
      }
      const nextHidden = new Set(effectiveHiddenIds)
      if (currentlyHidden) nextHidden.delete(colId)
      else nextHidden.add(colId)
      setHiddenColumnIds(nextHidden)

      if (currentlyHidden && omittedColsInCacheRef.current.has(colId)) {
        const nextVisible = orderedColumns.filter((c) => !nextHidden.has(c.id)).map((c) => c.id)
        selectColumnsRef.current = nextHidden.size > 0 ? nextVisible : undefined
        void reloadRowsRef.current(undefined, true)
      }
    },
    [effectiveHiddenIds, orderedColumns, reloadRowsRef, toast, visibleColumns.length],
  )

  const handleShowAllColumns = useCallback(() => {
    if (effectiveHiddenIds.size === 0) return
    const hadOmitted = [...effectiveHiddenIds].some((id) => omittedColsInCacheRef.current.has(id))
    setHiddenColumnIds(new Set())
    selectColumnsRef.current = undefined
    if (hadOmitted) {
      void reloadRowsRef.current(undefined, true)
    }
  }, [effectiveHiddenIds, reloadRowsRef])

  // Animated Column Layout & Smooth Pointer Column Reorder (Zero-1-Frame-Snap Spring!)
  const { baseLeftById, targetLeftById, widthById } = useMemo(
    () =>
      computeColumnTargetPositions(
        gutterWidth,
        visibleColumns,
        localColumnWidths,
        activeColDrag?.previewOrderIds ?? null,
      ),
    [gutterWidth, visibleColumns, localColumnWidths, activeColDrag?.previewOrderIds],
  )

  const widthsKey = useMemo(
    () => visibleColumns.map((c) => `${c.id}:${widthById[c.id] ?? 0}`).join('|'),
    [visibleColumns, widthById],
  )

  const springState = colSpringRef.current
  if (springState.prevGutter === 0) {
    springState.x = { ...targetLeftById }
    springState.v = {}
    springState.prevGutter = gutterWidth
    springState.prevWidthsKey = widthsKey
  } else if (
    (springState.prevGutter !== gutterWidth || springState.prevWidthsKey !== widthsKey) &&
    !activeColDrag &&
    !settlingColId
  ) {
    springState.x = { ...targetLeftById }
    springState.v = {}
    springState.prevGutter = gutterWidth
    springState.prevWidthsKey = widthsKey
  } else {
    for (const col of visibleColumns) {
      if (springState.x[col.id] === undefined) {
        springState.x[col.id] = targetLeftById[col.id] ?? gutterWidth
      }
    }
    springState.prevGutter = gutterWidth
    springState.prevWidthsKey = widthsKey
  }

  useEffect(() => {
    const state = colSpringRef.current
    const pinnedId = activeColDrag?.colId ?? null
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (reduceMotion) {
      state.x = { ...targetLeftById }
      state.v = {}
      setSettlingColId(null)
      setColAnimTick((t) => t + 1)
      return
    }

    const needsMotion = Object.entries(targetLeftById).some(([id, targetX]) => {
      if (id === pinnedId) return false
      const curX = state.x[id] ?? targetX
      const curV = state.v[id] ?? 0
      return Math.abs(targetX - curX) > 0.3 || Math.abs(curV) > 4
    })

    if (!needsMotion) {
      if (settlingColId && !pinnedId) {
        setSettlingColId(null)
      }
      return
    }

    let rafId: number | null = null
    let prevTs = typeof performance !== 'undefined' ? performance.now() : Date.now()

    const tick = (nowTs: number) => {
      const dt = nowTs - prevTs
      prevTs = nowTs
      const stepped = stepColumnSprings(state.x, state.v, targetLeftById, dt, pinnedId)
      state.x = stepped.positions
      state.v = stepped.velocities
      setColAnimTick((t) => t + 1)
      if (stepped.moving) {
        rafId = window.requestAnimationFrame(tick)
      } else if (!pinnedId) {
        setSettlingColId(null)
      }
    }

    rafId = window.requestAnimationFrame(tick)
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [targetLeftById, activeColDrag?.colId, settlingColId])

  const columnVisualMetrics = useMemo<ColumnVisualMetric[]>(() => {
    void colAnimTick
    const curXMap = colSpringRef.current.x
    return visibleColumns.map((column, colIndex) => {
      const baseLeft = baseLeftById[column.id] ?? gutterWidth
      const targetLeft = targetLeftById[column.id] ?? baseLeft
      const visualLeft = curXMap[column.id] ?? targetLeft
      return {
        column,
        colIndex,
        isPinnedFirst: colIndex === 0,
        width: widthById[column.id] ?? effectiveColumnWidth(column, localColumnWidths),
        baseLeft,
        targetLeft,
        visualLeft,
      }
    })
  }, [visibleColumns, baseLeftById, targetLeftById, colAnimTick, widthById, gutterWidth, localColumnWidths])

  const activeColDragVisual = useMemo<ActiveColumnDragVisual | null>(() => {
    if (!activeColDrag) return null
    return {
      colId: activeColDrag.colId,
      liveLogicalLeft: activeColDrag.liveLogicalLeft,
      targetLogicalLeft: targetLeftById[activeColDrag.colId] ?? activeColDrag.liveLogicalLeft,
      width: widthById[activeColDrag.colId] ?? 160,
    }
  }, [activeColDrag, targetLeftById, widthById])

  const startHeaderColumnDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, column: TableColumn) => {
      if (event.button !== 0 || activeColResizeId) return
      const targetEl = event.target as HTMLElement | null
      if (targetEl?.closest('button, input, [role="separator"], .action-menu')) return
      const isPinnedFirst = visibleColumns[0]?.id === column.id
      if (isPinnedFirst && scrollLeft > 2) return

      const startClientX = event.clientX
      const startScrollLeft = viewportRef.current?.scrollLeft ?? 0
      const initialOriginLeft = colSpringRef.current.x[column.id] ?? baseLeftById[column.id] ?? gutterWidth
      const colWidth = widthById[column.id] ?? effectiveColumnWidth(column, localColumnWidths)
      const allIds = orderedColumns.map((c) => c.id)
      const visIds = visibleColumns.map((c) => c.id)
      const allowMovePrimary = startScrollLeft <= 2

      let started = false
      let latestPreview = allIds
      let latestLiveLeft = initialOriginLeft
      let lastClientX = startClientX
      let autoScrollRaf: number | null = null

      const updateDragAtClientX = (clientX: number) => {
        const dxScreen = clientX - startClientX
        const curScrollLeft = viewportRef.current?.scrollLeft ?? startScrollLeft
        const scrollDelta = isPinnedFirst ? 0 : curScrollLeft - startScrollLeft
        const minLeft = allowMovePrimary ? gutterWidth : gutterWidth + (widthById[visIds[0]!] ?? 200)
        const maxLeft = Math.max(minLeft, totalGridWidth - colWidth)
        latestLiveLeft = Math.max(minLeft, Math.min(maxLeft, initialOriginLeft + dxScreen + scrollDelta))
        const liveCenter = latestLiveLeft + colWidth * 0.5

        latestPreview = resolvePreviewOrderForDrag(
          allIds,
          visIds,
          column.id,
          liveCenter,
          widthById,
          gutterWidth,
          allowMovePrimary,
          latestPreview,
        )
        setActiveColDrag({
          colId: column.id,
          liveLogicalLeft: latestLiveLeft,
          previewOrderIds: latestPreview,
        })
      }

      const stepEdgeAutoScroll = () => {
        const vp = viewportRef.current
        if (!vp || !started) {
          autoScrollRaf = null
          return
        }
        const rect = vp.getBoundingClientRect()
        const edgeZone = 52
        let speed = 0
        if (lastClientX > rect.right - edgeZone) {
          speed = Math.min(18, ((lastClientX - (rect.right - edgeZone)) / edgeZone) * 14)
        } else if (lastClientX < rect.left + gutterWidth + edgeZone) {
          speed = -Math.min(18, ((rect.left + gutterWidth + edgeZone - lastClientX) / edgeZone) * 14)
        }
        if (Math.abs(speed) > 0.5) {
          const prevSl = vp.scrollLeft
          vp.scrollLeft = Math.max(0, prevSl + speed)
          if (vp.scrollLeft !== prevSl) {
            if (theadWrapRef.current) theadWrapRef.current.scrollLeft = vp.scrollLeft
            setScrollLeft(vp.scrollLeft)
            updateDragAtClientX(lastClientX)
          }
          autoScrollRaf = window.requestAnimationFrame(stepEdgeAutoScroll)
        } else {
          autoScrollRaf = null
        }
      }

      const onMove = (moveEv: PointerEvent) => {
        lastClientX = moveEv.clientX
        const dxScreen = moveEv.clientX - startClientX
        if (!started) {
          if (Math.abs(dxScreen) < 4) return
          started = true
          setSettlingColId(null)
          setEditingCell(null)
          setSelectOverlay(null)
        }
        updateDragAtClientX(moveEv.clientX)
        if (autoScrollRaf === null) {
          autoScrollRaf = window.requestAnimationFrame(stepEdgeAutoScroll)
        }
      }

      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        if (autoScrollRaf !== null) {
          window.cancelAnimationFrame(autoScrollRaf)
          autoScrollRaf = null
        }
        if (!started) return
        colSpringRef.current.x[column.id] = latestLiveLeft
        colSpringRef.current.v[column.id] = 0
        setSettlingColId(column.id)
        setActiveColDrag(null)
        const unchanged = latestPreview.length === allIds.length && latestPreview.every((id, i) => id === allIds[i])
        if (!unchanged) {
          applyColumnOrder(latestPreview)
        }
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [
      activeColResizeId,
      applyColumnOrder,
      baseLeftById,
      gutterWidth,
      localColumnWidths,
      orderedColumns,
      scrollLeft,
      setEditingCell,
      setScrollLeft,
      setSelectOverlay,
      theadWrapRef,
      totalGridWidth,
      viewportRef,
      visibleColumns,
      widthById,
    ],
  )

  const customRowCount = Object.keys(customRowHeights).length

  const galleryImageColumns = useMemo(
    () => orderedColumns.filter((col) => col.type === 'image'),
    [orderedColumns],
  )
  const activeGalleryCoverCol = useMemo(
    () => galleryImageColumns.find((col) => col.id === galleryCoverColumnId) ?? galleryImageColumns[0],
    [galleryImageColumns, galleryCoverColumnId],
  )
  const galleryCompareCandidates = useMemo(
    () => galleryImageColumns.filter((col) => col.id !== activeGalleryCoverCol?.id),
    [galleryImageColumns, activeGalleryCoverCol?.id],
  )
  const activeGalleryCompareCol = useMemo(
    () => galleryCompareCandidates.find((col) => col.id === galleryCompareColumnId) ?? galleryCompareCandidates[0],
    [galleryCompareCandidates, galleryCompareColumnId],
  )
  const showGalleryCompare = Boolean(galleryCompare && activeGalleryCoverCol && activeGalleryCompareCol)

  return {
    customRowHeights,
    rowIndicesMap,
    localColumnWidths,
    viewMode,
    galleryCoverColumnId,
    setGalleryCoverColumnId,
    galleryCompare,
    setGalleryCompare,
    galleryCompareColumnId,
    setGalleryCompareColumnId,
    galleryCardSize,
    setGalleryCardSize,
    galleryImageFit,
    setGalleryImageFit,
    activeColDrag,
    settlingColId,
    activeColResizeId,
    hoveredColResizeId,
    setHoveredColResizeId,
    orderedColumns,
    effectiveHiddenIds,
    visibleColumns,
    selectColumnsRef,
    omittedColsInCacheRef,
    baseRowHeight,
    gutterWidth,
    mobileGutterWidth,
    totalGridWidth,
    columnVisualMetrics,
    activeColDragVisual,
    customRowCount,
    galleryImageColumns,
    activeGalleryCoverCol,
    galleryCompareCandidates,
    activeGalleryCompareCol,
    showGalleryCompare,
    resetLayoutForTable,
    handleSwitchViewMode,
    handleChangeDefaultRowHeight,
    handleCommitDefaultRowHeight,
    handleResetCustomRowHeights,
    startCanvasRowResize,
    resetSingleRowHeight,
    startColumnResizeAtClientX,
    startColumnResize,
    resetColumnWidth,
    applyColumnOrder,
    handleMoveColumn,
    handleToggleColumnVisibility,
    handleShowAllColumns,
    startHeaderColumnDrag,
  }
}
