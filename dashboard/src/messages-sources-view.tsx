import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bell,
  GitBranch,
  Menu,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { FormField, SwitchControl } from './form-controls'
import { Input, UIButton } from '@/components/ui'
import type {
  CreateEventSubscriptionInput,
  EventDelivery,
  EventSeverity,
  EventSource,
  EventSubscription,
  EventTableColumnMapping,
  EventTableWriteMode,
  EventTargetKind,
  MessageChannel,
  MessageRoute,
  PlatformEvent,
} from './message-contract'
import {
  channelProviderLabels,
  eventDeliveryStatusLabels,
  eventSeverities,
  eventSeverityLabels,
  eventSourceKindLabels,
  eventTargetKindLabels,
} from './message-contract'
import { DeliveryClassBadge, ProviderIcon, StatusDot, TargetIcon, formatScopeBadge } from './messages-icons'
import { MessagesTraceDrawer } from './messages-trace-drawer'
import type { ScriptSummary } from './script-contract'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import type { TableColumn, TableSummary } from './table-contract'
import { useToast } from './toast'
import type { Project, Session } from './types'
import { Button, ConfirmDialog, Modal, Notice, time } from './ui'
import { errorMessage } from './use-platform'

function AddSubscriptionModal({
  api,
  source,
  sessions,
  scripts,
  tables,
  outboundChannels,
  onClose,
  onCreated,
  onStandardTableCreated,
}: {
  api: PlatformApi
  source: EventSource
  sessions: readonly Session[]
  scripts: readonly ScriptSummary[]
  tables: readonly TableSummary[]
  outboundChannels: readonly MessageChannel[]
  onClose: () => void
  onCreated: (sub: EventSubscription) => void
  onStandardTableCreated: (res: { table: TableSummary; subscription: EventSubscription }) => void
}) {
  const formId = useId()
  const [targetKind, setTargetKind] = useState<EventTargetKind>('session')
  const [targetId, setTargetId] = useState('')
  const [name, setName] = useState('')
  const [tableStrategy, setTableStrategy] = useState<'standard' | 'existing'>('standard')
  const [tableMode, setTableMode] = useState<EventTableWriteMode>('append')
  const [upsertKeyColumn, setUpsertKeyColumn] = useState('')
  const [selectedTableColumns, setSelectedTableColumns] = useState<TableColumn[]>([])
  const [mappings, setMappings] = useState<Array<{ key: string; columnId: string; jsonPath: string; relationKeyColumn: string }>>([])
  const [messageTemplate, setMessageTemplate] = useState('【{{source}}】{{summary}}')
  const [channelTo, setChannelTo] = useState('')
  const [keyword, setKeyword] = useState('')
  const [fieldPath, setFieldPath] = useState('')
  const [equalsValue, setEqualsValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (targetKind !== 'table' || tableStrategy !== 'existing' || !targetId) {
      setSelectedTableColumns([])
      return
    }
    const local = tables.find((t) => t.id === targetId)
    if (local && local.columns.length > 0) setSelectedTableColumns(local.columns)
    const controller = new AbortController()
    void api.table(targetId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setSelectedTableColumns(res.table.columns)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [api, targetKind, tableStrategy, targetId, tables])

  const sessionOptions = useMemo<ChoiceOption<string>[]>(
    () => sessions.filter((s) => !s.archivedAt).map((s) => ({ value: s.id, label: s.title, description: s.cwd })),
    [sessions],
  )
  const scriptOptions = useMemo<ChoiceOption<string>[]>(
    () => scripts.map((s) => ({ value: s.id, label: s.name, description: s.description || s.runtime })),
    [scripts],
  )
  const tableOptions = useMemo<ChoiceOption<string>[]>(
    () => tables.map((t) => ({ value: t.id, label: t.name, description: t.scope === 'personal' ? '个人表格' : '项目表格' })),
    [tables],
  )
  const channelOptions = useMemo<ChoiceOption<string>[]>(
    () => outboundChannels.map((c) => ({ value: c.id, label: c.name, description: channelProviderLabels[c.provider] })),
    [outboundChannels],
  )
  const uniqueColumnOptions = useMemo<ChoiceOption<string>[]>(
    () => selectedTableColumns.filter((col) => col.unique || col.type === 'primary_text').map((col) => ({ value: col.id, label: col.name })),
    [selectedTableColumns],
  )
  const writableColumns = useMemo(
    () => selectedTableColumns.filter((col) => col.type !== 'lookup'),
    [selectedTableColumns],
  )

  async function handleOneClickStandardTable() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.createStandardMessageTable(source.id)
      onStandardTableCreated(res)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (targetKind === 'table' && tableStrategy === 'standard') {
      await handleOneClickStandardTable()
      return
    }
    if (!targetId) {
      setError(`请选择目标${eventTargetKindLabels[targetKind]}。`)
      return
    }
    if (targetKind === 'table' && tableMode === 'upsert' && !upsertKeyColumn) {
      setError('Upsert 模式必须选择用于去重匹配的唯一列。')
      return
    }

    const filter =
      keyword.trim() || fieldPath.trim()
        ? {
            ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
            ...(fieldPath.trim() ? { fieldPath: fieldPath.trim(), equalsValue: equalsValue.trim() } : {}),
          }
        : undefined

    const columnMappings: EventTableColumnMapping[] = mappings
      .filter((m) => m.columnId && m.jsonPath.trim())
      .map((m) => ({
        columnId: m.columnId,
        jsonPath: m.jsonPath.trim(),
        ...(m.relationKeyColumn.trim() ? { relationKeyColumn: m.relationKeyColumn.trim() } : {}),
      }))

    const payload: CreateEventSubscriptionInput = {
      ...(name.trim() ? { name: name.trim() } : {}),
      enabled: true,
      targetKind,
      targetId,
      ...(filter ? { filter } : {}),
      ...(targetKind === 'table'
        ? {
            tableMode,
            ...(tableMode === 'upsert' && upsertKeyColumn ? { upsertKeyColumn } : {}),
            ...(columnMappings.length > 0 ? { columnMappings } : {}),
          }
        : {}),
      ...(targetKind === 'channel' && messageTemplate.trim() ? { messageTemplate: messageTemplate.trim() } : {}),
      ...(targetKind === 'channel' && channelTo.trim() ? { targetConfig: { to: channelTo.trim() } } : {}),
    }

    setBusy(true)
    setError(null)
    try {
      const res = await api.createEventSubscription(source.id, payload)
      onCreated(res.subscription)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`添加订阅 · ${source.name}`} wide close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <FormField label="订阅目标类型" required>
          <div className="segment-control" role="group" aria-label="订阅目标类型">
            {(['session', 'script', 'table', 'channel'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className={targetKind === kind ? 'is-active' : undefined}
                aria-pressed={targetKind === kind}
                disabled={busy}
                onClick={() => {
                  setTargetKind(kind)
                  setTargetId('')
                  setError(null)
                }}
              >
                <TargetIcon kind={kind} size={13} />
                <span>{eventTargetKindLabels[kind]}</span>
              </button>
            ))}
          </div>
        </FormField>

        {targetKind === 'session' ? (
          <FormField label="目标会话" required>
            {sessionOptions.length > 0 ? (
              <SelectControl label="目标会话" placeholder="选择要唤醒的会话…" value={targetId} options={sessionOptions} disabled={busy} onChange={setTargetId} />
            ) : (
              <Notice tone="info">暂无活跃会话可供唤醒。</Notice>
            )}
          </FormField>
        ) : null}

        {targetKind === 'script' ? (
          <FormField label="目标托管脚本" required>
            {scriptOptions.length > 0 ? (
              <SelectControl label="目标托管脚本" placeholder="选择要执行的脚本…" value={targetId} options={scriptOptions} disabled={busy} onChange={setTargetId} />
            ) : (
              <Notice tone="info">暂无可用脚本，请先在「脚本」模块创建。</Notice>
            )}
          </FormField>
        ) : null}

        {targetKind === 'table' ? (
          <>
            <FormField label="入库方式">
              <div className="segment-control" role="group" aria-label="数据表格入库方式">
                <button
                  type="button"
                  className={tableStrategy === 'standard' ? 'is-active' : undefined}
                  aria-pressed={tableStrategy === 'standard'}
                  disabled={busy}
                  onClick={() => { setTableStrategy('standard'); setError(null) }}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>一键新建并存入标准消息表</span>
                </button>
                <button
                  type="button"
                  className={tableStrategy === 'existing' ? 'is-active' : undefined}
                  aria-pressed={tableStrategy === 'existing'}
                  disabled={busy}
                  onClick={() => { setTableStrategy('existing'); setError(null) }}
                >
                  <Table2 size={13} aria-hidden="true" />
                  <span>映射到已有数据表格</span>
                </button>
              </div>
            </FormField>

            {tableStrategy === 'standard' ? (
              <Notice tone="info">
                自动在当前空间创建含「消息摘要 / 发送者 / 来源渠道 / 时间 / 原始 JSON」的标准消息表，并立即绑定实时入库订阅。
              </Notice>
            ) : (
              <>
                <div className="messages-form-grid">
                  <FormField label="目标数据表格" required>
                    {tableOptions.length > 0 ? (
                      <SelectControl
                        label="目标数据表格"
                        placeholder="选择已有数据表格…"
                        value={targetId}
                        options={tableOptions}
                        disabled={busy}
                        onChange={(next) => {
                          setTargetId(next)
                          setUpsertKeyColumn('')
                          setMappings([])
                        }}
                      />
                    ) : (
                      <Notice tone="info">暂无已有数据表格，可使用「一键新建标准消息表」。</Notice>
                    )}
                  </FormField>
                  <FormField label="写入模式">
                    <div className="segment-control" role="group" aria-label="写入模式">
                      <button
                        type="button"
                        className={tableMode === 'append' ? 'is-active' : undefined}
                        aria-pressed={tableMode === 'append'}
                        disabled={busy}
                        onClick={() => setTableMode('append')}
                      >
                        追加 (append)
                      </button>
                      <button
                        type="button"
                        className={tableMode === 'upsert' ? 'is-active' : undefined}
                        aria-pressed={tableMode === 'upsert'}
                        disabled={busy}
                        onClick={() => setTableMode('upsert')}
                      >
                        去重更新 (upsert)
                      </button>
                    </div>
                  </FormField>
                </div>

                {tableMode === 'upsert' && targetId ? (
                  <FormField label="唯一匹配列 (Upsert Key)" required>
                    <SelectControl
                      label="唯一匹配列"
                      placeholder="选择唯一列…"
                      value={upsertKeyColumn}
                      options={uniqueColumnOptions}
                      disabled={busy}
                      onChange={setUpsertKeyColumn}
                    />
                  </FormField>
                ) : null}

                {targetId && writableColumns.length > 0 ? (
                  <FormField label="字段 JSON-Path 映射（可选）" hint="例如将 $.payload.orderId 映射到表格列，关联列可填写目标表匹配键">
                    <div className="messages-mapping-rows">
                      {mappings.map((row, idx) => {
                        const col = writableColumns.find((c) => c.id === row.columnId)
                        return (
                          <div className="messages-mapping-row" key={row.key}>
                            <select
                              aria-label={`映射 ${idx + 1} 目标列`}
                              value={row.columnId}
                              disabled={busy}
                              onChange={(event) =>
                                setMappings((list) => list.map((m) => (m.key === row.key ? { ...m, columnId: event.target.value } : m)))
                              }
                            >
                              {writableColumns.map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                            <input
                              aria-label={`映射 ${idx + 1} JSON 路径`}
                              className="mono"
                              placeholder="$.payload.title"
                              value={row.jsonPath}
                              disabled={busy}
                              onChange={(event) =>
                                setMappings((list) => list.map((m) => (m.key === row.key ? { ...m, jsonPath: event.target.value } : m)))
                              }
                            />
                            <input
                              aria-label={`映射 ${idx + 1} 关联键列`}
                              placeholder={col?.type === 'relation' ? '目标表匹配列名' : '关联键（仅关联列）'}
                              value={row.relationKeyColumn}
                              disabled={busy || col?.type !== 'relation'}
                              onChange={(event) =>
                                setMappings((list) => list.map((m) => (m.key === row.key ? { ...m, relationKeyColumn: event.target.value } : m)))
                              }
                            />
                            <Button
                              variant="quiet"
                              size="sm"
                              className="icon-button"
                              aria-label={`移除映射 ${idx + 1}`}
                              disabled={busy}
                              onClick={() => setMappings((list) => list.filter((m) => m.key !== row.key))}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </div>
                        )
                      })}
                      <div>
                        <Button
                          variant="quiet"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            setMappings((list) => [
                              ...list,
                              {
                                key: `map-${Date.now()}-${list.length}`,
                                columnId: writableColumns[0]?.id ?? '',
                                jsonPath: '$.summary',
                                relationKeyColumn: '',
                              },
                            ])
                          }
                        >
                          <Plus size={13} />添加列映射
                        </Button>
                      </div>
                    </div>
                  </FormField>
                ) : null}
              </>
            )}
          </>
        ) : null}

        {targetKind === 'channel' ? (
          <>
            <FormField label="目标发送渠道" required>
              {channelOptions.length > 0 ? (
                <SelectControl label="目标发送渠道" placeholder="选择启用了发送的渠道…" value={targetId} options={channelOptions} disabled={busy} onChange={(value) => {
                  setTargetId(value)
                  setChannelTo('')
                }} />
              ) : (
                <Notice tone="info">暂无启用了「发送消息」的渠道，请先在「收发渠道」创建或开启发送。</Notice>
              )}
            </FormField>
            <FormField label="接收目标覆盖 (可选)" htmlFor={`${formId}-channel-to`} hint="留空时使用渠道默认目标">
              <input
                id={`${formId}-channel-to`}
                type="text"
                value={channelTo}
                disabled={busy}
                onChange={(event) => setChannelTo(event.target.value)}
              />
            </FormField>
            <FormField label="消息模板（可选）" htmlFor={`${formId}-tpl`} hint="支持 {{source}}、{{summary}}、{{sender}} 占位符">
              <textarea
                id={`${formId}-tpl`}
                className="table-drawer-textarea"
                rows={3}
                value={messageTemplate}
                disabled={busy}
                onChange={(event) => setMessageTemplate(event.target.value)}
              />
            </FormField>
          </>
        ) : null}

        {!(targetKind === 'table' && tableStrategy === 'standard') ? (
          <>
            <FormField label="订阅备注名称（可选）" htmlFor={`${formId}-subname`}>
              <input
                id={`${formId}-subname`}
                placeholder="例如：仅转发严重告警"
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>

            <div className="messages-form-grid">
              <FormField label="关键词过滤（可选）" htmlFor={`${formId}-kw`}>
                <input
                  id={`${formId}-kw`}
                  placeholder="摘要或内容包含此关键词时触发"
                  value={keyword}
                  disabled={busy}
                  onChange={(event) => setKeyword(event.target.value)}
                />
              </FormField>
              <FormField label="JSON 字段等值匹配（可选）" htmlFor={`${formId}-fp`}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    id={`${formId}-fp`}
                    aria-label="过滤 JSON 字段路径"
                    className="mono"
                    placeholder="$.level"
                    value={fieldPath}
                    disabled={busy}
                    onChange={(event) => setFieldPath(event.target.value)}
                  />
                  <input
                    aria-label="过滤等值目标"
                    placeholder="error"
                    value={equalsValue}
                    disabled={busy}
                    onChange={(event) => setEqualsValue(event.target.value)}
                  />
                </div>
              </FormField>
            </div>
          </>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy
              ? '处理中…'
              : targetKind === 'table' && tableStrategy === 'standard'
                ? '一键新建标准消息表'
                : '添加订阅'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function EmitTestEventModal({
  api,
  source,
  onClose,
  onEmitted,
}: {
  api: PlatformApi
  source: EventSource
  onClose: () => void
  onEmitted: (event: PlatformEvent) => void
}) {
  const formId = useId()
  const [summary, setSummary] = useState('')
  const [sender, setSender] = useState('dashboard-test')
  const [severity, setSeverity] = useState<EventSeverity | ''>('')
  const [payloadText, setPayloadText] = useState('{\n  "level": "info",\n  "message": "hello"\n}')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!summary.trim()) {
      setError('请填写事件摘要。')
      return
    }
    let payload: unknown = {}
    if (payloadText.trim()) {
      try {
        payload = JSON.parse(payloadText)
      } catch {
        setError('Payload 必须为合法 JSON。')
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.emitEvent(source.id, {
        summary: summary.trim(),
        ...(sender.trim() ? { sender: sender.trim() } : {}),
        ...(severity ? { severity } : {}),
        payload,
      })
      onEmitted(res.event)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`发送测试事件 · ${source.name}`} close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <FormField label="事件摘要" htmlFor={`${formId}-summary`} required>
          <input
            id={`${formId}-summary`}
            autoFocus
            required
            placeholder="例如：构建失败 #1024"
            value={summary}
            disabled={busy}
            onChange={(event) => { setSummary(event.target.value); setError(null) }}
          />
        </FormField>
        <FormField label="发送者" htmlFor={`${formId}-sender`}>
          <input
            id={`${formId}-sender`}
            value={sender}
            disabled={busy}
            onChange={(event) => setSender(event.target.value)}
          />
        </FormField>
        <FormField label="严重度级别（可选）">
          <div className="msg-severity-bar" role="group" aria-label="测试事件严重度">
            <button
              type="button"
              className={`msg-severity-pill${severity === '' ? ' is-active' : ''}`}
              aria-pressed={severity === ''}
              disabled={busy}
              onClick={() => setSeverity('')}
            >
              不指定
            </button>
            {eventSeverities.map((sev) => (
              <button
                key={sev}
                type="button"
                className={`msg-severity-pill is-${sev}${severity === sev ? ' is-active' : ''}`}
                aria-pressed={severity === sev}
                disabled={busy}
                onClick={() => setSeverity(sev)}
              >
                {eventSeverityLabels[sev]}
              </button>
            ))}
          </div>
        </FormField>
        <FormField label="JSON Payload" htmlFor={`${formId}-payload`}>
          <textarea
            id={`${formId}-payload`}
            className="table-drawer-textarea table-drawer-json"
            rows={5}
            value={payloadText}
            disabled={busy}
            onChange={(event) => { setPayloadText(event.target.value); setError(null) }}
          />
        </FormField>
        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || !summary.trim()}>
            <Zap size={14} />{busy ? '发送中…' : '发送测试事件'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

type Props = {
  api: PlatformApi
  active: boolean
  sourceId?: string
  sources: readonly EventSource[]
  routes: readonly MessageRoute[]
  channels: readonly MessageChannel[]
  scripts: readonly ScriptSummary[]
  projects: readonly Project[]
  sessions: readonly Session[]
  tables: readonly TableSummary[]
  loading: boolean
  loadError: string | null
  onRefresh: () => void
  onOpenDrawer?: () => void
  onSelectSource: (sourceId?: string) => void
  onSelectRoute: (routeId: string) => void
  onTablesChanged?: () => void
  onSubscriptionsChanged?: () => void
  onSourcesMutated: (next: { created?: EventSource; deletedId?: string }) => void
}

export function MessagesSourcesView({
  api,
  active,
  sourceId,
  sources,
  routes,
  channels,
  scripts,
  projects,
  sessions,
  tables,
  loading,
  loadError,
  onRefresh,
  onOpenDrawer,
  onSelectSource,
  onSelectRoute,
  onTablesChanged,
  onSubscriptionsChanged,
  onSourcesMutated,
}: Props) {
  const toast = useToast()
  const tabId = useId()
  const createFormId = useId()

  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const selectedSource = sourceId ? sources.find((s) => s.id === sourceId) ?? null : null
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const writableProjects = useMemo(
    () => projects.filter((p) => ['owner', 'admin', 'editor'].includes(p.myRole)),
    [projects],
  )
  const scopeOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      ...(isSiteAdmin ? [{ value: 'system', label: '系统全局事件源' }] : []),
      { value: 'personal', label: '个人事件源' },
      ...writableProjects.map((p) => ({ value: `project:${p.id}`, label: `项目 · ${p.name}` })),
    ],
    [isSiteAdmin, writableProjects],
  )
  const outboundChannels = useMemo(() => channels.filter((c) => c.outboundEnabled), [channels])

  // Inline create form state (parent node)
  const [createScopeKey, setCreateScopeKey] = useState('personal')
  const [createName, setCreateName] = useState('')
  const [createDesc, setCreateDesc] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  // Single-source detail state (leaf node)
  const [sourceSubTab, setSourceSubTab] = useState<'subscriptions' | 'events'>('subscriptions')
  const [subscriptions, setSubscriptions] = useState<EventSubscription[]>([])
  const [events, setEvents] = useState<PlatformEvent[]>([])
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [selectedEventDeliveries, setSelectedEventDeliveries] = useState<EventDelivery[]>([])
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [replayingId, setReplayingId] = useState<string | null>(null)

  // Modals & Trace drawer
  const [addSubOpen, setAddSubOpen] = useState(false)
  const [emitOpen, setEmitOpen] = useState(false)
  const [traceEvent, setTraceEvent] = useState<{ id: string; summary: string } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'source'; item: EventSource }
    | { kind: 'subscription'; item: EventSubscription }
    | null
  >(null)
  const [deleting, setDeleting] = useState(false)

  const reloadSourceDetails = useCallback(
    async (id: string, signal?: AbortSignal) => {
      setDetailLoading(true)
      setDetailError(null)
      try {
        const [subsRes, eventsRes] = await Promise.all([
          api.eventSubscriptions(id, signal),
          api.sourceEvents(id, { limit: 50 }, signal),
        ])
        if (signal?.aborted) return
        setSubscriptions(subsRes.subscriptions)
        setEvents(eventsRes.events)
        setSelectedEventId((cur) => (cur && eventsRes.events.some((e) => e.id === cur) ? cur : eventsRes.events[0]?.id ?? null))
      } catch (caught) {
        if (!signal?.aborted) setDetailError(errorMessage(caught))
      } finally {
        if (!signal?.aborted) setDetailLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    if (!active || !sourceId) return
    const controller = new AbortController()
    void reloadSourceDetails(sourceId, controller.signal)
    return () => controller.abort()
  }, [active, sourceId, reloadSourceDetails])

  useEffect(() => {
    if (!active || !sourceId || !selectedEventId) {
      setSelectedEventDeliveries([])
      setDeliveriesError(null)
      return
    }
    const controller = new AbortController()
    setDeliveriesError(null)
    void api.eventDetail(selectedEventId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setSelectedEventDeliveries(res.deliveries)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setSelectedEventDeliveries([])
          setDeliveriesError(errorMessage(caught))
        }
      })
    return () => controller.abort()
  }, [api, active, sourceId, selectedEventId])

  const relatedRoutes = useMemo(() => {
    if (!selectedSource) return []
    return routes.filter((route) =>
      route.sources.some((s) => s.sourceKind === 'event_source' && s.sourceRef === selectedSource.id),
    )
  }, [routes, selectedSource])

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? null

  async function handleCreateSource(event: FormEvent) {
    event.preventDefault()
    if (creating) return
    const trimmed = createName.trim()
    if (!trimmed) {
      setCreateError('请填写事件源名称。')
      return
    }
    const isSystem = createScopeKey === 'system'
    const isProject = createScopeKey.startsWith('project:')
    const projectId = isProject ? createScopeKey.slice('project:'.length) : undefined
    setCreating(true)
    setCreateError(null)
    try {
      const res = await api.createEventSource({
        scope: isSystem ? 'system' : isProject ? 'project' : 'personal',
        ...(projectId ? { projectId } : {}),
        name: trimmed,
        ...(createDesc.trim() ? { description: createDesc.trim() } : {}),
      })
      setCreateName('')
      setCreateDesc('')
      onSourcesMutated({ created: res.source })
      onSelectSource(res.source.id)
      toast.success(`事件源「${res.source.name}」已创建`)
    } catch (caught) {
      setCreateError(errorMessage(caught))
    } finally {
      setCreating(false)
    }
  }

  async function handleToggleSubscription(sub: EventSubscription, enabled: boolean) {
    try {
      const res = await api.updateEventSubscription(sub.id, { enabled })
      setSubscriptions((prev) => prev.map((item) => (item.id === sub.id ? res.subscription : item)))
      onSubscriptionsChanged?.()
      toast.success(enabled ? '已启用订阅' : '已暂停订阅')
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  async function handleReplayDelivery(delivery: EventDelivery) {
    if (replayingId) return
    setReplayingId(delivery.id)
    try {
      const res = await api.replayEventDelivery(delivery.id)
      setSelectedEventDeliveries((prev) => prev.map((item) => (item.id === delivery.id ? res.delivery : item)))
      toast.success('已重新投递该事件')
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setReplayingId((cur) => (cur === delivery.id ? null : cur))
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      if (deleteTarget.kind === 'source') {
        await api.deleteEventSource(deleteTarget.item.id)
        onSourcesMutated({ deletedId: deleteTarget.item.id })
        setDeleteTarget(null)
        onSelectSource(undefined)
        toast.success(`已删除事件源「${deleteTarget.item.name}」`)
      } else {
        await api.deleteEventSubscription(deleteTarget.item.id)
        setSubscriptions((prev) => prev.filter((s) => s.id !== deleteTarget.item.id))
        setDeleteTarget(null)
        onSubscriptionsChanged?.()
        toast.success('已移除订阅')
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeleting(false)
    }
  }

  // Leaf View: Single Event Source Detail
  if (sourceId) {
    return (
      <>
        <header className="module-toolbar messages-toolbar">
          <div className="messages-toolbar-left">
            {onOpenDrawer ? (
              <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开信息导航" onClick={onOpenDrawer}>
                <Menu size={18} />
              </Button>
            ) : null}
            <Button variant="quiet" size="sm" className="icon-button" aria-label="返回事件源总览" onClick={() => onSelectSource(undefined)}>
              <ArrowLeft size={16} />
            </Button>
            {selectedSource?.channelProvider ? (
              <ProviderIcon provider={selectedSource.channelProvider} size={17} />
            ) : (
              <Radio size={17} aria-hidden="true" />
            )}
            <h1>{selectedSource ? selectedSource.name : '事件源'}</h1>
            {selectedSource ? (
              <span className="muted-tag">{eventSourceKindLabels[selectedSource.kind]}</span>
            ) : null}
          </div>
          <div className="messages-toolbar-actions">
            <Button variant="quiet" size="sm" className="icon-button" aria-label="刷新事件源" title="刷新事件源" disabled={detailLoading} onClick={() => void reloadSourceDetails(sourceId)}>
              <RefreshCw size={15} className={detailLoading ? 'is-spinning' : undefined} />
            </Button>
            {selectedSource ? (
              <>
                <Button variant="default" size="sm" onClick={() => setEmitOpen(true)}>
                  <Zap size={13} />发送测试事件
                </Button>
                <Button variant="primary" size="sm" onClick={() => setAddSubOpen(true)}>
                  <Plus size={14} />添加订阅
                </Button>
                {selectedSource.kind === 'custom' ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    className="icon-button"
                    aria-label={`删除事件源 ${selectedSource.name}`}
                    title="删除事件源"
                    onClick={() => setDeleteTarget({ kind: 'source', item: selectedSource })}
                  >
                    <Trash2 size={14} />
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        </header>

        {selectedSource ? (
          <div className="messages-tabs" role="tablist" aria-label="事件源视图">
            <button
              type="button"
              role="tab"
              id={`${tabId}-subs`}
              aria-selected={sourceSubTab === 'subscriptions'}
              aria-controls={`${tabId}-panel`}
              onClick={() => setSourceSubTab('subscriptions')}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span>订阅与路由（{subscriptions.length + relatedRoutes.length}）</span>
            </button>
            <button
              type="button"
              role="tab"
              id={`${tabId}-events`}
              aria-selected={sourceSubTab === 'events'}
              aria-controls={`${tabId}-panel`}
              onClick={() => setSourceSubTab('events')}
            >
              <Bell size={14} aria-hidden="true" />
              <span>事件流与投递记录（{events.length}）</span>
            </button>
          </div>
        ) : null}

        <div className="messages-scroll">
          <div className="messages-detail-inner" role="tabpanel" id={`${tabId}-panel`}>
            {loadError ? (
              <Notice tone="error">
                <span>事件源列表加载失败：{loadError}</span>
                <Button variant="quiet" size="sm" onClick={onRefresh}>重试</Button>
              </Notice>
            ) : null}

            {detailError ? (
              <Notice tone="error">
                <span>事件源详情加载失败：{detailError}</span>
                <Button variant="quiet" size="sm" onClick={() => void reloadSourceDetails(sourceId)}>重试</Button>
              </Notice>
            ) : null}

            {!selectedSource && !loading && !loadError && !detailError ? (
              <Notice tone="warning">
                <span>未找到指定的事件源（{sourceId}）。</span>
                <Button variant="quiet" size="sm" onClick={() => onSelectSource(undefined)}>返回事件源总览</Button>
              </Notice>
            ) : null}

            {selectedSource && sourceSubTab === 'subscriptions' ? (
              <>
                {relatedRoutes.length > 0 ? (
                  <section className="messages-card" aria-label="关联 M:N 路由">
                    <div className="messages-card-head">
                      <h2 className="messages-card-title">
                        <GitBranch size={15} aria-hidden="true" />
                        <span>关联 M:N 路由（{relatedRoutes.length}）</span>
                      </h2>
                    </div>
                    <div className="flat-list">
                      {relatedRoutes.map((route) => (
                        <div className="flat-row" key={route.id}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <StatusDot tone={route.enabled ? 'online' : 'idle'} label={route.enabled ? '已启用' : '已停用'} />
                              <strong>{route.name}</strong>
                              <DeliveryClassBadge deliveryClass={route.deliveryClass} />
                              <span className="muted-tag">{route.sources.length} 源 → {route.targets.length} 目标</span>
                            </div>
                          </div>
                          <div className="flat-row-actions">
                            <Button variant="quiet" size="sm" onClick={() => onSelectRoute(route.id)}>编辑路由</Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="messages-card" aria-label="直连订阅列表">
                  <div className="messages-card-head">
                    <div className="section-title-group">
                      <h2 className="messages-card-title">
                        <GitBranch size={15} aria-hidden="true" />
                        <span>{selectedSource.name} · 订阅列表</span>
                      </h2>
                      <span className="muted-tag">{formatScopeBadge(selectedSource.scope, selectedSource.projectId, projectNames)}</span>
                    </div>
                  </div>

                  {detailLoading && subscriptions.length === 0 ? (
                    <p className="muted-note" role="status">正在加载订阅列表…</p>
                  ) : subscriptions.length > 0 ? (
                    <div className="flat-list">
                      {subscriptions.map((sub) => (
                        <div className="flat-row" key={sub.id}>
                          <div className="flat-row-main">
                            <div className="flat-row-title">
                              <TargetIcon kind={sub.targetKind} size={14} />
                              <strong>{sub.name || sub.targetName || sub.targetId}</strong>
                              <span className="role-pill">{eventTargetKindLabels[sub.targetKind]}</span>
                              {sub.tableMode ? (
                                <span className="muted-tag">
                                  {sub.tableMode === 'upsert' ? `Upsert (${sub.upsertKeyColumn || '唯一列'})` : '追加'}
                                </span>
                              ) : null}
                              {sub.filter?.keyword ? <span className="muted-tag">关键词: {sub.filter.keyword}</span> : null}
                              {sub.filter?.fieldPath ? (
                                <span className="muted-tag mono">{sub.filter.fieldPath}={sub.filter.equalsValue}</span>
                              ) : null}
                              {sub.status === 'paused_auth' ? (
                                <span className="msg-status-badge msg-status-paused_auth">授权暂停</span>
                              ) : null}
                            </div>
                            {sub.targetName && sub.name ? <span className="flat-row-sub">目标：{sub.targetName}</span> : null}
                          </div>
                          <div className="flat-row-actions">
                            <SwitchControl
                              checked={sub.enabled}
                              onChange={(event) => void handleToggleSubscription(sub, event.target.checked)}
                            >
                              {sub.enabled ? '启用' : '暂停'}
                            </SwitchControl>
                            <Button
                              variant="quiet"
                              size="sm"
                              className="icon-button"
                              aria-label={`删除订阅 ${sub.name || sub.targetName || sub.id}`}
                              title="删除订阅"
                              onClick={() => setDeleteTarget({ kind: 'subscription', item: sub })}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted-note">尚无直连订阅。点击右上角「添加订阅」将事件流转至会话、脚本、数据表格或渠道。</p>
                  )}
                </section>
              </>
            ) : null}

            {selectedSource && sourceSubTab === 'events' ? (
              <section className="messages-card" aria-label="事件流与投递记录">
                <div className="messages-card-head">
                  <h2 className="messages-card-title">
                    <Bell size={15} aria-hidden="true" />
                    <span>最近事件（{events.length}）</span>
                  </h2>
                </div>

                {events.length === 0 ? (
                  <p className="muted-note">尚无历史事件。点击「发送测试事件」立即验证整条链路。</p>
                ) : (
                  <div className="messages-events-layout">
                    <div className="messages-event-list" role="listbox" aria-label="事件列表">
                      {events.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          role="option"
                          aria-selected={ev.id === selectedEvent?.id}
                          className={`messages-event-row${ev.id === selectedEvent?.id ? ' is-selected' : ''}`}
                          onClick={() => setSelectedEventId(ev.id)}
                        >
                          <div className="messages-event-summary">{ev.summary}</div>
                          <div className="messages-event-meta">
                            {ev.sender ? <span>{ev.sender}</span> : null}
                            <span className="muted-tag">Hop {ev.hopCount}</span>
                            {ev.circuitBroken ? (
                              <span className="msg-status-badge msg-status-circuit">
                                <AlertTriangle size={11} aria-hidden="true" />
                                已熔断
                              </span>
                            ) : null}
                            {ev.createdAt ? <span>{time(ev.createdAt)}</span> : null}
                          </div>
                        </button>
                      ))}
                    </div>

                    {selectedEvent ? (
                      <div className="messages-card" style={{ padding: 14 }}>
                        <div className="messages-card-head">
                          <strong>事件载荷 (Payload)</strong>
                          <div className="messages-toolbar-actions">
                            <span className="muted-tag mono">{selectedEvent.id}</span>
                            <Button
                              variant="default"
                              size="sm"
                              onClick={() => setTraceEvent({ id: selectedEvent.id, summary: selectedEvent.summary })}
                            >
                              <Activity size={13} />链路追踪
                            </Button>
                          </div>
                        </div>
                        <pre className="messages-json-pre" aria-label="事件 JSON Payload">
                          {JSON.stringify(selectedEvent.payload, null, 2)}
                        </pre>

                        <div className="messages-card-head">
                          <strong>投递记录（{selectedEventDeliveries.length}）</strong>
                        </div>
                        {deliveriesError ? <Notice tone="error">投递记录加载失败：{deliveriesError}</Notice> : null}
                        {selectedEventDeliveries.length > 0 ? (
                          <div className="flat-list">
                            {selectedEventDeliveries.map((del) => {
                              const canReplay = del.status === 'failed' || del.status === 'paused_auth'
                              return (
                                <div className="flat-row" key={del.id}>
                                  <div className="flat-row-main">
                                    <div className="flat-row-title">
                                      <TargetIcon kind={del.targetKind} size={13} />
                                      <strong>{del.targetName || del.targetId}</strong>
                                      <span className={`msg-status-badge msg-status-${del.status}`}>
                                        {eventDeliveryStatusLabels[del.status]}
                                      </span>
                                      <span className="muted-tag">尝试 {del.attempts} 次</span>
                                    </div>
                                    {del.error ? <span className="flat-row-sub">{del.error}</span> : null}
                                  </div>
                                  {canReplay ? (
                                    <div className="flat-row-actions">
                                      <Button
                                        variant="quiet"
                                        size="sm"
                                        disabled={replayingId === del.id}
                                        aria-label={`重试投递 ${del.id}`}
                                        onClick={() => void handleReplayDelivery(del)}
                                      >
                                        <RotateCcw size={13} />{replayingId === del.id ? '重试中…' : '重试投递'}
                                      </Button>
                                    </div>
                                  ) : null}
                                </div>
                              )
                            })}
                          </div>
                        ) : (
                          <p className="muted-note">此事件暂无投递记录。</p>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </section>
            ) : null}
          </div>
        </div>

        {addSubOpen && selectedSource ? (
          <AddSubscriptionModal
            api={api}
            source={selectedSource}
            sessions={sessions}
            scripts={scripts}
            tables={tables}
            outboundChannels={outboundChannels}
            onClose={() => setAddSubOpen(false)}
            onCreated={(sub) => {
              setSubscriptions((prev) => [sub, ...prev.filter((item) => item.id !== sub.id)])
              setAddSubOpen(false)
              onSubscriptionsChanged?.()
              toast.success('已添加订阅')
            }}
            onStandardTableCreated={({ table, subscription }) => {
              setSubscriptions((prev) => [subscription, ...prev.filter((item) => item.id !== subscription.id)])
              setAddSubOpen(false)
              onTablesChanged?.()
              onSubscriptionsChanged?.()
              toast.success(`已创建标准消息表「${table.name}」并绑定订阅`)
            }}
          />
        ) : null}

        {emitOpen && selectedSource ? (
          <EmitTestEventModal
            api={api}
            source={selectedSource}
            onClose={() => setEmitOpen(false)}
            onEmitted={(ev) => {
              setEvents((prev) => [ev, ...prev.filter((item) => item.id !== ev.id)])
              setSelectedEventId(ev.id)
              setSourceSubTab('events')
              setEmitOpen(false)
              toast.success('已发送测试事件')
            }}
          />
        ) : null}

        <MessagesTraceDrawer
          api={api}
          eventId={traceEvent?.id ?? null}
          eventSummary={traceEvent?.summary}
          onClose={() => setTraceEvent(null)}
          onSelectRoute={onSelectRoute}
        />

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title={
            deleteTarget?.kind === 'source'
              ? `删除事件源「${deleteTarget.item.name}」？`
              : '删除此订阅？'
          }
          description="删除后相关配置无法恢复。"
          confirmLabel="确认删除"
          busyLabel="删除中…"
          variant="danger"
          busy={deleting}
          onCancel={() => { if (!deleting) setDeleteTarget(null) }}
          onConfirm={() => void handleConfirmDelete()}
        />
      </>
    )
  }

  // Parent View: Inline Create Event Source + Overview Grid
  return (
    <>
      <header className="messages-toolbar">
        <div className="messages-toolbar-left">
          {onOpenDrawer ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开信息导航"
              onClick={onOpenDrawer}
            >
              <Menu size={16} />
            </UIButton>
          ) : null}
          <h1>事件源</h1>
        </div>
        <div className="messages-toolbar-actions">
          <UIButton
            variant="ghost"
            size="icon-sm"
            aria-label="刷新事件源"
            title="刷新事件源"
            disabled={loading}
            onClick={onRefresh}
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
          </UIButton>
        </div>
      </header>

      <div className="messages-scroll">
        <div className="messages-detail-inner">

        {loadError ? (
          <Notice tone="error">
            <span>事件源加载失败：{loadError}</span>
            <UIButton variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton>
          </Notice>
        ) : null}

        {sources.length > 0 ? (
          <section className="messages-section" aria-label="已建事件源总览">
            <div className="messages-section-head">
              <h2>已配置事件源</h2>
            </div>
            <div className="messages-panel">
              <div className="messages-divided-list">
                {sources.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    className="messages-list-row is-clickable"
                    onClick={() => onSelectSource(src.id)}
                  >
                    <div className="flat-row-main">
                      <div className="flat-row-title">
                        {src.channelProvider ? <ProviderIcon provider={src.channelProvider} size={15} /> : <Radio size={15} aria-hidden="true" />}
                        <strong>{src.name}</strong>
                      </div>
                      <span className="flat-row-sub">
                        {formatScopeBadge(src.scope, src.projectId, projectNames)} · {eventSourceKindLabels[src.kind]} · {src.subscriptionCount} 订阅 · {src.eventCount} 事件
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground">查看</span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        <form className="messages-section" aria-label="新建事件源" onSubmit={(event) => void handleCreateSource(event)}>
          <div className="messages-section-head">
            <h2>新建事件源</h2>
          </div>

          <div className="messages-card">

          {createError ? <Notice tone="error">{createError}</Notice> : null}

          <div className="messages-form-grid">
            <FormField label="归属空间" required>
              <SelectControl
                label="归属空间"
                value={createScopeKey}
                options={scopeOptions}
                disabled={creating}
                onChange={setCreateScopeKey}
              />
            </FormField>
            <FormField label="事件源名称" htmlFor={`${createFormId}-name`} required>
              <Input
                id={`${createFormId}-name`}
                required
                maxLength={120}
                placeholder="例如：构建失败告警、订单入库通知"
                value={createName}
                disabled={creating}
                onChange={(event) => {
                  setCreateName(event.target.value)
                  setCreateError(null)
                }}
              />
            </FormField>
            <FormField className="messages-span-full" label="用途说明" htmlFor={`${createFormId}-desc`}>
              <Input
                id={`${createFormId}-desc`}
                maxLength={240}
                placeholder="写一句事件来源与用途（选填）"
                value={createDesc}
                disabled={creating}
                onChange={(event) => setCreateDesc(event.target.value)}
              />
            </FormField>
          </div>
          <div className="messages-card-actions-end">
            <UIButton type="submit" variant="default" size="sm" disabled={creating || !createName.trim()}>
              <Plus size={13} />{creating ? '创建中…' : '创建事件源'}
            </UIButton>
          </div>
          </div>
        </form>
        </div>
      </div>
    </>
  )
}
