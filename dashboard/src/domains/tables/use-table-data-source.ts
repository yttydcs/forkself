import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import {
  operatorsForColumnType,
} from '@/table-contract'
import type {
  TableColumn,
  TableFilterCondition,
  TablePermissions,
  TableQueryFilter,
  TableQueryInput,
  TableQueryResponse,
  TableRow,
  TableSortSpec,
  TableSummary,
} from '@/table-contract'
import type { CellFlashPulse } from '@/table-canvas-engine'
import type { TableRowDrawerHandle } from '@/table-row-drawer'
import { errorMessage } from '@/use-platform'
import {
  MAX_CACHED_PAGES,
  MAX_VIRTUAL_SCROLL_HEIGHT,
  PAGE_LIMIT,
} from './types'
import type {
  AppliedTableFilter,
  FilterDraftRow,
  PublicTableShareAdapter,
  ScrollGeometry,
  SortDraftRow,
} from './types'
import { buildCondition, isShareExpiredError, queryColumnKeys } from './table-view-helpers'
import { useTableCollabSync } from './use-table-collab-sync'

type ToastLike = {
  error: (message: string) => void
}

export type UseTableDataSourceParams = {
  api: PlatformApi
  table: TableSummary
  setTable: Dispatch<SetStateAction<TableSummary>>
  initialTable: TableSummary
  initialPermissions?: TablePermissions
  setPermissions: Dispatch<SetStateAction<TablePermissions>>
  active: boolean
  isPublic: boolean
  isSnapshot: boolean
  publicShare?: PublicTableShareAdapter
  selfViewerId?: string
  selectColumnsRef: MutableRefObject<string[] | undefined>
  omittedColsInCacheRef: MutableRefObject<Set<string>>
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  rowLocationMapRef: MutableRefObject<Map<string, { pageIndex: number; index: number }>>
  pageEndCursorsRef: MutableRefObject<Map<number, string>>
  inFlightPagesRef: MutableRefObject<Set<number>>
  jumpFetchTimerRef: MutableRefObject<number | null>
  remoteReloadTimerRef: MutableRefObject<number | null>
  remoteReloadFirstQueuedAtRef: MutableRefObject<number | null>
  windowAbortRef: MutableRefObject<AbortController | null>
  minRevisionRef: MutableRefObject<number>
  currentCenterPageRef: MutableRefObject<number>
  visiblePageRangeRef: MutableRefObject<{ first: number; last: number }>
  programmaticScrollTopRef: MutableRefObject<number | null>
  sparseDeltaRef: MutableRefObject<number>
  scrollGeometryRef: MutableRefObject<ScrollGeometry>
  viewportRef: RefObject<HTMLDivElement | null>
  cellFlashesRef: MutableRefObject<Map<string, CellFlashPulse>>
  drawerRef: RefObject<TableRowDrawerHandle | null>
  drawerTarget: { tableId: string; rowId: string } | null
  setDrawerRefreshKey: Dispatch<SetStateAction<number>>
  setScrollTop: Dispatch<SetStateAction<number>>
  setFilterOpen: Dispatch<SetStateAction<boolean>>
  setSortOpen: Dispatch<SetStateAction<boolean>>
  requestOverlayDraw: () => void
  onTableChanged?: (table: TableSummary) => void
  toast: ToastLike
}

export function useTableDataSource({
  api,
  table,
  setTable,
  initialTable,
  initialPermissions,
  setPermissions,
  active,
  isPublic,
  isSnapshot,
  publicShare,
  selfViewerId,
  selectColumnsRef,
  omittedColsInCacheRef,
  pageCacheRef,
  rowLocationMapRef,
  pageEndCursorsRef,
  inFlightPagesRef,
  jumpFetchTimerRef,
  remoteReloadTimerRef,
  remoteReloadFirstQueuedAtRef,
  windowAbortRef,
  minRevisionRef,
  currentCenterPageRef,
  visiblePageRangeRef,
  programmaticScrollTopRef,
  sparseDeltaRef,
  scrollGeometryRef,
  viewportRef,
  cellFlashesRef,
  drawerRef,
  drawerTarget,
  setDrawerRefreshKey,
  setScrollTop,
  setFilterOpen,
  setSortOpen,
  requestOverlayDraw,
  onTableChanged,
  toast,
}: UseTableDataSourceParams) {
  const [total, setTotal] = useState<number>(initialTable.rowEstimate)
  const [totalExact, setTotalExact] = useState<boolean>(true)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [cacheVersion, setCacheVersion] = useState(0)
  const [galleryLoadingMore, setGalleryLoadingMore] = useState(false)

  // Query filter / sort / quick search
  const [quickSearch, setQuickSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [filterLogic, setFilterLogic] = useState<'and' | 'or'>('and')
  const [filterDrafts, setFilterDrafts] = useState<FilterDraftRow[]>([])
  const [appliedFilter, setAppliedFilter] = useState<AppliedTableFilter>({
    logic: 'and',
    conditions: [],
  })
  const [sortDrafts, setSortDrafts] = useState<SortDraftRow[]>([])
  const [appliedSort, setAppliedSort] = useState<TableSortSpec[]>([])

  const queryEpochRef = useRef<number>(0)
  const queryAbortRef = useRef<AbortController | null>(null)

  // Sync external table/permission updates for same table
  useEffect(() => {
    if (initialTable.id === table.id && initialTable.columns.length > 0 && table.columns.length === 0) {
      setTable(initialTable)
    }
    if (initialPermissions) setPermissions(initialPermissions)
  }, [initialTable, initialPermissions, setPermissions, setTable, table.id, table.columns.length])

  // Debounce quick search
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(quickSearch.trim()), 200)
    return () => window.clearTimeout(timer)
  }, [quickSearch])

  // Load full table metadata + permissions in authenticated mode
  useEffect(() => {
    if (isPublic || !active) return
    const controller = new AbortController()
    const loadMeta = async () => {
      try {
        const detail = await api.table(initialTable.id, controller.signal)
        if (controller.signal.aborted) return
        setTable(detail.table)
        setPermissions(detail.permissions)
        onTableChanged?.(detail.table)
      } catch (caught) {
        if (controller.signal.aborted) return
        if (caught instanceof ApiError && (caught.status === 428 || caught.code === 'SHARE_OPEN_REQUIRED')) {
          try {
            await api.openSharedTable(initialTable.id, undefined, controller.signal)
            const detail = await api.table(initialTable.id, controller.signal)
            if (controller.signal.aborted) return
            setTable(detail.table)
            setPermissions(detail.permissions)
            onTableChanged?.(detail.table)
            return
          } catch (retryErr) {
            if (!controller.signal.aborted) setError(errorMessage(retryErr))
            return
          }
        }
        setError(errorMessage(caught))
      }
    }
    void loadMeta()
    return () => controller.abort()
  }, [api, initialTable.id, isPublic, active])

  const effectiveFilter = useMemo<TableQueryFilter | undefined>(() => {
    if (isSnapshot) return undefined
    const conditions: TableQueryFilter[] = []
    if (debouncedSearch && table.primaryColId) {
      conditions.push({ columnId: table.primaryColId, op: 'contains', value: debouncedSearch })
    }
    if (appliedFilter.conditions.length > 0) {
      if (appliedFilter.conditions.length === 1 && !debouncedSearch) {
        return appliedFilter.conditions[0]
      }
      conditions.push({
        logic: appliedFilter.logic,
        conditions: appliedFilter.conditions,
      })
    }
    if (conditions.length === 0) return undefined
    if (conditions.length === 1) return conditions[0]
    return { logic: 'and', conditions }
  }, [isSnapshot, debouncedSearch, table.primaryColId, appliedFilter])

  const effectiveSort = useMemo<TableSortSpec[] | undefined>(() => {
    if (isSnapshot || appliedSort.length === 0) return undefined
    return appliedSort
  }, [isSnapshot, appliedSort])

  const scalarPatchColumns = useMemo(() => {
    const blocked = queryColumnKeys(effectiveFilter, effectiveSort)
    const selfRelations = new Set(
      table.columns.filter((col) => col.type === 'relation' && col.config.targetTableId === table.id).map((col) => col.id),
    )
    if (selfRelations.size > 0) blocked.add(table.primaryColId)
    for (const col of table.columns) {
      if (col.type !== 'lookup' || !col.config.relationColId) continue
      blocked.add(col.config.relationColId)
      if (selfRelations.has(col.config.relationColId) && col.config.targetColumnId) {
        blocked.add(col.config.targetColumnId)
      }
    }
    const safe = new Map<string, TableColumn>()
    for (const col of table.columns) {
      if (col.type === 'relation' || col.type === 'lookup' || blocked.has(col.id) || blocked.has(col.name)) continue
      safe.set(col.id, col)
    }
    return safe
  }, [effectiveFilter, effectiveSort, table.columns, table.id, table.primaryColId])
  const scalarPatchColumnsRef = useRef(scalarPatchColumns)
  scalarPatchColumnsRef.current = scalarPatchColumns

  const putCachedPage = useCallback(
    (pageIndex: number, pageRows: TableRow[], nextCursorStr?: string, protectedPages?: ReadonlySet<number>) => {
      const map = pageCacheRef.current
      const locMap = rowLocationMapRef.current
      const previousPage = map.get(pageIndex)
      if (previousPage) {
        const rowsById = new Map(previousPage.map((row) => [row.id, row]))
        pageRows = pageRows.map((row) => {
          const previous = rowsById.get(row.id)
          return previous && previous.version > row.version ? previous : row
        })
        for (const oldRow of previousPage) {
          const cur = locMap.get(oldRow.id)
          if (cur && cur.pageIndex === pageIndex) locMap.delete(oldRow.id)
        }
      }
      map.delete(pageIndex)
      map.set(pageIndex, pageRows)
      for (let idx = 0; idx < pageRows.length; idx += 1) {
        locMap.set(pageRows[idx].id, { pageIndex, index: idx })
      }
      if (nextCursorStr) {
        pageEndCursorsRef.current.set(pageIndex, nextCursorStr)
      } else {
        pageEndCursorsRef.current.delete(pageIndex)
      }
      while (map.size > MAX_CACHED_PAGES) {
        let evicted = false
        for (const oldestKey of map.keys()) {
          if (oldestKey !== 0 && !protectedPages?.has(oldestKey)) {
            const evictedRows = map.get(oldestKey)
            if (evictedRows) {
              for (const oldRow of evictedRows) {
                const cur = locMap.get(oldRow.id)
                if (cur && cur.pageIndex === oldestKey) locMap.delete(oldRow.id)
              }
            }
            map.delete(oldestKey)
            pageEndCursorsRef.current.delete(oldestKey)
            evicted = true
            break
          }
        }
        if (!evicted) break
      }
      setCacheVersion((v) => v + 1)
    },
    [pageCacheRef, pageEndCursorsRef, rowLocationMapRef],
  )

  const cachedRows = useMemo<TableRow[]>(() => {
    void cacheVersion
    const entries = [...pageCacheRef.current.entries()].sort((a, b) => a[0] - b[0])
    const seen = new Set<string>()
    const list: TableRow[] = []
    for (const [, pageRows] of entries) {
      for (const r of pageRows) {
        if (!seen.has(r.id)) {
          seen.add(r.id)
          list.push(r)
        }
      }
    }
    return list
  }, [cacheVersion, pageCacheRef])

  const tableColumnsRef = useRef(table.columns)
  tableColumnsRef.current = table.columns

  const executeQuery = useCallback(
    async (options: { cursor?: string; offset?: number; minRevision?: number; signal?: AbortSignal } = {}) => {
      const projectedCols = selectColumnsRef.current
      if (projectedCols) {
        const projectedSet = new Set(projectedCols)
        for (const col of tableColumnsRef.current) {
          if (!projectedSet.has(col.id)) omittedColsInCacheRef.current.add(col.id)
        }
      } else {
        omittedColsInCacheRef.current.clear()
      }
      const payload: TableQueryInput = {
        ...(effectiveFilter ? { filter: effectiveFilter } : {}),
        ...(effectiveSort ? { sort: effectiveSort } : {}),
        ...(projectedCols ? { selectColumns: projectedCols } : {}),
        limit: PAGE_LIMIT,
        ...(options.cursor ? { cursor: options.cursor } : options.offset && options.offset > 0 ? { offset: options.offset } : {}),
        ...(!isSnapshot && options.minRevision && options.minRevision > 0 ? { minRevision: options.minRevision } : {}),
      }

      if (publicShare) {
        return api.queryPublicTableShare(
          publicShare.shareToken,
          {
            visitorId: publicShare.visitorId,
            visitorName: publicShare.visitorName,
            viewToken: publicShare.viewToken,
            ...payload,
          },
          options.signal,
        )
      }

      try {
        return await api.queryTableRows(table.id, payload, options.signal)
      } catch (caught) {
        if (caught instanceof ApiError && (caught.status === 428 || caught.code === 'SHARE_OPEN_REQUIRED')) {
          await api.openSharedTable(table.id, undefined, options.signal)
          return api.queryTableRows(table.id, payload, options.signal)
        }
        throw caught
      }
    },
    [api, table.id, effectiveFilter, effectiveSort, isSnapshot, publicShare, selectColumnsRef, omittedColsInCacheRef],
  )

  const applyTotalPreservingViewport = useCallback(
    (nextTotal: number, nextTotalExact: boolean) => {
      const geo = scrollGeometryRef.current
      if (nextTotal > 0 && nextTotal !== geo.effectiveTotal) {
        const nextNaturalHeight = nextTotal * geo.baseRowHeight + sparseDeltaRef.current
        if (nextNaturalHeight > MAX_VIRTUAL_SCROLL_HEIGHT) {
          const nextVirtualHeight = Math.min(nextNaturalHeight, MAX_VIRTUAL_SCROLL_HEIGHT)
          const nextMaxScrollTop = Math.max(0, nextVirtualHeight - geo.viewportHeight)
          const nextVisibleCap = Math.max(1, geo.viewportHeight / geo.baseRowHeight)
          const nextMaxFirstRowFloat = Math.max(0, nextTotal - nextVisibleCap)
          const clampedAnchor = Math.max(0, Math.min(nextMaxFirstRowFloat, geo.firstRowFloat))
          const anchoredTop = nextMaxFirstRowFloat > 0 ? (clampedAnchor / nextMaxFirstRowFloat) * nextMaxScrollTop : 0
          programmaticScrollTopRef.current = anchoredTop
          if (viewportRef.current) {
            viewportRef.current.scrollTop = anchoredTop
          }
          setScrollTop(anchoredTop)
        }
      }
      setTotal(nextTotal)
      setTotalExact(nextTotalExact)
    },
    [programmaticScrollTopRef, scrollGeometryRef, setScrollTop, sparseDeltaRef, viewportRef],
  )

  const drawerTargetRef = useRef(drawerTarget)
  drawerTargetRef.current = drawerTarget

  const reloadRows = useCallback(
    async (explicitMinRevision?: number, preserveViewport = false) => {
      queryAbortRef.current?.abort()
      windowAbortRef.current?.abort()
      windowAbortRef.current = new AbortController()
      if (jumpFetchTimerRef.current !== null) {
        window.clearTimeout(jumpFetchTimerRef.current)
        jumpFetchTimerRef.current = null
      }
      if (remoteReloadTimerRef.current !== null) {
        window.clearTimeout(remoteReloadTimerRef.current)
        remoteReloadTimerRef.current = null
      }
      remoteReloadFirstQueuedAtRef.current = null
      const abortController = new AbortController()
      queryAbortRef.current = abortController
      const epoch = ++queryEpochRef.current
      const minRev = Math.max(explicitMinRevision ?? 0, minRevisionRef.current)

      const anchorPage = preserveViewport ? currentCenterPageRef.current : 0
      const targetPages: number[] = []
      if (preserveViewport) {
        const { first, last } = visiblePageRangeRef.current
        const spanStart = Math.max(0, Math.min(first, anchorPage))
        const spanEnd = Math.min(spanStart + 3, Math.max(last, anchorPage))
        for (let p = spanStart; p <= spanEnd; p += 1) {
          targetPages.push(p)
        }
        if (!targetPages.includes(anchorPage)) targetPages.push(anchorPage)
      } else {
        targetPages.push(0)
      }

      if (!preserveViewport) {
        pageCacheRef.current.clear()
        rowLocationMapRef.current.clear()
        pageEndCursorsRef.current.clear()
        inFlightPagesRef.current.clear()
        setCacheVersion((v) => v + 1)
      } else {
        pageEndCursorsRef.current.clear()
        inFlightPagesRef.current.clear()
      }

      const showLoadingState = !preserveViewport || pageCacheRef.current.size === 0
      if (showLoadingState) {
        setLoading(true)
      }
      setError(null)
      try {
        const fetched = await Promise.all(
          targetPages.map(async (pageIdx) => {
            const pageRes: TableQueryResponse = await executeQuery({
              ...(pageIdx > 0 ? { offset: pageIdx * PAGE_LIMIT } : {}),
              minRevision: minRev,
              signal: abortController.signal,
            })
            return [pageIdx, pageRes] as const
          }),
        )
        if (queryEpochRef.current !== epoch || abortController.signal.aborted) return
        const keepPages = new Set(targetPages)
        if (preserveViewport) {
          for (const [pageIndex, oldRows] of pageCacheRef.current.entries()) {
            if (!keepPages.has(pageIndex)) {
              for (const oldRow of oldRows) {
                const cur = rowLocationMapRef.current.get(oldRow.id)
                if (cur && cur.pageIndex === pageIndex) rowLocationMapRef.current.delete(oldRow.id)
              }
              pageCacheRef.current.delete(pageIndex)
            }
          }
        }
        for (const [pageIdx, pageRes] of fetched) {
          putCachedPage(pageIdx, pageRes.rows, pageRes.nextCursor, keepPages)
        }
        const primaryEntry = fetched.find(([pageIdx]) => pageIdx === anchorPage) ?? fetched[0]
        const res = primaryEntry[1]
        if (drawerRef.current && drawerTargetRef.current?.tableId === table.id) setDrawerRefreshKey(epoch)
        if (preserveViewport) {
          applyTotalPreservingViewport(res.total, res.totalExact)
        } else {
          setTotal(res.total)
          setTotalExact(res.totalExact)
          if (viewportRef.current) {
            viewportRef.current.scrollTop = 0
            setScrollTop(0)
          }
        }
        if (res.revision > minRevisionRef.current) {
          minRevisionRef.current = res.revision
        }
        if (res.columns && res.columns.length > 0) {
          setTable((prev) => ({ ...prev, revision: Math.max(prev.revision, res.revision), columns: res.columns! }))
        }
      } catch (caught) {
        if (queryEpochRef.current !== epoch || abortController.signal.aborted) return
        if (publicShare && isShareExpiredError(caught)) {
          publicShare.onExpired()
          return
        }
        setError(errorMessage(caught))
      } finally {
        if (showLoadingState && queryEpochRef.current === epoch) setLoading(false)
      }
    },
    [
      applyTotalPreservingViewport,
      currentCenterPageRef,
      drawerRef,
      executeQuery,
      inFlightPagesRef,
      jumpFetchTimerRef,
      minRevisionRef,
      pageCacheRef,
      pageEndCursorsRef,
      publicShare,
      putCachedPage,
      remoteReloadFirstQueuedAtRef,
      remoteReloadTimerRef,
      rowLocationMapRef,
      setDrawerRefreshKey,
      setScrollTop,
      setTable,
      table.id,
      viewportRef,
      visiblePageRangeRef,
      windowAbortRef,
    ],
  )

  const reloadRowsRef = useRef(reloadRows)
  useEffect(() => {
    reloadRowsRef.current = reloadRows
    if (!active) return
    void reloadRows()
    return () => {
      queryAbortRef.current?.abort()
    }
  }, [active, reloadRows])

  const fetchWindowPage = useCallback(
    async (pageIndex: number, protectedPages?: ReadonlySet<number>) => {
      if (pageCacheRef.current.has(pageIndex) || inFlightPagesRef.current.has(pageIndex)) return
      const epoch = queryEpochRef.current
      const windowSignal = windowAbortRef.current?.signal
      inFlightPagesRef.current.add(pageIndex)
      try {
        const prevCursor = pageIndex > 0 ? pageEndCursorsRef.current.get(pageIndex - 1) : undefined
        const res = await executeQuery({
          ...(prevCursor ? { cursor: prevCursor } : { offset: pageIndex * PAGE_LIMIT }),
          minRevision: minRevisionRef.current,
          ...(windowSignal ? { signal: windowSignal } : {}),
        })
        if (queryEpochRef.current !== epoch || windowSignal?.aborted) return
        putCachedPage(pageIndex, res.rows, res.nextCursor, protectedPages)
        if (res.total > 0) {
          applyTotalPreservingViewport(res.total, res.totalExact)
        }
      } catch (caught) {
        if (queryEpochRef.current !== epoch || windowSignal?.aborted) return
        if (publicShare && isShareExpiredError(caught)) {
          publicShare.onExpired()
          return
        }
        toast.error(errorMessage(caught))
      } finally {
        inFlightPagesRef.current.delete(pageIndex)
      }
    },
    [
      applyTotalPreservingViewport,
      executeQuery,
      inFlightPagesRef,
      minRevisionRef,
      pageCacheRef,
      pageEndCursorsRef,
      publicShare,
      putCachedPage,
      toast,
      windowAbortRef,
    ],
  )

  const handleLoadMoreGalleryRows = useCallback(async () => {
    if (galleryLoadingMore || loading) return
    const nextPageIndex = Math.floor(cachedRows.length / PAGE_LIMIT)
    if (cachedRows.length >= total) return
    setGalleryLoadingMore(true)
    try {
      await fetchWindowPage(nextPageIndex)
    } finally {
      setGalleryLoadingMore(false)
    }
  }, [cachedRows.length, fetchWindowPage, galleryLoadingMore, loading, total])

  const refreshTailPageInPlace = useCallback(
    async (pageIndex: number, minRev: number) => {
      if (inFlightPagesRef.current.has(pageIndex)) return
      const epoch = queryEpochRef.current
      const windowSignal = windowAbortRef.current?.signal
      inFlightPagesRef.current.add(pageIndex)
      try {
        const res = await executeQuery({
          ...(pageIndex > 0 ? { offset: pageIndex * PAGE_LIMIT } : {}),
          minRevision: minRev,
          ...(windowSignal ? { signal: windowSignal } : {}),
        })
        if (queryEpochRef.current !== epoch || windowSignal?.aborted) return
        const { first, last } = visiblePageRangeRef.current
        const keep = new Set<number>()
        for (let p = first; p <= last; p += 1) keep.add(p)
        putCachedPage(pageIndex, res.rows, res.nextCursor, keep)
        if (res.total > 0) {
          applyTotalPreservingViewport(res.total, res.totalExact)
        }
      } catch {
        // Transient tail refresh errors fall back naturally on subsequent scroll or mutation.
      } finally {
        inFlightPagesRef.current.delete(pageIndex)
      }
    },
    [applyTotalPreservingViewport, executeQuery, inFlightPagesRef, putCachedPage, visiblePageRangeRef, windowAbortRef],
  )

  const findGlobalRowIndex = useCallback(
    (targetRowId: string): { globalIndex: number; row: TableRow } | null => {
      for (const [pageIdx, pageRows] of pageCacheRef.current.entries()) {
        const idx = pageRows.findIndex((item) => item.id === targetRowId)
        if (idx >= 0) {
          return { globalIndex: pageIdx * PAGE_LIMIT + idx, row: pageRows[idx] }
        }
      }
      return null
    },
    [pageCacheRef],
  )

  const hasActiveFilter = appliedFilter.conditions.length > 0 || Boolean(debouncedSearch)

  const applyQuickColumnSort = useCallback((columnId: string, direction: 'asc' | 'desc') => {
    const nextSort: TableSortSpec[] = [{ columnId, direction }]
    setAppliedSort(nextSort)
    setSortDrafts([{ id: `sort-${columnId}`, columnId, direction }])
  }, [])

  const openColumnFilter = useCallback(
    (column: TableColumn) => {
      const ops = operatorsForColumnType(column.type)
      if (ops.length === 0) return
      setFilterDrafts((prev) => {
        if (prev.some((item) => item.columnId === column.id)) return prev
        return [...prev, { id: `flt-${Date.now()}`, columnId: column.id, op: ops[0], value: '', valueTo: '' }]
      })
      setSortOpen(false)
      setFilterOpen(true)
    },
    [setFilterOpen, setSortOpen],
  )

  const applyFilterDrafts = useCallback(() => {
    const built = filterDrafts
      .map((row) => buildCondition(row, table.columns))
      .filter((item): item is TableFilterCondition => item !== null)
    setAppliedFilter({ logic: filterLogic, conditions: built })
    setFilterOpen(false)
  }, [filterDrafts, filterLogic, setFilterOpen, table.columns])

  const clearAllFilters = useCallback(() => {
    setFilterDrafts([])
    setAppliedFilter({ logic: 'and', conditions: [] })
    setFilterOpen(false)
  }, [setFilterOpen])

  const applySortDrafts = useCallback(() => {
    const seen = new Set<string>()
    const next: TableSortSpec[] = []
    for (const draft of sortDrafts) {
      if (!draft.columnId || seen.has(draft.columnId)) continue
      seen.add(draft.columnId)
      next.push({ columnId: draft.columnId, direction: draft.direction })
    }
    setAppliedSort(next)
    setSortOpen(false)
  }, [setSortOpen, sortDrafts])

  const { handleRemoteMutation, handleWelcomeRevision } = useTableCollabSync({
    api,
    table,
    setTable,
    setPermissions,
    setCacheVersion,
    isPublic,
    selfViewerId,
    hasActiveFilter,
    appliedSortLength: appliedSort.length,
    scalarPatchColumns,
    drawerTarget,
    drawerRef,
    minRevisionRef,
    pageCacheRef,
    rowLocationMapRef,
    cellFlashesRef,
    scrollGeometryRef,
    remoteReloadTimerRef,
    remoteReloadFirstQueuedAtRef,
    reloadRowsRef,
    applyTotalPreservingViewport,
    refreshTailPageInPlace,
    requestOverlayDraw,
    onTableChanged,
  })

  const resetQueryStateForTable = useCallback((rowEstimate: number) => {
    setGalleryLoadingMore(false)
    setCacheVersion((v) => v + 1)
    setTotal(rowEstimate)
    setQuickSearch('')
    setDebouncedSearch('')
    setFilterDrafts([])
    setAppliedFilter({ logic: 'and', conditions: [] })
    setSortDrafts([])
    setAppliedSort([])
    setError(null)
  }, [])

  return {
    total,
    setTotal,
    totalExact,
    setTotalExact,
    loading,
    error,
    setError,
    cacheVersion,
    setCacheVersion,
    cachedRows,
    galleryLoadingMore,
    quickSearch,
    setQuickSearch,
    debouncedSearch,
    setDebouncedSearch,
    filterLogic,
    setFilterLogic,
    filterDrafts,
    setFilterDrafts,
    appliedFilter,
    setAppliedFilter,
    sortDrafts,
    setSortDrafts,
    appliedSort,
    setAppliedSort,
    hasActiveFilter,
    scalarPatchColumnsRef,
    putCachedPage,
    executeQuery,
    reloadRows,
    reloadRowsRef,
    fetchWindowPage,
    handleLoadMoreGalleryRows,
    findGlobalRowIndex,
    applyQuickColumnSort,
    openColumnFilter,
    applyFilterDrafts,
    clearAllFilters,
    applySortDrafts,
    handleRemoteMutation,
    handleWelcomeRevision,
    resetQueryStateForTable,
  }
}
