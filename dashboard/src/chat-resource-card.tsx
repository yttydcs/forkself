import { useEffect, useState } from 'react'
import {
  BookOpen,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  HardDrive,
  Image as ImageIcon,
  PanelRightOpen,
  Send,
  Table2,
  Trash2,
  Zap,
} from 'lucide-react'
import type { PlatformApi } from './api'
import { deliveredPreview, validAssetId } from './attachment-preview'
import { formatAttachmentSize } from './composer-helpers'
import { FieldHelpTooltip } from './form-controls'
import {
  formatRunDuration,
  parseScriptRunProgress,
  scriptRuntimeLabels,
  scriptRunStatusLabels,
} from './script-contract'
import type { ScriptRunProgress, ScriptRunStatus, ScriptRuntime } from './script-contract'
import { ScriptMilestoneTrack, summarizeMilestoneSubtitle } from './script-milestone-track'
import type { TableColumn, TableRow } from './table-contract'
import type {
  MessageAttachment,
  ResourceActivityAction,
  ResourceActivityData,
  ResourceActivityKind,
} from './types'
import { Button, Tooltip } from './ui'
import './chat-resource-card.css'

const validActivityKinds = new Set<ResourceActivityKind>([
  'table',
  'memory',
  'script',
  'script_run',
  'file',
  'drive_file',
  'event',
  'channel_message',
  'session',
])

const validActivityActions = new Set<ResourceActivityAction>([
  'created',
  'updated',
  'written',
  'ran',
  'uploaded',
  'sent',
  'deleted',
  'found',
])

const validResourceLinkKinds = new Set<ResourceActivityKind>([
  'table',
  'memory',
  'file',
  'drive_file',
  'script',
  'script_run',
  'session',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function parseResourceActivityData(value: unknown): ResourceActivityData | null {
  if (!isRecord(value)) return null
  const rawKind = asNonEmptyString(value.resourceKind)
  const rawAction = asNonEmptyString(value.action)
  const resourceId = asNonEmptyString(value.resourceId)
  if (!rawKind || !validActivityKinds.has(rawKind as ResourceActivityKind)) return null
  if (!rawAction || !validActivityActions.has(rawAction as ResourceActivityAction)) return null
  if (!resourceId || (rawKind === 'file' && !validAssetId(resourceId))) return null
  const title = asNonEmptyString(value.title) ?? resourceId
  const scope = asNonEmptyString(value.scope)
  const projectId = asNonEmptyString(value.projectId)
  const meta = isRecord(value.meta) ? value.meta : undefined
  return {
    resourceKind: rawKind as ResourceActivityKind,
    action: rawAction as ResourceActivityAction,
    resourceId,
    title,
    ...(scope ? { scope } : {}),
    ...(projectId ? { projectId } : {}),
    ...(meta ? { meta } : {}),
  }
}

export function resourceActivityKey(item: Pick<ResourceActivityData, 'resourceKind' | 'resourceId'>): string {
  return `${item.resourceKind}:${item.resourceId}`
}

export function mergeResourceActivity(
  existing: ResourceActivityData,
  incoming: ResourceActivityData,
): ResourceActivityData {
  const prevMeta = existing.meta ?? {}
  const nextMeta = incoming.meta ?? {}
  const mergedMeta: Record<string, unknown> = { ...prevMeta, ...nextMeta }

  // Accumulate row/col deltas across multiple writes in the same turn.
  const prevDeltaRows = asFiniteNumber(prevMeta.deltaRows)
  const nextDeltaRows = asFiniteNumber(nextMeta.deltaRows)
  if (prevDeltaRows !== undefined && nextDeltaRows !== undefined) {
    mergedMeta.deltaRows = prevDeltaRows + nextDeltaRows
  }
  const prevDeltaCols = asFiniteNumber(prevMeta.deltaCols)
  const nextDeltaCols = asFiniteNumber(nextMeta.deltaCols)
  if (prevDeltaCols !== undefined && nextDeltaCols !== undefined) {
    mergedMeta.deltaCols = prevDeltaCols + nextDeltaCols
  }
  // Preserve earliest prevVersion across multi-update turns on the same memory.
  if (prevMeta.prevVersion !== undefined && mergedMeta.prevVersion !== prevMeta.prevVersion) {
    mergedMeta.prevVersion = prevMeta.prevVersion
  }

  let action: ResourceActivityAction = incoming.action
  if (incoming.action === 'deleted') {
    action = 'deleted'
  } else if (existing.action === 'created' && (incoming.action === 'updated' || incoming.action === 'written')) {
    action = 'created'
  } else if (existing.action === 'uploaded' && incoming.action === 'updated') {
    action = 'uploaded'
  }

  return {
    ...existing,
    ...incoming,
    title: incoming.title || existing.title,
    action,
    ...(Object.keys(mergedMeta).length > 0 ? { meta: mergedMeta } : {}),
  }
}

export type ParsedResourceLink = {
  kind: ResourceActivityKind
  id: string
}

export function parseResourceUri(href?: string): ParsedResourceLink | null {
  if (!href) return null
  const match = /^(?:forkself|aib):\/\/([a-z_]+)\/(.+)$/i.exec(href.trim())
  if (!match) return null
  const kind = match[1].toLowerCase() as ResourceActivityKind
  if (!validResourceLinkKinds.has(kind)) return null
  let id = match[2]
  try {
    id = decodeURIComponent(id)
  } catch {
    // Keep raw id when percent-decoding fails.
  }
  id = id.trim()
  if (!id || id.includes('..') || /[\s<>"]/.test(id) || (kind === 'file' && !validAssetId(id))) return null
  return { kind, id }
}

export function extractResourceLinks(markdown: string): ResourceActivityData[] {
  if (!markdown || !/(?:forkself|aib):\/\//i.test(markdown)) return []
  // Ignore fenced code blocks so documentation examples do not spawn phantom cards.
  const stripped = markdown.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '')
  const regex = /\[([^\]\n]{1,160})\]\(([a-z]+:\/\/[a-z_]+\/[^)\s]+)\)/gi
  const results: ResourceActivityData[] = []
  const seen = new Set<string>()
  let match: RegExpExecArray | null
  while ((match = regex.exec(stripped)) !== null) {
    const label = match[1].trim()
    const parsed = parseResourceUri(match[2])
    if (!parsed) continue
    const key = `${parsed.kind}:${parsed.id}`
    if (seen.has(key)) continue
    seen.add(key)
    results.push({
      resourceKind: parsed.kind,
      action: 'found',
      resourceId: parsed.id,
      title: label || parsed.id,
    })
  }
  return results
}

function runtimeDisplay(raw?: string): string {
  if (!raw) return '脚本'
  const lower = raw.toLowerCase() as ScriptRuntime
  return scriptRuntimeLabels[lower] ?? raw
}

function formatCellPreviewValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return value.trim() || '—'
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (isRecord(entry)) {
          return asNonEmptyString(entry.label) ?? asNonEmptyString(entry.name) ?? asNonEmptyString(entry.title) ?? ''
        }
        return String(entry ?? '')
      })
      .filter(Boolean)
      .join('、') || '—'
  }
  if (isRecord(value)) {
    return asNonEmptyString(value.label) ?? asNonEmptyString(value.name) ?? asNonEmptyString(value.title) ?? '…'
  }
  return String(value)
}

function TableMiniPreview({
  api,
  tableId,
  refreshKey,
  onOpen,
}: {
  api: PlatformApi
  tableId: string
  refreshKey: string
  onOpen?: () => void
}) {
  const [columns, setColumns] = useState<TableColumn[]>([])
  const [rows, setRows] = useState<TableRow[]>([])
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    void Promise.all([
      api.table(tableId, controller.signal),
      api.queryTableRows(tableId, { limit: 3 }, controller.signal),
    ])
      .then(([detail, query]) => {
        if (!active || controller.signal.aborted) return
        setColumns(detail.table.columns.slice(0, 4))
        setRows(query.rows.slice(0, 3))
        setReady(true)
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setReady(false)
        }
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [api, tableId, refreshKey])

  if (!ready || columns.length === 0 || rows.length === 0) return null

  return (
    <div
      className="chat-table-preview"
      onClick={onOpen}
      role={onOpen ? 'presentation' : undefined}
    >
      <table>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.id}>{col.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {columns.map((col) => (
                <td key={col.id}>{formatCellPreviewValue(row.cells[col.id])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ResourceRowIcon({
  item,
  assetPreviewUrl,
}: {
  item: ResourceActivityData
  assetPreviewUrl?: string
}) {
  if (item.action === 'deleted') return <Trash2 size={14} aria-hidden="true" />
  if (item.resourceKind === 'table') return <Table2 size={15} aria-hidden="true" />
  if (item.resourceKind === 'memory') return <BookOpen size={14} aria-hidden="true" />
  if (item.resourceKind === 'script' || item.resourceKind === 'script_run') return <FileCode2 size={14} aria-hidden="true" />
  if (item.resourceKind === 'channel_message') return <Send size={13} aria-hidden="true" />
  if (item.resourceKind === 'event') return <Zap size={14} aria-hidden="true" />
  if (item.resourceKind === 'drive_file') return <HardDrive size={14} aria-hidden="true" />
  if (item.resourceKind === 'file') {
    if (assetPreviewUrl) {
      return <img className="chat-resource-icon-thumb" src={assetPreviewUrl} alt="" />
    }
    return item.meta?.previewable === true ? <ImageIcon size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />
  }
  return <FileText size={14} aria-hidden="true" />
}

function resolveScriptRunDetails(item: ResourceActivityData): {
  status?: ScriptRunStatus
  progress?: ScriptRunProgress
  runtimeLabel: string
  durationText?: string
  failed: boolean
  running: boolean
} {
  const meta = item.meta ?? {}
  const rawStatus = asNonEmptyString(meta.status)?.toLowerCase()
  const status = rawStatus as ScriptRunStatus | undefined
  const progress = parseScriptRunProgress(meta.progress)
  const runtimeLabel = runtimeDisplay(asNonEmptyString(meta.runtime))
  const durationMs = asFiniteNumber(meta.durationMs)
  const failed = status === 'failed' || status === 'timed_out' || Boolean(progress?.milestones.some((m) => m.status === 'failed'))
  const running = !failed && (status === 'queued' || status === 'starting' || status === 'running' || status === 'canceling')
  const durationText = !running && durationMs !== undefined && durationMs > 0 ? formatRunDuration({ durationMs }) : undefined
  return { status, progress, runtimeLabel, durationText, failed, running }
}

function buildRestrainedSubtitle(item: ResourceActivityData): { text: string; isDelta?: boolean } {
  const meta = item.meta ?? {}
  if (item.resourceKind === 'table') {
    const colCount = asFiniteNumber(meta.columnCount)
    const rowCount = asFiniteNumber(meta.rowCount)
    const deltaRows = asFiniteNumber(meta.deltaRows)
    const deltaCols = asFiniteNumber(meta.deltaCols)
    if (item.action === 'written' && deltaRows !== undefined && deltaRows !== 0) {
      return { text: `${deltaRows > 0 ? `+${deltaRows}` : deltaRows} 行`, isDelta: true }
    }
    if (item.action === 'updated' && deltaCols !== undefined && deltaCols !== 0) {
      return { text: `${deltaCols > 0 ? `+${deltaCols}` : deltaCols} 列`, isDelta: true }
    }
    const parts: string[] = []
    if (colCount !== undefined) parts.push(`${colCount} 列`)
    if (rowCount !== undefined) parts.push(`${rowCount} 行`)
    if (parts.length > 0) return { text: parts.join(' · ') }
    return { text: item.action === 'found' ? '数据表格' : '' }
  }
  if (item.resourceKind === 'memory') {
    const version = asFiniteNumber(meta.version)
    const prevVersion = asFiniteNumber(meta.prevVersion)
    if (item.action === 'updated' && prevVersion !== undefined && version !== undefined && prevVersion !== version) {
      return { text: `v${prevVersion} → v${version}`, isDelta: true }
    }
    if (version !== undefined) return { text: `v${version}` }
    const summary = asNonEmptyString(meta.summary)
    if (summary) return { text: summary.slice(0, 48) }
    return { text: item.action === 'found' ? '共享记忆' : '' }
  }
  if (item.resourceKind === 'script') {
    const rt = runtimeDisplay(asNonEmptyString(meta.runtime))
    const version = asFiniteNumber(meta.version)
    return { text: version !== undefined ? `${rt} · v${version}` : rt }
  }
  if (item.resourceKind === 'script_run') {
    const info = resolveScriptRunDetails(item)
    return { text: summarizeMilestoneSubtitle(info.runtimeLabel, info.progress, info.status, info.durationText) }
  }
  if (item.resourceKind === 'file' || item.resourceKind === 'drive_file') {
    const size = asFiniteNumber(meta.size)
    if (size !== undefined) return { text: formatAttachmentSize(size) }
    const mediaType = asNonEmptyString(meta.mediaType)
    if (mediaType) return { text: mediaType }
    return { text: item.action === 'found' ? '平台文件' : '' }
  }
  if (item.resourceKind === 'channel_message' || item.resourceKind === 'event') {
    const summary = asNonEmptyString(meta.summary)
    return { text: summary ? summary.slice(0, 64) : '' }
  }
  return { text: '' }
}

function buildStatusLabel(item: ResourceActivityData): string {
  if (item.action === 'found') return ''
  if (item.action === 'deleted') return '已删除'
  if (item.resourceKind === 'script_run') {
    const info = resolveScriptRunDetails(item)
    if (info.running && info.progress?.percent !== undefined) return `${info.progress.percent}%`
    if (info.status && scriptRunStatusLabels[info.status]) {
      return info.status === 'succeeded' ? '已通过' : scriptRunStatusLabels[info.status]
    }
    return '已执行'
  }
  switch (item.action) {
    case 'created': return '已创建'
    case 'updated': return '已更新'
    case 'written': return '已写入'
    case 'uploaded': return '已上传'
    case 'sent': return '已发送'
    case 'ran': return '已执行'
    default: return ''
  }
}

export function canCiteResourceActivity(item: ResourceActivityData): boolean {
  if (item.action === 'deleted') return false
  return item.resourceKind === 'table' || item.resourceKind === 'memory' || item.resourceKind === 'drive_file' || item.resourceKind === 'session'
}

export function previewableFileAttachment(item: ResourceActivityData, personal?: (file: MessageAttachment) => boolean): MessageAttachment | undefined {
  if (item.resourceKind !== 'file' || item.action === 'deleted') return
  const file = {
    assetId: item.resourceId,
    name: item.title,
    mediaType: asNonEmptyString(item.meta?.mediaType),
    size: asFiniteNumber(item.meta?.size),
    previewable: item.meta?.previewable === true,
  }
  if (deliveredPreview(file) || personal?.(file)) return file
}

export function isPreviewableFileActivity(item: ResourceActivityData): boolean {
  return !!previewableFileAttachment(item)
}

function OpenActionIcon({ item }: { item: ResourceActivityData }) {
  if (item.resourceKind === 'table' || item.resourceKind === 'memory' || item.resourceKind === 'script_run' ||
    item.resourceKind === 'session' || isPreviewableFileActivity(item)) {
    return <PanelRightOpen size={13} className="chat-resource-open-icon" aria-hidden="true" />
  }
  if (item.resourceKind === 'file') {
    if (!item.meta?.mediaType) return <ChevronRight size={13} className="chat-resource-open-icon" aria-hidden="true" />
    return <Download size={13} className="chat-resource-open-icon" aria-hidden="true" />
  }
  return <ChevronRight size={13} className="chat-resource-open-icon" aria-hidden="true" />
}

export function resourceActivityActionTip(item: ResourceActivityData): string {
  if (item.resourceKind === 'table') return '在右侧分屏打开数据表格'
  if (item.resourceKind === 'memory') return '在右侧分屏查看记忆'
  if (item.resourceKind === 'script_run') return '在右侧分屏查看运行日志'
  if (item.resourceKind === 'script') return '在脚本工作台查看'
  if (item.resourceKind === 'session') return '在右侧分屏打开会话'
  if (item.resourceKind === 'file') {
    const file = previewableFileAttachment(item)
    if (file) return deliveredPreview(file) === 'image' ? '预览图片' : '预览文件'
    return item.meta?.mediaType ? '下载文件' : '查看文件'
  }
  if (item.resourceKind === 'drive_file') return '在云盘文件中查看'
  return '查看投递记录'
}

export type ChatResourceCardCallbacks = {
  api?: PlatformApi
  readOnly?: boolean
  resolveAssetUrl?: (assetId: string, preview: boolean) => string
  onOpenResource?: (item: ResourceActivityData) => void
  onCiteResource?: (item: ResourceActivityData) => void
  onPreviewFile?: (attachment: MessageAttachment) => void
}

function ChatResourceRow({
  item,
  single,
  highlighted,
  callbacks,
}: {
  item: ResourceActivityData
  single: boolean
  highlighted?: boolean
  callbacks: ChatResourceCardCallbacks
}) {
  const { api, readOnly = false, resolveAssetUrl, onOpenResource, onCiteResource, onPreviewFile } = callbacks
  const deleted = item.action === 'deleted'
  const scriptInfo = item.resourceKind === 'script_run' ? resolveScriptRunDetails(item) : null
  const failed = Boolean(scriptInfo?.failed)
  const clickable = !readOnly && !deleted
  const subtitle = buildRestrainedSubtitle(item)
  const statusLabel = buildStatusLabel(item)
  const file = previewableFileAttachment(item)
  const actionTip = resourceActivityActionTip(item)
  const assetPreviewUrl = clickable && file && deliveredPreview(file) === 'image' && resolveAssetUrl
    ? resolveAssetUrl(item.resourceId, true)
    : undefined
  const showCite = clickable && Boolean(onCiteResource) && canCiteResourceActivity(item)
  const showTablePreview = single && clickable && Boolean(api) && item.resourceKind === 'table' && (item.action === 'created' || item.action === 'written')
  const showMilestoneTrack = Boolean(scriptInfo?.progress && (scriptInfo.progress.milestones.length > 0 || scriptInfo.progress.percent !== undefined))

  const handleOpen = () => {
    if (!clickable) return
    if (file && onPreviewFile) {
      onPreviewFile(file)
      return
    }
    onOpenResource?.(item)
  }

  const rowClasses = [
    'chat-resource-row',
    deleted ? 'tone-deleted' : '',
    failed ? 'tone-failed' : '',
    highlighted ? 'is-flash' : '',
  ].filter(Boolean).join(' ')

  const mainContent = (
    <>
      <span className="chat-resource-icon" aria-hidden="true">
        <ResourceRowIcon item={item} assetPreviewUrl={assetPreviewUrl} />
      </span>
      <span className="chat-resource-body">
        <span className="chat-resource-title">{item.title}</span>
        {subtitle.text ? (
          <span className="chat-resource-meta">
            <span className={subtitle.isDelta ? 'chat-resource-meta-delta' : undefined}>{subtitle.text}</span>
          </span>
        ) : null}
      </span>
    </>
  )

  return (
    <div className={rowClasses} data-resource-key={resourceActivityKey(item)}>
      <div className={`chat-resource-row-head${clickable ? '' : ' is-readonly'}`}>
        {clickable ? (
          <button type="button" className="chat-resource-main" onClick={handleOpen}>
            {mainContent}
          </button>
        ) : (
          <div className="chat-resource-main">{mainContent}</div>
        )}
        <div className="chat-resource-tail">
          {showCite ? (
            <Tooltip content="引用到输入框">
              <Button
                variant="quiet"
                size="sm"
                className="icon-button chat-resource-cite"
                aria-label={`引用 ${item.title} 到输入框`}
                onClick={(event) => {
                  event.stopPropagation()
                  onCiteResource?.(item)
                }}
              >
                @
              </Button>
            </Tooltip>
          ) : null}
          {clickable ? (
            <Tooltip content={actionTip}>
              <button
                type="button"
                className="chat-resource-status-btn"
                aria-label={`${item.title}：${actionTip}`}
                onClick={handleOpen}
              >
                {statusLabel ? <span>{statusLabel}</span> : null}
                <OpenActionIcon item={item} />
              </button>
            </Tooltip>
          ) : statusLabel ? (
            <span className="chat-resource-status-btn">
              <span>{statusLabel}</span>
            </span>
          ) : null}
        </div>
      </div>

      {showMilestoneTrack && scriptInfo?.progress ? (
        <ScriptMilestoneTrack
          progress={scriptInfo.progress}
          runStatus={scriptInfo.status}
          onClick={clickable ? handleOpen : undefined}
        />
      ) : null}

      {showTablePreview && api ? (
        <TableMiniPreview
          api={api}
          tableId={item.resourceId}
          refreshKey={`${asFiniteNumber(item.meta?.rowCount) ?? ''}:${asFiniteNumber(item.meta?.columnCount) ?? ''}:${asFiniteNumber(item.meta?.deltaRows) ?? ''}`}
          onOpen={handleOpen}
        />
      ) : null}
    </div>
  )
}

export function ChatResourceCardGroup({
  items,
  variant,
  highlightedKey,
  callbacks,
}: {
  items: readonly ResourceActivityData[]
  variant: 'activity' | 'found'
  highlightedKey?: string | null
  callbacks: ChatResourceCardCallbacks
}) {
  if (items.length === 0) return null
  const single = items.length === 1
  const isLive = items.some((item) => item.resourceKind === 'script_run' && resolveScriptRunDetails(item).running)
  const groupLabel = variant === 'found' ? '找到的资源' : '平台变更'
  const helpText = variant === 'found'
    ? '仅展示助手最终确认并交付的资源；检索过程中翻阅的候选条目已折叠在工具调用内，不会产生平台变更。'
    : '同回合对平台资源的创建、更新、执行与删除会自动聚合在此卡片内；纯读取查询保留在工具调用记录中。'

  return (
    <section
      className={`chat-resource-card${isLive ? ' is-live' : ''}`}
      aria-label={single ? `${groupLabel}：${items[0].title}` : `${groupLabel}（${items.length}）`}
    >
      {!single ? (
        <div className="chat-resource-group-head">
          <span className="chat-resource-group-title">
            <span>{groupLabel}</span>
            <span className="chat-resource-count">{items.length}</span>
            <FieldHelpTooltip content={helpText} label={`查看${groupLabel}说明`} />
          </span>
        </div>
      ) : null}
      {items.map((item) => {
        const key = resourceActivityKey(item)
        return (
          <ChatResourceRow
            key={`${variant}:${key}:${item.action}`}
            item={item}
            single={single}
            highlighted={highlightedKey === key}
            callbacks={callbacks}
          />
        )
      })}
    </section>
  )
}
