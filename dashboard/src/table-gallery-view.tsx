import { useEffect, useMemo, useRef } from 'react'
import { Expand, ImageOff, Loader2, Plus } from 'lucide-react'
import {
  extractImageRefs,
  formatCellDisplayText,
  optionColorStyle,
  resolveTableImageUrl,
} from './table-contract'
import type {
  PublicTableAssetScope,
  TableColumn,
  TableNumberFormat,
  TableRow,
  TableSummary,
} from './table-contract'
import type { GalleryCardSize, GalleryImageFit } from './table-layout-helpers'
import { Checkbox, Skeleton, UIButton } from '@/components/ui'

export type TableGalleryPublicScopeBase = Omit<PublicTableAssetScope, 'rowId'>

type SelectBadge = {
  key: string
  label: string
  color?: string
}

const TEXT_LIKE_TITLE_TYPES = new Set(['primary_text', 'text', 'url', 'email', 'long_text'])

/**
 * Resolve a card's display title purely from table schema & visible columns:
 * 1. Primary column value if non-empty.
 * 2. First non-empty visible text-like column (falling back to allColumns if hidden).
 * 3. Generic empty placeholder only when no text-like cell has content.
 */
function resolveCardTitle(
  row: TableRow,
  primaryCol: TableColumn | undefined,
  visibleColumns: readonly TableColumn[],
  allColumns: readonly TableColumn[],
  numberFormats: Readonly<Record<string, TableNumberFormat>>,
): { title: string; titleColId: string } {
  if (primaryCol) {
    const primaryText = formatCellDisplayText(primaryCol, row.cells[primaryCol.id], numberFormats[primaryCol.id]).trim()
    if (primaryText) {
      return { title: primaryText, titleColId: primaryCol.id }
    }
  }
  const checked = new Set<string>(primaryCol ? [primaryCol.id] : [])
  for (const colList of [visibleColumns, allColumns]) {
    for (const col of colList) {
      if (checked.has(col.id)) continue
      checked.add(col.id)
      if (!TEXT_LIKE_TITLE_TYPES.has(col.type)) continue
      const candidate = formatCellDisplayText(col, row.cells[col.id], numberFormats[col.id]).trim()
      if (candidate) {
        return { title: candidate, titleColId: col.id }
      }
    }
  }
  return { title: '未命名行', titleColId: primaryCol?.id ?? '' }
}

function collectSelectBadges(
  row: TableRow,
  columns: readonly TableColumn[],
  maxVisible = 3,
): { visible: SelectBadge[]; overflowCount: number } {
  const all: SelectBadge[] = []
  for (const col of columns) {
    if (col.type !== 'single_select' && col.type !== 'multi_select') continue
    const raw = row.cells[col.id]
    if (raw === undefined || raw === null || raw === '') continue
    const options = col.config.options ?? []
    const ids = col.type === 'multi_select'
      ? (Array.isArray(raw) ? raw.map((item) => String(item)) : [])
      : [String(raw)]
    for (const id of ids) {
      const opt = options.find((item) => item.id === id || item.label === id)
      const label = opt?.label ?? id
      if (!label) continue
      all.push({ key: `${col.id}:${id}`, label, color: opt?.color })
    }
  }
  return {
    visible: all.slice(0, maxVisible),
    overflowCount: Math.max(0, all.length - maxVisible),
  }
}

function collectSummaryFields(
  row: TableRow,
  columns: readonly TableColumn[],
  skipColIds: ReadonlySet<string>,
  numberFormats: Readonly<Record<string, TableNumberFormat>>,
  maxFields = 2,
): Array<{ colId: string; name: string; value: string; isLong: boolean }> {
  const result: Array<{ colId: string; name: string; value: string; isLong: boolean }> = []
  for (const col of columns) {
    if (result.length >= maxFields) break
    if (skipColIds.has(col.id)) continue
    if (
      col.type === 'image' ||
      col.type === 'attachment' ||
      col.type === 'single_select' ||
      col.type === 'multi_select'
    ) {
      continue
    }
    const text = formatCellDisplayText(col, row.cells[col.id], numberFormats[col.id]).trim()
    if (!text) continue
    result.push({
      colId: col.id,
      name: col.name,
      value: text,
      isLong: col.type === 'long_text' || text.length > 48,
    })
  }
  return result
}

export function TableGalleryView({
  origin,
  table,
  rows,
  visibleColumns,
  allColumns,
  numberFormats,
  effectiveTotal,
  loading,
  loadingMore,
  hasActiveFilters,
  canWriteRows,
  isPublic,
  publicScopeBase,
  selectedRowIds,
  coverCol,
  compareCol,
  showCompare,
  cardSize,
  imageFit,
  onToggleRowSelect,
  onOpenRowDrawer,
  onOpenLightbox,
  onLoadMore,
  onAppendRow,
}: {
  origin: string
  table: TableSummary
  rows: readonly TableRow[]
  visibleColumns: readonly TableColumn[]
  allColumns: readonly TableColumn[]
  numberFormats: Readonly<Record<string, TableNumberFormat>>
  effectiveTotal: number
  loading: boolean
  loadingMore?: boolean
  hasActiveFilters: boolean
  canWriteRows: boolean
  isPublic: boolean
  publicScopeBase?: TableGalleryPublicScopeBase
  selectedRowIds: ReadonlySet<string>
  coverCol?: TableColumn
  compareCol?: TableColumn
  showCompare: boolean
  cardSize: GalleryCardSize
  imageFit: GalleryImageFit
  onToggleRowSelect: (rowId: string, checked: boolean) => void
  onOpenRowDrawer: (rowId: string) => void
  onOpenLightbox: (payload: { refs: string[]; index: number; columnName: string; rowId: string }) => void
  onLoadMore?: () => void
  onAppendRow?: () => void
}) {
  const sentinelRef = useRef<HTMLDivElement>(null)
  const primaryCol = useMemo(
    () => allColumns.find((col) => col.id === table.primaryColId) ?? visibleColumns[0] ?? allColumns[0],
    [allColumns, table.primaryColId, visibleColumns],
  )
  const hasMore = rows.length < effectiveTotal

  useEffect(() => {
    if (!hasMore || !onLoadMore || typeof IntersectionObserver === 'undefined') return
    const node = sentinelRef.current
    if (!node) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMore()
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, onLoadMore, rows.length])

  const buildPublicScope = (rowId: string): PublicTableAssetScope | undefined =>
    publicScopeBase ? { ...publicScopeBase, rowId } : undefined

  const renderImageSlot = (
    row: TableRow,
    col: TableColumn,
    labelOverlay?: string,
  ) => {
    const refs = extractImageRefs(row.cells[col.id])
    const firstRef = refs[0]
    if (!firstRef) {
      return (
        <div className="data-table-gallery-empty-img" aria-label={`${col.name}：暂无图片`}>
          {labelOverlay ? <span className="data-table-gallery-slot-label">{labelOverlay}</span> : null}
          <ImageOff size={18} aria-hidden="true" />
          <span>{labelOverlay ? `${labelOverlay} · 暂无图片` : '暂无图片'}</span>
        </div>
      )
    }
    const thumbUrl = resolveTableImageUrl(origin, firstRef, true, buildPublicScope(row.id))
    return (
      <button
        type="button"
        className="data-table-gallery-img-btn"
        aria-label={`放大查看 ${col.name}`}
        onClick={(event) => {
          event.stopPropagation()
          onOpenLightbox({ refs, index: 0, columnName: col.name, rowId: row.id })
        }}
      >
        <img
          src={thumbUrl}
          alt={col.name}
          loading="lazy"
          className={`data-table-gallery-img${imageFit === 'contain' ? ' is-contain' : ''}`}
        />
        {labelOverlay ? <span className="data-table-gallery-slot-label">{labelOverlay}</span> : null}
        {refs.length > 1 ? <span className="data-table-gallery-count-badge">+{refs.length - 1}</span> : null}
        <span className="data-table-gallery-zoom-hint" aria-hidden="true">
          <Expand size={13} />
        </span>
      </button>
    )
  }

  return (
    <div className="data-table-gallery-shell" aria-label={`画册视图 · ${table.name}`}>
      <div className="data-table-gallery-scroll">
        {loading && rows.length === 0 ? (
          <div className={`data-table-gallery-grid is-${cardSize}${showCompare ? ' is-compare' : ''}`} aria-busy="true">
            {Array.from({ length: 8 }, (_, idx) => (
              <div key={idx} className="data-table-gallery-card is-skeleton">
                {coverCol ? (
                  <Skeleton className={`data-table-gallery-cover rounded-none${showCompare ? ' is-compare' : ''}`} />
                ) : null}
                <div className="data-table-gallery-body">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3.5 w-1/2" />
                  <Skeleton className="h-3 w-4/5" />
                </div>
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="data-table-gallery-empty-state">
            <p>{hasActiveFilters ? '没有符合当前搜索或筛选条件的记录。' : '当前数据表还没有记录。'}</p>
            {!hasActiveFilters && canWriteRows && onAppendRow ? (
              <UIButton variant="default" size="sm" onClick={onAppendRow}>
                <Plus size={14} />新增第一行
              </UIButton>
            ) : null}
          </div>
        ) : (
          <>
            <div className={`data-table-gallery-grid is-${cardSize}${showCompare ? ' is-compare' : ''}`}>
              {rows.map((row) => {
                const isSelected = selectedRowIds.has(row.id)
                const { title: displayTitle, titleColId } = resolveCardTitle(
                  row,
                  primaryCol,
                  visibleColumns,
                  allColumns,
                  numberFormats,
                )
                const { visible: badges, overflowCount } = collectSelectBadges(row, visibleColumns, 3)
                const skipCols = new Set<string>()
                if (primaryCol?.id) skipCols.add(primaryCol.id)
                if (titleColId) skipCols.add(titleColId)
                const summaryFields = collectSummaryFields(row, visibleColumns, skipCols, numberFormats, 2)
                const allowTwoLineClamp = summaryFields.length === 1 && badges.length === 0

                return (
                  <article
                    key={row.id}
                    className={`data-table-gallery-card${isSelected ? ' is-selected' : ''}${coverCol ? '' : ' is-text-only'}`}
                  >
                    {canWriteRows && !isPublic ? (
                      <div
                        className={`data-table-gallery-check${isSelected ? ' is-checked' : ''}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <Checkbox
                          aria-label={`选择 ${displayTitle}`}
                          checked={isSelected}
                          onCheckedChange={(checked) => onToggleRowSelect(row.id, checked === true)}
                        />
                      </div>
                    ) : null}

                    {coverCol ? (
                      <div className={`data-table-gallery-cover${showCompare ? ' is-compare' : ''}`}>
                        {showCompare && compareCol ? (
                          <div className="data-table-gallery-compare-split">
                            <div className="data-table-gallery-compare-pane">
                              {renderImageSlot(row, coverCol, coverCol.name)}
                            </div>
                            <div className="data-table-gallery-compare-pane">
                              {renderImageSlot(row, compareCol, compareCol.name)}
                            </div>
                          </div>
                        ) : (
                          renderImageSlot(row, coverCol)
                        )}
                      </div>
                    ) : null}

                    <div
                      className="data-table-gallery-body"
                      role="button"
                      tabIndex={0}
                      aria-label={`查看详情 · ${displayTitle}`}
                      onClick={() => onOpenRowDrawer(row.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onOpenRowDrawer(row.id)
                        }
                      }}
                    >
                      <h3 className="data-table-gallery-title" title={displayTitle}>
                        {displayTitle}
                      </h3>

                      {badges.length > 0 ? (
                        <div className="data-table-gallery-badges">
                          {badges.map((badge) => {
                            const colorStyle = optionColorStyle(badge.color)
                            return (
                              <span
                                key={badge.key}
                                className="data-table-gallery-badge"
                                title={badge.label}
                                style={{
                                  background: colorStyle.bg,
                                  borderColor: colorStyle.border,
                                  color: colorStyle.fg,
                                }}
                              >
                                {badge.label}
                              </span>
                            )
                          })}
                          {overflowCount > 0 ? (
                            <span className="data-table-gallery-badge is-overflow">+{overflowCount}</span>
                          ) : null}
                        </div>
                      ) : null}

                      {summaryFields.length > 0 ? (
                        <div className="data-table-gallery-meta">
                          {summaryFields.map((field) => (
                            <p
                              key={field.colId}
                              className={`data-table-gallery-meta-line${allowTwoLineClamp && field.isLong ? ' is-clamp-2' : ''}`}
                              title={`${field.name}：${field.value}`}
                            >
                              <span className="data-table-gallery-meta-key">{field.name}</span>
                              <span className="data-table-gallery-meta-val">{field.value}</span>
                            </p>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </article>
                )
              })}
            </div>

            {hasMore ? (
              <div ref={sentinelRef} className="data-table-gallery-more">
                <UIButton
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(loadingMore)}
                  onClick={() => onLoadMore?.()}
                >
                  {loadingMore ? <Loader2 size={13} className="is-spinning" /> : null}
                  {loadingMore
                    ? '正在加载更多…'
                    : `加载更多（已加载 ${rows.length.toLocaleString('zh-CN')} / ${effectiveTotal.toLocaleString('zh-CN')} 条）`}
                </UIButton>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
