import type { ReactNode } from 'react'
import {
  AlignLeft,
  Braces,
  Calendar,
  CheckSquare,
  CircleDot,
  Clock,
  ExternalLink,
  Hash,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Mail,
  Paperclip,
  Sparkles,
  Tags,
  Type,
} from 'lucide-react'
import { ApiError } from '@/api'
import type {
  TableColumn,
  TableColumnType,
  TableFilterCondition,
  TableNumberFormat,
  TableQueryFilter,
  TableSortSpec,
} from '@/table-contract'
import type { CanvasHitTarget } from '@/table-canvas-engine'
import { NUMBER_FORMAT_STORAGE_KEY } from './types'
import type { FilterDraftRow } from './types'

export function queryColumnKeys(
  filter: TableQueryFilter | undefined,
  sort: TableSortSpec[] | undefined,
): Set<string> {
  const keys = new Set(sort?.map(({ columnId }) => columnId))
  function visit(condition: TableQueryFilter) {
    if ('conditions' in condition) condition.conditions.forEach(visit)
    else keys.add(condition.columnId)
  }
  if (filter) visit(filter)
  return keys
}

export function isCanonicalPatchValue(column: TableColumn, value: unknown): boolean {
  if (value === null) return true
  const isOptionId = (id: unknown) => column.config.options?.some((option) => option.id === id)
  switch (column.type) {
    case 'single_select':
      return Boolean(isOptionId(value))
    case 'multi_select':
    case 'attachment':
    case 'image':
      return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length &&
        value.every((id) => typeof id === 'string' && (column.type !== 'multi_select' || isOptionId(id)))
    case 'datetime':
      return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{0,8}[1-9])?Z$/.test(value)
    case 'json':
      if (value && typeof value === 'object') return Object.keys(value).length > 0
      return value !== ''
    default:
      return value !== ''
  }
}

export function readStoredNumberFormats(tableId: string): Record<string, TableNumberFormat> {
  try {
    const raw = window.localStorage.getItem(NUMBER_FORMAT_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Record<string, TableNumberFormat>>
    return parsed[tableId] ?? {}
  } catch {
    return {}
  }
}

export function saveStoredNumberFormat(tableId: string, colId: string, format: TableNumberFormat) {
  try {
    const raw = window.localStorage.getItem(NUMBER_FORMAT_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Record<string, Record<string, TableNumberFormat>>) : {}
    parsed[tableId] = { ...(parsed[tableId] ?? {}), [colId]: format }
    window.localStorage.setItem(NUMBER_FORMAT_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore storage errors.
  }
}

export function columnIcon(type: TableColumnType): ReactNode {
  switch (type) {
    case 'primary_text':
      return <KeyRound size={13} aria-hidden="true" />
    case 'text':
      return <Type size={13} aria-hidden="true" />
    case 'long_text':
      return <AlignLeft size={13} aria-hidden="true" />
    case 'number':
      return <Hash size={13} aria-hidden="true" />
    case 'boolean':
      return <CheckSquare size={13} aria-hidden="true" />
    case 'single_select':
      return <CircleDot size={13} aria-hidden="true" />
    case 'multi_select':
      return <Tags size={13} aria-hidden="true" />
    case 'date':
      return <Calendar size={13} aria-hidden="true" />
    case 'datetime':
      return <Clock size={13} aria-hidden="true" />
    case 'url':
      return <ExternalLink size={13} aria-hidden="true" />
    case 'email':
      return <Mail size={13} aria-hidden="true" />
    case 'json':
      return <Braces size={13} aria-hidden="true" />
    case 'image':
      return <ImageIcon size={13} aria-hidden="true" />
    case 'attachment':
      return <Paperclip size={13} aria-hidden="true" />
    case 'relation':
      return <Link2 size={13} aria-hidden="true" />
    case 'lookup':
      return <Sparkles size={13} aria-hidden="true" />
  }
}

export function isoToDatetimeLocal(value: unknown): string {
  if (typeof value !== 'string' || !value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function buildCondition(row: FilterDraftRow, columns: readonly TableColumn[]): TableFilterCondition | null {
  const column = columns.find((col) => col.id === row.columnId)
  if (!column) return null
  if (row.op === 'is_empty' || row.op === 'is_not_empty') {
    return { columnId: column.id, op: row.op }
  }
  const raw = row.value.trim()
  if (!raw) return null
  if (row.op === 'between') {
    const rawTo = row.valueTo.trim()
    if (!rawTo) return null
    if (column.type === 'number') {
      const a = Number(raw)
      const b = Number(rawTo)
      if (!Number.isFinite(a) || !Number.isFinite(b)) return null
      return { columnId: column.id, op: 'between', values: [a, b] }
    }
    return { columnId: column.id, op: 'between', values: [raw, rawTo] }
  }
  if (row.op === 'in' || row.op === 'has_any' || row.op === 'has_all' || row.op === 'links_to') {
    const parts = raw.split(/[,，\s]+/).map((part) => part.trim()).filter(Boolean)
    if (parts.length === 0) return null
    if (column.type === 'number') {
      const nums = parts.map(Number).filter(Number.isFinite)
      if (nums.length === 0) return null
      return { columnId: column.id, op: row.op, values: nums }
    }
    return { columnId: column.id, op: row.op, values: parts }
  }
  if (column.type === 'number') {
    const num = Number(raw)
    if (!Number.isFinite(num)) return null
    return { columnId: column.id, op: row.op, value: num }
  }
  if (column.type === 'boolean') {
    return { columnId: column.id, op: row.op, value: raw === 'true' }
  }
  return { columnId: column.id, op: row.op, value: raw }
}

export function isShareExpiredError(caught: unknown): boolean {
  return caught instanceof ApiError && (caught.status === 410 || caught.code === 'SHARE_EXPIRED')
}

export function sameCanvasHitTarget(a: CanvasHitTarget | null, b: CanvasHitTarget | null): boolean {
  if (a === b) return true
  if (!a || !b || a.kind !== b.kind) return false
  switch (a.kind) {
    case 'empty':
      return true
    case 'col-resize':
      return b.kind === 'col-resize' && a.col.id === b.col.id
    case 'row-resize':
      return b.kind === 'row-resize' && a.rowIndex === b.rowIndex && a.row.id === b.row.id
    case 'row-checkbox':
      return b.kind === 'row-checkbox' && a.rowIndex === b.rowIndex && a.row.id === b.row.id
    case 'row-expand':
      return b.kind === 'row-expand' && a.rowIndex === b.rowIndex && a.row.id === b.row.id
    case 'boolean-toggle':
      return b.kind === 'boolean-toggle' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id
    case 'relation-chip':
      return b.kind === 'relation-chip' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id && a.link.id === b.link.id
    case 'relation-overflow':
      return b.kind === 'relation-overflow' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id
    case 'image-thumb':
      return b.kind === 'image-thumb' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id && a.thumbIndex === b.thumbIndex
    case 'attachment-chip':
      return b.kind === 'attachment-chip' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id && a.assetId === b.assetId
    case 'url-link':
      return b.kind === 'url-link' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id && a.href === b.href
    case 'cell-action':
      return b.kind === 'cell-action' && a.rowIndex === b.rowIndex && a.row.id === b.row.id && a.col.id === b.col.id && a.action === b.action
    case 'cell':
      return b.kind === 'cell' && a.rowIndex === b.rowIndex && a.row?.id === b.row?.id && a.col.id === b.col.id
    case 'gutter':
      return b.kind === 'gutter' && a.rowIndex === b.rowIndex && a.row?.id === b.row?.id
  }
}

export function resolveCanvasCursorStyle(
  hoveredTarget: CanvasHitTarget | null,
  activeColResizeId: string | null,
): string {
  if (activeColResizeId) return 'col-resize'
  if (!hoveredTarget) return 'default'
  switch (hoveredTarget.kind) {
    case 'col-resize':
      return 'col-resize'
    case 'row-resize':
      return 'row-resize'
    case 'row-checkbox':
    case 'row-expand':
    case 'boolean-toggle':
    case 'relation-chip':
    case 'relation-overflow':
    case 'image-thumb':
    case 'attachment-chip':
    case 'url-link':
    case 'cell-action':
      return 'pointer'
    default:
      return 'default'
  }
}
