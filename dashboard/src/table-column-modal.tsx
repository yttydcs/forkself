import { useEffect, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { PlatformApi } from './api'
import {
  TABLE_OPTION_COLORS,
  addableTableColumnTypes,
  columnSupportsUnique,
  tableColumnTypeLabels,
  tableNumberFormatLabels,
} from './table-contract'
import type {
  CreateTableInput,
  TableColumn,
  TableColumnConfig,
  TableColumnInput,
  TableColumnType,
  TableNumberFormat,
  TableScope,
  TableSelectOption,
  TableSummary,
} from './table-contract'
import { Button, Modal, Notice } from './ui'
import { CheckboxControl, FormField } from './form-controls'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { errorMessage } from './use-platform'

type InitialColumnDraft = {
  key: string
  name: string
  type: Exclude<TableColumnType, 'primary_text'>
}

const addableTypeOptions: ChoiceOption<Exclude<TableColumnType, 'primary_text'>>[] = addableTableColumnTypes.map((type) => ({
  value: type,
  label: tableColumnTypeLabels[type],
}))

const numberFormatOptions: ChoiceOption<TableNumberFormat>[] = [
  { value: 'number', label: tableNumberFormatLabels.number },
  { value: 'percent', label: tableNumberFormatLabels.percent },
  { value: 'currency', label: tableNumberFormatLabels.currency },
]

export function CreateTableModal({
  api,
  scope,
  projectId,
  scopeLabel,
  onClose,
  onCreated,
}: {
  api: PlatformApi
  scope: TableScope
  projectId?: string
  scopeLabel: string
  onClose: () => void
  onCreated: (table: TableSummary) => void
}) {
  const formId = useId()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [primaryColumnName, setPrimaryColumnName] = useState('名称')
  const [extraColumns, setExtraColumns] = useState<InitialColumnDraft[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const simpleInitTypeOptions = useMemo(
    () => addableTypeOptions.filter((opt) => opt.value !== 'relation' && opt.value !== 'lookup'),
    [],
  )

  function addExtraColumn() {
    setExtraColumns((current) => [
      ...current,
      { key: `init-${Date.now()}-${current.length}`, name: '', type: 'text' },
    ])
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请填写表格名称。')
      return
    }
    const cols: NonNullable<CreateTableInput['columns']> = []
    for (const draft of extraColumns) {
      const colName = draft.name.trim()
      if (!colName) continue
      cols.push({ name: colName, type: draft.type })
    }
    setBusy(true)
    setError(null)
    try {
      const payload: CreateTableInput = {
        scope,
        ...(scope === 'project' && projectId ? { projectId } : {}),
        name: trimmedName,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(primaryColumnName.trim() ? { primaryColumnName: primaryColumnName.trim() } : {}),
        ...(cols.length > 0 ? { columns: cols } : {}),
      }
      const result = await api.createTable(payload)
      onCreated(result.table)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`新建数据表格 · ${scopeLabel}`} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <FormField label="表格名称" htmlFor={`${formId}-name`} required>
          <input
            id={`${formId}-name`}
            autoFocus
            required
            maxLength={120}
            disabled={busy}
            placeholder="例如：客户清单、需求追踪"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
        </FormField>
        <FormField label="说明" htmlFor={`${formId}-desc`}>
          <input
            id={`${formId}-desc`}
            maxLength={240}
            disabled={busy}
            placeholder="可选，简述表格用途"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </FormField>
        <FormField label="主列名称" htmlFor={`${formId}-primary`} hint="首列固定为主标题文本，用于跨表关联展示">
          <input
            id={`${formId}-primary`}
            maxLength={80}
            disabled={busy}
            placeholder="名称"
            value={primaryColumnName}
            onChange={(event) => setPrimaryColumnName(event.target.value)}
          />
        </FormField>
        <FormField label="初始附加列（可选）">
          <div className="table-init-columns">
            {extraColumns.map((col, idx) => (
              <div className="table-init-col-row" key={col.key}>
                <input
                  aria-label={`附加列 ${idx + 1} 名称`}
                  placeholder="列名，例如：状态"
                  value={col.name}
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.target.value
                    setExtraColumns((list) => list.map((item) => (item.key === col.key ? { ...item, name: value } : item)))
                  }}
                />
                <SelectControl
                  label={`附加列 ${idx + 1} 类型`}
                  compact
                  value={col.type}
                  options={simpleInitTypeOptions}
                  disabled={busy}
                  onChange={(nextType) => {
                    setExtraColumns((list) => list.map((item) => (item.key === col.key ? { ...item, type: nextType } : item)))
                  }}
                />
                <Button
                  variant="quiet"
                  size="sm"
                  className="icon-button"
                  aria-label={`移除附加列 ${idx + 1}`}
                  disabled={busy}
                  onClick={() => setExtraColumns((list) => list.filter((item) => item.key !== col.key))}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
            <div>
              <Button variant="quiet" size="sm" disabled={busy} onClick={addExtraColumn}>
                <Plus size={14} />添加初始列
              </Button>
            </div>
          </div>
        </FormField>
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy ? '创建中…' : '创建表格'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function TableColumnModal({
  api,
  table,
  existingColumn,
  insertOrd,
  availableTables,
  initialNumberFormat = 'number',
  onClose,
  onSaved,
}: {
  api: PlatformApi
  table: TableSummary
  existingColumn?: TableColumn
  insertOrd?: number
  availableTables: readonly TableSummary[]
  initialNumberFormat?: TableNumberFormat
  onClose: () => void
  onSaved: (result: { table: TableSummary; column?: TableColumn; numberFormat?: TableNumberFormat }) => void
}) {
  const formId = useId()
  const isEdit = Boolean(existingColumn)
  const isPrimary = Boolean(existingColumn && existingColumn.id === table.primaryColId)

  const [name, setName] = useState(existingColumn?.name ?? '')
  const [type, setType] = useState<TableColumnType>(existingColumn?.type ?? 'text')
  const [unique, setUnique] = useState(existingColumn?.unique ?? false)
  const [numberFormat, setNumberFormat] = useState<TableNumberFormat>(initialNumberFormat)
  const [options, setOptions] = useState<Array<{ key: string; id: string; label: string; color: string }>>(() =>
    (existingColumn?.config.options ?? []).map((opt, idx) => ({
      key: `opt-${idx}-${opt.id}`,
      id: opt.id,
      label: opt.label,
      color: opt.color || 'slate',
    })),
  )
  const [allowAutoCreate, setAllowAutoCreate] = useState(Boolean(existingColumn?.config.allowAutoCreate))
  const [targetTableId, setTargetTableId] = useState(existingColumn?.config.targetTableId ?? '')
  const [relationColId, setRelationColId] = useState(existingColumn?.config.relationColId ?? '')
  const [targetColumnId, setTargetColumnId] = useState(existingColumn?.config.targetColumnId ?? '')
  const [targetTableColumns, setTargetTableColumns] = useState<TableColumn[]>([])
  const [loadingTargetCols, setLoadingTargetCols] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const relationColumns = useMemo(
    () => table.columns.filter((col) => col.type === 'relation' && col.id !== existingColumn?.id && col.config.targetTableId),
    [table.columns, existingColumn?.id],
  )

  const selectedRelationCol = useMemo(
    () => relationColumns.find((col) => col.id === relationColId),
    [relationColumns, relationColId],
  )

  const lookupTargetTableId = type === 'lookup' ? selectedRelationCol?.config.targetTableId : undefined

  useEffect(() => {
    if (!lookupTargetTableId) {
      setTargetTableColumns([])
      return
    }
    const localTarget = availableTables.find((item) => item.id === lookupTargetTableId)
    if (localTarget && localTarget.columns.length > 0) {
      setTargetTableColumns(localTarget.columns.filter((col) => col.type !== 'relation' && col.type !== 'lookup'))
    }
    const controller = new AbortController()
    setLoadingTargetCols(true)
    void api.table(lookupTargetTableId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setTargetTableColumns(res.table.columns.filter((col) => col.type !== 'relation' && col.type !== 'lookup'))
      })
      .catch(() => {
        // Keep local columns if available.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTargetCols(false)
      })
    return () => controller.abort()
  }, [api, lookupTargetTableId, availableTables])

  const targetTableOptions = useMemo<ChoiceOption<string>[]>(
    () =>
      availableTables.map((item) => ({
        value: item.id,
        label: item.id === table.id ? `${item.name}（当前表）` : item.name,
      })),
    [availableTables, table.id],
  )

  const relationColOptions = useMemo<ChoiceOption<string>[]>(
    () => relationColumns.map((col) => ({ value: col.id, label: col.name })),
    [relationColumns],
  )

  const targetColOptions = useMemo<ChoiceOption<string>[]>(
    () => targetTableColumns.map((col) => ({ value: col.id, label: `${col.name}（${tableColumnTypeLabels[col.type]}）` })),
    [targetTableColumns],
  )

  function addOption() {
    const colorIndex = options.length % TABLE_OPTION_COLORS.length
    setOptions((current) => [
      ...current,
      {
        key: `opt-new-${Date.now()}-${current.length}`,
        id: '',
        label: '',
        color: TABLE_OPTION_COLORS[colorIndex].id,
      },
    ])
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('请填写列名称。')
      return
    }

    const config: TableColumnConfig = {}
    if (type === 'single_select' || type === 'multi_select') {
      const cleaned: TableSelectOption[] = []
      const seenLabels = new Set<string>()
      for (const opt of options) {
        const label = opt.label.trim()
        if (!label) continue
        if (seenLabels.has(label)) {
          setError(`选项「${label}」重复，请修改名称。`)
          return
        }
        seenLabels.add(label)
        cleaned.push({
          id: opt.id,
          label,
          ...(opt.color ? { color: opt.color } : {}),
        })
      }
      config.options = cleaned
      if (allowAutoCreate) config.allowAutoCreate = true
    } else if (type === 'relation') {
      if (!targetTableId) {
        setError('请选择关联的目标数据表格。')
        return
      }
      config.targetTableId = targetTableId
    } else if (type === 'lookup') {
      if (!relationColId) {
        setError('请先选择来源关联列。')
        return
      }
      if (!targetColumnId) {
        setError('请选择目标表中的查找列。')
        return
      }
      config.relationColId = relationColId
      config.targetColumnId = targetColumnId
    }

    const effectiveUnique = columnSupportsUnique(type) ? unique : false
    const payload: TableColumnInput = {
      name: trimmedName,
      ...(!isPrimary ? { type } : {}),
      ...(insertOrd !== undefined && !isEdit ? { ord: insertOrd } : {}),
      unique: effectiveUnique,
      ...(Object.keys(config).length > 0 || type === 'single_select' || type === 'multi_select' ? { config } : {}),
    }

    setBusy(true)
    setError(null)
    try {
      const res = existingColumn
        ? await api.updateTableColumn(table.id, existingColumn.id, payload)
        : await api.createTableColumn(table.id, payload)
      onSaved({
        table: res.table,
        column: res.column,
        ...(type === 'number' ? { numberFormat } : {}),
      })
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={isEdit ? `编辑列 · ${existingColumn?.name}` : '添加列'} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <FormField label="列名称" htmlFor={`${formId}-name`} required>
          <input
            id={`${formId}-name`}
            autoFocus
            required
            maxLength={120}
            disabled={busy}
            placeholder="例如：负责人、预算、关联项目"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        <FormField label="列类型" required>
          {isPrimary ? (
            <input readOnly value={tableColumnTypeLabels.primary_text} aria-label="主列类型" />
          ) : (
            <SelectControl
              label="列类型"
              value={type as Exclude<TableColumnType, 'primary_text'>}
              options={addableTypeOptions}
              disabled={busy}
              onChange={(nextType) => {
                setType(nextType)
                if (!columnSupportsUnique(nextType)) setUnique(false)
                setError(null)
              }}
            />
          )}
        </FormField>

        {type === 'number' ? (
          <FormField label="数字显示格式">
            <SelectControl
              label="数字显示格式"
              value={numberFormat}
              options={numberFormatOptions}
              disabled={busy}
              onChange={setNumberFormat}
            />
          </FormField>
        ) : null}

        {type === 'single_select' || type === 'multi_select' ? (
          <FormField label="可选项列表">
            <div className="table-options-editor">
              {options.map((opt, idx) => (
                <div className="table-option-edit-row" key={opt.key}>
                  <input
                    aria-label={`选项 ${idx + 1} 名称`}
                    placeholder={`选项 ${idx + 1}`}
                    value={opt.label}
                    disabled={busy}
                    onChange={(event) => {
                      const val = event.target.value
                      setOptions((list) => list.map((item) => (item.key === opt.key ? { ...item, label: val } : item)))
                    }}
                  />
                  <div className="table-color-dots" role="group" aria-label={`选项 ${idx + 1} 颜色`}>
                    {TABLE_OPTION_COLORS.map((color) => (
                      <button
                        key={color.id}
                        type="button"
                        className={`table-color-dot${opt.color === color.id ? ' is-active' : ''}`}
                        aria-label={color.label}
                        aria-pressed={opt.color === color.id}
                        style={{ background: color.fg }}
                        disabled={busy}
                        onClick={() => {
                          setOptions((list) => list.map((item) => (item.key === opt.key ? { ...item, color: color.id } : item)))
                        }}
                      />
                    ))}
                  </div>
                  <Button
                    variant="quiet"
                    size="sm"
                    className="icon-button"
                    aria-label={`删除选项 ${idx + 1}`}
                    disabled={busy}
                    onClick={() => setOptions((list) => list.filter((item) => item.key !== opt.key))}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
              ))}
              <div>
                <Button variant="quiet" size="sm" disabled={busy} onClick={addOption}>
                  <Plus size={14} />新增选项
                </Button>
              </div>
              <CheckboxControl
                checked={allowAutoCreate}
                disabled={busy}
                onChange={(event) => setAllowAutoCreate(event.target.checked)}
              >
                写入新值时自动创建选项
              </CheckboxControl>
            </div>
          </FormField>
        ) : null}

        {type === 'relation' ? (
          <FormField label="关联目标表" required hint="选择同一工作台内你有权访问的数据表格">
            {targetTableOptions.length > 0 ? (
              <SelectControl
                label="关联目标表"
                placeholder="选择目标表格…"
                value={targetTableId}
                options={targetTableOptions}
                disabled={busy}
                onChange={(nextId) => {
                  setTargetTableId(nextId)
                  setError(null)
                }}
              />
            ) : (
              <Notice tone="info">暂无可关联的数据表格。</Notice>
            )}
          </FormField>
        ) : null}

        {type === 'lookup' ? (
          <>
            <FormField label="来源关联列" required hint="需先在本表添加一个关联记录列">
              {relationColOptions.length > 0 ? (
                <SelectControl
                  label="来源关联列"
                  placeholder="选择本表的关联列…"
                  value={relationColId}
                  options={relationColOptions}
                  disabled={busy}
                  onChange={(nextId) => {
                    setRelationColId(nextId)
                    setTargetColumnId('')
                    setError(null)
                  }}
                />
              ) : (
                <Notice tone="info">本表尚无关联记录列，请先添加一个「关联记录」列。</Notice>
              )}
            </FormField>
            {relationColId ? (
              <FormField label="查找目标列" required>
                {loadingTargetCols && targetColOptions.length === 0 ? (
                  <p className="muted-note" role="status">正在加载目标表列定义…</p>
                ) : targetColOptions.length > 0 ? (
                  <SelectControl
                    label="查找目标列"
                    placeholder="选择要引用的目标列…"
                    value={targetColumnId}
                    options={targetColOptions}
                    disabled={busy}
                    onChange={(nextId) => {
                      setTargetColumnId(nextId)
                      setError(null)
                    }}
                  />
                ) : (
                  <Notice tone="info">目标表暂无可查找的非关联列。</Notice>
                )}
              </FormField>
            ) : null}
          </>
        ) : null}

        {columnSupportsUnique(type) ? (
          <CheckboxControl
            checked={unique}
            disabled={busy}
            onChange={(event) => setUnique(event.target.checked)}
          >
            启用唯一约束（不允许重复值）
          </CheckboxControl>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy ? '保存中…' : isEdit ? '保存列设置' : '添加列'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
