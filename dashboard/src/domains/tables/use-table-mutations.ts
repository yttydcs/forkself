import { useCallback, useRef, useState } from 'react'
import type { Dispatch, FormEvent, MutableRefObject, RefObject, SetStateAction } from 'react'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import {
  applyTableRowScalarPatch,
  extractRelationLinks,
  serializeRowsToCsv,
} from '@/table-contract'
import type {
  TableColumn,
  TableNumberFormat,
  TablePresenceViewer,
  TableQueryResponse,
  TableRow,
  TableSortSpec,
  TableSummary,
} from '@/table-contract'
import type { CellFlashPulse, PendingCellSave } from '@/table-canvas-engine'
import { chunkImportedRows } from '@/table-row-drawer'
import type { CsvImportProgress } from '@/table-row-drawer'
import { errorMessage } from '@/use-platform'
import { MAX_VIRTUAL_SCROLL_HEIGHT, PAGE_LIMIT } from './types'
import type {
  AppliedTableFilter,
  EditingCellState,
  PublicTableShareAdapter,
  QueuedRowPatch,
} from './types'
import { isCanonicalPatchValue, isShareExpiredError } from './table-view-helpers'

type ToastLike = {
  success: (message: string) => void
  error: (message: string) => void
}

export type UseTableMutationsParams = {
  api: PlatformApi
  table: TableSummary
  setTable: Dispatch<SetStateAction<TableSummary>>
  canWriteRows: boolean
  canManageSchema: boolean
  isPublic: boolean
  publicShare?: PublicTableShareAdapter
  total: number
  setTotal: Dispatch<SetStateAction<number>>
  setTotalExact: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string | null>>
  setCacheVersion: Dispatch<SetStateAction<number>>
  cachedRows: TableRow[]
  visibleColumns: TableColumn[]
  effectiveHiddenIds: Set<string>
  numberFormats: Record<string, TableNumberFormat>
  appliedFilter: AppliedTableFilter
  setAppliedFilter: Dispatch<SetStateAction<AppliedTableFilter>>
  setAppliedSort: Dispatch<SetStateAction<TableSortSpec[]>>
  debouncedSearch: string
  baseRowHeight: number
  viewportHeight: number
  selectedRowIds: Set<string>
  setSelectedRowIds: Dispatch<SetStateAction<Set<string>>>
  renameTableName: string
  renameTableDesc: string
  setRenameTableOpen: Dispatch<SetStateAction<boolean>>
  setDeleteTableOpen: Dispatch<SetStateAction<boolean>>
  setDeleteColumnTarget: Dispatch<SetStateAction<TableColumn | null>>
  setDeleteRowsOpen: Dispatch<SetStateAction<boolean>>
  setEditingCell: Dispatch<SetStateAction<EditingCellState | null>>
  setFocusedRowId: Dispatch<SetStateAction<string | null>>
  setFocusedColId: Dispatch<SetStateAction<string | null>>
  setJumpHighlightRowId: Dispatch<SetStateAction<string | null>>
  setDrawerTarget: Dispatch<SetStateAction<{ tableId: string; rowId: string } | null>>
  setScrollTop: Dispatch<SetStateAction<number>>
  viewportRef: RefObject<HTMLDivElement | null>
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  rowLocationMapRef: MutableRefObject<Map<string, { pageIndex: number; index: number }>>
  pageEndCursorsRef: MutableRefObject<Map<number, string>>
  inFlightPagesRef: MutableRefObject<Set<number>>
  minRevisionRef: MutableRefObject<number>
  cellFlashesRef: MutableRefObject<Map<string, CellFlashPulse>>
  scalarPatchColumnsRef: MutableRefObject<Map<string, TableColumn>>
  viewersRef: MutableRefObject<TablePresenceViewer[]>
  reloadRowsRef: MutableRefObject<(explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>>
  executeQuery: (options?: { cursor?: string; offset?: number; minRevision?: number; signal?: AbortSignal }) => Promise<TableQueryResponse>
  putCachedPage: (pageIndex: number, pageRows: TableRow[], nextCursorStr?: string, protectedPages?: ReadonlySet<number>) => void
  reloadRows: (explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>
  findGlobalRowIndex: (targetRowId: string) => { globalIndex: number; row: TableRow } | null
  requestOverlayDraw: () => void
  onTableChanged?: (table: TableSummary) => void
  onTableDeleted?: (tableId: string) => void
  toast: ToastLike
}

export function useTableMutations({
  api,
  table,
  setTable,
  canWriteRows,
  canManageSchema,
  isPublic,
  publicShare,
  total,
  setTotal,
  setTotalExact,
  setError,
  setCacheVersion,
  cachedRows,
  visibleColumns,
  effectiveHiddenIds,
  numberFormats,
  appliedFilter,
  setAppliedFilter,
  setAppliedSort,
  debouncedSearch,
  baseRowHeight,
  viewportHeight,
  selectedRowIds,
  setSelectedRowIds,
  renameTableName,
  renameTableDesc,
  setRenameTableOpen,
  setDeleteTableOpen,
  setDeleteColumnTarget,
  setDeleteRowsOpen,
  setEditingCell,
  setFocusedRowId,
  setFocusedColId,
  setJumpHighlightRowId,
  setDrawerTarget,
  setScrollTop,
  viewportRef,
  pageCacheRef,
  rowLocationMapRef,
  pageEndCursorsRef,
  inFlightPagesRef,
  minRevisionRef,
  cellFlashesRef,
  scalarPatchColumnsRef,
  viewersRef,
  reloadRowsRef,
  executeQuery,
  putCachedPage,
  reloadRows,
  findGlobalRowIndex,
  requestOverlayDraw,
  onTableChanged,
  onTableDeleted,
  toast,
}: UseTableMutationsParams) {
  const [savingCells, setSavingCells] = useState<Record<string, PendingCellSave>>({})
  const rowPatchQueueRef = useRef({ draining: false, pending: new Map<string, QueuedRowPatch>() })
  const [mutating, setMutating] = useState(false)

  const resetMutationsForTable = useCallback(() => {
    setSavingCells({})
    rowPatchQueueRef.current = { draining: false, pending: new Map() }
  }, [])

  const flushRowPatches = useCallback(
    async (queue: typeof rowPatchQueueRef.current) => {
      queue.draining = true
      let latestRevision: number | undefined
      let hadConflictOrError = false
      let needsReload = false
      const changedColumns = new Set<string>()
      while (queue.pending.size > 0) {
        const batch = queue.pending
        queue.pending = new Map()
        const patches = Array.from(batch.values(), ({ patch }) => patch)
        for (const patch of patches) {
          if (patch.expectedVersion === undefined) needsReload = true
          for (const [colId, value] of Object.entries(patch.cells)) {
            changedColumns.add(colId)
            const column = scalarPatchColumnsRef.current.get(colId)
            if (!column || !isCanonicalPatchValue(column, value)) needsReload = true
          }
        }
        try {
          const res = publicShare
            ? await api.patchPublicTableShareRows(publicShare.shareToken, {
                visitorId: publicShare.visitorId,
                visitorName: publicShare.visitorName,
                viewToken: publicShare.viewToken,
                patches,
              })
            : await api.patchTableRows(table.id, patches)
          latestRevision = res.revision

          for (const { rowId, expectedVersion } of patches) {
            const queued = queue.pending.get(rowId)?.patch
            if (expectedVersion !== undefined && queued?.expectedVersion === expectedVersion) {
              queued.expectedVersion = expectedVersion + 1
            }
          }

          if (rowPatchQueueRef.current === queue) {
            minRevisionRef.current = Math.max(minRevisionRef.current, res.revision)
            setTable((prev) => res.revision > prev.revision ? { ...prev, revision: res.revision } : prev)
            const confirmedAt = performance.now()
            const updatedAt = new Date().toISOString()
            for (const { saves } of batch.values()) {
              for (const key of saves.keys()) {
                cellFlashesRef.current.set(key, {
                  color: '#10b981',
                  startedAt: confirmedAt,
                  expiresAt: confirmedAt + 560,
                })
              }
            }
            for (const [pageIndex, rows] of pageCacheRef.current) {
              if (!rows.some((row) => batch.has(row.id))) continue
              pageCacheRef.current.set(pageIndex, rows.map((row) => {
                const patch = batch.get(row.id)?.patch
                if (!patch) return row
                const version = (patch.expectedVersion ?? row.version) + 1
                const updated = applyTableRowScalarPatch(row, { rowId: row.id, version, cells: patch.cells })
                return updated === row ? row : { ...updated, updatedAt }
              }))
            }
            setCacheVersion((v) => v + 1)
            requestOverlayDraw()
          }
          for (const { callers } of batch.values()) {
            for (const { resolve } of callers) resolve()
          }
        } catch (caught) {
          hadConflictOrError = true
          for (const { callers } of batch.values()) {
            for (const { reject } of callers) reject(caught)
          }
        } finally {
          if (rowPatchQueueRef.current === queue) {
            setSavingCells((prev) => {
              const next = { ...prev }
              for (const { saves } of batch.values()) {
                for (const [key, save] of saves) {
                  if (next[key] === save) delete next[key]
                }
              }
              return next
            })
          }
        }
      }
      queue.draining = false
      if (rowPatchQueueRef.current === queue && (
        hadConflictOrError || needsReload || [...changedColumns].some((colId) => !scalarPatchColumnsRef.current.has(colId))
      )) {
        void reloadRowsRef.current(latestRevision, true)
      }
    },
    [
      api,
      cellFlashesRef,
      minRevisionRef,
      pageCacheRef,
      publicShare,
      reloadRowsRef,
      requestOverlayDraw,
      scalarPatchColumnsRef,
      setCacheVersion,
      setTable,
      table.id,
    ],
  )

  const handlePatchRow = useCallback(
    async (rowId: string, cells: Record<string, unknown>, expectedVersion?: number) => {
      if (!canWriteRows) return
      const startedAt = performance.now()
      const saves = Object.entries(cells).map(([colId, value]) => [`${rowId}:${colId}`, { value, startedAt }] as const)
      setSavingCells((prev) => ({ ...prev, ...Object.fromEntries(saves) }))

      const queue = rowPatchQueueRef.current
      return new Promise<void>((resolve, reject) => {
        const entry = queue.pending.get(rowId)
        if (entry) {
          entry.patch.cells = { ...entry.patch.cells, ...cells }
          if (expectedVersion !== undefined && expectedVersion > (entry.patch.expectedVersion ?? 0)) {
            entry.patch.expectedVersion = expectedVersion
          }
          for (const [key, save] of saves) entry.saves.set(key, save)
          entry.callers.push({ resolve, reject })
        } else {
          queue.pending.set(rowId, {
            patch: { rowId, ...(expectedVersion ? { expectedVersion } : {}), cells },
            saves: new Map(saves),
            callers: [{ resolve, reject }],
          })
        }
        if (!queue.draining) void flushRowPatches(queue)
      })
    },
    [canWriteRows, flushRowPatches],
  )

  const handleAppendRow = useCallback(async () => {
    if (!canWriteRows || mutating) return
    setMutating(true)
    setError(null)
    try {
      const primaryColId = table.primaryColId || table.columns[0]?.id
      const defaultTitle = `新记录 #${total + 1}-${Date.now().toString(36).slice(-3)}`
      const initialCells: Record<string, unknown> = primaryColId ? { [primaryColId]: defaultTitle } : {}
      const res = publicShare
        ? await api.appendPublicTableShareRows(publicShare.shareToken, {
            visitorId: publicShare.visitorId,
            visitorName: publicShare.visitorName,
            viewToken: publicShare.viewToken,
            rows: [{ cells: initialCells }],
          })
        : await api.appendTableRows(table.id, [{ cells: initialCells }])
      const rev = res.revision
      minRevisionRef.current = Math.max(minRevisionRef.current, rev)
      const createdId = res.rowIds[0]
      const hasFilterNow = appliedFilter.conditions.length > 0 || Boolean(debouncedSearch)

      if (!hasFilterNow && createdId) {
        const estLastPage = Math.floor(Math.max(0, total) / PAGE_LIMIT)
        let pageIdx = estLastPage
        let pageRes = await executeQuery({
          ...(pageIdx > 0 ? { offset: pageIdx * PAGE_LIMIT } : {}),
          minRevision: rev,
        })
        const actualLastPage = Math.floor(Math.max(0, pageRes.total - 1) / PAGE_LIMIT)
        if (actualLastPage !== pageIdx) {
          pageIdx = actualLastPage
          pageRes = await executeQuery({
            ...(pageIdx > 0 ? { offset: pageIdx * PAGE_LIMIT } : {}),
            minRevision: rev,
          })
        }
        if (!pageRes.rows.some((r) => r.id === createdId) && pageIdx > 0) {
          const p0 = await executeQuery({ minRevision: rev })
          if (p0.rows.some((r) => r.id === createdId)) {
            pageIdx = 0
            pageRes = p0
          }
        }
        pageCacheRef.current.clear()
        rowLocationMapRef.current.clear()
        pageEndCursorsRef.current.clear()
        inFlightPagesRef.current.clear()
        putCachedPage(pageIdx, pageRes.rows, pageRes.nextCursor)
        setTotal(pageRes.total)
        setTotalExact(pageRes.totalExact)
        if (pageRes.columns && pageRes.columns.length > 0) {
          setTable((prev) => ({ ...prev, revision: Math.max(prev.revision, pageRes.revision), columns: pageRes.columns! }))
        }

        const idxInPage = pageRes.rows.findIndex((r) => r.id === createdId)
        const targetGlobalIdx = idxInPage >= 0 ? pageIdx * PAGE_LIMIT + idxInPage : Math.max(0, pageRes.total - 1)
        const el = viewportRef.current
        const vpH = el?.clientHeight || viewportHeight
        const nextNatural = pageRes.total * baseRowHeight
        const nextVirtual = Math.min(nextNatural, MAX_VIRTUAL_SCROLL_HEIGHT)
        const nextMaxScroll = Math.max(0, nextVirtual - vpH)
        const nextCap = Math.max(1, vpH / baseRowHeight)
        const nextMaxFirst = Math.max(0, pageRes.total - nextCap)
        const desiredFirst = Math.max(0, Math.min(nextMaxFirst, targetGlobalIdx - Math.max(0, Math.floor(nextCap) - 2)))
        const nextScrollTop =
          pageIdx === actualLastPage && idxInPage >= pageRes.rows.length - 2
            ? nextMaxScroll
            : nextNatural > MAX_VIRTUAL_SCROLL_HEIGHT && nextMaxFirst > 0
              ? (desiredFirst / nextMaxFirst) * nextMaxScroll
              : Math.min(nextMaxScroll, desiredFirst * baseRowHeight)
        if (el) {
          el.scrollTop = nextScrollTop
        }
        setScrollTop(nextScrollTop)
        window.requestAnimationFrame(() => {
          const vp = viewportRef.current
          if (vp) {
            vp.scrollTop = nextScrollTop
            setScrollTop(vp.scrollTop)
          }
        })
      } else {
        await reloadRows(rev, true)
        if (createdId && !findGlobalRowIndex(createdId) && !isPublic) {
          setDrawerTarget({ tableId: table.id, rowId: createdId })
        }
      }

      if (createdId) {
        const editCol =
          (primaryColId && !effectiveHiddenIds.has(primaryColId) ? primaryColId : visibleColumns.find((c) => c.type !== 'lookup')?.id) ||
          primaryColId
        setFocusedRowId(createdId)
        if (editCol) {
          setFocusedColId(editCol)
          if (editCol === primaryColId) {
            setEditingCell({ rowId: createdId, colId: editCol, draft: defaultTitle, selectAll: true })
          }
        }
        setJumpHighlightRowId(createdId)
        window.setTimeout(() => {
          setJumpHighlightRowId((cur) => (cur === createdId ? null : cur))
        }, 1600)
      }
      toast.success('已新增一行并定位到新记录')
    } catch (caught) {
      if (publicShare && isShareExpiredError(caught)) {
        publicShare.onExpired()
        return
      }
      toast.error(errorMessage(caught))
    } finally {
      setMutating(false)
    }
  }, [
    api,
    table.id,
    table.primaryColId,
    table.columns,
    total,
    canWriteRows,
    mutating,
    publicShare,
    isPublic,
    appliedFilter.conditions.length,
    debouncedSearch,
    baseRowHeight,
    viewportHeight,
    effectiveHiddenIds,
    visibleColumns,
    executeQuery,
    findGlobalRowIndex,
    inFlightPagesRef,
    minRevisionRef,
    pageCacheRef,
    pageEndCursorsRef,
    putCachedPage,
    reloadRows,
    rowLocationMapRef,
    setDrawerTarget,
    setEditingCell,
    setError,
    setFocusedColId,
    setFocusedRowId,
    setJumpHighlightRowId,
    setScrollTop,
    setTable,
    setTotal,
    setTotalExact,
    toast,
    viewportRef,
  ])

  const handleBulkDeleteRows = useCallback(async () => {
    if (!canWriteRows || isPublic || selectedRowIds.size === 0 || mutating) return
    setMutating(true)
    try {
      const ids = [...selectedRowIds]
      const res = await api.deleteTableRows(table.id, ids)
      minRevisionRef.current = Math.max(minRevisionRef.current, res.revision)
      setSelectedRowIds(new Set())
      setDeleteRowsOpen(false)
      await reloadRows(res.revision)
      toast.success(`已删除 ${res.deleted} 行记录`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setMutating(false)
    }
  }, [api, table.id, canWriteRows, isPublic, selectedRowIds, mutating, minRevisionRef, reloadRows, setDeleteRowsOpen, setSelectedRowIds, toast])

  const handleImportRows = useCallback(
    async (
      importedRows: Record<string, unknown>[],
      onProgress?: (progress: CsvImportProgress) => void,
    ) => {
      const adaptiveMaxRows = viewersRef.current.length > 1 ? 5000 : undefined
      const batches = chunkImportedRows(importedRows, adaptiveMaxRows ? { maxRows: adaptiveMaxRows } : {})
      const totalRows = importedRows.length
      const totalBatches = batches.length
      let committedRows = 0
      let latestRevision = minRevisionRef.current

      const newBatchKey = () =>
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `csv_${Date.now()}_${Math.random().toString(16).slice(2)}`

      for (let i = 0; i < batches.length; i += 1) {
        const batch = batches[i]
        const idempotencyKey = newBatchKey()
        onProgress?.({
          importedRows: committedRows,
          totalRows,
          batchIndex: i + 1,
          totalBatches,
        })
        try {
          let res: { inserted: number; rowIds: string[]; revision: number } | undefined
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              res = publicShare
                ? await api.appendPublicTableShareRows(
                    publicShare.shareToken,
                    {
                      visitorId: publicShare.visitorId,
                      visitorName: publicShare.visitorName,
                      viewToken: publicShare.viewToken,
                      rows: batch.map((cells) => ({ cells })),
                    },
                    undefined,
                    { idempotencyKey },
                  )
                : await api.appendTableRows(
                    table.id,
                    batch.map((cells) => ({ cells })),
                    undefined,
                    { idempotencyKey },
                  )
              break
            } catch (err) {
              const retryable =
                attempt === 0 &&
                err instanceof ApiError &&
                (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504)
              if (!retryable) throw err
            }
          }
          if (!res) throw new Error('导入批次未返回结果')
          committedRows += res.inserted || batch.length
          latestRevision = Math.max(latestRevision, res.revision)
          minRevisionRef.current = latestRevision
          onProgress?.({
            importedRows: Math.min(committedRows, totalRows),
            totalRows,
            batchIndex: i + 1,
            totalBatches,
          })
        } catch (caught) {
          if (committedRows > 0) {
            minRevisionRef.current = latestRevision
            await reloadRows(latestRevision, true).catch(() => {
              // Keep the partial-import error message as primary feedback.
            })
            const remainingRows = Math.max(0, totalRows - committedRows)
            throw new Error(
              `第 ${i + 1}/${totalBatches} 批导入失败：已成功提交 ${committedRows.toLocaleString('en-US')} 行，剩余 ${remainingRows.toLocaleString('en-US')} 行未导入（${errorMessage(caught)}）`,
              { cause: caught },
            )
          }
          throw caught
        }
      }

      minRevisionRef.current = latestRevision
      await reloadRows(latestRevision, true)
      toast.success(`已导入 ${committedRows.toLocaleString('en-US')} 行数据`)
    },
    [api, minRevisionRef, publicShare, reloadRows, table.id, toast, viewersRef],
  )

  const handleExportCsv = useCallback(() => {
    const csv = serializeRowsToCsv(visibleColumns, cachedRows, numberFormats)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${table.name.replace(/[\\/:*?"<>|]/g, '_') || 'table'}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    toast.success(`已导出当前已缓存的 ${cachedRows.length} 行 CSV`)
  }, [cachedRows, numberFormats, table.name, toast, visibleColumns])

  const commitInlineEdit = useCallback(
    async (row: TableRow, column: TableColumn, rawValue: string) => {
      setEditingCell(null)
      let nextValue: unknown = rawValue
      if (rawValue === '') {
        nextValue = null
      } else if (column.type === 'number') {
        const n = Number(rawValue)
        if (!Number.isFinite(n)) {
          toast.error(`「${column.name}」须为有效数字`)
          return
        }
        nextValue = n
      } else if (column.type === 'datetime') {
        const parsed = new Date(rawValue)
        if (Number.isNaN(parsed.getTime())) {
          toast.error('日期时间格式无效')
          return
        }
        nextValue = parsed.toISOString().replace(/\.?0+Z$/, 'Z')
      }
      const prevValue = row.cells[column.id]
      if ((prevValue === undefined || prevValue === null || prevValue === '') && nextValue === null) return
      if (prevValue === nextValue) return
      try {
        await handlePatchRow(row.id, { [column.id]: nextValue }, row.version)
      } catch (caught) {
        if (publicShare && isShareExpiredError(caught)) {
          publicShare.onExpired()
          return
        }
        toast.error(errorMessage(caught))
      }
    },
    [handlePatchRow, publicShare, setEditingCell, toast],
  )

  const handleDeleteColumn = useCallback(
    async (column: TableColumn) => {
      if (!canManageSchema || mutating) return
      setMutating(true)
      try {
        const res = await api.deleteTableColumn(table.id, column.id)
        minRevisionRef.current = Math.max(minRevisionRef.current, res.revision)
        setTable(res.table)
        onTableChanged?.(res.table)
        setDeleteColumnTarget(null)
        setAppliedFilter((prev) => ({
          ...prev,
          conditions: prev.conditions.filter((c) => c.columnId !== column.id),
        }))
        setAppliedSort((prev) => prev.filter((s) => s.columnId !== column.id))
        await reloadRows(res.revision)
        toast.success(`已删除列「${column.name}」`)
      } catch (caught) {
        toast.error(errorMessage(caught))
      } finally {
        setMutating(false)
      }
    },
    [
      api,
      canManageSchema,
      minRevisionRef,
      mutating,
      onTableChanged,
      reloadRows,
      setAppliedFilter,
      setAppliedSort,
      setDeleteColumnTarget,
      setTable,
      table.id,
      toast,
    ],
  )

  const handleRenameTable = useCallback(
    async (event: FormEvent) => {
      event.preventDefault()
      if (!canManageSchema || mutating) return
      const nextName = renameTableName.trim()
      if (!nextName) return
      setMutating(true)
      try {
        const res = await api.updateTable(table.id, { name: nextName, description: renameTableDesc.trim() })
        setTable(res.table)
        onTableChanged?.(res.table)
        setRenameTableOpen(false)
        toast.success('已更新表格信息')
      } catch (caught) {
        toast.error(errorMessage(caught))
      } finally {
        setMutating(false)
      }
    },
    [api, canManageSchema, mutating, onTableChanged, renameTableDesc, renameTableName, setRenameTableOpen, setTable, table.id, toast],
  )

  const handleDeleteTable = useCallback(async () => {
    if (!canManageSchema || mutating) return
    setMutating(true)
    try {
      await api.deleteTable(table.id)
      setDeleteTableOpen(false)
      toast.success(`已删除表格「${table.name}」`)
      onTableDeleted?.(table.id)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setMutating(false)
    }
  }, [api, canManageSchema, mutating, onTableDeleted, setDeleteTableOpen, table.id, table.name, toast])

  const handleDuplicateRow = useCallback(
    async (sourceRow: TableRow) => {
      if (!canWriteRows || mutating) return
      setMutating(true)
      try {
        const clonedCells: Record<string, unknown> = {}
        for (const col of table.columns) {
          if (col.type === 'lookup') continue
          const raw = sourceRow.cells[col.id]
          if (raw === undefined || raw === null) continue
          if (col.type === 'relation') {
            const ids = extractRelationLinks(raw)
              .filter((l) => !l.restricted && l.id)
              .map((l) => l.id)
            if (ids.length > 0) clonedCells[col.id] = ids
            continue
          }
          if (col.id === table.primaryColId || col.unique) {
            if (typeof raw === 'string') {
              const suffix = Math.random().toString(36).slice(2, 6)
              clonedCells[col.id] = col.unique ? `${raw}（副本 ${suffix}）` : `${raw}（副本）`
            } else if (typeof raw === 'number' && !col.unique) {
              clonedCells[col.id] = raw
            }
            continue
          }
          clonedCells[col.id] = raw
        }
        if (table.primaryColId && clonedCells[table.primaryColId] === undefined) {
          clonedCells[table.primaryColId] = `记录副本 ${total + 1}`
        }
        const res = publicShare
          ? await api.appendPublicTableShareRows(publicShare.shareToken, {
              visitorId: publicShare.visitorId,
              visitorName: publicShare.visitorName,
              viewToken: publicShare.viewToken,
              rows: [{ cells: clonedCells }],
            })
          : await api.appendTableRows(table.id, [{ cells: clonedCells }])
        minRevisionRef.current = Math.max(minRevisionRef.current, res.revision)
        const createdId = res.rowIds[0]
        await reloadRows(res.revision, true)
        if (createdId) {
          setFocusedRowId(createdId)
          setJumpHighlightRowId(createdId)
          window.setTimeout(() => {
            setJumpHighlightRowId((cur) => (cur === createdId ? null : cur))
          }, 1600)
        }
        toast.success('已创建行副本')
      } catch (caught) {
        toast.error(errorMessage(caught))
      } finally {
        setMutating(false)
      }
    },
    [
      api,
      canWriteRows,
      minRevisionRef,
      mutating,
      publicShare,
      reloadRows,
      setFocusedRowId,
      setJumpHighlightRowId,
      table.columns,
      table.id,
      table.primaryColId,
      toast,
      total,
    ],
  )

  return {
    savingCells,
    rowPatchQueueRef,
    mutating,
    resetMutationsForTable,
    handlePatchRow,
    handleAppendRow,
    handleBulkDeleteRows,
    handleImportRows,
    handleExportCsv,
    commitInlineEdit,
    handleDeleteColumn,
    handleRenameTable,
    handleDeleteTable,
    handleDuplicateRow,
  }
}
