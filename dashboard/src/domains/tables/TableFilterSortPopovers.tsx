import { memo, useEffect } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { operatorsForColumnType, tableFilterOperatorLabels } from '@/table-contract'
import type { TableColumn, TableFilterOperator, TableSortSpec } from '@/table-contract'
import { Button } from '@/ui'
import {
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  UIButton,
} from '@/components/ui'
import { TableColumnsPopover, TableRowHeightPopover } from '@/table-layout-popovers'
import type { FilterDraftRow, SortDraftRow } from './types'
import { columnIcon } from './table-view-helpers'

export type TableFilterSortPopoversProps = {
  toolbarPopoverRef: RefObject<HTMLDivElement | null>
  filterBtnRef: RefObject<HTMLSpanElement | null>
  sortBtnRef: RefObject<HTMLSpanElement | null>
  columnsBtnRef: RefObject<HTMLSpanElement | null>
  rowHeightBtnRef: RefObject<HTMLSpanElement | null>
  filterOpen: boolean
  setFilterOpen: Dispatch<SetStateAction<boolean>>
  sortOpen: boolean
  setSortOpen: Dispatch<SetStateAction<boolean>>
  columnsPopoverOpen: boolean
  setColumnsPopoverOpen: Dispatch<SetStateAction<boolean>>
  rowHeightPopoverOpen: boolean
  setRowHeightPopoverOpen: Dispatch<SetStateAction<boolean>>
  columns: readonly TableColumn[]
  filterableColumns: readonly TableColumn[]
  sortableColumns: readonly TableColumn[]
  effectiveHiddenIds: Set<string>
  filterLogic: 'and' | 'or'
  setFilterLogic: Dispatch<SetStateAction<'and' | 'or'>>
  filterDrafts: FilterDraftRow[]
  setFilterDrafts: Dispatch<SetStateAction<FilterDraftRow[]>>
  onApplyFilterDrafts: () => void
  onClearAllFilters: () => void
  sortDrafts: SortDraftRow[]
  setSortDrafts: Dispatch<SetStateAction<SortDraftRow[]>>
  setAppliedSort: Dispatch<SetStateAction<TableSortSpec[]>>
  onApplySortDrafts: () => void
  onToggleColumnVisibility: (colId: string) => void
  onShowAllColumns: () => void
  onMoveColumn: (colId: string, direction: -1 | 1) => void
  baseRowHeight: number
  customRowCount: number
  canManageSchema: boolean
  onChangeDefaultRowHeight: (px: number) => void
  onCommitDefaultRowHeight: (px: number) => void
  onResetCustomRowHeights: () => void
}

export const TableFilterSortPopovers = memo(function TableFilterSortPopovers({
  toolbarPopoverRef,
  filterBtnRef,
  sortBtnRef,
  columnsBtnRef,
  rowHeightBtnRef,
  filterOpen,
  setFilterOpen,
  sortOpen,
  setSortOpen,
  columnsPopoverOpen,
  setColumnsPopoverOpen,
  rowHeightPopoverOpen,
  setRowHeightPopoverOpen,
  columns,
  filterableColumns,
  sortableColumns,
  effectiveHiddenIds,
  filterLogic,
  setFilterLogic,
  filterDrafts,
  setFilterDrafts,
  onApplyFilterDrafts,
  onClearAllFilters,
  sortDrafts,
  setSortDrafts,
  setAppliedSort,
  onApplySortDrafts,
  onToggleColumnVisibility,
  onShowAllColumns,
  onMoveColumn,
  baseRowHeight,
  customRowCount,
  canManageSchema,
  onChangeDefaultRowHeight,
  onCommitDefaultRowHeight,
  onResetCustomRowHeights,
}: TableFilterSortPopoversProps) {
  const anyToolbarPopoverOpen = filterOpen || sortOpen || columnsPopoverOpen || rowHeightPopoverOpen
  useEffect(() => {
    if (!anyToolbarPopoverOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (toolbarPopoverRef.current?.contains(target)) return
      if (
        target instanceof Element &&
        target.closest('[data-slot="select-content"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"]')
      ) {
        return
      }
      if (
        filterBtnRef.current?.contains(target) ||
        sortBtnRef.current?.contains(target) ||
        columnsBtnRef.current?.contains(target) ||
        rowHeightBtnRef.current?.contains(target)
      ) {
        return
      }
      setFilterOpen(false)
      setSortOpen(false)
      setColumnsPopoverOpen(false)
      setRowHeightPopoverOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setFilterOpen(false)
        setSortOpen(false)
        setColumnsPopoverOpen(false)
        setRowHeightPopoverOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [
    anyToolbarPopoverOpen,
    columnsBtnRef,
    filterBtnRef,
    rowHeightBtnRef,
    setColumnsPopoverOpen,
    setFilterOpen,
    setRowHeightPopoverOpen,
    setSortOpen,
    sortBtnRef,
    toolbarPopoverRef,
  ])

  return (
    <div ref={toolbarPopoverRef}>
      {filterOpen ? (
        <div
          className="data-table-popover"
          role="dialog"
          aria-label="表格筛选条件"
          style={{
            top: (filterBtnRef.current?.getBoundingClientRect().bottom ?? 120) + 6,
            left: Math.max(12, Math.min(filterBtnRef.current?.getBoundingClientRect().left ?? 20, window.innerWidth - 580)),
          }}
        >
          <div className="data-table-popover-head">
            <strong>按列筛选</strong>
            <div className="segment-control" role="group" aria-label="条件组合方式">
              <button
                type="button"
                className={filterLogic === 'and' ? 'is-active' : undefined}
                aria-pressed={filterLogic === 'and'}
                onClick={() => setFilterLogic('and')}
              >
                满足全部 (AND)
              </button>
              <button
                type="button"
                className={filterLogic === 'or' ? 'is-active' : undefined}
                aria-pressed={filterLogic === 'or'}
                onClick={() => setFilterLogic('or')}
              >
                满足任一 (OR)
              </button>
            </div>
          </div>

          {filterDrafts.length === 0 ? (
            <p className="muted-note">尚未添加筛选条件，点击下方「添加条件」。</p>
          ) : (
            filterDrafts.map((item, idx) => {
              const col = columns.find((c) => c.id === item.columnId) ?? filterableColumns[0]
              const ops = col ? operatorsForColumnType(col.type) : []
              const noValue = item.op === 'is_empty' || item.op === 'is_not_empty'
              return (
                <div className="data-table-filter-row" key={item.id}>
                  <Select
                    value={item.columnId}
                    onValueChange={(nextColId) => {
                      const nextCol = columns.find((c) => c.id === nextColId)
                      const nextOps = nextCol ? operatorsForColumnType(nextCol.type) : []
                      setFilterDrafts((prev) =>
                        prev.map((entry) =>
                          entry.id === item.id
                            ? { ...entry, columnId: nextColId, op: nextOps[0] ?? 'eq', value: '', valueTo: '' }
                            : entry,
                        ),
                      )
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={`条件 ${idx + 1} 列`} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {filterableColumns.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.name}{effectiveHiddenIds.has(c.id) ? '（已隐藏）' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Select
                    value={item.op}
                    onValueChange={(val) => {
                      const nextOp = val as TableFilterOperator
                      setFilterDrafts((prev) =>
                        prev.map((entry) => (entry.id === item.id ? { ...entry, op: nextOp } : entry)),
                      )
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={`条件 ${idx + 1} 操作符`} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ops.map((op) => (
                        <SelectItem key={op} value={op}>{tableFilterOperatorLabels[op]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {noValue ? (
                    <span className="muted-note">无需输入值</span>
                  ) : col?.type === 'boolean' ? (
                    <Select
                      value={item.value || 'true'}
                      onValueChange={(val) =>
                        setFilterDrafts((prev) =>
                          prev.map((entry) => (entry.id === item.id ? { ...entry, value: val } : entry)),
                        )
                      }
                    >
                      <SelectTrigger size="sm" aria-label={`条件 ${idx + 1} 值`} className="w-full min-w-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="true">是 (true)</SelectItem>
                        <SelectItem value="false">否 (false)</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : item.op === 'between' ? (
                    <div className="flex gap-1">
                      <Input
                        aria-label={`条件 ${idx + 1} 起始值`}
                        placeholder="起始"
                        className="h-7 text-xs"
                        value={item.value}
                        onChange={(event) =>
                          setFilterDrafts((prev) =>
                            prev.map((entry) => (entry.id === item.id ? { ...entry, value: event.target.value } : entry)),
                          )
                        }
                      />
                      <Input
                        aria-label={`条件 ${idx + 1} 结束值`}
                        placeholder="结束"
                        className="h-7 text-xs"
                        value={item.valueTo}
                        onChange={(event) =>
                          setFilterDrafts((prev) =>
                            prev.map((entry) => (entry.id === item.id ? { ...entry, valueTo: event.target.value } : entry)),
                          )
                        }
                      />
                    </div>
                  ) : (
                    <Input
                      aria-label={`条件 ${idx + 1} 值`}
                      className="h-7 text-xs"
                      placeholder={
                        item.op === 'in' || item.op === 'has_any' || item.op === 'has_all' || item.op === 'links_to'
                          ? '多个值用逗号分隔'
                          : '输入筛选值…'
                      }
                      value={item.value}
                      onChange={(event) =>
                        setFilterDrafts((prev) =>
                          prev.map((entry) => (entry.id === item.id ? { ...entry, value: event.target.value } : entry)),
                        )
                      }
                    />
                  )}

                  <UIButton
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`移除条件 ${idx + 1}`}
                    onClick={() => setFilterDrafts((prev) => prev.filter((entry) => entry.id !== item.id))}
                  >
                    <Trash2 size={13} />
                  </UIButton>
                </div>
              )
            })
          )}

          <div className="data-table-popover-foot">
            <UIButton
              variant="ghost"
              size="sm"
              disabled={filterableColumns.length === 0}
              onClick={() => {
                const firstCol = filterableColumns[0]
                if (!firstCol) return
                const firstOp = operatorsForColumnType(firstCol.type)[0] ?? 'eq'
                setFilterDrafts((prev) => [
                  ...prev,
                  {
                    id: `flt-${Date.now()}-${prev.length}`,
                    columnId: firstCol.id,
                    op: firstOp,
                    value: firstCol.type === 'boolean' ? 'true' : '',
                    valueTo: '',
                  },
                ])
              }}
            >
              <Plus size={13} />添加条件
            </UIButton>
            <div className="flex gap-1.5">
              <UIButton variant="ghost" size="sm" onClick={onClearAllFilters}>清空</UIButton>
              <UIButton variant="ghost" size="sm" onClick={() => setFilterOpen(false)}>关闭</UIButton>
              <UIButton variant="default" size="sm" onClick={onApplyFilterDrafts}>应用筛选</UIButton>
            </div>
          </div>
        </div>
      ) : null}

      {sortOpen ? (
        <div
          className="data-table-popover"
          role="dialog"
          aria-label="表格多列排序"
          style={{
            top: (sortBtnRef.current?.getBoundingClientRect().bottom ?? 120) + 6,
            left: Math.max(12, Math.min(sortBtnRef.current?.getBoundingClientRect().left ?? 120, window.innerWidth - 580)),
          }}
        >
          <div className="data-table-popover-head">
            <strong>多列排序</strong>
          </div>
          {sortDrafts.length === 0 ? (
            <p className="muted-note">默认按行序排列，点击下方「添加排序」。</p>
          ) : (
            sortDrafts.map((item, idx) => (
              <div className="data-table-sort-row" key={item.id}>
                <Select
                  value={item.columnId}
                  onValueChange={(colId) =>
                    setSortDrafts((prev) =>
                      prev.map((entry) => (entry.id === item.id ? { ...entry, columnId: colId } : entry)),
                    )
                  }
                >
                  <SelectTrigger size="sm" aria-label={`排序 ${idx + 1} 列`} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sortableColumns.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}{effectiveHiddenIds.has(c.id) ? '（已隐藏）' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={item.direction}
                  onValueChange={(dir) =>
                    setSortDrafts((prev) =>
                      prev.map((entry) =>
                        entry.id === item.id ? { ...entry, direction: dir as 'asc' | 'desc' } : entry,
                      ),
                    )
                  }
                >
                  <SelectTrigger size="sm" aria-label={`排序 ${idx + 1} 方向`} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asc">升序 (A → Z / 0 → 9)</SelectItem>
                    <SelectItem value="desc">降序 (Z → A / 9 → 0)</SelectItem>
                  </SelectContent>
                </Select>
                <UIButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`移除排序 ${idx + 1}`}
                  onClick={() => setSortDrafts((prev) => prev.filter((entry) => entry.id !== item.id))}
                >
                  <Trash2 size={13} />
                </UIButton>
              </div>
            ))
          )}
          <div className="data-table-popover-foot">
            <Button
              variant="quiet"
              size="sm"
              disabled={sortableColumns.length === 0}
              onClick={() => {
                const nextCol = sortableColumns.find((c) => !sortDrafts.some((s) => s.columnId === c.id)) ?? sortableColumns[0]
                if (!nextCol) return
                setSortDrafts((prev) => [...prev, { id: `sort-${Date.now()}-${prev.length}`, columnId: nextCol.id, direction: 'asc' }])
              }}
            >
              <Plus size={13} />添加排序
            </Button>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button variant="quiet" size="sm" onClick={() => { setSortDrafts([]); setAppliedSort([]); setSortOpen(false) }}>清空</Button>
              <Button variant="quiet" size="sm" onClick={() => setSortOpen(false)}>关闭</Button>
              <Button variant="primary" size="sm" onClick={onApplySortDrafts}>应用排序</Button>
            </div>
          </div>
        </div>
      ) : null}

      {columnsPopoverOpen ? (
        <TableColumnsPopover
          anchorRect={columnsBtnRef.current?.getBoundingClientRect()}
          columns={[...columns]}
          hiddenColumnIds={effectiveHiddenIds}
          columnIcon={columnIcon}
          onToggleColumn={onToggleColumnVisibility}
          onShowAll={onShowAllColumns}
          onMoveColumn={onMoveColumn}
          onClose={() => setColumnsPopoverOpen(false)}
        />
      ) : null}

      {rowHeightPopoverOpen ? (
        <TableRowHeightPopover
          anchorRect={rowHeightBtnRef.current?.getBoundingClientRect()}
          defaultRowHeight={baseRowHeight}
          customRowCount={customRowCount}
          canPersistTableDefault={canManageSchema}
          onChangeDefaultHeight={onChangeDefaultRowHeight}
          onCommitDefaultHeight={onCommitDefaultRowHeight}
          onResetCustomRows={onResetCustomRowHeights}
          onClose={() => setRowHeightPopoverOpen(false)}
        />
      ) : null}
    </div>
  )
})
