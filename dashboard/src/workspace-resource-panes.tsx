import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { BookOpen, Maximize2, Table2 } from 'lucide-react'
import type { PlatformApi } from './api'
import { DataTableView } from './data-table-view'
import type { MemoryItemDetail } from './memory-contract'
import { MessageMarkdown } from './message-markdown'
import type { TablePermissions, TableSummary } from './table-contract'
import { EnsureToastProvider } from './toast'
import { Button, Notice, Tooltip } from './ui'
import { errorMessage } from './use-platform'
import './chat-resource-card.css'

export function TableSplitPane({
  api,
  tableId,
  title,
  active,
  currentUserId,
  leadingAction,
  actions,
  onTableLoaded,
  onOpenFull,
  onNavigateToTable,
}: {
  api: PlatformApi
  tableId: string
  title?: string
  active: boolean
  currentUserId?: string
  leadingAction?: ReactNode
  actions?: ReactNode
  onTableLoaded?: (table: TableSummary) => void
  onOpenFull?: (tableId: string) => void
  onNavigateToTable?: (tableId: string) => void
}) {
  return (
    <EnsureToastProvider>
      <TableSplitPaneInner
        api={api}
        tableId={tableId}
        title={title}
        active={active}
        currentUserId={currentUserId}
        leadingAction={leadingAction}
        actions={actions}
        onTableLoaded={onTableLoaded}
        onOpenFull={onOpenFull}
        onNavigateToTable={onNavigateToTable}
      />
    </EnsureToastProvider>
  )
}

function TableSplitPaneInner({
  api,
  tableId,
  title,
  active,
  currentUserId,
  leadingAction,
  actions,
  onTableLoaded,
  onOpenFull,
  onNavigateToTable,
}: {
  api: PlatformApi
  tableId: string
  title?: string
  active: boolean
  currentUserId?: string
  leadingAction?: ReactNode
  actions?: ReactNode
  onTableLoaded?: (table: TableSummary) => void
  onOpenFull?: (tableId: string) => void
  onNavigateToTable?: (tableId: string) => void
}) {
  const [table, setTable] = useState<TableSummary | null>(null)
  const [permissions, setPermissions] = useState<TablePermissions | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const onTableLoadedRef = useRef(onTableLoaded)
  onTableLoadedRef.current = onTableLoaded

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.table(tableId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setTable(res.table)
        setPermissions(res.permissions)
        onTableLoadedRef.current?.(res.table)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, tableId, reloadTick])

  const paneTitle = table?.name || title || `数据表格 · ${tableId}`

  return (
    <section className="remote-pane workspace-resource-pane" aria-label={paneTitle}>
      <header className="remote-pane-header">
        <div className="remote-pane-title">
          {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
          <Table2 size={16} aria-hidden="true" />
          <strong>{paneTitle}</strong>
        </div>
        <div className="remote-pane-actions">
          {onOpenFull ? (
            <Tooltip content="在信息中心全屏打开">
              <Button
                variant="quiet"
                size="sm"
                onClick={() => onOpenFull(tableId)}
              >
                <Maximize2 size={13} aria-hidden="true" />
                <span>全屏</span>
              </Button>
            </Tooltip>
          ) : null}
          {actions ? <div className="remote-inline-actions">{actions}</div> : null}
        </div>
      </header>

      <div className="workspace-resource-pane-body">
        {loading && !table ? (
          <div className="pane-unavailable">
            <p className="muted-note" role="status">正在加载数据表格…</p>
          </div>
        ) : error || !table ? (
          <div className="pane-unavailable">
            <Notice tone="error">
              {error || '无法读取此数据表格，可能已被删除或无权访问。'}
              <Button variant="quiet" size="sm" onClick={() => setReloadTick((n) => n + 1)}>重试</Button>
            </Notice>
          </div>
        ) : (
          <DataTableView
            key={table.id}
            api={api}
            table={table}
            permissions={permissions}
            currentUserId={currentUserId}
            active={active}
            hideHeader
            onTableChanged={(updated) => {
              setTable(updated)
              onTableLoadedRef.current?.(updated)
            }}
            onNavigateToTable={onNavigateToTable}
          />
        )}
      </div>
    </section>
  )
}

export function MemorySplitPane({
  api,
  memoryId,
  title,
  leadingAction,
  actions,
  onMemoryLoaded,
  onOpenFull,
}: {
  api: PlatformApi
  memoryId: string
  title?: string
  leadingAction?: ReactNode
  actions?: ReactNode
  onMemoryLoaded?: (item: MemoryItemDetail) => void
  onOpenFull?: (item: MemoryItemDetail) => void
}) {
  const [item, setItem] = useState<MemoryItemDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const onMemoryLoadedRef = useRef(onMemoryLoaded)
  onMemoryLoadedRef.current = onMemoryLoaded

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.memoryItem(memoryId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setItem(res.item)
        onMemoryLoadedRef.current?.(res.item)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, memoryId, reloadTick])

  const paneTitle = item?.title || title || `记忆 · ${memoryId}`

  return (
    <section className="remote-pane workspace-resource-pane" aria-label={paneTitle}>
      <header className="remote-pane-header">
        <div className="remote-pane-title">
          {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
          <BookOpen size={16} aria-hidden="true" />
          <strong>{paneTitle}</strong>
        </div>
        <div className="remote-pane-actions">
          {item && onOpenFull ? (
            <Tooltip content="在信息中心打开编辑">
              <Button variant="quiet" size="sm" onClick={() => onOpenFull(item)}>
                <Maximize2 size={13} aria-hidden="true" />
                <span>编辑</span>
              </Button>
            </Tooltip>
          ) : null}
          {actions ? <div className="remote-inline-actions">{actions}</div> : null}
        </div>
      </header>

      <div className="workspace-resource-pane-body">
        {loading && !item ? (
          <div className="pane-unavailable">
            <p className="muted-note" role="status">正在读取记忆内容…</p>
          </div>
        ) : error || !item ? (
          <div className="pane-unavailable">
            <Notice tone="error">
              {error || '无法读取此记忆，可能已被删除或无权访问。'}
              <Button variant="quiet" size="sm" onClick={() => setReloadTick((n) => n + 1)}>重试</Button>
            </Notice>
          </div>
        ) : (
          <div className="memory-split-reader">
            <div className="memory-split-reader-inner">
              <h3>{item.title}</h3>
              {item.summary ? <p className="memory-split-summary">{item.summary}</p> : null}
              {item.tags.length > 0 ? (
                <div className="memory-split-tags">
                  {item.tags.map((tag) => (
                    <span key={tag} className="memory-split-tag">#{tag}</span>
                  ))}
                </div>
              ) : null}
              <MessageMarkdown text={item.content} active={false} historyReady />
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
