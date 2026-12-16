import {
  extractAttachmentIds,
  extractImageRefs,
  extractRelationLinks,
  formatCellDisplayText,
  formatTableNumber,
  resolveTableImageUrl,
} from './table-contract'
import type {
  PublicTableAssetScope,
  TableColumn,
  TableNumberFormat,
  TablePresenceViewer,
  TableRelationLink,
  TableRow,
} from './table-contract'
import { effectiveColumnWidth } from './table-layout-helpers'

export type CanvasRect = {
  x: number
  y: number
  width: number
  height: number
}

export type CanvasTheme = {
  isDark: boolean
  fontFamily: string
  monoFontFamily: string
  surface: string
  surfaceSubtle: string
  foreground: string
  mutedForeground: string
  primary: string
  primaryForeground: string
  accent: string
  accentSoft: string
  secondary: string
  border: string
  borderStrong: string
  selectedRowBg: string
  hoverRowBg: string
  skeletonBar: string
  pillColors: Record<string, { bg: string; border: string; fg: string }>
}

const COLLAB_PALETTE = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#db2777',
  '#059669',
  '#4f46e5',
  '#0284c7',
] as const

export function collaboratorColor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0
  }
  return COLLAB_PALETTE[Math.abs(hash) % COLLAB_PALETTE.length]!
}

const canvasThemes = new WeakMap<HTMLElement, { themeTick: number; theme: CanvasTheme }>()

export function resolveCanvasTheme(hostElement: HTMLElement, themeTick: number): CanvasTheme {
  const cached = canvasThemes.get(hostElement)
  if (cached?.themeTick === themeTick) return cached.theme

  const isDark =
    document.documentElement.classList.contains('dark')
  const computed = window.getComputedStyle(hostElement)

  const prop = (name: string, fallback: string) => {
    const raw = computed.getPropertyValue(name).trim()
    return raw || fallback
  }

  const fontFamily = prop(
    'font-family',
    '"Aptos", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
  )

  const theme: CanvasTheme = {
    isDark,
    fontFamily,
    monoFontFamily: '"Cascadia Code", "SFMono-Regular", Consolas, monospace',
    surface: prop('--surface', isDark ? '#23262f' : '#ffffff'),
    surfaceSubtle: prop('--surface-subtle', isDark ? '#2a2e39' : '#f8f8f7'),
    foreground: prop('--foreground', isDark ? '#f1f2f4' : '#181a1f'),
    mutedForeground: prop('--muted-foreground', isDark ? '#9aa1b2' : '#666b78'),
    primary: prop('--primary', isDark ? '#eceef2' : '#1d2026'),
    primaryForeground: prop('--primary-foreground', isDark ? '#181a1f' : '#fcfcfb'),
    accent: prop('--accent', isDark ? '#93a8ff' : '#334155'),
    accentSoft: prop('--accent-soft', isDark ? '#2f3545' : '#eef1f6'),
    secondary: prop('--secondary', isDark ? '#303543' : '#f0f1f3'),
    border: prop('--border', isDark ? '#383e4e' : '#e4e5e8'),
    borderStrong: prop('--border-strong', isDark ? '#4c5468' : '#cfd2d8'),
    selectedRowBg: isDark ? 'rgba(120, 148, 255, 0.13)' : 'rgba(51, 65, 85, 0.065)',
    hoverRowBg: isDark ? 'rgba(255, 255, 255, 0.035)' : 'rgba(15, 23, 42, 0.026)',
    skeletonBar: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.07)',
    pillColors: isDark
      ? {
          slate: { bg: '#313644', border: '#464d60', fg: '#e5e7eb' },
          blue: { bg: 'rgba(37, 99, 235, 0.24)', border: 'rgba(96, 165, 250, 0.45)', fg: '#93c5fd' },
          green: { bg: 'rgba(22, 163, 74, 0.24)', border: 'rgba(74, 222, 128, 0.42)', fg: '#86efac' },
          amber: { bg: 'rgba(217, 119, 6, 0.25)', border: 'rgba(251, 191, 36, 0.44)', fg: '#fcd34d' },
          red: { bg: 'rgba(220, 38, 38, 0.24)', border: 'rgba(248, 113, 113, 0.45)', fg: '#fca5a5' },
          purple: { bg: 'rgba(124, 58, 237, 0.25)', border: 'rgba(192, 132, 252, 0.45)', fg: '#d8b4fe' },
          teal: { bg: 'rgba(13, 148, 136, 0.25)', border: 'rgba(45, 212, 191, 0.44)', fg: '#5eead4' },
        }
      : {
          slate: { bg: '#f1f3f5', border: '#dde1e6', fg: '#334155' },
          blue: { bg: '#eff6ff', border: '#bfdbfe', fg: '#1d4ed8' },
          green: { bg: '#f0fdf4', border: '#bbf7d0', fg: '#15803d' },
          amber: { bg: '#fffbeb', border: '#fde68a', fg: '#b45309' },
          red: { bg: '#fef2f2', border: '#fecaca', fg: '#b91c1c' },
          purple: { bg: '#f5f3ff', border: '#ddd6fe', fg: '#6d28d9' },
          teal: { bg: '#f0fdfa', border: '#99f6e4', fg: '#0f766e' },
        },
  }
  canvasThemes.set(hostElement, { themeTick, theme })
  return theme
}

export class CanvasTextCache {
  private readonly cache = new Map<string, number>()
  private readonly maxEntries: number

  constructor(maxEntries = 8192) {
    this.maxEntries = maxEntries
  }

  measure(ctx: CanvasRenderingContext2D, text: string, fontKey: string): number {
    if (!text) return 0
    const key = `${fontKey}\0${text}`
    const hit = this.cache.get(key)
    if (hit !== undefined) return hit
    const width = ctx.measureText(text).width
    if (this.cache.size >= this.maxEntries) {
      const firstKey = this.cache.keys().next().value
      if (firstKey !== undefined) this.cache.delete(firstKey)
    }
    this.cache.set(key, width)
    return width
  }

  truncate(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, fontKey: string): string {
    if (!text || maxWidth <= 4) return ''
    // Fast pre-slice for very long strings
    const capChars = Math.max(8, Math.ceil(maxWidth / 4.5))
    const sample = text.length > capChars ? text.slice(0, capChars) : text
    if (sample.length === text.length && this.measure(ctx, sample, fontKey) <= maxWidth) {
      return text
    }
    const ellipsisWidth = this.measure(ctx, '…', fontKey)
    if (ellipsisWidth >= maxWidth) return ''
    const budget = maxWidth - ellipsisWidth
    let lo = 0
    let hi = sample.length
    let best = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const w = this.measure(ctx, sample.slice(0, mid), fontKey)
      if (w <= budget) {
        best = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return best > 0 ? `${sample.slice(0, best)}…` : '…'
  }

  wrapLines(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
    maxLines: number,
    fontKey: string,
  ): string[] {
    if (!text || maxWidth <= 8 || maxLines <= 0) return []
    if (maxLines === 1) return [this.truncate(ctx, text.replace(/\s*\n+\s*/g, ' '), maxWidth, fontKey)]
    const normalized = text.replace(/\r\n/g, '\n')
    const lines: string[] = []
    let cursor = 0
    while (cursor < normalized.length && lines.length < maxLines) {
      if (lines.length === maxLines - 1) {
        const rest = normalized.slice(cursor).replace(/\s*\n+\s*/g, ' ')
        lines.push(this.truncate(ctx, rest, maxWidth, fontKey))
        break
      }
      const nlIdx = normalized.indexOf('\n', cursor)
      const segmentEnd = nlIdx >= 0 ? nlIdx : normalized.length
      const segment = normalized.slice(cursor, segmentEnd)
      if (!segment) {
        lines.push('')
        cursor = segmentEnd + 1
        continue
      }
      if (this.measure(ctx, segment, fontKey) <= maxWidth) {
        lines.push(segment)
        cursor = nlIdx >= 0 ? segmentEnd + 1 : normalized.length
        continue
      }
      let lo = 1
      let hi = Math.min(segment.length, Math.max(6, Math.ceil(maxWidth / 5)))
      let fit = 1
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (this.measure(ctx, segment.slice(0, mid), fontKey) <= maxWidth) {
          fit = mid
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      lines.push(segment.slice(0, fit))
      cursor += fit
    }
    return lines
  }
}

type ImageEntry = {
  status: 'loading' | 'ready' | 'error'
  img: HTMLImageElement
}

export class CanvasImagePool {
  private readonly entries = new Map<string, ImageEntry>()
  private readonly maxSize: number
  private readonly onReady: () => void

  constructor(onReady: () => void, maxSize = 256) {
    this.onReady = onReady
    this.maxSize = maxSize
  }

  get(url: string): ImageEntry | null {
    if (!url || typeof Image === 'undefined') return null
    const existing = this.entries.get(url)
    if (existing) return existing
    if (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    const img = new Image()
    img.decoding = 'async'
    const entry: ImageEntry = { status: 'loading', img }
    img.onload = () => {
      entry.status = 'ready'
      this.onReady()
    }
    img.onerror = () => {
      entry.status = 'error'
      this.onReady()
    }
    img.src = url
    this.entries.set(url, entry)
    return entry
  }
}

export type ColumnVisualMetric = {
  column: TableColumn
  colIndex: number
  isPinnedFirst: boolean
  width: number
  baseLeft: number
  targetLeft: number
  visualLeft: number
}

export function computeColumnTargetPositions(
  gutterWidth: number,
  visibleColumns: readonly TableColumn[],
  localColumnWidths: Readonly<Record<string, number>>,
  previewOrderIds?: readonly string[] | null,
): {
  baseLeftById: Record<string, number>
  targetLeftById: Record<string, number>
  widthById: Record<string, number>
} {
  const baseLeftById: Record<string, number> = {}
  const targetLeftById: Record<string, number> = {}
  const widthById: Record<string, number> = {}

  let x = gutterWidth
  for (const col of visibleColumns) {
    const w = effectiveColumnWidth(col, localColumnWidths)
    widthById[col.id] = w
    baseLeftById[col.id] = x
    x += w
  }

  if (!previewOrderIds || previewOrderIds.length === 0) {
    for (const col of visibleColumns) {
      targetLeftById[col.id] = baseLeftById[col.id]!
    }
    return { baseLeftById, targetLeftById, widthById }
  }

  const visibleSet = new Set(visibleColumns.map((c) => c.id))
  const orderedVisible: string[] = []
  for (const id of previewOrderIds) {
    if (visibleSet.has(id)) {
      orderedVisible.push(id)
      visibleSet.delete(id)
    }
  }
  for (const col of visibleColumns) {
    if (visibleSet.has(col.id)) orderedVisible.push(col.id)
  }

  let tx = gutterWidth
  for (const id of orderedVisible) {
    targetLeftById[id] = tx
    tx += widthById[id] ?? 160
  }
  return { baseLeftById, targetLeftById, widthById }
}

export function resolvePreviewOrderForDrag(
  allOrderedIds: readonly string[],
  visibleIds: readonly string[],
  draggedColId: string,
  dragCenterLogicalX: number,
  widthById: Readonly<Record<string, number>>,
  gutterWidth: number,
  allowMovePrimary = false,
  currentPreviewIds?: readonly string[],
): string[] {
  const movableStart = allowMovePrimary ? 0 : 1
  const srcVisibleIdx = visibleIds.indexOf(draggedColId)
  if (srcVisibleIdx < movableStart) return [...allOrderedIds]

  const activeVisOrder =
    currentPreviewIds && currentPreviewIds.length > 0
      ? currentPreviewIds.filter((id) => visibleIds.includes(id))
      : visibleIds
  const curDraggedVisIdx = activeVisOrder.indexOf(draggedColId)

  const withoutDragged = visibleIds.filter((id) => id !== draggedColId)
  let runningX = gutterWidth
  let insertVisibleAt = withoutDragged.length

  for (let i = 0; i < withoutDragged.length; i += 1) {
    const cid = withoutDragged[i]!
    const w = widthById[cid] ?? 160
    // Subtle directional hysteresis prevents boundary jitter when hovering near a column midpoint
    const curPeerVisIdx = activeVisOrder.indexOf(cid)
    const thresholdRatio =
      curDraggedVisIdx >= 0 && curPeerVisIdx >= 0
        ? curPeerVisIdx > curDraggedVisIdx
          ? 0.53
          : 0.47
        : 0.5
    const mid = runningX + w * thresholdRatio
    if (i >= movableStart && dragCenterLogicalX < mid) {
      insertVisibleAt = i
      break
    }
    runningX += w
  }
  if (insertVisibleAt < movableStart) insertVisibleAt = movableStart

  const nextVisible = [...withoutDragged]
  nextVisible.splice(insertVisibleAt, 0, draggedColId)

  // Rebuild full column order preserving relative slots of hidden columns
  const visibleSet = new Set(visibleIds)
  const result: string[] = []
  let visCursor = 0
  for (const id of allOrderedIds) {
    if (visibleSet.has(id)) {
      result.push(nextVisible[visCursor++]!)
    } else {
      result.push(id)
    }
  }
  return result
}

export function stepAnimatedPositions(
  current: Readonly<Record<string, number>>,
  target: Readonly<Record<string, number>>,
  dtMs: number,
): { next: Record<string, number>; moving: boolean } {
  const clampedDt = Math.max(1, Math.min(64, dtMs))
  const alpha = 1 - Math.exp(-clampedDt * 0.018)
  const next: Record<string, number> = {}
  let moving = false
  for (const [id, targetX] of Object.entries(target)) {
    const curX = current[id]
    if (curX === undefined) {
      next[id] = targetX
      continue
    }
    const diff = targetX - curX
    if (Math.abs(diff) <= 0.35) {
      next[id] = targetX
    } else {
      next[id] = curX + diff * alpha
      moving = true
    }
  }
  return { next, moving }
}

/**
 * Second-order critically-damped spring stepper for tactile column push-aside & drop-settle motion.
 * Integrates in <= 8ms sub-steps for framerate independence across 60Hz/120Hz/144Hz displays.
 */
export function stepColumnSprings(
  positions: Readonly<Record<string, number>>,
  velocities: Readonly<Record<string, number>>,
  targets: Readonly<Record<string, number>>,
  dtMs: number,
  pinnedId?: string | null,
): {
  positions: Record<string, number>
  velocities: Record<string, number>
  moving: boolean
} {
  const totalSec = Math.max(0.001, Math.min(0.064, dtMs / 1000))
  const steps = Math.max(1, Math.ceil(totalSec / 0.008))
  const h = totalSec / steps
  const omega = 23.5 // rad/s (~210ms smooth slide-aside duration)
  const zeta = 0.88 // slightly under-critically-damped cushion with zero harsh bounce
  const twoZetaOmega = 2 * zeta * omega
  const omegaSq = omega * omega

  const nextPos: Record<string, number> = {}
  const nextVel: Record<string, number> = {}
  let moving = false

  for (const [id, targetX] of Object.entries(targets)) {
    if (pinnedId && id === pinnedId) {
      nextPos[id] = positions[id] ?? targetX
      nextVel[id] = 0
      continue
    }
    let x = positions[id]
    let v = velocities[id] ?? 0
    if (x === undefined) {
      nextPos[id] = targetX
      nextVel[id] = 0
      continue
    }
    if (Math.abs(targetX - x) <= 0.3 && Math.abs(v) <= 4) {
      nextPos[id] = targetX
      nextVel[id] = 0
      continue
    }
    for (let s = 0; s < steps; s += 1) {
      const accel = omegaSq * (targetX - x) - twoZetaOmega * v
      v += accel * h
      x += v * h
    }
    if (Math.abs(targetX - x) <= 0.3 && Math.abs(v) <= 4) {
      nextPos[id] = targetX
      nextVel[id] = 0
    } else {
      nextPos[id] = x
      nextVel[id] = v
      moving = true
    }
  }

  return { positions: nextPos, velocities: nextVel, moving }
}

export type CanvasVisibleRow = {
  rowIndex: number
  row: TableRow | undefined
  viewportY: number
  height: number
}

export type ActiveColumnDragVisual = {
  colId: string
  liveLogicalLeft: number
  targetLogicalLeft: number
  width: number
}

export type CellFlashPulse = {
  color: string
  startedAt: number
  expiresAt: number
}

export type PendingCellSave = {
  value: unknown
  startedAt: number
}

export type CanvasHitTarget =
  | { kind: 'col-resize'; col: TableColumn; initialWidth: number }
  | { kind: 'row-resize'; rowIndex: number; row: TableRow; initialHeight: number }
  | { kind: 'row-checkbox'; rowIndex: number; row: TableRow }
  | { kind: 'row-expand'; rowIndex: number; row: TableRow }
  | { kind: 'boolean-toggle'; rowIndex: number; row: TableRow; col: TableColumn }
  | { kind: 'relation-chip'; rowIndex: number; row: TableRow; col: TableColumn; link: TableRelationLink; rect: CanvasRect; tooltip: string }
  | { kind: 'relation-overflow'; rowIndex: number; row: TableRow; col: TableColumn; totalCount: number; rect: CanvasRect; tooltip: string }
  | { kind: 'image-thumb'; rowIndex: number; row: TableRow; col: TableColumn; refs: string[]; thumbIndex: number; rect: CanvasRect; tooltip: string }
  | { kind: 'attachment-chip'; rowIndex: number; row: TableRow; col: TableColumn; href: string; assetId: string; rect: CanvasRect }
  | { kind: 'url-link'; rowIndex: number; row: TableRow; col: TableColumn; href: string; rect: CanvasRect }
  | {
      kind: 'cell-action'
      rowIndex: number
      row: TableRow
      col: TableColumn
      action: 'edit-relation' | 'edit-image' | 'edit-attachment' | 'edit-long-text' | 'edit-json' | 'edit-multi-select'
      rect: CanvasRect
      tooltip: string
    }
  | { kind: 'cell'; rowIndex: number; row: TableRow | undefined; col: TableColumn; colIndex: number; cellRect: CanvasRect }
  | { kind: 'gutter'; rowIndex: number; row: TableRow | undefined }
  | { kind: 'empty' }

export type CanvasGridRenderParams = {
  viewportWidth: number
  viewportHeight: number
  scrollLeft: number
  gutterWidth: number
  columns: readonly ColumnVisualMetric[]
  rows: readonly CanvasVisibleRow[]
  selectedRowIds: ReadonlySet<string>
  focusedRowId: string | null
  focusedColId: string | null
  editingCellKey: string | null // `${rowId}:${colId}` when HTML overlay owns the border
  hoveredRowIndex: number | null
  hoveredColId: string | null
  hoveredTarget: CanvasHitTarget | null
  jumpHighlightRowId: string | null
  canWriteRows: boolean
  isPublic: boolean
  apiOrigin: string
  publicAssetScopeBase?: Omit<PublicTableAssetScope, 'rowId'>
  numberFormats: Readonly<Record<string, TableNumberFormat>>
  savingCells: Readonly<Record<string, PendingCellSave>>
  activeColumnDrag: ActiveColumnDragVisual | null
  settlingColId?: string | null
  activeColResizeId?: string | null
}

export type CanvasCursorMotion = {
  fromX: number
  fromY: number
  x: number
  y: number
  startedAt: number
}

type CanvasOverlayRenderParams = {
  grid: CanvasGridRenderParams
  collaborators: readonly TablePresenceViewer[]
  selfViewerId?: string
  cellFlashes: Map<string, CellFlashPulse>
  cursors: Map<string, CanvasCursorMotion>
  firstRowFloat: number
  baseRowHeight: number
  nowMs: number
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius)
  } else {
    ctx.moveTo(x + radius, y)
    ctx.arcTo(x + w, y, x + w, y + h, radius)
    ctx.arcTo(x + w, y + h, x, y + h, radius)
    ctx.arcTo(x, y + h, x, y, radius)
    ctx.arcTo(x, y, x + w, y, radius)
    ctx.closePath()
  }
}

function drawCheckmark(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.75
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - size * 0.28, cy + size * 0.02)
  ctx.lineTo(cx - size * 0.06, cy + size * 0.24)
  ctx.lineTo(cx + size * 0.3, cy - size * 0.22)
  ctx.stroke()
  ctx.restore()
}

function drawExpandIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.35
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const r = 4.5
  ctx.beginPath()
  // top-right arrow
  ctx.moveTo(cx + 1, cy - r)
  ctx.lineTo(cx + r, cy - r)
  ctx.lineTo(cx + r, cy - 1)
  ctx.moveTo(cx + r, cy - r)
  ctx.lineTo(cx + 1, cy - 1)
  // bottom-left arrow
  ctx.moveTo(cx - 1, cy + r)
  ctx.lineTo(cx - r, cy + r)
  ctx.lineTo(cx - r, cy + 1)
  ctx.moveTo(cx - r, cy + r)
  ctx.lineTo(cx - 1, cy + 1)
  ctx.stroke()
  ctx.restore()
}

function drawPlusOrEditIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, kind: 'plus' | 'edit', color: string) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.4
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (kind === 'plus') {
    ctx.moveTo(cx - 4, cy)
    ctx.lineTo(cx + 4, cy)
    ctx.moveTo(cx, cy - 4)
    ctx.lineTo(cx, cy + 4)
  } else {
    ctx.moveTo(cx - 3.5, cy + 3.5)
    ctx.lineTo(cx + 3.5, cy - 3.5)
    ctx.moveTo(cx - 4, cy + 4)
    ctx.lineTo(cx - 1.5, cy + 4)
  }
  ctx.stroke()
  ctx.restore()
}

function drawLinkMiniIcon(ctx: CanvasRenderingContext2D, x: number, cy: number, color: string) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.3
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.arc(x + 3.2, cy, 2.4, Math.PI * 0.5, Math.PI * 1.5)
  ctx.arc(x + 6.8, cy, 2.4, -Math.PI * 0.5, Math.PI * 0.5)
  ctx.moveTo(x + 3.5, cy)
  ctx.lineTo(x + 6.5, cy)
  ctx.stroke()
  ctx.restore()
}

function drawExternalArrow(ctx: CanvasRenderingContext2D, x: number, cy: number, color: string) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.3
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(x + 1, cy + 3)
  ctx.lineTo(x + 6.5, cy - 2.5)
  ctx.moveTo(x + 2.5, cy - 2.5)
  ctx.lineTo(x + 6.5, cy - 2.5)
  ctx.lineTo(x + 6.5, cy + 1.5)
  ctx.stroke()
  ctx.restore()
}

export function columnScreenX(
  col: ColumnVisualMetric,
  scrollLeft: number,
  activeDrag: ActiveColumnDragVisual | null,
): number {
  const logical =
    activeDrag && activeDrag.colId === col.column.id
      ? activeDrag.liveLogicalLeft
      : col.visualLeft
  if (col.isPinnedFirst && !(activeDrag && activeDrag.colId === col.column.id)) {
    return logical
  }
  return logical - scrollLeft
}

export function hitTestTableCanvas(
  vx: number,
  vy: number,
  params: CanvasGridRenderParams,
  textCache?: CanvasTextCache,
  ctx?: CanvasRenderingContext2D | null,
): CanvasHitTarget {
  if (vx < 0 || vy < 0 || vx > params.viewportWidth || vy > params.viewportHeight) {
    return { kind: 'empty' }
  }

  let matchedRowIdx = -1
  for (let i = 0; i < params.rows.length; i += 1) {
    const r = params.rows[i]!
    if (vy >= r.viewportY && vy < r.viewportY + r.height) {
      matchedRowIdx = i
      break
    }
  }
  const matchedRow = matchedRowIdx >= 0 ? params.rows[matchedRowIdx] : undefined
  if (!matchedRow) return { kind: 'empty' }

  const { row, rowIndex, viewportY, height } = matchedRow

  // 1. Gutter column (0 .. gutterWidth) with generous 11px straddling row-resize zone
  if (vx < params.gutterWidth) {
    if (row && vy >= viewportY + height - 6) {
      return { kind: 'row-resize', rowIndex, row, initialHeight: height }
    }
    if (matchedRowIdx > 0 && vy <= viewportY + 5) {
      const prevRow = params.rows[matchedRowIdx - 1]
      if (prevRow?.row) {
        return { kind: 'row-resize', rowIndex: prevRow.rowIndex, row: prevRow.row, initialHeight: prevRow.height }
      }
    }
    if (row) {
      if (params.canWriteRows && !params.isPublic && vx >= 6 && vx <= 26 && Math.abs(vy - (viewportY + height * 0.5)) <= 11) {
        return { kind: 'row-checkbox', rowIndex, row }
      }
      const expandX = params.gutterWidth - 28
      if (vx >= expandX && vx <= expandX + 22 && Math.abs(vy - (viewportY + height * 0.5)) <= 12) {
        return { kind: 'row-expand', rowIndex, row }
      }
    }
    return { kind: 'gutter', rowIndex, row }
  }

  // 2. Generous ±5px column-divider resize zone along vertical column borders across the full grid height
  const pinnedFirst = params.columns.find((c) => c.isPinnedFirst)
  const pinnedRight = pinnedFirst ? pinnedFirst.visualLeft + pinnedFirst.width : params.gutterWidth
  if (!params.activeColumnDrag) {
    if (pinnedFirst && Math.abs(vx - pinnedRight) <= 5) {
      return { kind: 'col-resize', col: pinnedFirst.column, initialWidth: pinnedFirst.width }
    }
    if (vx >= pinnedRight - 5) {
      for (const c of params.columns) {
        if (c.isPinnedFirst) continue
        const rightEdge = columnScreenX(c, params.scrollLeft, null) + c.width
        if (rightEdge >= pinnedRight && Math.abs(vx - rightEdge) <= 4.5) {
          return { kind: 'col-resize', col: c.column, initialWidth: c.width }
        }
      }
    }
  }

  // 3. Find column under vx (pinned col 0 takes priority over scrolled columns underneath)
  let hitCol: ColumnVisualMetric | undefined

  if (pinnedFirst && vx >= pinnedFirst.visualLeft && vx < pinnedRight) {
    hitCol = pinnedFirst
  } else if (vx >= pinnedRight) {
    for (const c of params.columns) {
      if (c.isPinnedFirst) continue
      const sx = columnScreenX(c, params.scrollLeft, params.activeColumnDrag)
      if (vx >= sx && vx < sx + c.width) {
        hitCol = c
        break
      }
    }
  }

  if (!hitCol) return { kind: 'empty' }

  const cellX = columnScreenX(hitCol, params.scrollLeft, params.activeColumnDrag)
  const cellRect: CanvasRect = { x: cellX, y: viewportY, width: hitCol.width, height }
  const col = hitCol.column

  if (!row) {
    return { kind: 'cell', rowIndex, row: undefined, col, colIndex: hitCol.colIndex, cellRect }
  }

  const cy = viewportY + height * 0.5
  const value = row.cells[col.id]

  // Sub-cell interactive hit zones
  if (col.type === 'boolean') {
    const boxX = cellX + hitCol.width * 0.5 - 8
    const boxY = cy - 8
    if (params.canWriteRows && vx >= boxX - 3 && vx <= boxX + 19 && vy >= boxY - 3 && vy <= boxY + 19) {
      return { kind: 'boolean-toggle', rowIndex, row, col }
    }
    return { kind: 'cell', rowIndex, row, col, colIndex: hitCol.colIndex, cellRect }
  }

  // Right-side cell action button (22x22) for rich columns
  const hasActionBtn =
    (col.type === 'relation' && params.canWriteRows && !params.isPublic && Boolean(col.config.targetTableId)) ||
    (col.type === 'image' && params.canWriteRows && !params.isPublic) ||
    (col.type === 'attachment' && params.canWriteRows && !params.isPublic) ||
    (col.type === 'multi_select' && params.canWriteRows) ||
    col.type === 'long_text'

  const actionBtnRect: CanvasRect = {
    x: cellX + hitCol.width - 27,
    y: cy - 11,
    width: 22,
    height: 22,
  }
  if (
    hasActionBtn &&
    vx >= actionBtnRect.x &&
    vx <= actionBtnRect.x + actionBtnRect.width &&
    vy >= actionBtnRect.y &&
    vy <= actionBtnRect.y + actionBtnRect.height
  ) {
    const actionMap = {
      relation: { action: 'edit-relation' as const, tooltip: `选择关联 ${col.name}` },
      image: { action: 'edit-image' as const, tooltip: '上传或管理图片' },
      attachment: { action: 'edit-attachment' as const, tooltip: '选择或上传附件' },
      multi_select: { action: 'edit-multi-select' as const, tooltip: `编辑 ${col.name}` },
      long_text: { action: 'edit-long-text' as const, tooltip: params.canWriteRows ? '展开编辑长文本' : '展开查看长文本' },
    }
    const spec = actionMap[col.type as keyof typeof actionMap]
    if (spec) {
      return { kind: 'cell-action', rowIndex, row, col, action: spec.action, rect: actionBtnRect, tooltip: spec.tooltip }
    }
  }

  if (col.type === 'json') {
    const badgeRect: CanvasRect = { x: cellX + 8, y: cy - 11, width: Math.min(hitCol.width - 16, 150), height: 22 }
    if (vx >= badgeRect.x && vx <= badgeRect.x + badgeRect.width && vy >= badgeRect.y && vy <= badgeRect.y + badgeRect.height) {
      return { kind: 'cell-action', rowIndex, row, col, action: 'edit-json', rect: badgeRect, tooltip: '查看或编辑 JSON' }
    }
  }

  if (col.type === 'relation') {
    const links = extractRelationLinks(value)
    const totalLinks = Math.max(links.length, row.relationCounts?.[col.id] ?? 0)
    const shown = links.slice(0, 2)
    const maxRight = cellX + hitCol.width - (hasActionBtn ? 30 : 8)
    const reserveForOverflow =
      totalLinks > 1 && hitCol.width >= 130
        ? Math.min(62, `+${(totalLinks - 1).toLocaleString('en-US')}`.length * 7 + 16)
        : 0
    let rx = cellX + 8
    let renderedCount = 0
    for (let idx = 0; idx < shown.length; idx += 1) {
      const link = shown[idx]!
      const remainingAfterThis = totalLinks - (idx + 1)
      const chipMaxRight = remainingAfterThis > 0 ? maxRight - reserveForOverflow : maxRight
      if (rx >= chipMaxRight - 28) break
      const estTextW = ctx && textCache
        ? textCache.measure(ctx, link.title, '11.5px')
        : Math.min(128, link.title.length * 10 + 8)
      const chipW = Math.min(Math.max(42, estTextW + (link.restricted ? 14 : 24)), Math.min(176, chipMaxRight - rx))
      const chipRect: CanvasRect = { x: rx, y: cy - 10.5, width: chipW, height: 21 }
      if (!link.restricted && vx >= chipRect.x && vx <= chipRect.x + chipRect.width && vy >= chipRect.y && vy <= chipRect.y + chipRect.height) {
        return {
          kind: 'relation-chip',
          rowIndex,
          row,
          col,
          link,
          rect: chipRect,
          tooltip: `${link.title}（点击查看详情）`,
        }
      }
      rx += chipW + 4
      renderedCount += 1
    }
    const extra = Math.max(0, totalLinks - renderedCount)
    if (extra > 0 && rx < maxRight - 18) {
      const label = `+${extra.toLocaleString('en-US')}`
      const badgeW = Math.min(maxRight - rx, Math.max(28, label.length * 7 + 12))
      const badgeRect: CanvasRect = { x: rx, y: cy - 10, width: badgeW, height: 20 }
      if (vx >= badgeRect.x && vx <= badgeRect.x + badgeRect.width && vy >= badgeRect.y && vy <= badgeRect.y + badgeRect.height) {
        return {
          kind: 'relation-overflow',
          rowIndex,
          row,
          col,
          totalCount: totalLinks,
          rect: badgeRect,
          tooltip: `共 ${totalLinks.toLocaleString('zh-CN')} 条关联记录，展开行详情可浏览全部`,
        }
      }
    }
  }

  if (col.type === 'image') {
    const refs = extractImageRefs(value)
    const shown = refs.slice(0, 4)
    const thumbSize = Math.min(44, Math.max(20, height - 10))
    const maxRight = cellX + hitCol.width - (hasActionBtn ? 30 : 8)
    let ix = cellX + 8
    for (let i = 0; i < shown.length; i += 1) {
      if (ix + thumbSize > maxRight) break
      const rect: CanvasRect = { x: ix, y: cy - thumbSize * 0.5, width: thumbSize, height: thumbSize }
      if (vx >= rect.x && vx <= rect.x + rect.width && vy >= rect.y && vy <= rect.y + rect.height) {
        return {
          kind: 'image-thumb',
          rowIndex,
          row,
          col,
          refs,
          thumbIndex: i,
          rect,
          tooltip: `点击放大预览图片（${i + 1}/${refs.length}）`,
        }
      }
      ix += thumbSize + 4
    }
  }

  if (col.type === 'attachment') {
    const ids = extractAttachmentIds(value)
    const maxRight = cellX + hitCol.width - (hasActionBtn ? 30 : 8)
    let ax = cellX + 8
    for (const assetId of ids.slice(0, 3)) {
      if (ax >= maxRight - 28) break
      const chipW = Math.min(126, Math.max(54, assetId.length * 6.6 + 22), maxRight - ax)
      const rect: CanvasRect = { x: ax, y: cy - 10, width: chipW, height: 20 }
      if (vx >= rect.x && vx <= rect.x + rect.width && vy >= rect.y && vy <= rect.y + rect.height) {
        const href = params.publicAssetScopeBase
          ? resolveTableImageUrl(params.apiOrigin, assetId, false, { ...params.publicAssetScopeBase, rowId: row.id })
          : resolveTableImageUrl(params.apiOrigin, assetId, false)
        return { kind: 'attachment-chip', rowIndex, row, col, href, assetId, rect }
      }
      ax += chipW + 4
    }
  }

  if (col.type === 'url' && typeof value === 'string' && value.trim()) {
    const rawUrl = value.trim()
    const href = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`
    const estW = Math.min(hitCol.width - 18, Math.max(36, rawUrl.length * 7.2 + 18))
    const rect: CanvasRect = { x: cellX + 9, y: cy - 10, width: estW, height: 20 }
    if (vx >= rect.x && vx <= rect.x + rect.width && vy >= rect.y && vy <= rect.y + rect.height) {
      return { kind: 'url-link', rowIndex, row, col, href, rect }
    }
  }

  return { kind: 'cell', rowIndex, row, col, colIndex: hitCol.colIndex, cellRect }
}

export function drawTableCanvas(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  theme: CanvasTheme,
  params: CanvasGridRenderParams,
  textCache: CanvasTextCache,
  imagePool: CanvasImagePool,
): void {
  const { viewportWidth: vw, viewportHeight: vh } = params
  if (vw <= 0 || vh <= 0) return

  ctx.save()
  ctx.scale(dpr, dpr)
  paintTableGrid(ctx, theme, params, textCache, imagePool)
  ctx.restore()
}

function pinnedBoundaryFor(params: CanvasGridRenderParams, pinnedCol?: ColumnVisualMetric) {
  return pinnedCol && params.activeColumnDrag?.colId !== pinnedCol.column.id
    ? pinnedCol.visualLeft + pinnedCol.width
    : params.gutterWidth
}

function gridCellX(col: ColumnVisualMetric, params: CanvasGridRenderParams) {
  const x = columnScreenX(col, params.scrollLeft, params.activeColumnDrag)
  return col.column.id === (params.activeColumnDrag?.colId ?? params.settlingColId) ? Math.round(x) : x
}

function paintTableGrid(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  params: CanvasGridRenderParams,
  textCache: CanvasTextCache,
  imagePool: CanvasImagePool,
  pulse?: { flashes: ReadonlyMap<string, CellFlashPulse>; nowMs: number; minX: number; maxX: number },
): void {
  const { viewportWidth: vw, viewportHeight: vh, scrollLeft, gutterWidth } = params

  // Clear viewport background
  ctx.fillStyle = theme.surface
  ctx.fillRect(0, 0, vw, vh)

  const bodyFont = `400 12.5px ${theme.fontFamily}`
  const primaryFont = `500 12.5px ${theme.fontFamily}`
  const pillFont = `500 11.5px ${theme.fontFamily}`
  const smallFont = `500 11px ${theme.fontFamily}`
  const monoFont = `400 11px ${theme.monoFontFamily}`

  const pinnedCol = params.columns.find((c) => c.isPinnedFirst)
  const pinnedBoundaryX = pinnedBoundaryFor(params, pinnedCol)
  const scrollableColumns = params.columns.filter((col) => {
    const sx = col.visualLeft - scrollLeft
    return !col.isPinnedFirst && col.column.id !== params.activeColumnDrag?.colId &&
      col.column.id !== params.settlingColId &&
      sx + col.width >= (pulse?.minX ?? pinnedBoundaryX) && sx <= (pulse?.maxX ?? vw)
  })

  const drawSingleCell = (
    visRow: CanvasVisibleRow,
    colMetric: ColumnVisualMetric,
    cellX: number,
    elevated = false,
  ) => {
    const { row, rowIndex, viewportY: y, height: h } = visRow
    const col = colMetric.column
    const w = colMetric.width
    const cy = y + h * 0.5
    const isTall = h >= 52

    // Cell background (needed for pinned column and dragged floating column)
    const isRowSelected = Boolean(row && params.selectedRowIds.has(row.id))
    const isRowHovered = params.hoveredRowIndex === rowIndex
    const isJumpPulse = Boolean(row && params.jumpHighlightRowId === row.id)

    if (elevated || colMetric.isPinnedFirst) {
      ctx.fillStyle = theme.surface
      ctx.fillRect(cellX, y, w, h)
      if (isRowSelected) {
        ctx.fillStyle = theme.selectedRowBg
        ctx.fillRect(cellX, y, w, h)
      } else if (isJumpPulse) {
        ctx.fillStyle = theme.accentSoft
        ctx.fillRect(cellX, y, w, h)
      } else if (isRowHovered) {
        ctx.fillStyle = theme.hoverRowBg
        ctx.fillRect(cellX, y, w, h)
      }
      if (elevated) {
        ctx.fillStyle = theme.isDark ? 'rgba(147, 168, 255, 0.06)' : 'rgba(51, 65, 85, 0.035)'
        ctx.fillRect(cellX, y, w, h)
      }
    }

    // Real-time collaborator edit flash pulse
    if (pulse && row) {
      const flash = pulse.flashes.get(`${row.id}:${col.id}`)
      if (flash) {
        const progress = Math.min(1, (flash.expiresAt - pulse.nowMs) / Math.max(1, flash.expiresAt - flash.startedAt))
        ctx.save()
        ctx.globalAlpha = progress * 0.24
        ctx.fillStyle = flash.color
        ctx.fillRect(cellX, y, w, h)
        ctx.restore()
      }
    }

    // Cell right & bottom borders
    ctx.fillStyle = theme.border
    ctx.fillRect(cellX, y + h - 1, w, 1)
    ctx.fillStyle = colMetric.isPinnedFirst && !elevated ? theme.borderStrong : theme.border
    ctx.fillRect(cellX + w - 1, y, 1, h)

    // Skeleton bar when sparse page is in flight
    if (!row) {
      const barW = Math.max(24, Math.min(w - 24, ((rowIndex * 37 + colMetric.colIndex * 53) % 70) + 46))
      ctx.fillStyle = theme.skeletonBar
      roundRectPath(ctx, cellX + 10, cy - 5, barW, 10, 4)
      ctx.fill()
      return
    }

    const pendingSave = params.savingCells[`${row.id}:${col.id}`]
    if (pendingSave) {
      ctx.save()
      ctx.globalAlpha = theme.isDark ? 0.22 : 0.48
      ctx.fillStyle = theme.accentSoft
      ctx.fillRect(cellX, y, w - 1, h - 1)
      ctx.restore()
    }

    const value = pendingSave !== undefined ? pendingSave.value : row.cells[col.id]
    const cellHovered = params.hoveredRowIndex === rowIndex && params.hoveredColId === col.id
    const cellFocused = params.focusedRowId === row.id && params.focusedColId === col.id

    ctx.save()
    ctx.beginPath()
    ctx.rect(cellX + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2))
    ctx.clip()

    // 1. Boolean checkbox
    if (col.type === 'boolean') {
      const checked = value === true
      const bx = Math.round(cellX + w * 0.5 - 7.5)
      const by = Math.round(cy - 7.5)
      roundRectPath(ctx, bx, by, 15, 15, 4)
      if (checked) {
        ctx.fillStyle = theme.primary
        ctx.fill()
        drawCheckmark(ctx, bx + 7.5, by + 7.5, 12, theme.primaryForeground)
      } else {
        ctx.fillStyle = theme.surface
        ctx.fill()
        ctx.strokeStyle = cellHovered && params.canWriteRows ? theme.accent : theme.borderStrong
        ctx.lineWidth = 1.25
        ctx.stroke()
      }
      ctx.restore()
      return
    }

    // 2. Single select pill
    if (col.type === 'single_select') {
      const rawId = typeof value === 'string' ? value : ''
      if (rawId) {
        const opt = col.config.options?.find((o) => o.id === rawId || o.label === rawId)
        const label = opt?.label ?? rawId
        const palette = theme.pillColors[opt?.color ?? 'slate'] ?? theme.pillColors.slate!
        ctx.font = pillFont
        const maxTextW = Math.max(16, w - 32)
        const text = textCache.truncate(ctx, label, maxTextW, pillFont)
        const pillW = Math.min(w - 18, textCache.measure(ctx, text, pillFont) + 14)
        const px = cellX + 9
        const py = Math.round(cy - 10)
        roundRectPath(ctx, px, py, pillW, 20, 10)
        ctx.fillStyle = palette.bg
        ctx.fill()
        ctx.strokeStyle = palette.border
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.fillStyle = palette.fg
        ctx.textBaseline = 'middle'
        ctx.fillText(text, px + 7, py + 10.5)
      }
      ctx.restore()
      return
    }

    // 3. Multi select pills
    if (col.type === 'multi_select') {
      const ids = Array.isArray(value) ? value.map(String) : []
      const reserveRight = params.canWriteRows && (cellHovered || cellFocused) ? 28 : 8
      const maxRight = cellX + w - reserveRight
      let px = cellX + 8
      ctx.font = pillFont
      ctx.textBaseline = 'middle'
      let drawn = 0
      for (const id of ids) {
        if (px >= maxRight - 22) break
        const opt = col.config.options?.find((o) => o.id === id || o.label === id)
        const label = opt?.label ?? id
        const palette = theme.pillColors[opt?.color ?? 'slate'] ?? theme.pillColors.slate!
        const text = textCache.truncate(ctx, label, Math.max(18, maxRight - px - 16), pillFont)
        const pillW = Math.min(maxRight - px, textCache.measure(ctx, text, pillFont) + 14)
        const py = Math.round(cy - 10)
        roundRectPath(ctx, px, py, pillW, 20, 10)
        ctx.fillStyle = palette.bg
        ctx.fill()
        ctx.strokeStyle = palette.border
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.fillStyle = palette.fg
        ctx.fillText(text, px + 7, py + 10.5)
        px += pillW + 4
        drawn += 1
      }
      if (ids.length > drawn && px < maxRight - 16) {
        ctx.font = smallFont
        ctx.fillStyle = theme.mutedForeground
        ctx.fillText(`+${ids.length - drawn}`, px + 2, cy + 0.5)
      }
      if (params.canWriteRows && (cellHovered || cellFocused)) {
        const btnHovered =
          params.hoveredTarget?.kind === 'cell-action' &&
          params.hoveredTarget.rowIndex === rowIndex &&
          params.hoveredTarget.col.id === col.id
        if (btnHovered) {
          roundRectPath(ctx, cellX + w - 27, cy - 11, 22, 22, 5)
          ctx.fillStyle = theme.secondary
          ctx.fill()
        }
        drawPlusOrEditIcon(ctx, cellX + w - 16, cy, 'edit', btnHovered ? theme.foreground : theme.mutedForeground)
      }
      ctx.restore()
      return
    }

    // 4. Relation chips + high-density +N overflow badge
    if (col.type === 'relation') {
      const links = extractRelationLinks(value)
      const totalLinks = Math.max(links.length, row.relationCounts?.[col.id] ?? 0)
      const shown = links.slice(0, 2)
      const showAdd = params.canWriteRows && !params.isPublic && Boolean(col.config.targetTableId) && (cellHovered || cellFocused)
      const maxRight = cellX + w - (showAdd ? 30 : 8)
      ctx.font = smallFont
      const reserveForOverflow =
        totalLinks > 1 && w >= 130
          ? Math.min(66, textCache.measure(ctx, `+${(totalLinks - 1).toLocaleString('en-US')}`, smallFont) + 16)
          : 0
      let rx = cellX + 8
      let renderedCount = 0
      ctx.font = pillFont
      ctx.textBaseline = 'middle'

      for (let idx = 0; idx < shown.length; idx += 1) {
        const link = shown[idx]!
        const remainingAfterThis = totalLinks - (idx + 1)
        const chipMaxRight = remainingAfterThis > 0 ? maxRight - reserveForOverflow : maxRight
        if (rx >= chipMaxRight - 28) break
        const availTextW = Math.max(18, Math.min(152, chipMaxRight - rx - (link.restricted ? 14 : 24)))
        const label = textCache.truncate(ctx, link.title, availTextW, pillFont)
        const chipW = Math.min(chipMaxRight - rx, textCache.measure(ctx, label, pillFont) + (link.restricted ? 14 : 24))
        const ry = Math.round(cy - 10.5)
        const chipHovered =
          !link.restricted &&
          params.hoveredTarget?.kind === 'relation-chip' &&
          params.hoveredTarget.rowIndex === rowIndex &&
          params.hoveredTarget.col.id === col.id &&
          params.hoveredTarget.link.id === link.id

        roundRectPath(ctx, rx, ry, chipW, 21, 6)
        if (link.restricted) {
          ctx.fillStyle = theme.surfaceSubtle
          ctx.fill()
          ctx.save()
          ctx.setLineDash([3, 2])
          ctx.strokeStyle = theme.borderStrong
          ctx.stroke()
          ctx.restore()
          ctx.fillStyle = theme.mutedForeground
          ctx.fillText(label, rx + 7, ry + 11)
        } else {
          ctx.fillStyle = chipHovered
            ? (theme.isDark ? 'rgba(147, 168, 255, 0.24)' : 'rgba(51, 65, 85, 0.12)')
            : theme.accentSoft
          ctx.fill()
          ctx.strokeStyle = chipHovered ? theme.accent : theme.borderStrong
          ctx.lineWidth = 1
          ctx.stroke()
          drawLinkMiniIcon(ctx, rx + 5, ry + 10.5, theme.accent)
          ctx.fillStyle = theme.foreground
          ctx.fillText(label, rx + 17, ry + 11)
        }
        rx += chipW + 4
        renderedCount += 1
      }

      const extra = Math.max(0, totalLinks - renderedCount)
      if (extra > 0 && rx < maxRight - 18) {
        const badgeText = `+${extra.toLocaleString('en-US')}`
        ctx.font = smallFont
        const bw = Math.min(maxRight - rx, textCache.measure(ctx, badgeText, smallFont) + 12)
        const by = Math.round(cy - 10)
        roundRectPath(ctx, rx, by, bw, 20, 10)
        ctx.fillStyle = theme.secondary
        ctx.fill()
        ctx.strokeStyle = theme.border
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.fillStyle = theme.mutedForeground
        ctx.fillText(badgeText, rx + 6, by + 10.5)
      }

      if (showAdd) {
        const btnHovered =
          params.hoveredTarget?.kind === 'cell-action' &&
          params.hoveredTarget.rowIndex === rowIndex &&
          params.hoveredTarget.col.id === col.id
        if (btnHovered) {
          roundRectPath(ctx, cellX + w - 27, cy - 11, 22, 22, 5)
          ctx.fillStyle = theme.secondary
          ctx.fill()
        }
        drawPlusOrEditIcon(ctx, cellX + w - 16, cy, 'plus', btnHovered ? theme.foreground : theme.mutedForeground)
      }
      ctx.restore()
      return
    }

    // 5. Lookup pills
    if (col.type === 'lookup') {
      const items = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]
      const totalItems = Math.max(items.length, row.relationCounts?.[col.id] ?? 0)
      const shown = items.slice(0, 3)
      const extra = Math.max(0, totalItems - shown.length)
      const maxRight = cellX + w - 8
      let lx = cellX + 8
      ctx.font = pillFont
      ctx.textBaseline = 'middle'

      for (const item of shown) {
        if (lx >= maxRight - 22) break
        const isRestricted = Boolean(
          item && typeof item === 'object' && !Array.isArray(item) && (item as Record<string, unknown>).restricted,
        )
        const rawLabel = isRestricted
          ? '受限关联'
          : typeof item === 'object' && item !== null
            ? JSON.stringify(item)
            : String(item ?? '')
        if (!rawLabel) continue
        const label = textCache.truncate(ctx, rawLabel, Math.max(16, maxRight - lx - 16), pillFont)
        const pw = Math.min(maxRight - lx, textCache.measure(ctx, label, pillFont) + 14)
        const py = Math.round(cy - 10)
        roundRectPath(ctx, lx, py, pw, 20, isRestricted ? 6 : 10)
        ctx.fillStyle = isRestricted ? theme.surfaceSubtle : theme.secondary
        ctx.fill()
        ctx.save()
        if (isRestricted) ctx.setLineDash([3, 2])
        ctx.strokeStyle = isRestricted ? theme.borderStrong : theme.border
        ctx.stroke()
        ctx.restore()
        ctx.fillStyle = isRestricted ? theme.mutedForeground : theme.foreground
        ctx.fillText(label, lx + 7, py + 10.5)
        lx += pw + 4
      }
      if (extra > 0 && lx < maxRight - 16) {
        const badgeText = `+${extra.toLocaleString('en-US')}`
        ctx.font = smallFont
        ctx.fillStyle = theme.mutedForeground
        ctx.fillText(badgeText, lx + 2, cy + 0.5)
      }
      ctx.restore()
      return
    }

    // 6. Image thumbnails
    if (col.type === 'image') {
      const refs = extractImageRefs(value)
      const shown = refs.slice(0, 4)
      const extra = refs.length - shown.length
      const thumbSize = Math.min(44, Math.max(20, h - 10))
      const showBtn = params.canWriteRows && !params.isPublic && (cellHovered || cellFocused)
      const maxRight = cellX + w - (showBtn ? 30 : 8)
      let ix = cellX + 8

      for (let i = 0; i < shown.length; i += 1) {
        if (ix + thumbSize > maxRight) break
        const url = resolveTableImageUrl(
          params.apiOrigin,
          shown[i]!,
          true,
          params.publicAssetScopeBase ? { ...params.publicAssetScopeBase, rowId: row.id } : undefined,
        )
        const entry = imagePool.get(url)
        const ty = Math.round(cy - thumbSize * 0.5)
        const thumbHovered =
          params.hoveredTarget?.kind === 'image-thumb' &&
          params.hoveredTarget.rowIndex === rowIndex &&
          params.hoveredTarget.col.id === col.id &&
          params.hoveredTarget.thumbIndex === i

        ctx.save()
        roundRectPath(ctx, ix, ty, thumbSize, thumbSize, 4)
        ctx.clip()
        if (entry?.status === 'ready' && entry.img.naturalWidth > 0 && entry.img.naturalHeight > 0) {
          const nw = entry.img.naturalWidth
          const nh = entry.img.naturalHeight
          const scale = Math.max(thumbSize / nw, thumbSize / nh)
          const sw = thumbSize / scale
          const sh = thumbSize / scale
          const sx = (nw - sw) * 0.5
          const sy = (nh - sh) * 0.5
          ctx.drawImage(entry.img, sx, sy, sw, sh, ix, ty, thumbSize, thumbSize)
        } else {
          ctx.fillStyle = theme.surfaceSubtle
          ctx.fillRect(ix, ty, thumbSize, thumbSize)
        }
        ctx.restore()

        roundRectPath(ctx, ix, ty, thumbSize, thumbSize, 4)
        ctx.strokeStyle = thumbHovered ? theme.accent : theme.border
        ctx.lineWidth = thumbHovered ? 1.5 : 1
        ctx.stroke()
        ix += thumbSize + 4
      }

      if (extra > 0 && ix < maxRight - 14) {
        ctx.font = smallFont
        ctx.textBaseline = 'middle'
        ctx.fillStyle = theme.mutedForeground
        ctx.fillText(`+${extra}`, ix + 2, cy + 0.5)
      }

      if (showBtn) {
        drawPlusOrEditIcon(ctx, cellX + w - 16, cy, 'plus', theme.mutedForeground)
      }
      ctx.restore()
      return
    }

    // 7. Attachment chips
    if (col.type === 'attachment') {
      const ids = extractAttachmentIds(value)
      const showBtn = params.canWriteRows && !params.isPublic && (cellHovered || cellFocused)
      const maxRight = cellX + w - (showBtn ? 30 : 8)
      let ax = cellX + 8
      ctx.font = smallFont
      ctx.textBaseline = 'middle'
      for (const assetId of ids.slice(0, 3)) {
        if (ax >= maxRight - 28) break
        const label = textCache.truncate(ctx, assetId, Math.min(104, maxRight - ax - 16), smallFont)
        const cw = Math.min(maxRight - ax, textCache.measure(ctx, label, smallFont) + 14)
        const ay = Math.round(cy - 10)
        roundRectPath(ctx, ax, ay, cw, 20, 5)
        ctx.fillStyle = theme.surfaceSubtle
        ctx.fill()
        ctx.strokeStyle = theme.border
        ctx.stroke()
        ctx.fillStyle = theme.foreground
        ctx.fillText(label, ax + 7, ay + 10.5)
        ax += cw + 4
      }
      if (showBtn) {
        drawPlusOrEditIcon(ctx, cellX + w - 16, cy, 'plus', theme.mutedForeground)
      }
      ctx.restore()
      return
    }

    // 8. JSON badge
    if (col.type === 'json') {
      const hasJson = value !== undefined && value !== null && value !== ''
      if (hasJson || cellHovered || cellFocused) {
        const raw = hasJson ? formatCellDisplayText(col, value) : '编辑 JSON'
        ctx.font = monoFont
        const label = textCache.truncate(ctx, `{ } ${raw}`, Math.max(20, w - 28), monoFont)
        const bw = Math.min(w - 16, textCache.measure(ctx, label, monoFont) + 14)
        const by = Math.round(cy - 10.5)
        roundRectPath(ctx, cellX + 8, by, bw, 21, 5)
        ctx.fillStyle = theme.surfaceSubtle
        ctx.fill()
        ctx.strokeStyle = cellHovered ? theme.borderStrong : theme.border
        ctx.stroke()
        ctx.fillStyle = theme.mutedForeground
        ctx.textBaseline = 'middle'
        ctx.fillText(label, cellX + 15, by + 11)
      }
      ctx.restore()
      return
    }

    // 9. URL link
    if (col.type === 'url' && typeof value === 'string' && value.trim()) {
      ctx.font = bodyFont
      ctx.textBaseline = 'middle'
      const text = textCache.truncate(ctx, value.trim(), Math.max(16, w - 30), bodyFont)
      const tw = textCache.measure(ctx, text, bodyFont)
      const linkHovered =
        params.hoveredTarget?.kind === 'url-link' &&
        params.hoveredTarget.rowIndex === rowIndex &&
        params.hoveredTarget.col.id === col.id
      ctx.fillStyle = theme.accent
      ctx.fillText(text, cellX + 10, cy + 0.5)
      if (linkHovered) {
        ctx.fillRect(cellX + 10, cy + 7.5, tw, 1)
      }
      drawExternalArrow(ctx, cellX + 13 + tw, cy, theme.accent)
      ctx.restore()
      return
    }

    // 10. Number (right-aligned tabular-nums)
    if (col.type === 'number') {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const formatted = formatTableNumber(value, params.numberFormats[col.id])
        ctx.font = bodyFont
        ctx.fillStyle = theme.foreground
        ctx.textBaseline = 'middle'
        const text = textCache.truncate(ctx, formatted, Math.max(12, w - 20), bodyFont)
        const tw = textCache.measure(ctx, text, bodyFont)
        ctx.fillText(text, Math.max(cellX + 10, cellX + w - 10 - tw), cy + 0.5)
      }
      ctx.restore()
      return
    }

    // 11. Text / Primary Text / Long Text / Email / Date / Datetime
    const displayText = formatCellDisplayText(col, value, params.numberFormats[col.id])
    const fontToUse = col.type === 'primary_text' ? primaryFont : bodyFont
    const reserveExpand = col.type === 'long_text' && (cellHovered || cellFocused) ? 26 : 0
    if (displayText) {
      ctx.font = fontToUse
      ctx.fillStyle = theme.foreground
      const availW = Math.max(12, w - 20 - reserveExpand)
      if (isTall) {
        const lineH = 18
        const maxLines = Math.max(1, Math.floor((h - 10) / lineH))
        const lines = textCache.wrapLines(ctx, displayText, availW, maxLines, fontToUse)
        const totalBlockH = lines.length * lineH
        let ly = y + Math.max(6, (h - totalBlockH) * 0.5) + lineH * 0.5
        ctx.textBaseline = 'middle'
        for (const ln of lines) {
          ctx.fillText(ln, cellX + 10, ly)
          ly += lineH
        }
      } else {
        ctx.textBaseline = 'middle'
        const single = textCache.truncate(ctx, displayText.replace(/\s*\n+\s*/g, ' '), availW, fontToUse)
        ctx.fillText(single, cellX + 10, cy + 0.5)
      }
    }
    if (col.type === 'long_text' && (cellHovered || cellFocused)) {
      drawExpandIcon(ctx, cellX + w - 16, cy, theme.mutedForeground)
    }

    ctx.restore()
  }

  // =========================================================================
  // PASS 1: Scrollable Row Backgrounds & Scrollable Columns (clipped >= pinnedBoundaryX)
  // =========================================================================
  ctx.save()
  ctx.beginPath()
  ctx.rect(pinnedBoundaryX, 0, Math.max(0, vw - pinnedBoundaryX), vh)
  ctx.clip()

  for (const visRow of params.rows) {
    const { row, rowIndex, viewportY: y, height: h } = visRow
    if (y + h < 0 || y > vh) continue

    if (row && params.selectedRowIds.has(row.id)) {
      ctx.fillStyle = theme.selectedRowBg
      ctx.fillRect(pinnedBoundaryX, y, vw - pinnedBoundaryX, h)
    } else if (row && params.jumpHighlightRowId === row.id) {
      ctx.fillStyle = theme.accentSoft
      ctx.fillRect(pinnedBoundaryX, y, vw - pinnedBoundaryX, h)
    } else if (params.hoveredRowIndex === rowIndex) {
      ctx.fillStyle = theme.hoverRowBg
      ctx.fillRect(pinnedBoundaryX, y, vw - pinnedBoundaryX, h)
    }

    // Full-width subtle row divider for empty space to the right of last column
    ctx.fillStyle = theme.border
    ctx.fillRect(pinnedBoundaryX, y + h - 1, vw - pinnedBoundaryX, 1)

    for (const colMetric of scrollableColumns) {
      drawSingleCell(visRow, colMetric, colMetric.visualLeft - scrollLeft, false)
    }
  }

  // Active column drag drop-slot landing well in scrollable region (pixel-aligned 1:1 with .data-table-th-drop-slot)
  if (params.activeColumnDrag) {
    const slotScreenX = Math.round(params.activeColumnDrag.targetLogicalLeft - scrollLeft)
    const slotW = Math.round(params.activeColumnDrag.width)
    if (slotScreenX + slotW > pinnedBoundaryX && slotScreenX < vw) {
      ctx.save()
      ctx.fillStyle = theme.isDark ? 'rgba(147, 168, 255, 0.075)' : 'rgba(37, 99, 235, 0.04)'
      ctx.fillRect(slotScreenX, 0, slotW, vh)
      ctx.globalAlpha = 0.6
      ctx.strokeStyle = theme.accent
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 4])
      ctx.beginPath()
      ctx.moveTo(slotScreenX + 0.75, 0)
      ctx.lineTo(slotScreenX + 0.75, vh)
      ctx.moveTo(slotScreenX + slotW - 0.75, 0)
      ctx.lineTo(slotScreenX + slotW - 0.75, vh)
      ctx.stroke()
      ctx.restore()
    }
  }

  ctx.restore()

  // =========================================================================
  // PASS 2: Pinned Gutter + Pinned Column 0 + Sticky Divider Shadow
  // =========================================================================
  for (const visRow of params.rows) {
    const { row, rowIndex, viewportY: y, height: h } = visRow
    if (y + h < 0 || y > vh) continue
    const cy = y + h * 0.5

    // Gutter background
    ctx.fillStyle = theme.surface
    ctx.fillRect(0, y, gutterWidth, h)
    if (row && params.selectedRowIds.has(row.id)) {
      ctx.fillStyle = theme.selectedRowBg
      ctx.fillRect(0, y, gutterWidth, h)
    } else if (row && params.jumpHighlightRowId === row.id) {
      ctx.fillStyle = theme.accentSoft
      ctx.fillRect(0, y, gutterWidth, h)
    } else if (params.hoveredRowIndex === rowIndex) {
      ctx.fillStyle = theme.hoverRowBg
      ctx.fillRect(0, y, gutterWidth, h)
    }

    // Focused row left accent bar
    const isRowFocused = Boolean(row && params.focusedRowId === row.id)
    if (isRowFocused) {
      ctx.fillStyle = theme.accent
      ctx.fillRect(0, y, 2.5, h)
    }

    // Gutter borders
    ctx.fillStyle = theme.border
    ctx.fillRect(0, y + h - 1, gutterWidth, 1)
    ctx.fillStyle = theme.borderStrong
    ctx.fillRect(gutterWidth - 1, y, 1, h)

    // Checkbox (shown on hover, selected, or focused)
    const selected = Boolean(row && params.selectedRowIds.has(row.id))
    const showRowControls = params.hoveredRowIndex === rowIndex || selected || isRowFocused

    if (row && params.canWriteRows && !params.isPublic && showRowControls) {
      const cbx = 9
      const cby = Math.round(cy - 7)
      roundRectPath(ctx, cbx, cby, 14, 14, 3.5)
      if (selected) {
        ctx.fillStyle = theme.primary
        ctx.fill()
        drawCheckmark(ctx, cbx + 7, cby + 7, 11, theme.primaryForeground)
      } else {
        ctx.fillStyle = theme.surface
        ctx.fill()
        ctx.strokeStyle = theme.borderStrong
        ctx.lineWidth = 1.2
        ctx.stroke()
      }
    }

    // Row sequence index (tabular-nums; highlighted when row is focused)
    ctx.font = isRowFocused ? `600 11px ${theme.fontFamily}` : smallFont
    ctx.fillStyle = isRowFocused ? theme.accent : theme.mutedForeground
    ctx.textBaseline = 'middle'
    const numText = String(rowIndex + 1)
    const numX = params.canWriteRows && !params.isPublic && showRowControls ? 28 : 10
    ctx.fillText(numText, numX, cy + 0.5)

    // Hover expand drawer icon
    if (row && showRowControls) {
      const expHovered = params.hoveredTarget?.kind === 'row-expand' && params.hoveredTarget.rowIndex === rowIndex
      if (expHovered) {
        roundRectPath(ctx, gutterWidth - 27, cy - 10, 20, 20, 5)
        ctx.fillStyle = theme.secondary
        ctx.fill()
      }
      drawExpandIcon(ctx, gutterWidth - 17, cy, expHovered ? theme.foreground : theme.mutedForeground)
    }

    // Row resize hover highlight bar at bottom of gutter
    if (
      row &&
      params.hoveredTarget?.kind === 'row-resize' &&
      params.hoveredTarget.rowIndex === rowIndex
    ) {
      ctx.fillStyle = theme.accent
      ctx.fillRect(0, y + h - 2.5, gutterWidth, 2.5)
    }

    // Pinned Column 0
    if (
      pinnedCol &&
      !(params.activeColumnDrag?.colId === pinnedCol.column.id) &&
      !(params.settlingColId === pinnedCol.column.id)
    ) {
      drawSingleCell(visRow, pinnedCol, pinnedCol.visualLeft, false)
    }
  }

  // Subtle horizontal-scroll shadow right of pinned columns
  if (scrollLeft > 1) {
    const grad = ctx.createLinearGradient(pinnedBoundaryX, 0, pinnedBoundaryX + 8, 0)
    grad.addColorStop(0, theme.isDark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(15, 23, 42, 0.075)')
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = grad
    ctx.fillRect(pinnedBoundaryX, 0, 8, vh)
  }

  // =========================================================================
  // PASS 3: Elevated Full-Column Dragged / Settling Column (pixel-aligned 1:1 with .data-table-th!)
  // =========================================================================
  const elevatedColId = params.activeColumnDrag?.colId ?? params.settlingColId ?? null
  if (elevatedColId) {
    const draggedMetric = params.columns.find((c) => c.column.id === elevatedColId)
    if (draggedMetric) {
      const isActivelyHeld = Boolean(params.activeColumnDrag && params.activeColumnDrag.colId === elevatedColId)
      const dragScreenX = gridCellX(draggedMetric, params)
      const distRatio = isActivelyHeld
        ? 1
        : Math.min(1, Math.abs(draggedMetric.visualLeft - draggedMetric.targetLeft) / 48)

      ctx.save()
      ctx.shadowColor = theme.isDark
        ? `rgba(0, 0, 0, ${(0.48 * Math.max(0.25, distRatio)).toFixed(2)})`
        : `rgba(15, 23, 42, ${(0.15 * Math.max(0.25, distRatio)).toFixed(2)})`
      ctx.shadowBlur = Math.round(6 + 12 * distRatio)
      ctx.shadowOffsetX = 0
      ctx.shadowOffsetY = 2
      ctx.fillStyle = theme.surface
      ctx.fillRect(dragScreenX, 0, draggedMetric.width, vh)
      ctx.restore()

      ctx.save()
      ctx.globalAlpha = isActivelyHeld ? 0.97 : 0.99
      for (const visRow of params.rows) {
        if (visRow.viewportY + visRow.height < 0 || visRow.viewportY > vh) continue
        drawSingleCell(visRow, draggedMetric, dragScreenX, isActivelyHeld)
      }
      // Exact 1.5px left & right vertical rails matching header box-shadow inset 1.5px (zero horizontal cut at y=0)
      ctx.fillStyle = theme.accent
      ctx.globalAlpha = isActivelyHeld ? 0.95 : Math.max(0.25, distRatio * 0.85)
      ctx.fillRect(dragScreenX, 0, 1.5, vh)
      ctx.fillRect(dragScreenX + draggedMetric.width - 1.5, 0, 1.5, vh)
      ctx.restore()
    }
  }
}

export function drawTableOverlayCanvas(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  theme: CanvasTheme,
  { grid: params, collaborators, selfViewerId, cellFlashes, cursors, firstRowFloat, baseRowHeight, nowMs }: CanvasOverlayRenderParams,
  textCache: CanvasTextCache,
  imagePool: CanvasImagePool,
): boolean {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  for (const [key, flash] of cellFlashes) {
    if (flash.expiresAt <= nowMs) cellFlashes.delete(key)
  }

  const { viewportWidth: vw, viewportHeight: vh, scrollLeft, gutterWidth } = params
  if (vw <= 0 || vh <= 0) return false
  ctx.save()
  ctx.scale(dpr, dpr)

  const rowById = new Map<string, CanvasVisibleRow>()
  for (const r of params.rows) {
    if (r.row) rowById.set(r.row.id, r)
  }
  const colById = new Map(params.columns.map((col) => [col.column.id, col]))
  const pinnedCol = params.columns.find((col) => col.isPinnedFirst)
  const pinnedBoundaryX = pinnedBoundaryFor(params, pinnedCol)

  // Repaint only the dirty areas so the pulse still sits behind cell text and borders.
  const pulseRows = new Set<CanvasVisibleRow>()
  let minX = vw
  let maxX = 0
  ctx.beginPath()
  for (const key of cellFlashes.keys()) {
    const sep = key.indexOf(':')
    const row = rowById.get(key.slice(0, sep))
    const col = colById.get(key.slice(sep + 1))
    if (!row || !col || row.viewportY + row.height <= 0 || row.viewportY >= vh) continue
    const x = gridCellX(col, params)
    const elevated = col.column.id === (params.activeColumnDrag?.colId ?? params.settlingColId)
    const left = Math.max(x, elevated ? 0 : col.isPinnedFirst ? gutterWidth : pinnedBoundaryX)
    const right = Math.min(vw, x + col.width)
    if (left >= right) continue
    ctx.rect(left, row.viewportY, right - left, row.height)
    pulseRows.add(row)
    minX = Math.min(minX, left)
    maxX = Math.max(maxX, right)
  }
  if (pulseRows.size) {
    ctx.save()
    ctx.clip()
    paintTableGrid(ctx, theme, { ...params, rows: [...pulseRows] }, textCache, imagePool, {
      flashes: cellFlashes, nowMs, minX, maxX,
    })
    ctx.restore()
  }

  // Remote collaborators' focused/editing cells
  for (const peer of collaborators) {
    if (peer.id === selfViewerId) continue
    if (!peer.focusRowId) continue
    const targetRow = rowById.get(peer.focusRowId)
    if (!targetRow) continue
    const peerCol = (peer.focusColId && colById.get(peer.focusColId)) ?? params.columns[0]
    if (!peerCol) continue

    const sx = columnScreenX(peerCol, scrollLeft, params.activeColumnDrag)
    const minVisibleX = peerCol.isPinnedFirst ? gutterWidth : pinnedBoundaryX
    if (sx + peerCol.width <= minVisibleX || sx >= vw) continue

    const color = collaboratorColor(peer.id)
    ctx.save()
    ctx.beginPath()
    ctx.rect(minVisibleX, 0, Math.max(0, vw - minVisibleX), vh)
    ctx.clip()

    if (peer.editing) {
      ctx.save()
      ctx.globalAlpha = theme.isDark ? 0.14 : 0.08
      ctx.fillStyle = color
      ctx.fillRect(sx + 1, targetRow.viewportY + 1, Math.max(0, peerCol.width - 2), Math.max(0, targetRow.height - 2))
      ctx.restore()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.strokeRect(sx + 1, targetRow.viewportY + 1, Math.max(0, peerCol.width - 2), Math.max(0, targetRow.height - 2))

    // Draw corner tag only when peer has no live pointer cursor on the grid (avoids duplicate overlapping pill)
    if (!peer.cursor) {
      const badgeLabel = peer.editing ? `${peer.name} · 编辑中` : peer.name
      ctx.font = `600 10.5px ${theme.fontFamily}`
      const smallFont = `500 11px ${theme.fontFamily}`
      const labelText = textCache.truncate(ctx, badgeLabel, Math.max(36, peerCol.width - 8), smallFont)
      const bw = textCache.measure(ctx, labelText, smallFont) + 10
      const bh = 16
      const bx = Math.max(minVisibleX + 2, Math.min(vw - bw - 2, sx + peerCol.width - bw))
      const by =
        targetRow.viewportY >= bh + 2
          ? targetRow.viewportY - bh + 1
          : Math.min(vh - bh - 2, targetRow.viewportY + targetRow.height - 1)

      roundRectPath(ctx, bx, by, bw, bh, 4)
      ctx.fillStyle = color
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.textBaseline = 'middle'
      ctx.fillText(labelText, bx + 5, by + bh * 0.5 + 0.5)
    }
    ctx.restore()
  }

  // Keep local selection above remote focus rings and below the pending-save ring.
  if (params.focusedRowId && params.focusedColId) {
    const activeKey = `${params.focusedRowId}:${params.focusedColId}`
    if (params.editingCellKey !== activeKey) {
      const fRow = rowById.get(params.focusedRowId)
      const fCol = colById.get(params.focusedColId)
      if (fRow && fCol) {
        const sx = columnScreenX(fCol, scrollLeft, params.activeColumnDrag)
        const minVisibleX = fCol.isPinnedFirst ? gutterWidth : pinnedBoundaryX
        if (sx + fCol.width > minVisibleX && sx < vw) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(minVisibleX, 0, Math.max(0, vw - minVisibleX), vh)
          ctx.clip()

          ctx.strokeStyle = theme.accent
          ctx.lineWidth = 2
          ctx.strokeRect(sx + 1, fRow.viewportY + 1, Math.max(0, fCol.width - 2), Math.max(0, fRow.height - 2))

          // Crisp spreadsheet corner handle when editable
          if (params.canWriteRows && fCol.column.type !== 'lookup') {
            const hx = sx + fCol.width - 4
            const hy = fRow.viewportY + fRow.height - 4
            ctx.fillStyle = theme.surface
            ctx.fillRect(hx - 1, hy - 1, 7, 7)
            ctx.fillStyle = theme.accent
            ctx.fillRect(hx, hy, 5, 5)
          }
          ctx.restore()
        }
      }
    }
  }

  // Pending save spinner and dashed border.
  const savingEntries = Object.entries(params.savingCells)
  for (const [cellKey, pending] of savingEntries) {
    const sep = cellKey.indexOf(':')
    if (sep <= 0) continue
    const rId = cellKey.slice(0, sep)
    const cId = cellKey.slice(sep + 1)
    const sRow = rowById.get(rId)
    const sCol = colById.get(cId)
    if (!sRow || !sCol) continue

    const sx = columnScreenX(sCol, scrollLeft, params.activeColumnDrag)
    const minVisibleX = sCol.isPinnedFirst ? gutterWidth : pinnedBoundaryX
    if (sx + sCol.width <= minVisibleX || sx >= vw) continue

    ctx.save()
    ctx.beginPath()
    ctx.rect(minVisibleX, 0, Math.max(0, vw - minVisibleX), vh)
    ctx.clip()

    // Subtle dashed accent frame indicating in-flight save
    ctx.save()
    ctx.strokeStyle = theme.accent
    ctx.globalAlpha = 0.72
    ctx.lineWidth = 1.5
    ctx.setLineDash([4, 3])
    ctx.strokeRect(sx + 1, sRow.viewportY + 1, Math.max(0, sCol.width - 2), Math.max(0, sRow.height - 2))
    ctx.restore()

    // Crisp rotating 12px spinner disc at right edge of saving cell
    const spX = sx + sCol.width - 13
    const spY = sRow.viewportY + sRow.height * 0.5
    const angle = ((nowMs - pending.startedAt) / 680) * Math.PI * 2

    ctx.beginPath()
    ctx.arc(spX, spY, 8, 0, Math.PI * 2)
    ctx.fillStyle = theme.surface
    ctx.globalAlpha = 0.92
    ctx.fill()
    ctx.globalAlpha = 1

    ctx.beginPath()
    ctx.arc(spX, spY, 5.2, 0, Math.PI * 2)
    ctx.strokeStyle = theme.border
    ctx.lineWidth = 1.6
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(spX, spY, 5.2, angle, angle + Math.PI * 1.38)
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 1.75
    ctx.lineCap = 'round'
    ctx.stroke()

    ctx.restore()
  }

  let cursorsMoving = false
  const visibleCursorIds = new Set<string>()
  const cursorBoundaryX = pinnedCol ? pinnedCol.visualLeft + pinnedCol.width : gutterWidth
  for (const peer of collaborators) {
    const cursor = peer.cursor
    if (!cursor || peer.id === selfViewerId) continue

    let x = cursor.relX * gutterWidth
    if (cursor.colId !== '__gutter__') {
      const col = colById.get(cursor.colId)
      if (!col) continue
      x = columnScreenX(col, scrollLeft, params.activeColumnDrag) + cursor.relX * col.width
      const minX = col.isPinnedFirst ? gutterWidth : cursorBoundaryX
      if (x < minX - 6 || x > vw + 8) continue
    }

    let y = -36 + cursor.relY * 36
    if (cursor.rowIndex !== -1) {
      const row = (cursor.rowId && rowById.get(cursor.rowId)) ||
        params.rows.find((item) => item.rowIndex === cursor.rowIndex)
      y = row
        ? row.viewportY + cursor.relY * row.height
        : (cursor.rowIndex - firstRowFloat + cursor.relY) * baseRowHeight
      if (y < -8 || y > vh + 8) continue
    }

    visibleCursorIds.add(peer.id)
    const previous = cursors.get(peer.id)
    if (previous) {
      const progress = cursorMotionProgress(previous, nowMs)
      const currentX = previous.fromX + (previous.x - previous.fromX) * progress
      const currentY = previous.fromY + (previous.y - previous.fromY) * progress
      if (x !== previous.x || y !== previous.y) {
        cursors.set(peer.id, { fromX: currentX, fromY: currentY, x, y, startedAt: nowMs })
        cursorsMoving = true
      } else if (progress < 1) {
        cursorsMoving = true
      }
      x = currentX
      y = currentY
    } else {
      cursors.set(peer.id, { fromX: x, fromY: y, x, y, startedAt: nowMs - CURSOR_TRANSITION_MS })
    }
    drawCollaboratorCursor(ctx, dpr, theme, textCache, peer, x, y)
  }
  for (const id of cursors.keys()) {
    if (!visibleCursorIds.has(id)) cursors.delete(id)
  }

  ctx.restore()
  return cellFlashes.size > 0 || savingEntries.length > 0 || cursorsMoving
}

const CURSOR_TRANSITION_MS = 68

function cursorMotionProgress(motion: CanvasCursorMotion, nowMs: number) {
  return Math.max(0, Math.min(1, (nowMs - motion.startedAt) / CURSOR_TRANSITION_MS))
}

function drawCollaboratorCursor(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  theme: CanvasTheme,
  textCache: CanvasTextCache,
  peer: TablePresenceViewer,
  x: number,
  y: number,
) {
  const color = collaboratorColor(peer.id)
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(x + 1.5, y + 1.2)
  ctx.lineTo(x + 14.2, y + 7.8)
  ctx.lineTo(x + 8.1, y + 9.6)
  ctx.lineTo(x + 5.6, y + 15.8)
  ctx.closePath()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.25)'
  ctx.shadowBlur = 3 * dpr
  ctx.shadowOffsetY = dpr
  ctx.fillStyle = color
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 1.4
  ctx.lineJoin = 'round'
  ctx.stroke()

  const label = peer.editing ? `${peer.name} · 编辑中` : peer.name
  const font = `600 11px ${theme.fontFamily}`
  ctx.font = font
  const width = textCache.measure(ctx, label, font) + 14
  roundRectPath(ctx, x + 10, y + 14, width, 18.3, 9.15)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.2)'
  ctx.shadowBlur = 10 * dpr
  ctx.shadowOffsetY = 3 * dpr
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + 17, y + 23.15)
  ctx.restore()
}
