import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  FileCode2,
  Menu,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Table2,
  Zap,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { FormField, SwitchControl } from './form-controls'
import {
  Badge,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger,
  UIButton,
} from '@/components/ui'
import type {
  CreateMessageRunInput,
  MessageBatchRun,
  MessageRoute,
  MessageScope,
  MessageWorkItem,
} from './message-contract'
import {
  batchRunSourceKindLabels,
  batchRunStatusLabels,
  batchWorkItemStatusLabels,
  batchWritebackStatusLabels,
} from './message-contract'
import { StatusDot, formatScopeBadge } from './messages-icons'
import type { ScriptSummary } from './script-contract'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import type { TableColumn, TableColumnType, TableSummary } from './table-contract'
import { useToast } from './toast'
import type { Project } from './types'
import { Button, Notice, time } from './ui'
import { errorMessage } from './use-platform'

const STATUS_WRITEBACK_COLUMN_TYPES: ReadonlySet<TableColumnType> = new Set([
  'primary_text',
  'text',
  'long_text',
  'single_select',
])

const TEXT_WRITEBACK_COLUMN_TYPES: ReadonlySet<TableColumnType> = new Set([
  'primary_text',
  'text',
  'long_text',
  'json',
])

function runStatusTone(status: MessageBatchRun['status']): 'online' | 'running' | 'warning' | 'error' | 'idle' {
  switch (status) {
    case 'running':
      return 'running'
    case 'paused':
      return 'warning'
    case 'completed':
      return 'online'
    case 'completed_with_errors':
      return 'error'
    default:
      return 'idle'
  }
}

type Props = {
  api: PlatformApi
  active: boolean
  runId?: string
  prefillTableId?: string
  runs: readonly MessageBatchRun[]
  scripts: readonly ScriptSummary[]
  tables: readonly TableSummary[]
  routes: readonly MessageRoute[]
  projects: readonly Project[]
  loading: boolean
  loadError: string | null
  onRefresh: () => void
  onOpenDrawer?: () => void
  onSelectRun: (runId?: string) => void
  onRunsMutated: (next: { created?: MessageBatchRun; updated?: MessageBatchRun }) => void
}

export function MessagesRunsView({
  api,
  active,
  runId,
  prefillTableId,
  runs,
  scripts,
  tables,
  routes,
  projects,
  loading,
  loadError,
  onRefresh,
  onOpenDrawer,
  onSelectRun,
  onRunsMutated,
}: Props) {
  const toast = useToast()
  const formId = useId()

  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const writableProjects = useMemo(
    () => projects.filter((p) => ['owner', 'admin', 'editor'].includes(p.myRole)),
    [projects],
  )
  const scopeOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      ...(isSiteAdmin ? [{ value: 'system', label: '系统全局批量运行' }] : []),
      { value: 'personal', label: '个人批量运行' },
      ...writableProjects.map((p) => ({ value: `project:${p.id}`, label: `项目 · ${p.name}` })),
    ],
    [isSiteAdmin, writableProjects],
  )

  // Create form state
  const [scopeKey, setScopeKey] = useState('personal')
  const [name, setName] = useState('')
  const [sourceKind, setSourceKind] = useState<'table_view' | 'manual_items'>('table_view')
  const [tableId, setTableId] = useState('')
  const [tableColumns, setTableColumns] = useState<TableColumn[]>([])
  const [rowLimit, setRowLimit] = useState(500)
  const [manualItemsText, setManualItemsText] = useState('case-1\ncase-2\ncase-3')
  const [scriptId, setScriptId] = useState('')
  const [maxConcurrency, setMaxConcurrency] = useState(5)
  const [writebackEnabled, setWritebackEnabled] = useState(false)
  const [statusColumnId, setStatusColumnId] = useState('')
  const [outputColumnId, setOutputColumnId] = useState('')
  const [errorColumnId, setErrorColumnId] = useState('')
  const [summaryRouteId, setSummaryRouteId] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const selectedScope: MessageScope =
    scopeKey === 'system' ? 'system' : scopeKey.startsWith('project:') ? 'project' : 'personal'
  const selectedProjectId = selectedScope === 'project' ? scopeKey.slice('project:'.length) : undefined

  const matchesCurrentScope = useCallback(
    (entry: { scope: MessageScope; projectId?: string }) => {
      if (selectedScope === 'system') return entry.scope === 'system'
      if (selectedScope === 'personal') return entry.scope === 'personal'
      return entry.scope === 'project' && entry.projectId === selectedProjectId
    },
    [selectedScope, selectedProjectId],
  )

  const scopedTables = useMemo(
    () =>
      tables
        .filter(matchesCurrentScope)
        .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0)),
    [tables, matchesCurrentScope],
  )
  const scopedScripts = useMemo(
    () =>
      scripts
        .filter(matchesCurrentScope)
        .sort((a, b) => (a.scope === 'system' ? -1 : 0) - (b.scope === 'system' ? -1 : 0)),
    [scripts, matchesCurrentScope],
  )
  const scopedRoutes = useMemo(
    () =>
      routes.filter((r) =>
        selectedScope === 'system'
          ? r.scope === 'system'
          : selectedScope === 'personal'
            ? r.scope === 'personal'
            : r.scope === 'project' && r.projectId === selectedProjectId,
      ),
    [routes, selectedScope, selectedProjectId],
  )

  const tableOptions = useMemo<ChoiceOption<string>[]>(
    () =>
      scopedTables.map((t) => ({
        value: t.id,
        label: t.scope === 'system' ? `[系统] ${t.name}` : t.name,
        description: formatScopeBadge(t.scope, t.projectId, projectNames),
      })),
    [scopedTables, projectNames],
  )
  const scriptOptions = useMemo<ChoiceOption<string>[]>(
    () =>
      scopedScripts.map((s) => ({
        value: s.id,
        label: s.scope === 'system' ? `[系统] ${s.name}` : s.name,
        description: `${formatScopeBadge(s.scope, s.projectId, projectNames)} · ${s.runtime}`,
      })),
    [scopedScripts, projectNames],
  )
  const routeOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      { value: '', label: '不发送汇总通知' },
      ...scopedRoutes.map((r) => ({ value: r.id, label: r.name })),
    ],
    [scopedRoutes],
  )

  // Clear cross-scope selections whenever scopeKey changes
  useEffect(() => {
    if (tableId && !scopedTables.some((t) => t.id === tableId)) {
      setTableId('')
      setStatusColumnId('')
      setOutputColumnId('')
      setErrorColumnId('')
    }
    if (scriptId && !scopedScripts.some((s) => s.id === scriptId)) {
      setScriptId('')
    }
    if (summaryRouteId && !scopedRoutes.some((r) => r.id === summaryRouteId)) {
      setSummaryRouteId('')
    }
  }, [scopedTables, scopedScripts, scopedRoutes, tableId, scriptId, summaryRouteId])

  const tablesRef = useRef(tables)
  tablesRef.current = tables
  const consumedPrefillTableIdRef = useRef<string | undefined>(undefined)

  // Prefill table ONLY when prefillTableId changes (keep writeback OFF by default; never reset on parent tables array re-renders!)
  useEffect(() => {
    if (!prefillTableId) {
      consumedPrefillTableIdRef.current = undefined
      return
    }
    if (consumedPrefillTableIdRef.current === prefillTableId) return
    consumedPrefillTableIdRef.current = prefillTableId
    const tbl = tablesRef.current.find((t) => t.id === prefillTableId)
    setSourceKind('table_view')
    setTableId(prefillTableId)
    setWritebackEnabled(false)
    setStatusColumnId('')
    setOutputColumnId('')
    setErrorColumnId('')
    if (tbl) {
      setScopeKey(
        tbl.scope === 'system'
          ? 'system'
          : tbl.scope === 'project' && tbl.projectId
            ? `project:${tbl.projectId}`
            : 'personal',
      )
      setName((cur) => cur.trim() || `${tbl.name} · 批量运行`)
    }
  }, [prefillTableId])

  // Load columns of selected table for writeback column mapping
  useEffect(() => {
    if (sourceKind !== 'table_view' || !tableId) {
      setTableColumns([])
      return
    }
    const local = tables.find((t) => t.id === tableId)
    if (local && local.columns.length > 0) setTableColumns(local.columns)
    const controller = new AbortController()
    void api.table(tableId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setTableColumns(res.table.columns)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [api, sourceKind, tableId, tables])

  const statusColumnOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      { value: '', label: '不写回此列' },
      ...tableColumns
        .filter((c) => STATUS_WRITEBACK_COLUMN_TYPES.has(c.type))
        .map((c) => ({ value: c.id, label: c.name })),
    ],
    [tableColumns],
  )

  const textColumnOptions = useMemo<ChoiceOption<string>[]>(
    () => [
      { value: '', label: '不写回此列' },
      ...tableColumns
        .filter((c) => TEXT_WRITEBACK_COLUMN_TYPES.has(c.type))
        .map((c) => ({ value: c.id, label: c.name })),
    ],
    [tableColumns],
  )

  // Run detail state
  const [detailRun, setDetailRun] = useState<MessageBatchRun | null>(null)
  const [items, setItems] = useState<MessageWorkItem[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [actionBusy, setActionBusy] = useState<string | null>(null)

  const listMatch = runId ? runs.find((r) => r.id === runId) ?? null : null
  const activeRun = (detailRun && detailRun.id === runId ? detailRun : listMatch) ?? null

  const reloadDetail = useCallback(
    async (id: string, signal?: AbortSignal) => {
      setDetailLoading(true)
      setDetailError(null)
      try {
        const res = await api.getMessageRun(id, signal)
        if (signal?.aborted) return
        setDetailRun(res.run)
        setItems(res.items)
        onRunsMutated({ updated: res.run })
      } catch (caught) {
        if (!signal?.aborted) setDetailError(errorMessage(caught))
      } finally {
        if (!signal?.aborted) setDetailLoading(false)
      }
    },
    [api, onRunsMutated],
  )

  useEffect(() => {
    if (!active || !runId) {
      setDetailRun(null)
      setItems([])
      setDetailError(null)
      return
    }
    const controller = new AbortController()
    void reloadDetail(runId, controller.signal)
    return () => controller.abort()
  }, [active, runId, reloadDetail])

  // Poll while batch run is running
  useEffect(() => {
    if (!active || !runId || activeRun?.status !== 'running') return
    const timer = window.setInterval(() => {
      void reloadDetail(runId)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [active, runId, activeRun?.status, reloadDetail])

  const hasValidWritebackSelection = Boolean(statusColumnId || outputColumnId || errorColumnId)

  async function handleCreateRun(event: FormEvent) {
    event.preventDefault()
    if (creating) return
    if (!name.trim()) {
      setCreateError('请填写批量运行名称。')
      return
    }
    if (!scriptId) {
      setCreateError('请选择当前空间内要执行的托管脚本。')
      return
    }

    let payload: CreateMessageRunInput
    if (sourceKind === 'table_view') {
      if (!tableId) {
        setCreateError('请选择当前空间内的来源数据表格。')
        return
      }
      if (writebackEnabled && !hasValidWritebackSelection) {
        setCreateError('开启结果写回时，请至少选择一个回写目标列（状态列 / 输出列 / 错误列）。')
        return
      }
      payload = {
        scope: selectedScope,
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        name: name.trim(),
        sourceKind: 'table_view',
        sourceRef: tableId,
        sourceConfig: { limit: Math.max(1, Number(rowLimit) || 500) },
        targetKind: 'script',
        targetId: scriptId,
        maxConcurrency: Math.min(50, Math.max(1, Number(maxConcurrency) || 5)),
        ...(writebackEnabled
          ? {
              writebackConfig: {
                enabled: true,
                ...(statusColumnId ? { statusColumnId } : {}),
                ...(outputColumnId ? { outputColumnId } : {}),
                ...(errorColumnId ? { errorColumnId } : {}),
              },
            }
          : {}),
        ...(summaryRouteId ? { summaryRouteId } : {}),
      }
    } else {
      const lines = manualItemsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length === 0) {
        setCreateError('请至少输入一条手动执行条目。')
        return
      }
      const manualItems = lines.map((line, idx) => {
        if (line.startsWith('{')) {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>
            const itemKey = typeof parsed.itemKey === 'string' && parsed.itemKey.trim() ? parsed.itemKey.trim() : `item-${idx + 1}`
            return { itemKey, input: parsed }
          } catch {
            return { itemKey: `item-${idx + 1}`, input: { value: line } }
          }
        }
        return { itemKey: line, input: { itemKey: line } }
      })
      payload = {
        scope: selectedScope,
        ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
        name: name.trim(),
        sourceKind: 'manual_items',
        manualItems,
        targetKind: 'script',
        targetId: scriptId,
        maxConcurrency: Math.min(50, Math.max(1, Number(maxConcurrency) || 5)),
        ...(summaryRouteId ? { summaryRouteId } : {}),
      }
    }

    setCreating(true)
    setCreateError(null)
    try {
      const res = await api.createMessageRun(payload)
      setName('')
      onRunsMutated({ created: res.run })
      onSelectRun(res.run.id)
      toast.success(`批量运行「${res.run.name}」已启动`)
    } catch (caught) {
      setCreateError(errorMessage(caught))
    } finally {
      setCreating(false)
    }
  }

  async function handleRunAction(action: 'pause' | 'resume' | 'cancel' | 'retry-failed') {
    if (!activeRun || actionBusy) return
    setActionBusy(action)
    try {
      let updated: MessageBatchRun
      if (action === 'pause') {
        updated = (await api.pauseMessageRun(activeRun.id)).run
        toast.success('已暂停批量运行')
      } else if (action === 'resume') {
        updated = (await api.resumeMessageRun(activeRun.id)).run
        toast.success('已恢复批量运行')
      } else if (action === 'cancel') {
        updated = (await api.cancelMessageRun(activeRun.id)).run
        toast.success('已取消批量运行')
      } else {
        const res = await api.retryFailedMessageRun(activeRun.id)
        updated = res.run
        toast.success(`已重新入队 ${res.retried} 个失败条目`)
      }
      setDetailRun(updated)
      onRunsMutated({ updated })
      void reloadDetail(updated.id)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setActionBusy(null)
    }
  }

  // Leaf View: Single Batch Run Detail
  if (runId) {
    const doneCount = activeRun
      ? activeRun.succeededItems + activeRun.failedItems + activeRun.conflictItems + activeRun.canceledItems
      : 0
    const pct = activeRun && activeRun.totalItems > 0 ? Math.min(100, Math.round((doneCount / activeRun.totalItems) * 100)) : 0

    return (
      <>
        <header className="module-toolbar messages-toolbar">
          <div className="messages-toolbar-left">
            {onOpenDrawer ? (
              <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开信息导航" onClick={onOpenDrawer}>
                <Menu size={18} />
              </Button>
            ) : null}
            <Button variant="quiet" size="sm" className="icon-button" aria-label="返回批量运行列表" onClick={() => onSelectRun(undefined)}>
              <ArrowLeft size={16} />
            </Button>
            <h1>{activeRun ? activeRun.name : '批量运行'}</h1>
            {activeRun ? (
              <span className={`msg-status-badge msg-status-${activeRun.status === 'completed' ? 'succeeded' : activeRun.status === 'completed_with_errors' ? 'failed' : activeRun.status === 'running' ? 'running' : activeRun.status === 'paused' ? 'paused_auth' : 'skipped'}`}>
                {batchRunStatusLabels[activeRun.status]}
              </span>
            ) : null}
          </div>
          <div className="messages-toolbar-actions">
            <Button variant="quiet" size="sm" className="icon-button" aria-label="刷新批量运行" title="刷新批量运行" disabled={detailLoading} onClick={() => void reloadDetail(runId)}>
              <RefreshCw size={15} className={detailLoading ? 'is-spinning' : undefined} />
            </Button>
            {activeRun?.status === 'running' ? (
              <Button variant="default" size="sm" disabled={Boolean(actionBusy)} onClick={() => void handleRunAction('pause')}>
                <Pause size={13} />{actionBusy === 'pause' ? '暂停中…' : '暂停'}
              </Button>
            ) : null}
            {activeRun?.status === 'paused' ? (
              <Button variant="primary" size="sm" disabled={Boolean(actionBusy)} onClick={() => void handleRunAction('resume')}>
                <Play size={13} />{actionBusy === 'resume' ? '恢复中…' : '恢复'}
              </Button>
            ) : null}
            {activeRun && (activeRun.status === 'running' || activeRun.status === 'paused') ? (
              <Button variant="danger" size="sm" disabled={Boolean(actionBusy)} onClick={() => void handleRunAction('cancel')}>
                <Square size={13} />{actionBusy === 'cancel' ? '取消中…' : '取消'}
              </Button>
            ) : null}
            {activeRun && activeRun.failedItems > 0 ? (
              <Button variant="primary" size="sm" disabled={Boolean(actionBusy)} onClick={() => void handleRunAction('retry-failed')}>
                <RotateCcw size={13} />{actionBusy === 'retry-failed' ? '重试中…' : `仅重跑失败项（${activeRun.failedItems}）`}
              </Button>
            ) : null}
          </div>
        </header>

        <div className="messages-scroll">
          <div className="messages-detail-inner">
            {detailError ? (
              <Notice tone="error">
                <span>加载批量运行详情失败：{detailError}</span>
                <Button variant="quiet" size="sm" onClick={() => void reloadDetail(runId)}>重试</Button>
              </Notice>
            ) : loadError && !activeRun ? (
              <Notice tone="error">
                <span>批量运行加载失败：{loadError}</span>
                <Button variant="quiet" size="sm" onClick={onRefresh}>重试</Button>
              </Notice>
            ) : !activeRun && !detailLoading && !loading ? (
              <Notice tone="warning">
                <span>未找到指定的批量运行记录（{runId}）。</span>
                <Button variant="quiet" size="sm" onClick={() => onSelectRun(undefined)}>返回批量运行</Button>
              </Notice>
            ) : null}

            {activeRun ? (
              <>
                <section className="messages-card" aria-label="执行进度概览">
                  <div className="messages-card-head">
                    <div className="section-title-group">
                      <span className="muted-tag">{batchRunSourceKindLabels[activeRun.sourceKind]}</span>
                      {activeRun.sourceName ? <span className="muted-tag">{activeRun.sourceName}</span> : null}
                      {activeRun.targetName ? (
                        <span className="muted-tag">
                          <FileCode2 size={11} aria-hidden="true" /> {activeRun.targetName}
                        </span>
                      ) : null}
                      <span className="muted-tag">并发上限 {activeRun.maxConcurrency}</span>
                    </div>
                    <span className="muted-note">
                      {doneCount} / {activeRun.totalItems}（{pct}%）
                    </span>
                  </div>

                  <div className="msg-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="批量运行总进度">
                    <div className="msg-progress-fill" style={{ width: `${pct}%` }} />
                  </div>

                  {activeRun.conflictItems > 0 ? (
                    <Notice tone="warning">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>版本冲突 {activeRun.conflictItems} 条，需重新快照（冲突行不会通过「仅重跑失败项」覆写）。</span>
                    </Notice>
                  ) : null}

                  <div className="msg-run-stats is-seven">
                    <div className="msg-run-stat">
                      <span>总条目</span>
                      <strong>{activeRun.totalItems}</strong>
                    </div>
                    <div className="msg-run-stat">
                      <span>等待中</span>
                      <strong>{activeRun.pendingItems}</strong>
                    </div>
                    <div className="msg-run-stat is-running">
                      <span>执行中</span>
                      <strong>{activeRun.runningItems}</strong>
                    </div>
                    <div className="msg-run-stat is-succeeded">
                      <span>成功</span>
                      <strong>{activeRun.succeededItems}</strong>
                    </div>
                    <div className="msg-run-stat is-failed">
                      <span>失败</span>
                      <strong>{activeRun.failedItems}</strong>
                    </div>
                    <div className="msg-run-stat is-conflict">
                      <span>版本冲突</span>
                      <strong>{activeRun.conflictItems}</strong>
                    </div>
                    <div className="msg-run-stat">
                      <span>已取消</span>
                      <strong>{activeRun.canceledItems}</strong>
                    </div>
                  </div>
                </section>

                <section className="messages-card" aria-label="逐项执行与回写状态">
                  <div className="messages-card-head">
                    <h2 className="messages-card-title">
                      <Zap size={15} aria-hidden="true" />
                      <span>执行条目明细（{items.length}）</span>
                    </h2>
                  </div>

                  {detailLoading && items.length === 0 ? (
                    <p className="muted-note" role="status">正在加载执行明细…</p>
                  ) : items.length === 0 ? (
                    <p className="muted-note">暂无条目记录。</p>
                  ) : (
                    <div className="msg-workitems-wrap">
                      <table className="msg-workitems-table">
                        <thead>
                          <tr>
                            <th>条目键 (itemKey)</th>
                            <th>执行状态</th>
                            <th>重试</th>
                            <th>回写状态</th>
                            <th>输出摘要 / 错误</th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((item) => (
                            <tr key={item.id}>
                              <td className="mono">{item.itemKey}</td>
                              <td>
                                <span className={`msg-status-badge msg-status-${item.status === 'conflict' ? 'failed' : item.status === 'canceled' ? 'skipped' : item.status}`}>
                                  {batchWorkItemStatusLabels[item.status]}
                                </span>
                              </td>
                              <td>{item.attempts}</td>
                              <td>
                                <span className={`msg-status-badge msg-status-${item.writebackStatus === 'succeeded' ? 'succeeded' : item.writebackStatus === 'conflict' || item.writebackStatus === 'failed' ? 'failed' : 'skipped'}`}>
                                  {item.writebackStatus === 'conflict' ? <AlertTriangle size={11} aria-hidden="true" /> : null}
                                  {batchWritebackStatusLabels[item.writebackStatus]}
                                </span>
                              </td>
                              <td className="msg-workitem-output">
                                {item.lastError ? (
                                  <span className="msg-trace-error">{item.lastError}</span>
                                ) : (
                                  <span>{item.outputSummary || '—'}</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </>
            ) : null}
          </div>
        </div>
      </>
    )
  }

  // Parent View: Create New Batch Run + Recent Runs List
  const submitDisabled =
    creating ||
    !name.trim() ||
    !scriptId ||
    (sourceKind === 'table_view' && (!tableId || (writebackEnabled && !hasValidWritebackSelection)))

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
          <h1>批量运行</h1>
        </div>
        <div className="messages-toolbar-actions">
          <UIButton
            variant="ghost"
            size="icon-sm"
            aria-label="刷新批量运行"
            title="刷新批量运行"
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
            <span>批量运行列表加载失败：{loadError}</span>
            <UIButton variant="ghost" size="sm" onClick={onRefresh}>重试</UIButton>
          </Notice>
        ) : null}

        {runs.length > 0 ? (
          <section className="messages-section" aria-label="最近批量运行">
            <div className="messages-section-head">
              <h2>最近批次</h2>
            </div>
            <div className="messages-panel">
              <div className="messages-divided-list">
                {runs.map((run) => {
                  const done = run.succeededItems + run.failedItems + run.conflictItems + run.canceledItems
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className="messages-list-row is-clickable"
                      onClick={() => onSelectRun(run.id)}
                    >
                      <div className="flat-row-main">
                        <div className="flat-row-title">
                          <StatusDot tone={runStatusTone(run.status)} label={batchRunStatusLabels[run.status]} />
                          <strong>{run.name}</strong>
                          <Badge variant="secondary">{batchRunStatusLabels[run.status]}</Badge>
                        </div>
                        <span className="flat-row-sub">
                          {run.sourceName || batchRunSourceKindLabels[run.sourceKind]} · {done}/{run.totalItems} 项（成功 {run.succeededItems} / 失败 {run.failedItems}
                          {run.conflictItems > 0 ? ` / 冲突 ${run.conflictItems}` : ''}）
                          {run.createdAt ? ` · ${time(run.createdAt)}` : ''}
                        </span>
                      </div>
                      <span className="text-xs text-muted-foreground">详情</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </section>
        ) : null}

        <form className="messages-section" aria-label="新建批量运行" onSubmit={(event) => void handleCreateRun(event)}>
          <div className="messages-section-head">
            <h2>新建批量运行</h2>
          </div>

          <div className="messages-card">

          {createError ? <Notice tone="error">{createError}</Notice> : null}

          <div className="messages-form-grid">
            <FormField label="归属空间" required>
              <SelectControl label="归属空间" value={scopeKey} options={scopeOptions} disabled={creating} onChange={setScopeKey} />
            </FormField>
            <FormField label="批次名称" htmlFor={`${formId}-name`} required>
              <Input
                id={`${formId}-name`}
                required
                maxLength={120}
                placeholder="例如：回归用例批量测试"
                value={name}
                disabled={creating}
                onChange={(event) => { setName(event.target.value); setCreateError(null) }}
              />
            </FormField>
          </div>

          <FormField label="批次来源" required>
            <Tabs
              className="w-fit"
              value={sourceKind}
              onValueChange={(v) => setSourceKind(v as 'table_view' | 'manual_items')}
            >
              <TabsList className="w-fit" size="sm" aria-label="批次来源类型">
                <TabsTrigger value="table_view" disabled={creating}>
                  <Table2 size={13} aria-hidden="true" />
                  <span>数据表格</span>
                </TabsTrigger>
                <TabsTrigger value="manual_items" disabled={creating}>
                  <Zap size={13} aria-hidden="true" />
                  <span>手动输入条目</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </FormField>

            {sourceKind === 'table_view' ? (
              <>
                <div className="messages-form-grid">
                  <FormField label="来源数据表格" required>
                    {tableOptions.length > 0 ? (
                      <SelectControl
                        label="来源数据表格"
                        placeholder="选择当前空间的数据表格…"
                        value={tableId}
                        options={tableOptions}
                        disabled={creating}
                        onChange={(next) => {
                          setTableId(next)
                          setStatusColumnId('')
                          setOutputColumnId('')
                          setErrorColumnId('')
                        }}
                      />
                    ) : (
                      <div className="messages-inline-empty">当前空间暂无可用数据表格</div>
                    )}
                  </FormField>
                  <FormField label="最大展开行数" htmlFor={`${formId}-limit`}>
                    <Input
                      id={`${formId}-limit`}
                      type="number"
                      className="font-mono"
                      min={1}
                      max={5000}
                      value={rowLimit}
                      disabled={creating}
                      onChange={(event) => setRowLimit(Math.max(1, Number(event.target.value) || 500))}
                    />
                  </FormField>
                </div>

                <SwitchControl
                  checked={writebackEnabled}
                  disabled={creating || !tableId}
                  onChange={(event) => {
                    setWritebackEnabled(event.target.checked)
                    setCreateError(null)
                  }}
                >
                  把执行结果写回原数据表格
                </SwitchControl>

                {writebackEnabled && tableId ? (
                  <>
                    <div className="msg-writeback-grid">
                      <FormField label="状态回写列" hint="支持文本 / 单选列">
                        <SelectControl label="状态回写列" compact value={statusColumnId} options={statusColumnOptions} disabled={creating} onChange={setStatusColumnId} />
                      </FormField>
                      <FormField label="输出回写列" hint="支持文本 / JSON 列">
                        <SelectControl label="输出回写列" compact value={outputColumnId} options={textColumnOptions} disabled={creating} onChange={setOutputColumnId} />
                      </FormField>
                      <FormField label="错误回写列" hint="支持文本 / JSON 列">
                        <SelectControl label="错误回写列" compact value={errorColumnId} options={textColumnOptions} disabled={creating} onChange={setErrorColumnId} />
                      </FormField>
                    </div>
                    {!hasValidWritebackSelection ? (
                      <p className="muted-note">请至少选择一个有效的回写目标列后再启动。</p>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : (
              <FormField label="手动条目（每行一个条目键或 JSON 对象）" htmlFor={`${formId}-manual`} required>
                <textarea
                  id={`${formId}-manual`}
                  className="table-drawer-textarea mono"
                  rows={4}
                  value={manualItemsText}
                  disabled={creating}
                  onChange={(event) => setManualItemsText(event.target.value)}
                />
              </FormField>
            )}

            <div className="msg-writeback-grid">
              <FormField label="执行脚本" required>
                {scriptOptions.length > 0 ? (
                  <SelectControl label="执行脚本" placeholder="选择当前空间的脚本…" value={scriptId} options={scriptOptions} disabled={creating} onChange={setScriptId} />
                ) : (
                  <div className="messages-inline-empty">当前空间暂无可用脚本</div>
                )}
              </FormField>
              <FormField label="并发上限" htmlFor={`${formId}-conc`}>
                <Input
                  id={`${formId}-conc`}
                  type="number"
                  className="font-mono"
                  min={1}
                  max={50}
                  value={maxConcurrency}
                  disabled={creating}
                  onChange={(event) => setMaxConcurrency(Math.min(50, Math.max(1, Number(event.target.value) || 5)))}
                />
              </FormField>
              <FormField label="完成后汇总通知（选填）">
                <Select
                  value={summaryRouteId || '__none__'}
                  disabled={creating}
                  onValueChange={(next) => setSummaryRouteId(next === '__none__' ? '' : next)}
                >
                  <SelectTrigger className="w-full" aria-label="汇总通知路由">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {routeOptions.map((opt) => (
                      <SelectItem key={opt.value || '__none__'} value={opt.value || '__none__'}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </div>

            <div className="messages-card-actions-end">
              <UIButton type="submit" variant="default" size="sm" disabled={submitDisabled}>
                <Play size={13} />{creating ? '启动中…' : '启动批量运行'}
              </UIButton>
            </div>
          </div>
          </form>
        </div>
      </div>
    </>
  )
}
