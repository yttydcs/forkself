import { useCallback } from 'react'
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import { applyTableRowScalarPatch } from '@/table-contract'
import type {
  TableCollabMutatedEvent,
  TableColumn,
  TablePermissions,
  TableRow,
  TableSummary,
} from '@/table-contract'
import { collaboratorColor } from '@/table-canvas-engine'
import type { CellFlashPulse } from '@/table-canvas-engine'
import type { TableRowDrawerHandle } from '@/table-row-drawer'
import { PAGE_LIMIT } from './types'
import type { ScrollGeometry } from './types'

export type UseTableCollabSyncParams = {
  api: PlatformApi
  table: TableSummary
  setTable: Dispatch<SetStateAction<TableSummary>>
  setPermissions: Dispatch<SetStateAction<TablePermissions>>
  setCacheVersion: Dispatch<SetStateAction<number>>
  isPublic: boolean
  selfViewerId?: string
  hasActiveFilter: boolean
  appliedSortLength: number
  scalarPatchColumns: Map<string, TableColumn>
  drawerTarget: { tableId: string; rowId: string } | null
  drawerRef: RefObject<TableRowDrawerHandle | null>
  minRevisionRef: MutableRefObject<number>
  pageCacheRef: MutableRefObject<Map<number, TableRow[]>>
  rowLocationMapRef: MutableRefObject<Map<string, { pageIndex: number; index: number }>>
  cellFlashesRef: MutableRefObject<Map<string, CellFlashPulse>>
  scrollGeometryRef: MutableRefObject<ScrollGeometry>
  remoteReloadTimerRef: MutableRefObject<number | null>
  remoteReloadFirstQueuedAtRef: MutableRefObject<number | null>
  reloadRowsRef: MutableRefObject<(explicitMinRevision?: number, preserveViewport?: boolean) => Promise<void>>
  applyTotalPreservingViewport: (nextTotal: number, nextTotalExact: boolean) => void
  refreshTailPageInPlace: (pageIndex: number, minRev: number) => Promise<void>
  requestOverlayDraw: () => void
  onTableChanged?: (table: TableSummary) => void
}

export function useTableCollabSync({
  api,
  table,
  setTable,
  setPermissions,
  setCacheVersion,
  isPublic,
  selfViewerId,
  hasActiveFilter,
  appliedSortLength,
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
}: UseTableCollabSyncParams) {
  const handleRemoteMutation = useCallback(
    (event: TableCollabMutatedEvent) => {
      const prevMinRevision = minRevisionRef.current
      minRevisionRef.current = Math.max(prevMinRevision, event.revision)
      const { scalarPatches, rowIds, colIds } = event
      const canApplyPurelyInPlace =
        event.kind === 'rows_patch' &&
        scalarPatches && scalarPatches.length > 0 &&
        rowIds?.length === scalarPatches.length &&
        colIds && colIds.length > 0 && colIds.every((colId) => scalarPatchColumns.has(colId)) &&
        event.schemaVersion === table.schemaVersion &&
        event.defaultRowHeight === table.defaultRowHeight

      if (event.defaultRowHeight && event.defaultRowHeight !== table.defaultRowHeight) {
        setTable((prev) => event.revision >= prev.revision
          ? { ...prev, defaultRowHeight: event.defaultRowHeight, revision: event.revision }
          : prev)
      }
      if (!isPublic && event.schemaVersion > table.schemaVersion) {
        void api
          .table(table.id)
          .then((detail) => {
            setTable(detail.table)
            setPermissions(detail.permissions)
            onTableChanged?.(detail.table)
          })
          .catch(() => {
            // Ignore transient metadata error; row reload below also refreshes columns.
          })
      }

      let patchedInPlace = false
      if (scalarPatches?.length) {
        const nowMs = performance.now()
        const flashColor = collaboratorColor(event.actorId || 'peer')
        const patchesByRowId = new Map(scalarPatches.map((patch) => [patch.rowId, patch]))
        const dirtyPages = new Map<number, TableRow[]>()
        for (const patch of scalarPatches) {
          const loc = rowLocationMapRef.current.get(patch.rowId)
          if (!loc) continue
          const basePage = dirtyPages.get(loc.pageIndex) ?? pageCacheRef.current.get(loc.pageIndex)
          if (!basePage) continue
          const row = basePage[loc.index]
          if (!row || row.id !== patch.rowId || patch.version <= row.version) continue
          const updatedPage = dirtyPages.get(loc.pageIndex) ?? [...basePage]
          updatedPage[loc.index] = applyTableRowScalarPatch(row, patch)
          dirtyPages.set(loc.pageIndex, updatedPage)
          if (event.actorId !== selfViewerId) {
            for (const colId of Object.keys(patch.cells)) {
              cellFlashesRef.current.set(`${row.id}:${colId}`, {
                color: flashColor,
                startedAt: nowMs,
                expiresAt: nowMs + 1350,
              })
            }
          }
        }
        for (const [pageIndex, updatedPage] of dirtyPages) {
          pageCacheRef.current.set(pageIndex, updatedPage)
          patchedInPlace = true
        }
        if (patchedInPlace) {
          setCacheVersion((v) => v + 1)
          requestOverlayDraw()
        }
        if (drawerTarget?.tableId === table.id) {
          const patch = patchesByRowId.get(drawerTarget.rowId)
          if (patch) drawerRef.current?.applyScalarPatch(patch)
        }
      }

      if (canApplyPurelyInPlace) {
        setTable((prev) => event.revision > prev.revision ? { ...prev, revision: event.revision } : prev)
        return
      }

      const prevTotal = scrollGeometryRef.current.effectiveTotal
      const canApplyAppendWithoutEviction =
        event.kind === 'rows_append' &&
        !hasActiveFilter &&
        appliedSortLength === 0 &&
        event.schemaVersion === table.schemaVersion &&
        (!event.defaultRowHeight || event.defaultRowHeight === table.defaultRowHeight) &&
        event.rowEstimate > prevTotal &&
        pageCacheRef.current.size > 0

      if (canApplyAppendWithoutEviction) {
        setTable((prev) =>
          event.revision > prev.revision
            ? { ...prev, revision: event.revision, rowEstimate: Math.max(prev.rowEstimate, event.rowEstimate) }
            : prev,
        )
        applyTotalPreservingViewport(event.rowEstimate, true)
        const oldTailPage = Math.floor(Math.max(0, prevTotal) / PAGE_LIMIT)
        const cachedTail = pageCacheRef.current.get(oldTailPage)
        if (cachedTail && cachedTail.length < PAGE_LIMIT) {
          void refreshTailPageInPlace(oldTailPage, event.revision)
        }
        return
      }

      if (
        event.actorId &&
        event.actorId === selfViewerId &&
        event.revision <= prevMinRevision &&
        event.schemaVersion <= table.schemaVersion &&
        (!event.defaultRowHeight || event.defaultRowHeight === table.defaultRowHeight)
      ) {
        return
      }

      const nowMs = Date.now()
      if (remoteReloadFirstQueuedAtRef.current === null) {
        remoteReloadFirstQueuedAtRef.current = nowMs
      }
      const maxWaitMs = 1000
      const remainingMaxWait = Math.max(0, maxWaitMs - (nowMs - remoteReloadFirstQueuedAtRef.current))
      if (remoteReloadTimerRef.current !== null && remainingMaxWait === 0) {
        return
      }
      if (remoteReloadTimerRef.current !== null) {
        window.clearTimeout(remoteReloadTimerRef.current)
      }
      const desiredDelay = (patchedInPlace ? 240 : 60) + Math.floor(Math.random() * 160)
      remoteReloadTimerRef.current = window.setTimeout(() => {
        remoteReloadTimerRef.current = null
        remoteReloadFirstQueuedAtRef.current = null
        void reloadRowsRef.current(minRevisionRef.current, true)
      }, Math.min(desiredDelay, remainingMaxWait))
    },
    [
      api,
      table.id,
      table.defaultRowHeight,
      table.schemaVersion,
      scalarPatchColumns,
      isPublic,
      selfViewerId,
      onTableChanged,
      drawerTarget,
      requestOverlayDraw,
      hasActiveFilter,
      appliedSortLength,
      applyTotalPreservingViewport,
      refreshTailPageInPlace,
      cellFlashesRef,
      drawerRef,
      minRevisionRef,
      pageCacheRef,
      reloadRowsRef,
      remoteReloadFirstQueuedAtRef,
      remoteReloadTimerRef,
      rowLocationMapRef,
      scrollGeometryRef,
      setCacheVersion,
      setPermissions,
      setTable,
    ],
  )

  const handleWelcomeRevision = useCallback(
    (revision: number) => {
      if (minRevisionRef.current > 0 && revision > minRevisionRef.current) {
        void reloadRowsRef.current(revision, true)
      }
    },
    [minRevisionRef, reloadRowsRef],
  )

  return { handleRemoteMutation, handleWelcomeRevision }
}
