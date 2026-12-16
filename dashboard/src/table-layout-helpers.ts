import type { TableColumn, TableColumnType } from './table-contract'

export const MIN_ROW_HEIGHT = 28
export const MAX_ROW_HEIGHT = 240
export const DEFAULT_ROW_HEIGHT = 36

export const MIN_COL_WIDTH = 60
export const MAX_COL_WIDTH = 1000

const LAYOUT_STORAGE_PREFIX = 'aibuilder.tableLayout.v1'
const MAX_STORED_CUSTOM_ROWS = 400

export const ROW_HEIGHT_PRESETS: ReadonlyArray<{ id: string; label: string; px: number }> = [
  { id: 'compact', label: '紧凑', px: 32 },
  { id: 'default', label: '默认', px: 36 },
  { id: 'medium', label: '中等', px: 52 },
  { id: 'tall', label: '宽松', px: 76 },
]

export type TableViewMode = 'table' | 'gallery'
export type GalleryCardSize = 'sm' | 'md' | 'lg'
export type GalleryImageFit = 'cover' | 'contain'

export type StoredTableLayoutPrefs = {
  /** Local default row height override (used by read-only / public viewers) */
  defaultRowHeight?: number
  /** Per-row custom heights keyed by rowId */
  rowHeights?: Record<string, number>
  /** Cached 0-based row indices for custom-height rows (for fast global delta sums) */
  rowIndices?: Record<string, number>
  /** Hidden column IDs for this user + table */
  hiddenColumnIds?: string[]
  /** Local column width overrides (used immediately and by read-only viewers) */
  columnWidths?: Record<string, number>
  /** Local column order override (used by read-only viewers) */
  columnOrder?: string[]
  /** Active display mode: spreadsheet grid or fixed-height gallery cards */
  viewMode?: TableViewMode
  /** Selected primary image column for gallery card covers */
  galleryCoverColumnId?: string
  /** Optional side-by-side comparison mode when table has >= 2 image columns */
  galleryCompare?: boolean
  /** Selected secondary image column for gallery side-by-side comparison */
  galleryCompareColumnId?: string
  /** Gallery card grid density */
  galleryCardSize?: GalleryCardSize
  /** Gallery cover image object-fit mode */
  galleryImageFit?: GalleryImageFit
}

export function clampRowHeight(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_ROW_HEIGHT
  return Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, Math.round(px)))
}

export function clampColWidth(px: number): number {
  if (!Number.isFinite(px)) return 160
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(px)))
}

export function defaultColumnWidth(type: TableColumnType): number {
  switch (type) {
    case 'primary_text':
      return 230
    case 'boolean':
      return 92
    case 'number':
      return 130
    case 'date':
      return 136
    case 'datetime':
      return 178
    case 'long_text':
      return 220
    case 'image':
      return 168
    case 'relation':
    case 'attachment':
    case 'multi_select':
      return 200
    default:
      return 164
  }
}

export function effectiveColumnWidth(
  column: TableColumn,
  localWidths: Readonly<Record<string, number>>,
): number {
  const local = localWidths[column.id]
  if (typeof local === 'number' && local >= MIN_COL_WIDTH && local <= MAX_COL_WIDTH) {
    return local
  }
  if (typeof column.config.width === 'number' && column.config.width >= MIN_COL_WIDTH && column.config.width <= MAX_COL_WIDTH) {
    return column.config.width
  }
  return defaultColumnWidth(column.type)
}

function layoutStorageKey(tableId: string, actorKey?: string): string {
  return `${LAYOUT_STORAGE_PREFIX}:${actorKey || 'anon'}:${tableId}`
}

export function readStoredTableLayout(tableId: string, actorKey?: string): StoredTableLayoutPrefs {
  try {
    const raw = window.localStorage.getItem(layoutStorageKey(tableId, actorKey))
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as StoredTableLayoutPrefs
  } catch {
    return {}
  }
}

export function writeStoredTableLayout(
  tableId: string,
  actorKey: string | undefined,
  prefs: StoredTableLayoutPrefs,
): void {
  try {
    // Bound custom rowHeights to MAX_STORED_CUSTOM_ROWS entries
    const next: StoredTableLayoutPrefs = { ...prefs }
    if (next.rowHeights) {
      const entries = Object.entries(next.rowHeights)
      if (entries.length > MAX_STORED_CUSTOM_ROWS) {
        const trimmed = entries.slice(entries.length - MAX_STORED_CUSTOM_ROWS)
        next.rowHeights = Object.fromEntries(trimmed)
        if (next.rowIndices) {
          const keep = new Set(trimmed.map(([id]) => id))
          next.rowIndices = Object.fromEntries(
            Object.entries(next.rowIndices).filter(([id]) => keep.has(id)),
          )
        }
      }
    }
    window.localStorage.setItem(layoutStorageKey(tableId, actorKey), JSON.stringify(next))
  } catch {
    // Ignore quota / privacy mode errors.
  }
}

export type SparseRowDeltaEntry = {
  index: number
  height: number
  delta: number
  /** Sum of deltas for all entries strictly before this entry (`i < entry.index`) */
  prefixDeltaBefore: number
  /** Unscaled pixel top of this row (`index * baseHeight + prefixDeltaBefore`) */
  unscaledTop: number
}

export type SparseRowMetrics = {
  baseHeight: number
  totalDelta: number
  entries: SparseRowDeltaEntry[]
  byIndex: Map<number, number>
}

export function buildSparseRowMetrics(
  baseHeight: number,
  effectiveTotal: number,
  rowHeightsById: Readonly<Record<string, number>>,
  rowIndicesById: Readonly<Record<string, number>>,
): SparseRowMetrics {
  const byIndex = new Map<number, number>()
  for (const [rowId, rawH] of Object.entries(rowHeightsById)) {
    const idx = rowIndicesById[rowId]
    if (typeof idx !== 'number' || idx < 0 || idx >= effectiveTotal) continue
    const h = clampRowHeight(rawH)
    if (h !== baseHeight) {
      byIndex.set(idx, h)
    }
  }
  if (byIndex.size === 0) {
    return { baseHeight, totalDelta: 0, entries: [], byIndex }
  }
  const sortedIndices = [...byIndex.keys()].sort((a, b) => a - b)
  const entries: SparseRowDeltaEntry[] = []
  let runningDelta = 0
  for (const index of sortedIndices) {
    const height = byIndex.get(index)!
    const delta = height - baseHeight
    entries.push({
      index,
      height,
      delta,
      prefixDeltaBefore: runningDelta,
      unscaledTop: index * baseHeight + runningDelta,
    })
    runningDelta += delta
  }
  return { baseHeight, totalDelta: runningDelta, entries, byIndex }
}

/** O(log K) sum of height deltas strictly before `rowIndex` in unscaled mode */
export function sumDeltasBefore(metrics: SparseRowMetrics, rowIndex: number): number {
  const { entries } = metrics
  if (entries.length === 0 || rowIndex <= entries[0].index) return 0
  const last = entries[entries.length - 1]
  if (rowIndex > last.index) return metrics.totalDelta
  let lo = 0
  let hi = entries.length - 1
  let pos = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (entries[mid].index < rowIndex) {
      pos = mid + 1
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return pos < entries.length ? entries[pos].prefixDeltaBefore : metrics.totalDelta
}

export function unscaledRowTop(metrics: SparseRowMetrics, rowIndex: number): number {
  return rowIndex * metrics.baseHeight + sumDeltasBefore(metrics, rowIndex)
}

/** O(log N) binary search for unscaled scrollTop -> fractional row index */
export function unscaledFirstRowFloat(
  metrics: SparseRowMetrics,
  effectiveTotal: number,
  scrollTop: number,
): number {
  if (effectiveTotal <= 0 || scrollTop <= 0) return 0
  if (metrics.entries.length === 0) {
    return scrollTop / metrics.baseHeight
  }
  let lo = 0
  let hi = effectiveTotal - 1
  let found = 0
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const top = unscaledRowTop(metrics, mid)
    if (top <= scrollTop) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  const topFound = unscaledRowTop(metrics, found)
  const hFound = metrics.byIndex.get(found) ?? metrics.baseHeight
  const frac = Math.min(0.9999, Math.max(0, (scrollTop - topFound) / Math.max(1, hFound)))
  return found + frac
}
