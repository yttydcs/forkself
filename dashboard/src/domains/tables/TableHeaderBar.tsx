import { memo } from 'react'
import type { RefObject } from 'react'
import {
  ArrowUpDown,
  Columns2,
  Columns3,
  Download,
  Filter,
  LayoutGrid,
  Lock,
  Maximize2,
  Menu,
  Minimize2,
  MoreHorizontal,
  MoveVertical,
  Plus,
  RefreshCw,
  Share2,
  Table2,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react'
import type { TableColumn, TablePresenceViewer, TableSortSpec, TableSummary } from '@/table-contract'
import { SegmentedControl, Tooltip } from '@/ui'
import type { ActionMenuItem } from '@/ui'
import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  UIButton,
} from '@/components/ui'
import { DEFAULT_ROW_HEIGHT } from '@/table-layout-helpers'
import type { GalleryCardSize, GalleryImageFit, TableViewMode } from '@/table-layout-helpers'
import { TablePresenceBar } from '@/table-presence-bar'
import type { AppliedTableFilter } from './types'

export type TableHeaderBarProps = {
  table: TableSummary
  hideHeader: boolean
  hidePresenceBar: boolean
  isPublic: boolean
  isSnapshot: boolean
  canWriteRows: boolean
  canShare: boolean
  loading: boolean
  mutating: boolean
  cachedRowCount: number
  viewMode: TableViewMode
  onSwitchViewMode: (next: TableViewMode) => void
  onOpenDrawer?: () => void
  onReload: () => void
  onOpenShareModal: () => void
  onOpenCsvImport: () => void
  onExportCsv: () => void
  onBatchRun?: (table: TableSummary) => void
  onAppendRow: () => void
  tableActionItems: readonly ActionMenuItem[]
  viewers: TablePresenceViewer[]
  selfViewerId?: string
  shareFocus: boolean
  onShareFocusChange: (next: boolean) => void
  rowLabelForId: (rowId: string) => string | undefined
  colLabelForId: (colId: string) => string | undefined
  onJumpToRow: (rowId: string) => void
  onJumpToRowIndex: (rowIndex: number) => void
  quickSearch: string
  onQuickSearchChange: (val: string) => void
  onClearQuickSearch: () => void
  filterBtnRef: RefObject<HTMLSpanElement | null>
  sortBtnRef: RefObject<HTMLSpanElement | null>
  columnsBtnRef: RefObject<HTMLSpanElement | null>
  rowHeightBtnRef: RefObject<HTMLSpanElement | null>
  filterOpen: boolean
  sortOpen: boolean
  columnsPopoverOpen: boolean
  rowHeightPopoverOpen: boolean
  onToggleFilterOpen: () => void
  onToggleSortOpen: () => void
  onToggleColumnsOpen: () => void
  onToggleRowHeightOpen: () => void
  appliedFilter: AppliedTableFilter
  appliedSort: readonly TableSortSpec[]
  effectiveHiddenCount: number
  visibleColumnCount: number
  totalColumnCount: number
  baseRowHeight: number
  customRowCount: number
  selectedRowCount: number
  onOpenDeleteRows: () => void
  galleryImageColumns: readonly TableColumn[]
  activeGalleryCoverCol?: TableColumn
  galleryCompareCandidates: readonly TableColumn[]
  activeGalleryCompareCol?: TableColumn
  showGalleryCompare: boolean
  galleryCompareColumnId?: string
  galleryCardSize: GalleryCardSize
  galleryImageFit: GalleryImageFit
  onChangeGalleryCoverCol: (colId: string) => void
  onToggleGalleryCompare: (next: boolean) => void
  onChangeGalleryCompareCol: (colId: string) => void
  onToggleGalleryImageFit: () => void
  onChangeGalleryCardSize: (next: GalleryCardSize) => void
}

export const TableHeaderBar = memo(function TableHeaderBar({
  table,
  hideHeader,
  hidePresenceBar,
  isPublic,
  isSnapshot,
  canWriteRows,
  canShare,
  loading,
  mutating,
  cachedRowCount,
  viewMode,
  onSwitchViewMode,
  onOpenDrawer,
  onReload,
  onOpenShareModal,
  onOpenCsvImport,
  onExportCsv,
  onBatchRun,
  onAppendRow,
  tableActionItems,
  viewers,
  selfViewerId,
  shareFocus,
  onShareFocusChange,
  rowLabelForId,
  colLabelForId,
  onJumpToRow,
  onJumpToRowIndex,
  quickSearch,
  onQuickSearchChange,
  onClearQuickSearch,
  filterBtnRef,
  sortBtnRef,
  columnsBtnRef,
  rowHeightBtnRef,
  filterOpen,
  sortOpen,
  columnsPopoverOpen,
  rowHeightPopoverOpen,
  onToggleFilterOpen,
  onToggleSortOpen,
  onToggleColumnsOpen,
  onToggleRowHeightOpen,
  appliedFilter,
  appliedSort,
  effectiveHiddenCount,
  visibleColumnCount,
  totalColumnCount,
  baseRowHeight,
  customRowCount,
  selectedRowCount,
  onOpenDeleteRows,
  galleryImageColumns,
  activeGalleryCoverCol,
  galleryCompareCandidates,
  activeGalleryCompareCol,
  showGalleryCompare,
  galleryCardSize,
  galleryImageFit,
  onChangeGalleryCoverCol,
  onToggleGalleryCompare,
  onChangeGalleryCompareCol,
  onToggleGalleryImageFit,
  onChangeGalleryCardSize,
}: TableHeaderBarProps) {
  const navToggleNode = onOpenDrawer ? (
    <Tooltip content="打开信息导航">
      <UIButton
        variant="ghost"
        size="icon-sm"
        className="module-context-toggle data-table-nav-toggle"
        aria-label="打开信息导航"
        onClick={onOpenDrawer}
      >
        <Menu size={16} />
      </UIButton>
    </Tooltip>
  ) : null

  const viewModeSwitchNode = (
    <SegmentedControl
      ariaLabel="数据视图切换"
      size="sm"
      className="data-table-view-switch"
      value={viewMode}
      onChange={onSwitchViewMode}
      options={[
        {
          value: 'table',
          label: (
            <>
              <Table2 size={13} aria-hidden="true" />
              <span>表格</span>
            </>
          ),
        },
        {
          value: 'gallery',
          label: (
            <>
              <LayoutGrid size={13} aria-hidden="true" />
              <span>画册</span>
            </>
          ),
        },
      ]}
    />
  )

  const presenceNode = !hidePresenceBar ? (
    <TablePresenceBar
      viewers={viewers}
      selfViewerId={selfViewerId}
      shareFocus={shareFocus}
      onShareFocusChange={onShareFocusChange}
      rowLabelForId={rowLabelForId}
      colLabelForId={colLabelForId}
      onJumpToRow={onJumpToRow}
      onJumpToRowIndex={onJumpToRowIndex}
    />
  ) : null

  const readonlyBadgeNode = !canWriteRows && !isSnapshot && !isPublic ? (
    <Badge variant="secondary" className="gap-1 rounded-full px-2">
      <Lock size={11} aria-hidden="true" />
      只读
    </Badge>
  ) : null

  const tableActionControlsNode = (
    <>
      <Tooltip content="刷新表格数据">
        <UIButton
          variant="ghost"
          size="icon-sm"
          aria-label="刷新表格数据"
          disabled={loading}
          onClick={onReload}
        >
          <RefreshCw size={14} className={loading && cachedRowCount > 0 ? 'is-spinning' : undefined} />
        </UIButton>
      </Tooltip>
      {canShare ? (
        <UIButton variant="ghost" size="sm" onClick={onOpenShareModal}>
          <Share2 size={13} />分享
        </UIButton>
      ) : null}
      {canWriteRows ? (
        <UIButton variant="ghost" size="sm" disabled={mutating} onClick={onOpenCsvImport}>
          <Upload size={13} />导入 CSV
        </UIButton>
      ) : null}
      <UIButton variant="ghost" size="sm" disabled={cachedRowCount === 0} onClick={onExportCsv}>
        <Download size={13} />导出 CSV
      </UIButton>
      {onBatchRun && !isPublic && !isSnapshot ? (
        <UIButton variant="ghost" size="sm" onClick={() => onBatchRun(table)}>
          <Zap size={13} />批量运行
        </UIButton>
      ) : null}
      {tableActionItems.length > 0 ? (
        <DropdownMenu>
          <Tooltip content="表格操作">
            <DropdownMenuTrigger asChild>
              <UIButton variant="ghost" size="icon-sm" aria-label="表格操作">
                <MoreHorizontal size={15} />
              </UIButton>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent align="end">
            {tableActionItems.map((item, idx) => (
              <div key={item.id}>
                {item.danger && idx > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  variant={item.danger ? 'destructive' : 'default'}
                  disabled={item.disabled}
                  onSelect={() => item.onSelect?.()}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </DropdownMenuItem>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {canWriteRows ? (
        <UIButton variant="default" size="sm" disabled={mutating} onClick={onAppendRow}>
          <Plus size={14} />新增行
        </UIButton>
      ) : null}
    </>
  )

  const galleryControlsNode = viewMode === 'gallery' ? (
    <div className="data-table-gallery-controls" role="region" aria-label="画册视图选项">
      {galleryImageColumns.length > 0 && activeGalleryCoverCol ? (
        <>
          <div className="inline-flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground whitespace-nowrap">封面</span>
            <Select value={activeGalleryCoverCol.id} onValueChange={onChangeGalleryCoverCol}>
              <SelectTrigger size="sm" aria-label="画册封面图片列" className="min-w-[104px] max-w-[164px]">
                <SelectValue placeholder="选择图片列" />
              </SelectTrigger>
              <SelectContent align="end">
                {galleryImageColumns.map((col) => (
                  <SelectItem key={col.id} value={col.id}>
                    {col.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {galleryCompareCandidates.length > 0 ? (
            <>
              <UIButton
                variant={showGalleryCompare ? 'outline' : 'ghost'}
                size="sm"
                aria-pressed={showGalleryCompare}
                className={showGalleryCompare ? 'bg-surface-subtle text-foreground font-medium' : undefined}
                onClick={() => onToggleGalleryCompare(!showGalleryCompare)}
              >
                <Columns2 size={13} />
                双图对比
              </UIButton>
              {showGalleryCompare && activeGalleryCompareCol && galleryCompareCandidates.length > 1 ? (
                <div className="inline-flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">对比列</span>
                  <Select value={activeGalleryCompareCol.id} onValueChange={onChangeGalleryCompareCol}>
                    <SelectTrigger size="sm" aria-label="画册对比图片列" className="min-w-[104px] max-w-[164px]">
                      <SelectValue placeholder="选择对比列" />
                    </SelectTrigger>
                    <SelectContent align="end">
                      {galleryCompareCandidates.map((col) => (
                        <SelectItem key={col.id} value={col.id}>
                          {col.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </>
          ) : null}

          <Tooltip content={galleryImageFit === 'cover' ? '切换为完整适应（不裁切边缘）' : '切换为裁切铺满卡片'}>
            <UIButton
              variant="ghost"
              size="sm"
              aria-label={galleryImageFit === 'cover' ? '图片显示方式：铺满' : '图片显示方式：适应'}
              onClick={onToggleGalleryImageFit}
            >
              {galleryImageFit === 'cover' ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
              {galleryImageFit === 'cover' ? '铺满' : '适应'}
            </UIButton>
          </Tooltip>
          <Separator orientation="vertical" className="h-4 mx-0.5" />
        </>
      ) : null}

      <SegmentedControl
        ariaLabel="画册卡片尺寸"
        size="sm"
        className="data-table-gallery-size-switch"
        value={galleryCardSize}
        onChange={onChangeGalleryCardSize}
        options={[
          { value: 'sm', label: '小' },
          { value: 'md', label: '中' },
          { value: 'lg', label: '大' },
        ]}
      />
    </div>
  ) : null

  return (
    <>
      {!hideHeader ? (
        <header className="data-table-header">
          <div className="data-table-header-left">
            {navToggleNode}
            <div className="data-table-title-group">
              <h1 title={table.name}>{table.name}</h1>
              {readonlyBadgeNode}
            </div>
            {presenceNode}
          </div>
          <div className="data-table-header-actions">
            {viewModeSwitchNode}
            <Separator orientation="vertical" className="h-4 mx-0.5" />
            {tableActionControlsNode}
          </div>
        </header>
      ) : null}

      <div className="data-table-toolbar" role="toolbar" aria-label="表格工具栏">
        <div className="data-table-toolbar-group">
          {hideHeader ? (
            <>
              {navToggleNode}
              {viewModeSwitchNode}
            </>
          ) : null}

          {!isSnapshot ? (
            <>
              <SearchInput
                ariaLabel="快速搜索主列"
                placeholder="搜索主列…"
                value={quickSearch}
                onChange={onQuickSearchChange}
                onClear={onClearQuickSearch}
                className="w-[clamp(160px,18vw,224px)]"
              />

              <span ref={filterBtnRef}>
                <UIButton
                  variant={appliedFilter.conditions.length > 0 ? 'outline' : 'ghost'}
                  size="sm"
                  aria-expanded={filterOpen}
                  onClick={onToggleFilterOpen}
                >
                  <Filter size={13} />
                  筛选
                  {appliedFilter.conditions.length > 0 ? (
                    <Badge variant="pill" className="ml-0.5 px-1.5 py-0 text-[10.5px]">
                      {appliedFilter.conditions.length}
                    </Badge>
                  ) : null}
                </UIButton>
              </span>

              <span ref={sortBtnRef}>
                <UIButton
                  variant={appliedSort.length > 0 ? 'outline' : 'ghost'}
                  size="sm"
                  aria-expanded={sortOpen}
                  onClick={onToggleSortOpen}
                >
                  <ArrowUpDown size={13} />
                  排序
                  {appliedSort.length > 0 ? (
                    <Badge variant="pill" className="ml-0.5 px-1.5 py-0 text-[10.5px]">
                      {appliedSort.length}
                    </Badge>
                  ) : null}
                </UIButton>
              </span>
            </>
          ) : null}

          <span ref={columnsBtnRef}>
            <UIButton
              variant={effectiveHiddenCount > 0 ? 'outline' : 'ghost'}
              size="sm"
              aria-expanded={columnsPopoverOpen}
              onClick={onToggleColumnsOpen}
            >
              <Columns3 size={13} />
              字段
              {effectiveHiddenCount > 0 ? (
                <Badge variant="pill" className="ml-0.5 px-1.5 py-0 text-[10.5px]">
                  {visibleColumnCount}/{totalColumnCount}
                </Badge>
              ) : null}
            </UIButton>
          </span>

          {viewMode === 'table' ? (
            <span ref={rowHeightBtnRef}>
              <UIButton
                variant={baseRowHeight !== DEFAULT_ROW_HEIGHT || customRowCount > 0 ? 'outline' : 'ghost'}
                size="sm"
                aria-expanded={rowHeightPopoverOpen}
                onClick={onToggleRowHeightOpen}
              >
                <MoveVertical size={13} />
                行高
                {baseRowHeight !== DEFAULT_ROW_HEIGHT || customRowCount > 0 ? (
                  <Badge variant="pill" className="ml-0.5 px-1.5 py-0 text-[10.5px]">
                    {baseRowHeight}px
                  </Badge>
                ) : null}
              </UIButton>
            </span>
          ) : null}

          {selectedRowCount > 0 && canWriteRows && !isPublic ? (
            <UIButton variant="destructive" size="sm" disabled={mutating} onClick={onOpenDeleteRows}>
              <Trash2 size={13} />删除已选（{selectedRowCount}）
            </UIButton>
          ) : null}
        </div>

        {galleryControlsNode || hideHeader ? (
          <div className="data-table-toolbar-group data-table-toolbar-end">
            {galleryControlsNode}
            {hideHeader ? (
              <>
                {presenceNode}
                {readonlyBadgeNode}
                {tableActionControlsNode}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  )
})
