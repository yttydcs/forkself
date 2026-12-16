import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { TableRow } from '@/table-contract'
import type { CanvasVisibleRow } from '@/table-canvas-engine'
import {
  buildSparseRowMetrics,
  clampRowHeight,
  unscaledFirstRowFloat,
  unscaledRowTop,
} from '@/table-layout-helpers'
import {
  DATA_TABLE_OVERSCAN,
  JUMP_FETCH_DEBOUNCE_MS,
  MAX_VIRTUAL_SCROLL_HEIGHT,
  PAGE_LIMIT,
} from './types'
import type { ScrollGeometry } from './types'

type ToastLike = {
  info: (message: string) => void
}

export type UseTableVirtualViewportParams = {
  active: boolean
  loading: boolean
  total: number
  baseRowHeight: number
  customRowHeights: Record<string, number>
  rowIndicesMap: Record<string, number>
  cacheVersion: number
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  pageEndCursorsRef: MutableRefObject<Map<number, string>>
  inFlightPagesRef: MutableRefObject<Set<number>>
  jumpFetchTimerRef: MutableRefObject<number | null>
  scrollBadgeTimerRef: MutableRefObject<number | null>
  scrollGeometryRef: MutableRefObject<ScrollGeometry>
  currentCenterPageRef: MutableRefObject<number>
  visiblePageRangeRef: MutableRefObject<{ first: number; last: number }>
  programmaticScrollTopRef: MutableRefObject<number | null>
  sparseDeltaRef: MutableRefObject<number>
  viewportRef: RefObject<HTMLDivElement | null>
  theadWrapRef: RefObject<HTMLDivElement | null>
  scrollTop: number
  setScrollTop: Dispatch<SetStateAction<number>>
  scrollLeft: number
  setScrollLeft: Dispatch<SetStateAction<number>>
  viewportWidth: number
  setViewportWidth: Dispatch<SetStateAction<number>>
  viewportHeight: number
  setViewportHeight: Dispatch<SetStateAction<number>>
  fetchWindowPage: (pageIndex: number, protectedPages?: ReadonlySet<number>) => Promise<void>
  findGlobalRowIndex: (targetRowId: string) => { globalIndex: number; row: TableRow } | null
  setFocusedRowId: Dispatch<SetStateAction<string | null>>
  setJumpHighlightRowId: Dispatch<SetStateAction<string | null>>
  toast: ToastLike
}

export function useTableVirtualViewport({
  active,
  loading,
  total,
  baseRowHeight,
  customRowHeights,
  rowIndicesMap,
  cacheVersion,
  pageCacheRef,
  pageEndCursorsRef,
  inFlightPagesRef,
  jumpFetchTimerRef,
  scrollBadgeTimerRef,
  scrollGeometryRef,
  currentCenterPageRef,
  visiblePageRangeRef,
  programmaticScrollTopRef,
  sparseDeltaRef,
  viewportRef,
  theadWrapRef,
  scrollTop,
  setScrollTop,
  scrollLeft,
  setScrollLeft,
  viewportHeight,
  setViewportWidth,
  setViewportHeight,
  fetchWindowPage,
  findGlobalRowIndex,
  setFocusedRowId,
  setJumpHighlightRowId,
  toast,
}: UseTableVirtualViewportParams) {
  const [scrollbarSpacerWidth, setScrollbarSpacerWidth] = useState(0)
  const [scrollBadgeVisible, setScrollBadgeVisible] = useState(false)

  // Track viewport size & vertical scrollbar width for split header & HiDPI Canvas alignment
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    let prevMeasuredH = el.clientHeight
    const updateMetrics = () => {
      const measuredW = el.clientWidth
      const measuredH = el.clientHeight
      if (measuredW > 0) setViewportWidth((prev) => (prev === measuredW ? prev : measuredW))
      if (measuredH > 0) {
        const geo = scrollGeometryRef.current
        if (
          prevMeasuredH > 0 &&
          measuredH !== prevMeasuredH &&
          geo.isScaledScroll &&
          geo.effectiveTotal > 0 &&
          geo.baseRowHeight > 0 &&
          el.scrollTop > 0
        ) {
          const nextMaxScrollTop = Math.max(0, geo.virtualHeight - measuredH)
          const nextVisibleCapacity = Math.max(1, measuredH / geo.baseRowHeight)
          const nextMaxFirstRow = Math.max(0, geo.effectiveTotal - nextVisibleCapacity)
          if (nextMaxScrollTop > 0 && nextMaxFirstRow > 0) {
            const anchoredRow = Math.min(nextMaxFirstRow, Math.max(0, geo.firstRowFloat))
            const anchoredTop = (anchoredRow / nextMaxFirstRow) * nextMaxScrollTop
            if (Math.abs(anchoredTop - el.scrollTop) >= 0.5) {
              el.scrollTop = anchoredTop
              setScrollTop(el.scrollTop)
            }
          }
        }
        prevMeasuredH = measuredH
        setViewportHeight((prev) => (prev === measuredH ? prev : measuredH))
      }
      const sbWidth = Math.max(0, el.offsetWidth - el.clientWidth)
      setScrollbarSpacerWidth((prev) => (prev === sbWidth ? prev : sbWidth))
    }
    updateMetrics()
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateMetrics)
      observer.observe(el)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', updateMetrics)
    return () => window.removeEventListener('resize', updateMetrics)
  }, [scrollGeometryRef, setScrollTop, setViewportHeight, setViewportWidth, viewportRef])

  const hasRows = total > 0
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const sbWidth = Math.max(0, el.offsetWidth - el.clientWidth)
    setScrollbarSpacerWidth((prev) => (prev === sbWidth ? prev : sbWidth))
  }, [hasRows, loading, viewportRef])

  const pageZeroLen = pageCacheRef.current.get(0)?.length ?? 0
  const effectiveTotal = Math.max(total, pageZeroLen)

  const mergedRowIndices = useMemo<Record<string, number>>(() => {
    void cacheVersion
    const customIds = Object.keys(customRowHeights)
    if (customIds.length === 0) return rowIndicesMap
    const out: Record<string, number> = { ...rowIndicesMap }
    for (const [pageIdx, pageRows] of pageCacheRef.current.entries()) {
      for (let i = 0; i < pageRows.length; i += 1) {
        const rid = pageRows[i].id
        if (customRowHeights[rid] !== undefined) {
          out[rid] = pageIdx * PAGE_LIMIT + i
        }
      }
    }
    return out
  }, [cacheVersion, customRowHeights, pageCacheRef, rowIndicesMap])

  const sparseRowMetrics = useMemo(
    () => buildSparseRowMetrics(baseRowHeight, effectiveTotal, customRowHeights, mergedRowIndices),
    [baseRowHeight, effectiveTotal, customRowHeights, mergedRowIndices],
  )
  sparseDeltaRef.current = sparseRowMetrics.totalDelta

  const naturalHeight = effectiveTotal * baseRowHeight + sparseRowMetrics.totalDelta
  const virtualHeight = Math.min(naturalHeight, MAX_VIRTUAL_SCROLL_HEIGHT)
  const isScaledScroll = naturalHeight > MAX_VIRTUAL_SCROLL_HEIGHT
  const maxScrollTop = Math.max(0, virtualHeight - viewportHeight)
  const visibleCapacity = Math.max(1, viewportHeight / baseRowHeight)
  const maxFirstRowFloat = Math.max(0, effectiveTotal - visibleCapacity)
  const firstRowFloat = isScaledScroll
    ? maxScrollTop > 0
      ? Math.min(1, Math.max(0, scrollTop / maxScrollTop)) * maxFirstRowFloat
      : 0
    : unscaledFirstRowFloat(sparseRowMetrics, effectiveTotal, scrollTop)

  const startIndex = Math.max(0, Math.floor(firstRowFloat) - DATA_TABLE_OVERSCAN)
  const endIndex = Math.min(effectiveTotal, Math.ceil(firstRowFloat + visibleCapacity) + DATA_TABLE_OVERSCAN)
  const firstNeededPage = Math.floor(startIndex / PAGE_LIMIT)
  const lastNeededPage = Math.floor(Math.max(0, endIndex - 1) / PAGE_LIMIT)
  currentCenterPageRef.current = Math.floor(Math.max(0, Math.round(firstRowFloat)) / PAGE_LIMIT)
  visiblePageRangeRef.current = { first: firstNeededPage, last: lastNeededPage }

  const rowHeightFor = useCallback(
    (rowIndex: number, row?: TableRow): number => {
      if (row && customRowHeights[row.id] !== undefined) {
        return clampRowHeight(customRowHeights[row.id])
      }
      return sparseRowMetrics.byIndex.get(rowIndex) ?? baseRowHeight
    },
    [baseRowHeight, customRowHeights, sparseRowMetrics],
  )

  const scaledWindowTops = useMemo<Map<number, number>>(() => {
    void cacheVersion
    const map = new Map<number, number>()
    if (!isScaledScroll || endIndex <= startIndex) return map
    const anchorIdx = Math.min(endIndex - 1, Math.max(startIndex, Math.floor(firstRowFloat)))
    const anchorRow = pageCacheRef.current.get(Math.floor(anchorIdx / PAGE_LIMIT))?.[anchorIdx % PAGE_LIMIT]
    const anchorH = rowHeightFor(anchorIdx, anchorRow)
    const anchorFrac = Math.max(0, firstRowFloat - anchorIdx)
    const anchorTop = Math.round(scrollTop - anchorFrac * anchorH)
    map.set(anchorIdx, anchorTop)
    let cursorDown = anchorTop + anchorH
    for (let i = anchorIdx + 1; i < endIndex; i += 1) {
      map.set(i, cursorDown)
      const r = pageCacheRef.current.get(Math.floor(i / PAGE_LIMIT))?.[i % PAGE_LIMIT]
      cursorDown += rowHeightFor(i, r)
    }
    let cursorUp = anchorTop
    for (let i = anchorIdx - 1; i >= startIndex; i -= 1) {
      const r = pageCacheRef.current.get(Math.floor(i / PAGE_LIMIT))?.[i % PAGE_LIMIT]
      cursorUp -= rowHeightFor(i, r)
      map.set(i, cursorUp)
    }
    return map
  }, [isScaledScroll, startIndex, endIndex, firstRowFloat, scrollTop, cacheVersion, pageCacheRef, rowHeightFor])

  scrollGeometryRef.current = {
    isScaledScroll,
    virtualHeight,
    effectiveTotal,
    maxScrollTop,
    maxFirstRowFloat,
    firstRowFloat,
    viewportHeight,
    baseRowHeight,
  }

  // Normalize mouse-wheel step on >444k-row scaled virtual scroll
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      const geo = scrollGeometryRef.current
      if (!geo.isScaledScroll || event.ctrlKey || event.shiftKey || event.deltaY === 0 || geo.maxFirstRowFloat <= 0 || geo.maxScrollTop <= 0) {
        return
      }
      event.preventDefault()
      const pixelDeltaY =
        event.deltaMode === 1
          ? event.deltaY * geo.baseRowHeight
          : event.deltaMode === 2
            ? event.deltaY * geo.viewportHeight
            : event.deltaY
      const deltaRows = pixelDeltaY / geo.baseRowHeight
      const nextFirstRow = Math.min(geo.maxFirstRowFloat, Math.max(0, geo.firstRowFloat + deltaRows))
      el.scrollTop = (nextFirstRow / geo.maxFirstRowFloat) * geo.maxScrollTop
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [scrollGeometryRef, viewportRef])

  // On-demand sparse window fetcher (0ms immediate for sequential cursor pages, 90ms debounced for scrollbar jumps)
  useEffect(() => {
    if (!active || loading || effectiveTotal <= 0) return
    const protectedPages = new Set<number>()
    const missingPages: number[] = []
    for (let p = firstNeededPage; p <= lastNeededPage; p += 1) {
      protectedPages.add(p)
      if (!pageCacheRef.current.has(p) && !inFlightPagesRef.current.has(p)) {
        missingPages.push(p)
      }
    }
    if (missingPages.length === 0) return

    const isSequential = missingPages.every((p) => p === 0 || pageEndCursorsRef.current.has(p - 1))
    if (isSequential) {
      for (const p of missingPages) {
        void fetchWindowPage(p, protectedPages)
      }
      return
    }

    if (jumpFetchTimerRef.current !== null) {
      window.clearTimeout(jumpFetchTimerRef.current)
    }
    jumpFetchTimerRef.current = window.setTimeout(() => {
      jumpFetchTimerRef.current = null
      for (let p = firstNeededPage; p <= lastNeededPage; p += 1) {
        if (!pageCacheRef.current.has(p) && !inFlightPagesRef.current.has(p)) {
          void fetchWindowPage(p, protectedPages)
        }
      }
    }, JUMP_FETCH_DEBOUNCE_MS)

    return () => {
      if (jumpFetchTimerRef.current !== null) {
        window.clearTimeout(jumpFetchTimerRef.current)
        jumpFetchTimerRef.current = null
      }
    }
  }, [
    active,
    loading,
    effectiveTotal,
    firstNeededPage,
    lastNeededPage,
    cacheVersion,
    fetchWindowPage,
    inFlightPagesRef,
    jumpFetchTimerRef,
    pageCacheRef,
    pageEndCursorsRef,
  ])

  const scrollViewportToRowIndex = useCallback(
    (targetIndex: number) => {
      const el = viewportRef.current
      if (!el || effectiveTotal <= 0) return
      const clampedIdx = Math.max(0, Math.min(effectiveTotal - 1, targetIndex))
      const targetFirstRow = Math.max(0, Math.min(maxFirstRowFloat, clampedIdx - Math.floor(visibleCapacity / 3)))
      const nextScrollTop = isScaledScroll && maxFirstRowFloat > 0
        ? (targetFirstRow / maxFirstRowFloat) * maxScrollTop
        : unscaledRowTop(sparseRowMetrics, Math.floor(targetFirstRow))
      el.scrollTop = nextScrollTop
      setScrollTop(nextScrollTop)
    },
    [effectiveTotal, isScaledScroll, maxFirstRowFloat, maxScrollTop, setScrollTop, sparseRowMetrics, viewportRef, visibleCapacity],
  )

  const handleJumpToRow = useCallback(
    (targetRowId: string) => {
      const found = findGlobalRowIndex(targetRowId)
      if (!found) {
        toast.info('该协作者所在行尚未加载到当前缓存窗口。')
        return
      }
      scrollViewportToRowIndex(found.globalIndex)
      setFocusedRowId(targetRowId)
      setJumpHighlightRowId(targetRowId)
      window.setTimeout(() => {
        setJumpHighlightRowId((cur) => (cur === targetRowId ? null : cur))
      }, 1500)
    },
    [findGlobalRowIndex, scrollViewportToRowIndex, setFocusedRowId, setJumpHighlightRowId, toast],
  )

  const handleJumpToRowIndex = useCallback(
    (targetRowIndex: number) => {
      scrollViewportToRowIndex(targetRowIndex)
    },
    [scrollViewportToRowIndex],
  )

  const scrollLeftRef = useRef(scrollLeft)
  scrollLeftRef.current = scrollLeft
  const scrollTopRef = useRef(scrollTop)
  scrollTopRef.current = scrollTop

  const handleViewportScroll = useCallback(() => {
    const el = viewportRef.current
    if (!el) return
    if (theadWrapRef.current && theadWrapRef.current.scrollLeft !== el.scrollLeft) {
      theadWrapRef.current.scrollLeft = el.scrollLeft
    }
    if (el.scrollLeft !== scrollLeftRef.current) {
      setScrollLeft(el.scrollLeft)
    }
    const nextTop = el.scrollTop
    if (nextTop !== scrollTopRef.current) {
      setScrollTop(nextTop)
      const progTop = programmaticScrollTopRef.current
      if (progTop !== null && Math.abs(nextTop - progTop) <= 1) {
        programmaticScrollTopRef.current = null
      } else if (effectiveTotal > 200) {
        setScrollBadgeVisible(true)
        if (scrollBadgeTimerRef.current !== null) {
          window.clearTimeout(scrollBadgeTimerRef.current)
        }
        scrollBadgeTimerRef.current = window.setTimeout(() => {
          setScrollBadgeVisible(false)
          scrollBadgeTimerRef.current = null
        }, 900)
      }
    }
  }, [effectiveTotal, programmaticScrollTopRef, scrollBadgeTimerRef, setScrollLeft, setScrollTop, theadWrapRef, viewportRef])

  const canvasVisibleRows = useMemo<CanvasVisibleRow[]>(() => {
    void cacheVersion
    if (effectiveTotal <= 0 || endIndex <= startIndex) return []
    const list: CanvasVisibleRow[] = []
    for (let rowIndex = startIndex; rowIndex < endIndex; rowIndex += 1) {
      const pageIdx = Math.floor(rowIndex / PAGE_LIMIT)
      const row = pageCacheRef.current.get(pageIdx)?.[rowIndex % PAGE_LIMIT]
      const height = rowHeightFor(rowIndex, row)
      const absTop = isScaledScroll
        ? (scaledWindowTops.get(rowIndex) ?? Math.round(scrollTop + (rowIndex - firstRowFloat) * baseRowHeight))
        : unscaledRowTop(sparseRowMetrics, rowIndex)
      list.push({
        rowIndex,
        row,
        viewportY: absTop - scrollTop,
        height,
      })
    }
    return list
  }, [
    cacheVersion,
    effectiveTotal,
    startIndex,
    endIndex,
    isScaledScroll,
    scaledWindowTops,
    scrollTop,
    firstRowFloat,
    baseRowHeight,
    sparseRowMetrics,
    pageCacheRef,
    rowHeightFor,
  ])

  return {
    effectiveTotal,
    virtualHeight,
    visibleCapacity,
    firstRowFloat,
    scrollbarSpacerWidth,
    scrollBadgeVisible,
    rowHeightFor,
    canvasVisibleRows,
    scrollViewportToRowIndex,
    handleJumpToRow,
    handleJumpToRowIndex,
    handleViewportScroll,
  }
}
