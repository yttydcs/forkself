import type { PlatformApi } from '@/api'
import type {
  TableColumn,
  TableFilterCondition,
  TableFilterOperator,
  TablePermissions,
  TablePresenceViewer,
  TableRow,
  TableRowPatchInput,
  TableSummary,
} from '@/table-contract'
import type { Member } from '@/types'
import type { PendingCellSave } from '@/table-canvas-engine'
import type { TableContextMenuEntry } from '@/table-cell-overlay'
import { DEFAULT_ROW_HEIGHT } from '@/table-layout-helpers'

export const DATA_TABLE_ROW_HEIGHT = DEFAULT_ROW_HEIGHT
export const DATA_TABLE_OVERSCAN = 8
export const PAGE_LIMIT = 100
export const MAX_VIRTUAL_SCROLL_HEIGHT = 16_000_000
export const MAX_CACHED_PAGES = 32
export const JUMP_FETCH_DEBOUNCE_MS = 90
export const NUMBER_FORMAT_STORAGE_KEY = 'aibuilder.tableNumberFormats.v1'

export type FilterDraftRow = {
  id: string
  columnId: string
  op: TableFilterOperator
  value: string
  valueTo: string
}

export type SortDraftRow = {
  id: string
  columnId: string
  direction: 'asc' | 'desc'
}

export type AppliedTableFilter = {
  logic: 'and' | 'or'
  conditions: TableFilterCondition[]
}

export type QueuedRowPatch = {
  patch: TableRowPatchInput
  saves: Map<string, PendingCellSave>
  callers: { resolve: () => void; reject: (reason: unknown) => void }[]
}

export type ActiveColDragState = {
  colId: string
  liveLogicalLeft: number
  previewOrderIds: string[]
}

export type EditingCellState = {
  rowId: string
  colId: string
  draft: string
  selectAll: boolean
}

export type SelectOverlayState = {
  rowId: string
  colId: string
}

export type RichTextEditorState = {
  row: TableRow
  col: TableColumn
  draft: string
}

export type CellTargetState = {
  row: TableRow
  col: TableColumn
}

export type LightboxState = {
  refs: string[]
  index: number
  columnName: string
  rowId?: string
}

export type ContextMenuState = {
  clientX: number
  clientY: number
  headerLabel?: string
  entries: TableContextMenuEntry[]
}

export type ScrollGeometry = {
  isScaledScroll: boolean
  virtualHeight: number
  effectiveTotal: number
  maxScrollTop: number
  maxFirstRowFloat: number
  firstRowFloat: number
  viewportHeight: number
  baseRowHeight: number
}

export type PublicTableShareAdapter = {
  shareToken: string
  viewToken: string
  visitorId: string
  visitorName: string
  isSnapshot: boolean
  readOnly: boolean
  onExpired: () => void
  onViewersChange?: (viewers: TablePresenceViewer[]) => void
  onRegisterPresenceActions?: (actions: {
    rowLabelForId: (rowId: string) => string | undefined
    colLabelForId?: (colId: string) => string | undefined
    jumpToRow: (rowId: string) => void
    jumpToRowIndex?: (rowIndex: number) => void
  } | null) => void
}

export type DataTableViewProps = {
  api: PlatformApi
  table: TableSummary
  permissions?: TablePermissions
  availableTables?: readonly TableSummary[]
  projectMembers?: readonly Member[]
  currentUserId?: string
  active?: boolean
  publicShare?: PublicTableShareAdapter
  hideHeader?: boolean
  hidePresenceBar?: boolean
  onTableChanged?: (table: TableSummary) => void
  onTableDeleted?: (tableId: string) => void
  onOpenDrawer?: () => void
  onNavigateToTable?: (tableId: string) => void
  onBatchRun?: (table: TableSummary) => void
}
