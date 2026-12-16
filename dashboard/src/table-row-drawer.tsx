import { useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, Ref } from 'react'
import { ArrowUpRight, Check, ChevronDown, ChevronUp, ExternalLink, File as FileIcon, ImagePlus, Link2, Lock, Paperclip, Search, Upload, X } from 'lucide-react'
import type { PlatformApi } from './api'
import { encodeFileToBase64 } from './composer-helpers'
import type { Asset } from './resource-contract'
import {
  applyTableRowScalarPatch,
  coerceImportedCellValue,
  extractAttachmentIds,
  extractImageRefs,
  extractRelationLinks,
  formatCellDisplayText,
  optionColorStyle,
  parseDelimitedTableText,
  resolveTableImageUrl,
  tableColumnTypeLabels,
} from './table-contract'
import type {
  TableBacklink,
  TableColumn,
  TableNumberFormat,
  TableRelationLink,
  TableRow,
  TableRowScalarPatch,
  TableSummary,
} from './table-contract'
import { Button, Modal, Notice, Tooltip, time } from './ui'
import { CheckboxControl, FormField } from './form-controls'
import { errorMessage } from './use-platform'

export function assetContentUrl(origin: string, assetId: string): string {
  return `${origin.replace(/\/+$/, '')}/api/v1/assets/${encodeURIComponent(assetId)}/content`
}

export type TableRowDrawerHandle = {
  applyScalarPatch: (patch: TableRowScalarPatch) => void
}

export function TableRowDrawer({
  ref,
  api,
  tableId,
  rowId,
  refreshKey,
  initialTable,
  initialRow,
  canWrite,
  numberFormats,
  isPublicShare = false,
  previousRowId,
  nextRowId,
  onNavigateRow,
  onClose,
  onPatchRow,
  onOpenLinkedRow,
  onOpenRelationPicker,
  onOpenAttachmentPicker,
  onOpenImagePicker,
  onPreviewImages,
}: {
  ref?: Ref<TableRowDrawerHandle>
  api: PlatformApi
  tableId: string
  rowId: string
  refreshKey: number
  initialTable?: TableSummary
  initialRow?: TableRow
  canWrite: boolean
  numberFormats?: Readonly<Record<string, TableNumberFormat>>
  isPublicShare?: boolean
  previousRowId?: string
  nextRowId?: string
  onNavigateRow?: (targetRowId: string) => void
  onClose: () => void
  onPatchRow?: (rowId: string, cells: Record<string, unknown>, expectedVersion?: number) => Promise<void>
  onOpenLinkedRow?: (targetTableId: string, targetRowId: string) => void
  onOpenRelationPicker?: (row: TableRow, column: TableColumn) => void
  onOpenAttachmentPicker?: (row: TableRow, column: TableColumn) => void
  onOpenImagePicker?: (row: TableRow, column: TableColumn) => void
  onPreviewImages?: (refs: string[], index: number, columnName: string) => void
}) {
  const [loadedTable, setLoadedTable] = useState<TableSummary | null>(null)
  const [row, setRow] = useState<TableRow | null>(initialRow ?? null)
  const [backlinks, setBacklinks] = useState<TableBacklink[]>([])
  const [backlinkTotal, setBacklinkTotal] = useState<number>(0)
  const [loadingMoreRelCol, setLoadingMoreRelCol] = useState<string | null>(null)
  const [loading, setLoading] = useState(!isPublicShare)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [savingColId, setSavingColId] = useState<string | null>(null)
  const [draftValues, setDraftValues] = useState<Record<string, string>>({})
  const pendingScalarPatchesRef = useRef<TableRowScalarPatch[] | null>(null)
  const hasInitialTable = initialTable?.id === tableId
  const table = hasInitialTable ? initialTable : loadedTable

  useImperativeHandle(ref, () => ({
    applyScalarPatch(patch) {
      pendingScalarPatchesRef.current?.push(patch)
      setRow((current) => current && applyTableRowScalarPatch(current, patch))
    },
  }), [])

  useEffect(() => {
    if (!initialRow) return
    setRow((current) => current && current.version > initialRow.version ? current : initialRow)
  }, [initialRow])

  useEffect(() => {
    if (isPublicShare) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const pendingScalarPatches: TableRowScalarPatch[] = []
    pendingScalarPatchesRef.current = pendingScalarPatches
    setLoading(true)
    setLoadError(null)
    void Promise.all([
      hasInitialTable ? null : api.table(tableId, controller.signal).then((res) => res.table),
      api.tableRow(tableId, rowId, controller.signal),
    ])
      .then(([loadedTable, detail]) => {
        if (controller.signal.aborted) return
        if (loadedTable) setLoadedTable(loadedTable)
        const updatedRow = pendingScalarPatches.reduce(applyTableRowScalarPatch, detail.row)
        setRow((current) => current && current.version > updatedRow.version ? current : updatedRow)
        setBacklinks(detail.backlinks)
        setBacklinkTotal(detail.backlinkTotal ?? detail.backlinks.length)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          pendingScalarPatchesRef.current = null
          setLoading(false)
        }
      })
    return () => {
      pendingScalarPatchesRef.current = null
      controller.abort()
    }
  }, [api, tableId, rowId, refreshKey, hasInitialTable, isPublicShare])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const primaryTitle = useMemo(() => {
    if (!table || !row) return rowId
    const primary = row.cells[table.primaryColId]
    return typeof primary === 'string' && primary.trim() ? primary : `记录 #${row.rowSeq || row.id}`
  }, [table, row, rowId])

  async function saveTextField(column: TableColumn, rawText: string) {
    if (!row || !onPatchRow || !canWrite) return
    let nextValue: unknown = rawText
    if (rawText === '') {
      nextValue = null
    } else if (column.type === 'number') {
      const parsed = Number(rawText)
      if (!Number.isFinite(parsed)) {
        setLoadError(`列「${column.name}」需要有效的数字。`)
        return
      }
      nextValue = parsed
    } else if (column.type === 'json') {
      try {
        nextValue = JSON.parse(rawText)
      } catch {
        setLoadError(`列「${column.name}」不是合法的 JSON 格式。`)
        return
      }
    }
    setSavingColId(column.id)
    setLoadError(null)
    try {
      await onPatchRow(row.id, { [column.id]: nextValue }, row.version)
      setRow((current) => current && applyTableRowScalarPatch(current, {
        rowId: row.id,
        version: row.version + 1,
        cells: { [column.id]: nextValue },
      }))
      const draftKey = `${row.id}:${column.id}`
      setDraftValues((current) => {
        if (current[draftKey] !== rawText) return current
        const next = { ...current }
        delete next[draftKey]
        return next
      })
    } catch (caught) {
      setLoadError(errorMessage(caught))
    } finally {
      setSavingColId(null)
    }
  }

  return (
    <div
      className="table-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <aside className="table-drawer" role="dialog" aria-label={`记录详情 · ${primaryTitle}`}>
        <header className="table-drawer-header">
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <h2>{primaryTitle}</h2>
            {table ? <span className="table-backlink-meta">{table.name} · {rowId}</span> : null}
          </div>
          <div className="table-drawer-header-actions">
            {onNavigateRow && (previousRowId || nextRowId) ? (
              <>
                <Tooltip content="上一行">
                  <Button
                    variant="quiet"
                    size="sm"
                    className="icon-button"
                    aria-label="查看上一行"
                    disabled={!previousRowId}
                    onClick={() => {
                      if (previousRowId) onNavigateRow(previousRowId)
                    }}
                  >
                    <ChevronUp size={15} />
                  </Button>
                </Tooltip>
                <Tooltip content="下一行">
                  <Button
                    variant="quiet"
                    size="sm"
                    className="icon-button"
                    aria-label="查看下一行"
                    disabled={!nextRowId}
                    onClick={() => {
                      if (nextRowId) onNavigateRow(nextRowId)
                    }}
                  >
                    <ChevronDown size={15} />
                  </Button>
                </Tooltip>
              </>
            ) : null}
            <Button variant="quiet" size="sm" className="icon-button" aria-label="关闭记录详情" onClick={onClose}>
              <X size={16} />
            </Button>
          </div>
        </header>

        <div className="table-drawer-body">
          {loadError ? <Notice tone="error">{loadError}</Notice> : null}
          {loading && !row ? (
            <p className="muted-note" role="status">正在读取记录详情…</p>
          ) : table && row ? (
            <>
              {table.columns.map((column) => {
                const value = row.cells[column.id]
                const editable = canWrite && Boolean(onPatchRow) && column.type !== 'lookup'
                const draftKey = `${row.id}:${column.id}`
                const currentText =
                  draftKey in draftValues
                    ? draftValues[draftKey]
                    : column.type === 'json'
                      ? value !== undefined && value !== null ? JSON.stringify(value, null, 2) : ''
                      : value !== undefined && value !== null ? String(value) : ''

                return (
                  <div className="table-drawer-field" key={column.id}>
                    <div className="table-drawer-field-label">
                      <span>{column.name}</span>
                      <span className="muted-tag">{tableColumnTypeLabels[column.type]}</span>
                      {column.type === 'relation' && (row.relationCounts?.[column.id] ?? extractRelationLinks(value).length) > 0 ? (
                        <span className="muted-tag">
                          共 {Math.max(extractRelationLinks(value).length, row.relationCounts?.[column.id] ?? 0).toLocaleString('en-US')} 条
                        </span>
                      ) : null}
                    </div>

                    {column.type === 'relation' ? (
                      <div className={`table-att-grid${extractRelationLinks(value).length > 6 ? ' table-drawer-rel-scroll' : ''}`}>
                        {extractRelationLinks(value).map((link, idx) =>
                          link.restricted ? (
                            <span className="data-table-restricted-badge" key={`r-${idx}`}>
                              <Lock size={11} aria-hidden="true" />
                              受限关联
                            </span>
                          ) : (
                            <button
                              type="button"
                              key={link.id || idx}
                              className="data-table-relation-chip"
                              onClick={() => {
                                const dstTable = link.tableId || column.config.targetTableId
                                if (dstTable && link.id) onOpenLinkedRow?.(dstTable, link.id)
                              }}
                            >
                              <Link2 size={11} aria-hidden="true" />
                              <span>{link.title}</span>
                              <ArrowUpRight size={11} aria-hidden="true" />
                            </button>
                          ),
                        )}
                        {extractRelationLinks(value).length === 0 ? <span className="muted-note">暂无关联记录</span> : null}
                        {(row.relationCounts?.[column.id] ?? 0) > extractRelationLinks(value).length ? (
                          <Button
                            variant="quiet"
                            size="sm"
                            disabled={loadingMoreRelCol === column.id}
                            onClick={async () => {
                              const currentLinks = extractRelationLinks(value)
                              setLoadingMoreRelCol(column.id)
                              try {
                                const more = await api.tableRow(tableId, rowId, undefined, {
                                  relLimit: 100,
                                  relOffset: currentLinks.length,
                                })
                                const appended = extractRelationLinks(more.row.cells[column.id])
                                if (appended.length > 0) {
                                  const seen = new Set(currentLinks.map((item) => item.id))
                                  const merged = [...currentLinks, ...appended.filter((item) => !seen.has(item.id))]
                                  setRow((cur) =>
                                    cur
                                      ? {
                                          ...cur,
                                          cells: { ...cur.cells, [column.id]: merged },
                                        }
                                      : cur,
                                  )
                                }
                              } catch (caught) {
                                setLoadError(errorMessage(caught))
                              } finally {
                                setLoadingMoreRelCol(null)
                              }
                            }}
                          >
                            {loadingMoreRelCol === column.id
                              ? '加载中…'
                              : `加载更多（已显示 ${extractRelationLinks(value).length.toLocaleString('en-US')} / ${(row.relationCounts?.[column.id] ?? 0).toLocaleString('en-US')}）`}
                          </Button>
                        ) : null}
                        {editable && onOpenRelationPicker ? (
                          <Button variant="quiet" size="sm" onClick={() => onOpenRelationPicker(row, column)}>
                            编辑关联
                          </Button>
                        ) : null}
                      </div>
                    ) : column.type === 'image' ? (
                      <div className="table-att-grid">
                        {extractImageRefs(value).map((imgRef, idx, allRefs) => (
                          <button
                            key={`${imgRef}-${idx}`}
                            type="button"
                            className="table-drawer-img-card"
                            aria-label={`预览图片 ${idx + 1}（${column.name}）`}
                            onClick={() => onPreviewImages?.(allRefs, idx, column.name)}
                          >
                            <img
                              src={resolveTableImageUrl(api.origin, imgRef, true)}
                              alt={`${column.name} ${idx + 1}`}
                              loading="lazy"
                              decoding="async"
                            />
                          </button>
                        ))}
                        {extractImageRefs(value).length === 0 ? <span className="muted-note">暂无图片</span> : null}
                        {editable && onOpenImagePicker ? (
                          <Button variant="quiet" size="sm" onClick={() => onOpenImagePicker(row, column)}>
                            <ImagePlus size={13} />管理图片
                          </Button>
                        ) : null}
                      </div>
                    ) : column.type === 'attachment' ? (
                      <div className="table-att-grid">
                        {extractAttachmentIds(value).map((assetId) => (
                          <a
                            key={assetId}
                            className="table-att-card"
                            href={assetContentUrl(api.origin, assetId)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <FileIcon size={13} aria-hidden="true" />
                            <span>{assetId}</span>
                            <ExternalLink size={11} aria-hidden="true" />
                          </a>
                        ))}
                        {extractAttachmentIds(value).length === 0 ? <span className="muted-note">暂无附件</span> : null}
                        {editable && onOpenAttachmentPicker ? (
                          <Button variant="quiet" size="sm" onClick={() => onOpenAttachmentPicker(row, column)}>
                            <Paperclip size={13} />选择附件
                          </Button>
                        ) : null}
                      </div>
                    ) : column.type === 'lookup' ? (
                      <div className="muted-note">
                        {formatCellDisplayText(column, value) || '—'}
                      </div>
                    ) : column.type === 'boolean' ? (
                      <CheckboxControl
                        checked={value === true}
                        disabled={!editable || savingColId === column.id}
                        onChange={(event) => {
                          if (!editable || !onPatchRow) return
                          const checked = event.target.checked
                          setSavingColId(column.id)
                          void onPatchRow(row.id, { [column.id]: checked }, row.version)
                            .then(() => {
                              setRow((current) => current && applyTableRowScalarPatch(current, {
                                rowId: row.id,
                                version: row.version + 1,
                                cells: { [column.id]: checked },
                              }))
                            })
                            .catch((caught) => setLoadError(errorMessage(caught)))
                            .finally(() => setSavingColId(null))
                        }}
                      >
                        {value === true ? '已勾选' : '未勾选'}
                      </CheckboxControl>
                    ) : column.type === 'long_text' || column.type === 'json' ? (
                      <>
                        <textarea
                          className={`table-drawer-textarea${column.type === 'json' ? ' table-drawer-json' : ''}`}
                          aria-label={column.name}
                          readOnly={!editable}
                          value={currentText}
                          onChange={(event) => setDraftValues((prev) => ({ ...prev, [draftKey]: event.target.value }))}
                          onBlur={() => {
                            if (editable && draftKey in draftValues) {
                              void saveTextField(column, draftValues[draftKey])
                            }
                          }}
                        />
                      </>
                    ) : column.type === 'single_select' || column.type === 'multi_select' ? (
                      <div className="table-att-grid">
                        {(Array.isArray(value) ? value.map(String) : value ? [String(value)] : []).map((optId) => {
                          const opt = column.config.options?.find((entry) => entry.id === optId || entry.label === optId)
                          const style = optionColorStyle(opt?.color)
                          return (
                            <span
                              key={optId}
                              className="data-table-pill"
                              style={{ background: style.bg, borderColor: style.border, color: style.fg }}
                            >
                              {opt?.label ?? optId}
                            </span>
                          )
                        })}
                        {!value || (Array.isArray(value) && value.length === 0) ? <span className="muted-note">—</span> : null}
                      </div>
                    ) : editable ? (
                      <input
                        aria-label={column.name}
                        type={column.type === 'number' ? 'number' : column.type === 'date' ? 'date' : column.type === 'email' ? 'email' : column.type === 'url' ? 'url' : 'text'}
                        value={currentText}
                        disabled={savingColId === column.id}
                        onChange={(event) => setDraftValues((prev) => ({ ...prev, [draftKey]: event.target.value }))}
                        onBlur={() => {
                          if (draftKey in draftValues) void saveTextField(column, draftValues[draftKey])
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && draftKey in draftValues) {
                            event.preventDefault()
                            void saveTextField(column, draftValues[draftKey])
                          }
                        }}
                      />
                    ) : (
                      <div>
                        {column.type === 'url' && typeof value === 'string' && value ? (
                          <a className="data-table-cell-link" href={value} target="_blank" rel="noreferrer">
                            <span>{value}</span>
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        ) : (
                          <span>{formatCellDisplayText(column, value, numberFormats?.[column.id]) || '—'}</span>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}

              {row.updatedAt ? (
                <p className="table-backlink-meta">
                  版本 v{row.version} · 更新于 {time(row.updatedAt)}
                </p>
              ) : null}

              {!isPublicShare ? (
                <section className="table-backlinks-section" aria-label="被引用记录">
                  <h3>
                    被引用记录（
                    {backlinkTotal > 100000
                      ? '100,000+'
                      : Math.max(backlinkTotal, backlinks.length).toLocaleString('en-US')}
                    ）
                  </h3>
                  {backlinks.length > 0 ? (
                    <div className="table-backlinks-list">
                      {backlinks.map((item) => (
                        <button
                          type="button"
                          key={`${item.tableId}:${item.columnId}:${item.rowId}`}
                          className="table-backlink-item"
                          onClick={() => onOpenLinkedRow?.(item.tableId, item.rowId)}
                        >
                          <div>
                            <div><strong>{item.title || item.rowId}</strong></div>
                            <div className="table-backlink-meta">来自表格「{item.tableName || item.tableId}」</div>
                          </div>
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="muted-note">暂无其他表格引用此记录。</p>
                  )}
                </section>
              ) : null}
            </>
          ) : (
            <p className="muted-note">未找到该记录。</p>
          )}
        </div>
      </aside>
    </div>
  )
}

export function TableRelationPickerModal({
  api,
  targetTableId,
  targetTableName,
  initialLinks,
  onClose,
  onSave,
}: {
  api: PlatformApi
  targetTableId: string
  targetTableName?: string
  initialLinks: readonly TableRelationLink[]
  onClose: () => void
  onSave: (rowIds: string[]) => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [targetTable, setTargetTable] = useState<TableSummary | null>(null)
  const [rows, setRows] = useState<TableRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(initialLinks.filter((l) => !l.restricted && l.id).map((l) => l.id)),
  )

  useEffect(() => {
    const controller = new AbortController()
    setTargetTable(null)
    setLoading(true)
    setError(null)
    void api.table(targetTableId, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) setTargetTable(detail.table)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(caught))
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [api, targetTableId])

  useEffect(() => {
    if (!targetTable) return
    const controller = new AbortController()
    const trimmed = query.trim()
    const delayMs = trimmed ? 200 : 0
    setLoading(true)
    setError(null)
    const timer = window.setTimeout(() => {
      const filter = trimmed && targetTable.primaryColId
        ? { columnId: targetTable.primaryColId, op: 'contains' as const, value: trimmed }
        : undefined
      void api.queryTableRows(targetTableId, { ...(filter ? { filter } : {}), limit: 50 }, controller.signal)
        .then((page) => {
          if (!controller.signal.aborted) setRows(page.rows)
        })
        .catch((caught) => {
          if (!controller.signal.aborted) setError(errorMessage(caught))
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [api, targetTableId, targetTable, query])

  function toggleRow(rowId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(rowId)) next.delete(rowId)
      else next.add(rowId)
      return next
    })
  }

  async function submit() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave([...selectedIds])
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  const primaryColId = targetTable?.primaryColId ?? ''

  return (
    <Modal title={`选择关联记录 · ${targetTable?.name ?? targetTableName ?? targetTableId}`} close={onClose} preventClose={saving}>
      <div className="dialog-body">
        {error ? <Notice tone="error">{error}</Notice> : null}
        <label className="data-table-search" style={{ width: '100%' }}>
          <Search size={14} aria-hidden="true" />
          <input
            aria-label="搜索目标表记录"
            placeholder="按主标题搜索记录…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>

        {loading ? (
          <p className="muted-note" role="status">正在搜索目标记录…</p>
        ) : rows.length > 0 ? (
          <div className="table-picker-list" role="group" aria-label="目标记录列表">
            {rows.map((row) => {
              const title = typeof row.cells[primaryColId] === 'string' && row.cells[primaryColId]
                ? String(row.cells[primaryColId])
                : row.id
              const checked = selectedIds.has(row.id)
              return (
                <label key={row.id} className={`table-picker-item${checked ? ' is-selected' : ''}`}>
                  <input type="checkbox" checked={checked} onChange={() => toggleRow(row.id)} />
                  <span className="data-table-cell-text">{title}</span>
                  <span className="table-backlink-meta">{row.id}</span>
                </label>
              )
            })}
          </div>
        ) : (
          <p className="muted-note">目标表中暂无匹配记录。</p>
        )}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={saving} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={saving} onClick={() => void submit()}>
            <Check size={14} />{saving ? '保存中…' : `确认关联（${selectedIds.size}）`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function TableAttachmentPickerModal({
  api,
  projectId,
  initialAssetIds,
  onClose,
  onSave,
}: {
  api: PlatformApi
  projectId?: string
  initialAssetIds: readonly string[]
  onClose: () => void
  onSave: (assetIds: string[]) => Promise<void>
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initialAssetIds))

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void api.assets(projectId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setAssets(res.assets)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, projectId])

  async function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploading(true)
    setError(null)
    try {
      const contentBase64 = await encodeFileToBase64(file)
      const created = await api.uploadAsset({
        name: file.name,
        contentBase64,
        ...(projectId ? { projectId } : {}),
      })
      setAssets((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
      setSelectedIds((prev) => new Set([...prev, created.id]))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setUploading(false)
    }
  }

  async function submit() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave([...selectedIds])
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="选择或上传附件" close={onClose} preventClose={saving || uploading}>
      <div className="dialog-body">
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span className="muted-note">从当前空间文件库选择，或直接上传新文件。</span>
          <input ref={fileInputRef} type="file" hidden onChange={(event) => void handleUpload(event)} />
          <Button variant="quiet" size="sm" disabled={uploading || saving} onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} />{uploading ? '上传中…' : '上传文件'}
          </Button>
        </div>

        {loading ? (
          <p className="muted-note" role="status">正在加载文件列表…</p>
        ) : assets.length > 0 ? (
          <div className="table-picker-list" role="group" aria-label="文件列表">
            {assets.map((asset) => {
              const checked = selectedIds.has(asset.id)
              const isImage = asset.previewable || asset.mediaType.startsWith('image/')
              return (
                <label key={asset.id} className={`table-picker-item${checked ? ' is-selected' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev)
                        if (next.has(asset.id)) next.delete(asset.id)
                        else next.add(asset.id)
                        return next
                      })
                    }}
                  />
                  {isImage ? (
                    <img className="data-table-att-thumb" src={assetContentUrl(api.origin, asset.id)} alt={asset.name} />
                  ) : (
                    <FileIcon size={16} aria-hidden="true" />
                  )}
                  <span className="data-table-cell-text">{asset.name}</span>
                  <span className="table-backlink-meta">{asset.id}</span>
                </label>
              )
            })}
          </div>
        ) : (
          <p className="muted-note">当前空间暂无文件，请点击右上角上传。</p>
        )}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={saving || uploading} onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={saving || uploading} onClick={() => void submit()}>
            <Check size={14} />{saving ? '保存中…' : `确认附件（${selectedIds.size}）`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export const CSV_IMPORT_MAX_ROWS_PER_BATCH = 10000
export const CSV_IMPORT_MAX_BYTES_PER_BATCH = 16 * 1024 * 1024

export type CsvImportProgress = {
  importedRows: number
  totalRows: number
  batchIndex: number
  totalBatches: number
}

export function chunkImportedRows(
  rows: readonly Record<string, unknown>[],
  options: { maxRows?: number; maxBytes?: number } = {},
): Record<string, unknown>[][] {
  const maxRows = Math.max(1, options.maxRows ?? CSV_IMPORT_MAX_ROWS_PER_BATCH)
  const maxBytes = Math.max(1024, options.maxBytes ?? CSV_IMPORT_MAX_BYTES_PER_BATCH)
  const encoder = new TextEncoder()
  const wrapperOverhead = 64
  const batches: Record<string, unknown>[][] = []
  let current: Record<string, unknown>[] = []
  let currentBytes = wrapperOverhead

  for (const row of rows) {
    const rowBytes = encoder.encode(JSON.stringify({ cells: row })).byteLength + 1
    if (current.length > 0 && (current.length >= maxRows || currentBytes + rowBytes > maxBytes)) {
      batches.push(current)
      current = []
      currentBytes = wrapperOverhead
    }
    current.push(row)
    currentBytes += rowBytes
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export function TableCsvImportModal({
  columns,
  onClose,
  onImportRows,
}: {
  columns: readonly TableColumn[]
  onClose: () => void
  onImportRows: (
    rows: Record<string, unknown>[],
    onProgress?: (progress: CsvImportProgress) => void,
  ) => Promise<void>
}) {
  const fieldId = useId()
  const [rawText, setRawText] = useState('')
  const [loadedFile, setLoadedFile] = useState<{ name: string; text: string } | null>(null)
  const [hasHeader, setHasHeader] = useState(true)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<CsvImportProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  const writableColumns = useMemo(() => columns.filter((col) => col.type !== 'lookup'), [columns])
  const effectiveSourceText = loadedFile ? loadedFile.text : rawText
  const parsedMatrix = useMemo(() => parseDelimitedTableText(effectiveSourceText), [effectiveSourceText])

  const previewRows = useMemo(() => {
    if (parsedMatrix.length === 0) return []
    const headers = hasHeader ? parsedMatrix[0] : []
    const dataRows = hasHeader ? parsedMatrix.slice(1) : parsedMatrix
    const colByKey = new Map<string, TableColumn>()
    for (let i = writableColumns.length - 1; i >= 0; i -= 1) {
      const col = writableColumns[i]
      if (col.name) colByKey.set(col.name, col)
      colByKey.set(col.id, col)
    }
    const mappedCols = (hasHeader ? headers : writableColumns.map((c) => c.name)).map((header, idx) => {
      const trimmed = header.trim()
      return colByKey.get(trimmed) ?? writableColumns[idx]
    })
    const out: Record<string, unknown>[] = []
    for (const cells of dataRows) {
      const obj: Record<string, unknown> = {}
      let hasAny = false
      for (let idx = 0; idx < cells.length; idx += 1) {
        const col = mappedCols[idx]
        if (!col) continue
        const coerced = coerceImportedCellValue(col, cells[idx])
        if (coerced !== undefined) {
          obj[col.id] = coerced
          hasAny = true
        }
      }
      if (hasAny) out.push(obj)
    }
    return out
  }, [parsedMatrix, hasHeader, writableColumns])

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const text = await file.text()
    // Keep large file buffers out of the controlled <textarea> DOM so 10MB+ CSVs stay responsive.
    if (text.length > 128 * 1024) {
      setLoadedFile({ name: file.name, text })
      setRawText('')
    } else {
      setLoadedFile(null)
      setRawText(text)
    }
    setError(null)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (previewRows.length === 0) {
      setError('未识别到可导入的数据行，请检查粘贴内容。')
      return
    }
    setBusy(true)
    setError(null)
    setProgress({
      importedRows: 0,
      totalRows: previewRows.length,
      batchIndex: 1,
      totalBatches: Math.max(1, Math.ceil(previewRows.length / CSV_IMPORT_MAX_ROWS_PER_BATCH)),
    })
    try {
      await onImportRows(previewRows, (nextProgress) => setProgress(nextProgress))
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const progressText = progress
    ? `正在导入 ${progress.importedRows.toLocaleString('en-US')} / ${progress.totalRows.toLocaleString('en-US')} 行…`
    : '导入中…'

  return (
    <Modal title="导入 CSV / 粘贴表格数据" wide close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <CheckboxControl checked={hasHeader} disabled={busy} onChange={(event) => setHasHeader(event.target.checked)}>
            首行为列名（按列名自动匹配，未匹配按顺序对应）
          </CheckboxControl>
          <label className="button button-quiet button-sm" style={{ cursor: busy ? 'not-allowed' : 'pointer' }}>
            <Upload size={13} aria-hidden="true" />
            <span>选择 CSV 文件</span>
            <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden disabled={busy} onChange={(event) => void handleFile(event)} />
          </label>
        </div>

        {loadedFile ? (
          <div className="data-table-banner" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span>已加载文件 <strong>{loadedFile.name}</strong>（{previewRows.length.toLocaleString('en-US')} 行，大文件模式已跳过文本框渲染以防卡顿）</span>
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setLoadedFile(null)}>清除文件</Button>
          </div>
        ) : (
          <FormField label="CSV 或 TSV 内容（可直接从 Excel / 飞书表格复制粘贴）" htmlFor={fieldId}>
            <textarea
              id={fieldId}
              className="table-drawer-textarea table-drawer-json"
              rows={8}
              placeholder={writableColumns.map((col) => col.name).join(',')}
              value={rawText}
              disabled={busy}
              onChange={(event) => {
                setRawText(event.target.value)
                setError(null)
              }}
            />
          </FormField>
        )}

        {busy && progress ? (
          <p className="muted-note" role="status" aria-live="polite">
            {progressText}
            {progress.totalBatches > 1 ? `（第 ${progress.batchIndex}/${progress.totalBatches} 批）` : ''}
          </p>
        ) : (
          <p className="muted-note">
            预计导入 <strong>{previewRows.length.toLocaleString('en-US')}</strong> 行数据
            {previewRows.length > CSV_IMPORT_MAX_ROWS_PER_BATCH ? '（将分批顺序导入）' : ''}。
          </p>
        )}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || previewRows.length === 0}>
            {busy ? progressText : `导入 ${previewRows.length.toLocaleString('en-US')} 行`}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
