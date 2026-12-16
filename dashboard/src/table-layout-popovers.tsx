import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, RotateCcw } from 'lucide-react'
import type { TableColumn } from './table-contract'
import {
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  ROW_HEIGHT_PRESETS,
  clampRowHeight,
} from './table-layout-helpers'
import { Button, Tooltip } from './ui'

export function TableColumnsPopover({
  anchorRect,
  columns,
  hiddenColumnIds,
  columnIcon,
  onToggleColumn,
  onShowAll,
  onMoveColumn,
  onClose,
}: {
  anchorRect: DOMRect | undefined
  columns: readonly TableColumn[]
  hiddenColumnIds: ReadonlySet<string>
  columnIcon: (type: TableColumn['type']) => ReactNode
  onToggleColumn: (colId: string) => void
  onShowAll: () => void
  onMoveColumn: (colId: string, direction: -1 | 1) => void
  onClose: () => void
}) {
  const visibleCount = columns.length - hiddenColumnIds.size

  return (
    <div
      className="data-table-popover data-table-columns-popover"
      role="dialog"
      aria-label="字段显示与顺序"
      style={{
        top: (anchorRect?.bottom ?? 96) + 6,
        left: Math.max(12, Math.min(anchorRect?.left ?? 180, window.innerWidth - 360)),
      }}
    >
      <div className="data-table-popover-head">
        <strong>字段显示与顺序（{visibleCount}/{columns.length}）</strong>
        {hiddenColumnIds.size > 0 ? (
          <Button variant="quiet" size="sm" onClick={onShowAll}>
            全部显示
          </Button>
        ) : null}
      </div>

      <p className="muted-note">隐藏的列不会拉取单元格内容，但筛选与排序条件仍照常生效。</p>

      <div className="data-table-col-pref-list" role="group" aria-label="表格列列表">
        {columns.map((col, idx) => {
          const isHidden = hiddenColumnIds.has(col.id)
          const disableHide = !isHidden && visibleCount <= 1
          return (
            <div key={col.id} className={`data-table-col-pref-item${isHidden ? ' is-hidden' : ''}`}>
              <button
                type="button"
                className="data-table-col-vis-toggle"
                aria-label={`${isHidden ? '显示' : '隐藏'}列 ${col.name}`}
                aria-pressed={!isHidden}
                disabled={disableHide}
                onClick={() => onToggleColumn(col.id)}
              >
                {isHidden ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                <span className="data-table-th-icon">{columnIcon(col.type)}</span>
                <span className="data-table-col-pref-name">{col.name}</span>
              </button>
              <div className="data-table-col-pref-order">
                <Tooltip content="前移一列">
                  <button
                    type="button"
                    className="data-table-mini-icon-btn"
                    aria-label={`前移列 ${col.name}`}
                    disabled={idx === 0}
                    onClick={() => onMoveColumn(col.id, -1)}
                  >
                    <ArrowUp size={13} aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip content="后移一列">
                  <button
                    type="button"
                    className="data-table-mini-icon-btn"
                    aria-label={`后移列 ${col.name}`}
                    disabled={idx === columns.length - 1}
                    onClick={() => onMoveColumn(col.id, 1)}
                  >
                    <ArrowDown size={13} aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
            </div>
          )
        })}
      </div>

      <div className="data-table-popover-foot">
        <span className="muted-note">也可直接在表头拖拽列换序</span>
        <Button variant="quiet" size="sm" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  )
}

export function TableRowHeightPopover({
  anchorRect,
  defaultRowHeight,
  customRowCount,
  canPersistTableDefault,
  onChangeDefaultHeight,
  onCommitDefaultHeight,
  onResetCustomRows,
  onClose,
}: {
  anchorRect: DOMRect | undefined
  defaultRowHeight: number
  customRowCount: number
  canPersistTableDefault: boolean
  onChangeDefaultHeight: (px: number) => void
  onCommitDefaultHeight: (px: number) => void
  onResetCustomRows: () => void
  onClose: () => void
}) {
  return (
    <div
      className="data-table-popover data-table-rowheight-popover"
      role="dialog"
      aria-label="表格行高设置"
      style={{
        top: (anchorRect?.bottom ?? 96) + 6,
        left: Math.max(12, Math.min(anchorRect?.left ?? 240, window.innerWidth - 340)),
      }}
    >
      <div className="data-table-popover-head">
        <strong>全局默认行高</strong>
        <span className="muted-tag">{defaultRowHeight}px</span>
      </div>

      <div className="segment-control" role="group" aria-label="预设行高档位">
        {ROW_HEIGHT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={defaultRowHeight === preset.px ? 'is-active' : undefined}
            aria-pressed={defaultRowHeight === preset.px}
            onClick={() => {
              onChangeDefaultHeight(preset.px)
              onCommitDefaultHeight(preset.px)
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <label className="data-table-rowheight-slider">
        <span>自定义默认高度（{MIN_ROW_HEIGHT}–{MAX_ROW_HEIGHT}px）</span>
        <input
          type="range"
          aria-label="自定义默认行高滑块"
          min={MIN_ROW_HEIGHT}
          max={160}
          step={2}
          value={Math.min(160, defaultRowHeight)}
          onChange={(event) => onChangeDefaultHeight(clampRowHeight(Number(event.target.value)))}
          onMouseUp={(event) => onCommitDefaultHeight(clampRowHeight(Number((event.target as HTMLInputElement).value)))}
          onTouchEnd={(event) => onCommitDefaultHeight(clampRowHeight(Number((event.target as HTMLInputElement).value)))}
          onKeyUp={(event) => onCommitDefaultHeight(clampRowHeight(Number((event.target as HTMLInputElement).value)))}
        />
      </label>

      <p className="muted-note">
        {canPersistTableDefault
          ? '默认行高自动保存至表格配置（全员生效）；在左侧行号下沿拖拽可单独调整某一行（本地保留）。'
          : '当前为个人视图行高（本地保留）；也可在左侧行号下沿拖拽单独调整某一行。'}
      </p>

      <div className="data-table-popover-foot">
        {customRowCount > 0 ? (
          <Button variant="quiet" size="sm" onClick={onResetCustomRows}>
            <RotateCcw size={13} />重置 {customRowCount} 行自定义高度
          </Button>
        ) : (
          <span />
        )}
        <Button variant="quiet" size="sm" onClick={onClose}>
          关闭
        </Button>
      </div>
    </div>
  )
}
