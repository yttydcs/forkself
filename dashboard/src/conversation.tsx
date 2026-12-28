import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SessionEventsContext } from './session-events-context'
import { useCanPreviewPersonal } from './personal-plugin-context'
import { useIncrementalTranscript } from './incremental-transcript'
import { useEarlierHistory, type EarlierHistory } from './use-earlier-history'
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Archive, ArchiveRestore, ArrowDown, ArrowRightLeft, ArrowUp, BookmarkPlus, BookOpen, Boxes, Briefcase, Check, ChevronDown, CircleHelp, Clock, Copy, ExternalLink, FileCode, FileCode2, FileDiff, FileText, Folder, FolderKanban, GitBranch, GripVertical, HardDrive, Info, LayoutGrid, Mail, Monitor, PanelRightOpen, Pencil, RefreshCw, Send, ShieldCheck, ShieldOff, Table2, Trash2, X, Zap } from 'lucide-react'
import type { Case, CaseMergeBackResult, ComposerAttachmentItem, CreateBranchWorkspaceInput, DelegationStartedData, GitDiffResponse, HandoffFromData, Harness, InboxEventItem, InspectResult, Machine, MergeBackWorkspaceInput, MessageAttachment, MessageInput, MessageReference, Model, PermissionOption, PermissionRequest, PresenceViewer, Project, ProjectDetail, ProjectRole, ResourceActivityData, SendMessageResult, Session, SessionEvent, SessionInboxItem, StartConversationInput, Token, User, Workspace, WorkspaceDiffResponse, WorkspaceMergeBackResult } from './types'
import { friendlyWorkspace, ProposalCard } from './case-chat'
import type { ProposalActions, Resolution } from './case-chat'
import { CaseHandoffInlineCard } from './case-handoff-modal'
import { boardCaseStatusLabels, type BoardCase } from './case-board-contract'
import { suggestWorkspaceBranchName } from './workspace-contract'
import { deviceTypeLabels, deviceTypes } from './device-resource-contract'
import type { DeviceType } from './device-resource-contract'
import { buildSkillHighlightIndex, canCreateProjectSession, isDirectoryWithinRoots, MAX_ATTACHMENTS, restoreComposerAttachment, sameDirectoryPath, selectCapableMachine, summarizeDirectoryLabel } from './composer-helpers'
import { catalogAutoRefreshSignal } from './catalog-status'
import type { EnsureCatalogFn, EnsureCatalogOptions, ModelSettingsEntryState } from './catalog-status'
import { GitDiffModal } from './git-diff-modal'
export { GitDiffModal } from './git-diff-modal'
import { WorkspaceDetailModal } from './workspace-detail-modal'
export { WorkspaceDetailModal } from './workspace-detail-modal'
import type { ComposerReferenceOption } from './composer-helpers'
import { UserAvatar, isSafeAvatarUrl } from './user-avatar'
import { ApiError, platformAssetUrl, sessionAttachmentUrl } from './api'
import { useHandoffWorkspaces } from './use-handoff-workspaces'
import type { PlatformApi } from './api'
import type { ComposerReview, ReviewCitation } from './review-citation'
import type { MemoryItemDetail, MemoryScopeInfo } from './memory-contract'
import { SelectControl } from './select-control'
import type { ChoiceOption } from './select-control'
import { FormField, FieldHelpTooltip } from './form-controls'
import {
  ChatResourceCardGroup,
  type ChatResourceCardCallbacks,
  extractResourceLinks,
  mergeResourceActivity,
  parseResourceActivityData,
  previewableFileAttachment,
  resourceActivityKey,
} from './chat-resource-card'
import { EnsureToastProvider, useToast } from './toast'
import { SessionQuestionGate } from './session-question-provider'
import { SessionQuestionCard } from './session-question-card'
import { errorMessage } from './use-platform'
import { Button, DiscardConfirmDialog, Modal, Notice, PresenceDot, Status, statusNames, time, Tooltip, useFloatingPosition } from './ui'
import { canAutoResumeSession, isBusySession, isCapacityBlockingSession, latestErrorSequence, sessionArchiveAction, terminalStatuses } from './session-state'
import { diagnosticCopyText, eventDiagnostic, presentDiagnostic } from './diagnostics'
import type { Diagnostic } from './diagnostics'
import { Composer, type ComposerAttachmentDraft } from './composer'
import { HarnessIcon } from './harness-icon'
import { autoApproveHint, harnessLabel } from './harness-label'
import { DeviceIcon } from './device-icon'
import { MachineIcon } from './machine-icon'
import { SessionActivity } from './session-activity'
import { MessagePresenceReaders, SessionPresenceBar, isSelfViewer } from './session-presence'
import { MessageMarkdown } from './message-markdown'
import type { ReviewSnapshotTarget } from './review-snapshot'
import { ShareButton } from './share-button'
import { AttachmentPreview, deliveredPreview, MessageAttachments, parseEventAttachments } from './conversation-attachments'
import { ContentEditor } from './content-editor'
import { ToolCallCard, toolCallIdentity } from './conversation-tools'
import type { ToolTranscriptItem } from './conversation-tools'
import { ToolCallGroup } from './tool-call-group'
import { ConversationActivity } from './conversation-activity'
import { EditableSessionTitle } from './inline-title-editor'
import './conversation-presentation.css'
import './conversation-history.css'
import './conversation-work-cases.css'
import { latestResultSequence } from './session-unread'

const emptyHistory: SessionEvent[] = []

// scrollTop can be fractional, while scrollHeight and clientHeight are rounded.
function distanceFromBottom(element: HTMLElement) {
  return element.scrollHeight - element.clientHeight - element.scrollTop
}

function bottomPosition(element: HTMLElement) {
  return { top: element.scrollTop, limit: element.scrollHeight - element.clientHeight }
}

function movedUpFromBottom(element: HTMLElement, previous: ReturnType<typeof bottomPosition>) {
  // At non-integer zoom one wheel step can be less than one CSS pixel.
  // Compare actual offsets, except when reflow shortened the scroll range.
  return element.scrollHeight - element.clientHeight >= previous.limit && element.scrollTop < previous.top
}

export function pendingPermissions(events: SessionEvent[]): PermissionRequest[] {
  const pending = new Map<string, PermissionRequest>()
  for (const event of events) {
    const data = event.data
    if (event.type === 'permission_request' && data && typeof data.requestId === 'string' && Array.isArray(data.options)) {
      const options = data.options.flatMap((value: unknown) => {
        if (!value || typeof value !== 'object') return []
        const option = value as Record<string, unknown>
        return typeof option.id === 'string' && typeof option.name === 'string'
          ? [{ id: option.id, name: option.name, kind: typeof option.kind === 'string' ? option.kind : undefined }]
          : []
      })
      pending.set(data.requestId, {
        requestId: data.requestId,
        title: typeof data.title === 'string' ? data.title : 'Harness 请求审批',
        options,
        details: data.details && typeof data.details === 'object' && !Array.isArray(data.details) ? data.details as Record<string, unknown> : undefined,
      })
    }
    if (event.type === 'permission_resolved' && typeof data?.requestId === 'string') pending.delete(data.requestId)
    if (event.type === 'status' && ['idle', 'closed', 'error', 'interrupted'].includes(String(data?.status))) pending.clear()
  }
  return [...pending.values()]
}

type DiagnosticReport = { raw: string; sequence?: number; createdAt?: string }
type DiagnosticItem = { key: string; role: 'diagnostic'; text: string; diagnostic: Diagnostic; reports: DiagnosticReport[] }
type DelegationItem = { key: string; role: 'delegation'; text: string; event: SessionEvent; delegation: DelegationStartedData }
type ResourceActivityItem = { key: string; role: 'resource-activity'; text: string; event: SessionEvent; events: SessionEvent[]; activity: ResourceActivityData; turnKey: string }
type TranscriptItem = { key: string; role: 'user' | 'assistant' | 'notice' | 'inbox'; text: string; event: SessionEvent; endSequence?: number; settled?: boolean; inboxEvents?: InboxEventItem[]; deliveries?: MessageAttachment[]; linkedFiles?: MessageAttachment[]; deliveryRange?: [number, number]; turnKey?: string } | ToolTranscriptItem | DiagnosticItem | DelegationItem | ResourceActivityItem

const validRefKinds = new Set<MessageReference['kind']>(['file', 'drive_file', 'session', 'memory', 'table', 'device', 'machine'])
const validInboxKinds = new Set<InboxEventItem['kind']>(['user', 'agent_message', 'session_watch', 'schedule', 'connector'])
const validDeviceTypes = new Set<DeviceType>(deviceTypes)

type DevicePermissionPreview = {
  deviceId?: string
  deviceName?: string
  deviceType: DeviceType
  commandSummary?: string
}

function parseDevicePermissionDetails(details?: Record<string, unknown>): DevicePermissionPreview | null {
  if (!details) return null
  const deviceName = typeof details.deviceName === 'string' && details.deviceName.trim() ? details.deviceName.trim() : undefined
  const rawType = typeof details.deviceType === 'string' ? details.deviceType.trim().toLowerCase() : ''
  const hasKnownType = validDeviceTypes.has(rawType as DeviceType)
  const commandSummary = typeof details.commandSummary === 'string' && details.commandSummary.trim() ? details.commandSummary.trim() : undefined
  const deviceId = typeof details.deviceId === 'string' && details.deviceId.trim() ? details.deviceId.trim() : undefined
  if (!deviceName && !hasKnownType && !commandSummary) return null
  return {
    deviceId,
    deviceName,
    deviceType: hasKnownType ? (rawType as DeviceType) : 'other',
    commandSummary,
  }
}

function isRejectPermissionOption(option: PermissionOption): boolean {
  return Boolean(option.kind?.startsWith('reject') || option.id === 'deny' || option.id === 'reject')
}

function DevicePermissionContext({ preview, compact = false }: { preview: DevicePermissionPreview; compact?: boolean }) {
  const displayName = preview.deviceName || preview.deviceId || deviceTypeLabels[preview.deviceType]
  return (
    <div className={`permission-device-context${compact ? ' is-compact' : ''}`}>
      {preview.deviceName || preview.deviceId || preview.deviceType !== 'other' ? (
        <Tooltip content={`${displayName} · ${deviceTypeLabels[preview.deviceType]}`}>
          <span className="permission-device-badge">
            <DeviceIcon type={preview.deviceType} size={12} />
            <span className="permission-device-name">{displayName}</span>
            <span className="permission-device-type">{deviceTypeLabels[preview.deviceType]}</span>
          </span>
        </Tooltip>
      ) : null}
      {preview.commandSummary ? (
        <Tooltip content={preview.commandSummary}>
          <code className="permission-device-command mono">
            {preview.commandSummary}
          </code>
        </Tooltip>
      ) : null}
    </div>
  )
}

function parseDelegationStartedData(value: unknown, fallbackTitle?: string): DelegationStartedData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  if (typeof obj.childSessionId !== 'string' || !obj.childSessionId.trim()) return null
  const title = typeof obj.title === 'string' && obj.title.trim()
    ? obj.title.trim()
    : (fallbackTitle?.trim() || '子会话任务')
  return {
    childSessionId: obj.childSessionId.trim(),
    title,
    machineId: typeof obj.machineId === 'string' ? obj.machineId : '',
    machineName: typeof obj.machineName === 'string' ? obj.machineName : '',
    harnessId: typeof obj.harnessId === 'string' ? obj.harnessId : '',
    ...(typeof obj.modelId === 'string' && obj.modelId.trim() ? { modelId: obj.modelId.trim() } : {}),
    ...(typeof obj.cwd === 'string' && obj.cwd.trim() ? { cwd: obj.cwd.trim() } : {}),
    ...(typeof obj.routedCrossMachine === 'boolean' ? { routedCrossMachine: obj.routedCrossMachine } : {}),
    ...(typeof obj.worktree === 'boolean' ? { worktree: obj.worktree } : {}),
    ...(typeof obj.worktreeBranch === 'string' && obj.worktreeBranch.trim() ? { worktreeBranch: obj.worktreeBranch.trim() } : {}),
  }
}

function parseEventHandoffFrom(value: unknown): HandoffFromData | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const obj = value as Record<string, unknown>
  if (typeof obj.id !== 'string' || !obj.id.trim()) return null
  if (typeof obj.title !== 'string' || !obj.title.trim()) return null
  const upToSequence = typeof obj.upToSequence === 'number' && Number.isSafeInteger(obj.upToSequence) && obj.upToSequence > 0
    ? obj.upToSequence
    : undefined
  const mode = obj.mode === 'branch' || obj.mode === 'handoff' ? obj.mode : undefined
  return {
    id: obj.id.trim(),
    title: obj.title.trim(),
    ...(typeof obj.harnessId === 'string' && obj.harnessId.trim() ? { harnessId: obj.harnessId.trim() } : {}),
    ...(upToSequence !== undefined ? { upToSequence } : {}),
    ...(mode !== undefined ? { mode } : {}),
  }
}

function parseEventReferences(value: unknown): MessageReference[] {
  if (!Array.isArray(value)) return []
  const refs: MessageReference[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    if (typeof obj.kind !== 'string' || !validRefKinds.has(obj.kind as MessageReference['kind'])) continue
    if (typeof obj.id !== 'string' || !obj.id.trim()) continue
    refs.push({
      kind: obj.kind as MessageReference['kind'],
      id: obj.id,
      ...(typeof obj.label === 'string' && obj.label.trim() ? { label: obj.label } : {}),
      ...(typeof obj.sublabel === 'string' && obj.sublabel.trim() ? { sublabel: obj.sublabel } : {}),
    })
  }
  return refs
}

function parseEventInboxItems(value: unknown): InboxEventItem[] {
  if (!Array.isArray(value)) return []
  const items: InboxEventItem[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    const kind: InboxEventItem['kind'] = typeof obj.kind === 'string' && validInboxKinds.has(obj.kind as InboxEventItem['kind'])
      ? (obj.kind as InboxEventItem['kind'])
      : 'agent_message'
    const refs = parseEventReferences(obj.references)
    const attachments = parseEventAttachments(obj.attachments)
    items.push({
      ...(typeof obj.id === 'string' ? { id: obj.id } : {}),
      kind,
      ...(typeof obj.source === 'string' ? { source: obj.source } : {}),
      ...(typeof obj.senderName === 'string' ? { senderName: obj.senderName } : {}),
      ...(typeof obj.text === 'string' ? { text: obj.text } : {}),
      ...(typeof obj.summary === 'string' ? { summary: obj.summary } : {}),
      ...(refs.length ? { references: refs } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(typeof obj.createdAt === 'string' ? { createdAt: obj.createdAt } : {}),
    })
  }
  return items
}

function inboxSenderLabel(item: InboxEventItem): string {
  if (item.senderName?.trim()) return item.senderName.trim()
  if (item.source?.trim()) return item.source.trim()
  if (item.kind === 'agent_message') return '协作智能体'
  if (item.kind === 'session_watch') return '子会话状态通知'
  if (item.kind === 'schedule') return '定时触发'
  if (item.kind === 'connector') return '外部事件'
  return '排队消息'
}

function ReferenceChipIcon({ item }: { item: MessageReference }) {
  if (item.kind === 'drive_file') return <HardDrive size={11} aria-hidden="true" />
  if (item.kind === 'file') {
    return item.sublabel === 'dir'
      ? <Folder size={11} aria-hidden="true" />
      : <FileCode size={11} aria-hidden="true" />
  }
  if (item.kind === 'session') return <HarnessIcon harness={{ id: item.sublabel || 'codex' }} size={12} />
  if (item.kind === 'memory') return <BookOpen size={12} aria-hidden="true" />
  if (item.kind === 'table') return <Table2 size={12} aria-hidden="true" />
  if (item.kind === 'device') return <DeviceIcon type="other" size={12} />
  return <MachineIcon os={item.sublabel ?? ''} size={12} />
}

const referenceKindTitle: Record<MessageReference['kind'], string> = {
  file: '点击复制相对路径',
  drive_file: '打开云盘空间查看',
  session: '在右侧分屏打开会话',
  memory: '查看记忆',
  table: '查看数据表格',
  device: '查看设备',
  machine: '查看机器',
}

type QueuedFollowup = {
  id: string
  envelopeId?: string
  text: string
  attachments?: MessageAttachment[]
  scheduledOnly?: boolean
  submittedAtRevision?: number
}

type SteerMode = 'steer' | 'interrupt_and_send' | 'deliver'

function steerNotice(mode: SteerMode) {
  if (mode === 'steer') return '已引导注入当前回合'
  return mode === 'interrupt_and_send' ? '已中断当前回合，将立即发送' : '已立即发送'
}

function mergeInbox(items: SessionInboxItem[], current: QueuedFollowup[], revision: number) {
  const ids = new Set(items.map(item => item.id))
  const knownFiles = new Map(current.map(item => [item.id, item.attachments]))
  return [
    ...items.map(({ id, text, source, kind, scheduledOnly, attachments }) => ({
      id, envelopeId: id, text, attachments: attachments ?? knownFiles.get(id),
      scheduledOnly: scheduledOnly === true || source === 'work_case' || kind === 'project_request'
        || (kind === 'message' && (source === 'resident' || source === 'timer')),
    })),
    // A read started before a send completed may not include its envelope yet.
    ...current.filter(item => item.submittedAtRevision === revision && !ids.has(item.id)),
  ]
}

function QueueDock({ items, disabled, nativeSteer, onMove, onSteer, onCancel, resolveUrl, onPreview }: {
  items: QueuedFollowup[]
  disabled: boolean
  nativeSteer: boolean
  resolveUrl: (assetId: string, preview: boolean) => string
  onPreview: (attachment: MessageAttachment) => void
  onMove?: (from: number, to: number) => void
  onSteer?: (item: QueuedFollowup) => void
  onCancel?: (item: QueuedFollowup, edit: boolean) => void
}) {
  const [dragId, setDragId] = useState<string>()
  const [target, setTarget] = useState<number>()
  const from = items.findIndex(item => item.id === dragId)
  const sortable = Boolean(onMove && items.length > 1)
  const label = nativeSteer ? '引导' : '插队发送'

  function endDrag() {
    setDragId(undefined)
    setTarget(undefined)
  }

  return (
    <section className="composer-queue-dock" aria-label="排队中的消息">
      <header>
        <Clock size={13} />待发送 · {items.length} 条
        {sortable && <span>拖拽排序</span>}
      </header>
      <div className="composer-queue-list">
        {items.map((item, index) => (
          <div
            key={item.id}
            className="composer-queue-item"
            data-dragging={from === index || undefined}
            data-drop={index === target && from !== index ? (from < index ? 'after' : 'before') : undefined}
            draggable={sortable && !disabled}
            tabIndex={sortable ? 0 : undefined}
            aria-keyshortcuts={sortable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            onKeyDown={event => {
              if (!event.altKey || !sortable || disabled || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              onMove?.(index, index + (event.key === 'ArrowUp' ? -1 : 1))
            }}
            onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', item.id)
              setDragId(item.id)
            }}
            onDragOver={event => {
              if (from < 0 || disabled) return
              event.preventDefault()
              setTarget(index)
            }}
            onDrop={event => {
              if (from < 0 || disabled) return
              event.preventDefault()
              endDrag()
              onMove?.(from, index)
            }}
            onDragEnd={endDrag}
          >
            <GripVertical size={14} aria-hidden="true" />
            {item.attachments?.length ? (
              <span className="composer-queue-files">
                {item.attachments.map(file => {
                  const preview = deliveredPreview(file)
                  const name = file.name || '附件'
                  return preview ? (
                    <button type="button" key={file.assetId} title={name} aria-label={`预览排队附件 ${name}`} onClick={() => onPreview(file)}>
                      {preview === 'image'
                        ? <img alt="" src={resolveUrl(file.assetId, true)} loading="lazy" draggable={false} />
                        : <FileText size={15} />}
                    </button>
                  ) : <FileText key={file.assetId} size={15} aria-label={name} />
                })}
              </span>
            ) : null}
            <span className="composer-queue-text" title={item.text}>{item.text || item.attachments?.map(file => file.name || '附件').join('、') || '[附件]'}</span>
            {item.envelopeId && (
              <div className="composer-queue-actions">
                {onSteer && !item.scheduledOnly && (
                  <button type="button" disabled={disabled} onClick={() => onSteer(item)}
                    aria-label={label}
                    title={nativeSteer ? '引导当前回合' : '中断当前回合并立即发送'}>
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                )}
                {onCancel && !item.scheduledOnly && (
                  <>
                    <button type="button" disabled={disabled || (!item.text && !item.attachments?.length)} aria-label="返回编辑" title="返回编辑" onClick={() => onCancel(item, true)}>
                      <Pencil size={13} />
                    </button>
                    <button type="button" disabled={disabled} aria-label="撤回排队消息" title="撤回排队消息" onClick={() => onCancel(item, false)}>
                      <X size={14} />
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

function detectReplayedResumeIndices(events: readonly SessionEvent[]): Set<number> {
  const replayed = new Set<number>()
  let firstNativeIdx = -1
  for (let idx = 0; idx < events.length; idx += 1) {
    if (events[idx].type !== 'native_session') continue
    if (firstNativeIdx < 0) {
      firstNativeIdx = idx
      continue
    }
    let cursor = idx - 1
    const candidates: number[] = []
    while (cursor > firstNativeIdx) {
      const candidate = events[cursor]
      if (candidate.eventId.startsWith('controller_') || candidate.type === 'file_delivery' || candidate.type === 'file_delivery_link' || candidate.type === 'status' || candidate.type === 'native_session') {
        break
      }
      candidates.push(cursor)
      cursor -= 1
    }
    const boundary = cursor >= 0 ? events[cursor] : undefined
    const boundaryStatus = boundary?.type === 'status' && typeof boundary.data?.status === 'string' ? boundary.data.status : undefined
    if (
      candidates.length > 0 &&
      boundary &&
      (boundary.eventId.startsWith('controller_') || (boundary.type === 'status' && boundaryStatus !== 'running' && boundaryStatus !== 'waiting_permission'))
    ) {
      for (const replayIdx of candidates) replayed.add(replayIdx)
    }
  }
  return replayed
}

export function transcript(events: SessionEvent[], sessionError?: string, startupError?: string | null): TranscriptItem[] {
  const result: TranscriptItem[] = []
  const replies = new Map<string, TranscriptItem>()
  const linkedDeliveries: { source: string; sessionId: string; assetId: string; retrieved?: MessageAttachment }[] = []
  const replayedIndices = detectReplayedResumeIndices(events)
  let failures = new Map<string, DiagnosticItem>()
  let tools = new Map<string, ToolTranscriptItem>()
  let turnActivities = new Map<string, ResourceActivityItem>()
  let status: string | undefined
  let turnId: string | undefined
  let turnKey = 'turn-0'
  let turnCounter = 0
  let groupKey = 'start'
  let messageTail: TranscriptItem | undefined
  const finalizeMessageTail = () => {
    if (messageTail?.role === 'assistant') messageTail.settled = true
    messageTail = undefined
  }
  for (let index = 0; index < events.length; index += 1) {
    if (replayedIndices.has(index)) continue
    const event = events[index]
    const nextTurnId = typeof event.data?.turnId === 'string' ? event.data.turnId : typeof event.data?.turn_id === 'string' ? event.data.turn_id : undefined
    const nextStatus = event.type === 'status' && typeof event.data?.status === 'string' ? event.data.status : status
    const newTurn = event.type === 'user_message' || ['turn_started', 'turn_start'].includes(event.type) || Boolean(nextTurnId && nextTurnId !== turnId) || (nextStatus === 'running' && status !== 'running' && status !== 'waiting_permission')
    if (newTurn) {
      failures = new Map()
      tools = new Map()
      turnActivities = new Map()
      turnCounter += 1
      turnKey = `turn-${turnCounter}`
    }
    // Reset grouping only on real turn/termination boundaries; keep mid-turn
    // permission waits and repeated running heartbeats inside the same group.
    if (
      newTurn ||
      ['turn_completed', 'turn_complete', 'turn_finished', 'turn_end', 'turn_failed', 'turn_interrupted'].includes(event.type) ||
      (nextStatus !== status && nextStatus !== 'running' && nextStatus !== 'waiting_permission')
    ) {
      groupKey = event.eventId
      finalizeMessageTail()
    }
    if (nextTurnId) turnId = nextTurnId
    status = nextStatus
    const diagnostic = eventDiagnostic(event)
    if (diagnostic) {
      groupKey = event.eventId
      finalizeMessageTail()
      const previous = diagnostic.mergeable === false ? undefined : failures.get(diagnostic.fingerprint)
      const report = { raw: diagnostic.raw, sequence: event.sequence, createdAt: event.createdAt }
      if (previous) previous.reports.push(report)
      else {
        const item: DiagnosticItem = { key: event.eventId, role: 'diagnostic', text: diagnostic.title, diagnostic, reports: [report] }
        if (diagnostic.mergeable !== false) failures.set(diagnostic.fingerprint, item)
        result.push(item)
      }
      continue
    }
    if (event.type === 'file_delivery_link') {
      const { sourceEventId: source, assetId } = event.data ?? {}
      if (typeof source === 'string' && typeof assetId === 'string') {
        linkedDeliveries.push({ source, sessionId: event.sessionId, assetId })
      }
      continue
    }
    if (event.type === 'file_delivery') {
      const deliveries = parseEventAttachments(event.data?.attachments)
      if (!deliveries.length) continue
      const source = event.data?.sourceEventId
      if (typeof source === 'string' && source) {
        // A user fetching an older file does not start or interrupt an assistant reply.
        if (event.data?.retrieved === true) {
          if (!event.data.markdownAssetId) {
            for (const retrieved of deliveries) linkedDeliveries.push({ source, sessionId: event.sessionId, assetId: retrieved.assetId, retrieved })
          }
          continue
        }
        for (const { assetId } of deliveries) linkedDeliveries.push({ source, sessionId: event.sessionId, assetId })
      }
      groupKey = event.eventId
      finalizeMessageTail()
      result.push({ key: event.eventId, role: 'assistant', text: '', event, settled: true, turnKey, deliveries })
      continue
    }
    if (event.type === 'assistant_delta') {
      const previous = result[result.length - 1]
      if (previous === messageTail && previous?.role === 'assistant' && previous.event.type === 'assistant_delta') {
        previous.text += event.text ?? ''
        previous.endSequence = event.sequence
      } else {
        finalizeMessageTail()
        messageTail = { key: event.eventId, role: 'assistant', text: event.text ?? '', event, endSequence: event.sequence, turnKey }
        result.push(messageTail)
      }
      groupKey = event.eventId
      continue
    }
    if (['user_message', 'assistant_message', 'inbox_events', 'inbox_batch', 'inbox_message', 'inbox_received'].includes(event.type)) {
      const inboxItems = event.type !== 'assistant_message' ? parseEventInboxItems(event.data?.inboxEvents) : []
      if (inboxItems.length > 0) {
        groupKey = event.eventId
        finalizeMessageTail()
        messageTail = { key: event.eventId, role: 'inbox', text: event.text ?? '', event, inboxEvents: inboxItems }
        result.push(messageTail)
        continue
      }
      if (event.type === 'inbox_received') {
        const eventAttachments = parseEventAttachments(event.data?.attachments)
        const eventRefs = parseEventReferences(event.data?.references)
        if ((event.text ?? '').trim() || eventAttachments.length > 0) {
          const fallbackKind: InboxEventItem['kind'] = typeof event.data?.kind === 'string' && validInboxKinds.has(event.data.kind as InboxEventItem['kind'])
            ? (event.data.kind as InboxEventItem['kind'])
            : 'user'
          groupKey = event.eventId
          finalizeMessageTail()
          messageTail = {
            key: event.eventId,
            role: 'inbox',
            text: event.text ?? '',
            event,
            inboxEvents: [{
              kind: fallbackKind,
              ...(typeof event.data?.senderName === 'string' ? { senderName: event.data.senderName } : {}),
              ...(typeof event.data?.source === 'string' ? { source: event.data.source } : {}),
              ...(event.text ? { text: event.text } : {}),
              ...(eventRefs.length ? { references: eventRefs } : {}),
              ...(eventAttachments.length ? { attachments: eventAttachments } : {}),
              createdAt: event.createdAt,
            }],
          }
          result.push(messageTail)
        }
        continue
      }
      if (event.type !== 'user_message' && event.type !== 'assistant_message') continue
      const role = event.type === 'user_message' ? 'user' : 'assistant'
      const previous = result.at(-1)
      groupKey = event.eventId
      if (role === 'assistant' && previous === messageTail && previous?.role === 'assistant' && previous.text === event.text) {
        replies.set(`${event.sessionId}:${event.eventId}`, previous)
        previous.endSequence = event.sequence
        previous.settled = true
        continue
      }
      finalizeMessageTail()
      messageTail = { key: event.eventId, role, text: event.text ?? '', event, settled: role === 'assistant', turnKey }
      result.push(messageTail)
      continue
    }
    if (event.type === 'resource_activity') {
      const activity = parseResourceActivityData(event.data)
      if (activity) {
        const resKey = resourceActivityKey(activity)
        // Update an existing item in the same turn (or an earlier script_run across turns)
        // so live progress / multi-step writes evolve one card instead of spamming.
        let existing = turnActivities.get(resKey)
        if (!existing && activity.resourceKind === 'script_run') {
          for (let i = result.length - 1; i >= 0; i -= 1) {
            const candidate = result[i]
            if (candidate.role === 'resource-activity' && resourceActivityKey(candidate.activity) === resKey) {
              existing = candidate
              break
            }
          }
        }
        if (existing) {
          existing.activity = mergeResourceActivity(existing.activity, activity)
          existing.events.push(event)
          existing.event = event
          existing.text = existing.activity.title
        } else {
          const item: ResourceActivityItem = {
            key: event.eventId,
            role: 'resource-activity',
            text: activity.title,
            event,
            events: [event],
            activity,
            turnKey,
          }
          turnActivities.set(resKey, item)
          result.push(item)
        }
        continue
      }
    }
    if (['tool_call', 'tool_result'].includes(event.type)) {
      const id = toolCallIdentity(event)
      const previous = id ? tools.get(id) : undefined
      if (previous) {
        previous.events.push(event)
        previous.event = event
        continue
      }
      const isSubagentCall = Boolean(id && /^[0-9a-f-]{8,}:/i.test(id))
      const tail = result[result.length - 1]
      const streamingTail = tail === messageTail && tail?.role === 'assistant' && tail.event.type === 'assistant_delta'
      if (isSubagentCall && streamingTail) {
        const beforeTail = result[result.length - 2]
        const subagentGroupKey = beforeTail?.role === 'detail' && beforeTail.turnKey === turnKey ? beforeTail.groupKey : groupKey
        const item: ToolTranscriptItem = {
          key: event.eventId,
          role: 'detail',
          text: event.text ?? (typeof event.data?.title === 'string' ? event.data.title : event.type === 'tool_call' ? '工具调用' : '工具结果'),
          event,
          events: [event],
          groupKey: subagentGroupKey,
          turnKey,
        }
        if (id) tools.set(id, item)
        result.splice(result.length - 1, 0, item)
        continue
      }
      finalizeMessageTail()
      const item: ToolTranscriptItem = {
        key: event.eventId,
        role: 'detail',
        text: event.text ?? (typeof event.data?.title === 'string' ? event.data.title : event.type === 'tool_call' ? '工具调用' : '工具结果'),
        event,
        events: [event],
        groupKey,
        turnKey,
      }
      if (id) tools.set(id, item)
      result.push(item)
    }
    if (event.type === 'delegation_started') {
      const delegation = parseDelegationStartedData(event.data, event.text)
      if (delegation) {
        groupKey = event.eventId
        finalizeMessageTail()
        result.push({ key: event.eventId, role: 'delegation', text: delegation.title, event, delegation })
        continue
      }
    }
    if (['error', 'notice'].includes(event.type)) {
      if (event.type === 'notice' && event.text === 'ACP session update') continue
      groupKey = event.eventId
      finalizeMessageTail()
      result.push({ key: event.eventId, role: 'notice', text: event.text ?? '会话状态已更新。', event })
    }
  }
  // Upload receipts and the final text can arrive in either order.
  if (linkedDeliveries.length) {
    const delivered = new Map<string, MessageAttachment>()
    for (const item of result) {
      if (item.role !== 'assistant') continue
      if (!item.deliveries) replies.set(`${item.event.sessionId}:${item.event.eventId}`, item)
      for (const file of item.deliveries ?? []) delivered.set(`${item.event.sessionId}:${file.assetId}`, file)
    }
    for (const { source, sessionId, assetId, retrieved } of linkedDeliveries) {
      const reply = replies.get(`${sessionId}:${source}`)
      const attachment = retrieved ?? delivered.get(`${sessionId}:${assetId}`)
      if (reply?.role === 'assistant' && reply.event.sessionId === sessionId && attachment) {
        reply.linkedFiles ??= []
        reply.linkedFiles.push(attachment)
      }
    }
  }
  for (const [key, error] of [['session-error', sessionError], ['startup-error', startupError]] as const) {
    if (!error) continue
    const diagnostic = presentDiagnostic(error)
    if (diagnostic.mergeable === false || !result.some((item) => item.role === 'diagnostic' && item.diagnostic.mergeable !== false && item.diagnostic.fingerprint === diagnostic.fingerprint)) {
      result.push({ key, role: 'diagnostic', text: diagnostic.title, diagnostic, reports: [{ raw: diagnostic.raw }] })
    }
  }
  return result
}

type ToolGroupItem = { key: string; role: 'tool-group'; items: ToolTranscriptItem[] }
type ResourceGroupItem = { key: string; role: 'resource-group'; items: ResourceActivityItem[]; turnKey: string }
type GroupedTranscriptItem = TranscriptItem | ToolGroupItem | ResourceGroupItem

// Only join adjacent receipts to the reply the Controller verified. Keep
// the original reply cutoff for branching and the full range for presence.
function groupReplyFiles(items: readonly TranscriptItem[]): TranscriptItem[] {
  const grouped: TranscriptItem[] = []
  for (let i = 0; i < items.length; i++) {
    const reply = items[i]
    if (reply.role !== 'assistant' || !reply.linkedFiles?.length) {
      grouped.push(reply)
      continue
    }
    const linked = new Map(reply.linkedFiles.map((file) => [file.assetId, file]))
    const files = new Set<string>()
    let first = reply.event.sequence
    let last = reply.endSequence ?? first
    const collect = (item?: TranscriptItem) => {
      if (item?.role !== 'assistant' || item.event.type !== 'file_delivery' ||
          item.turnKey !== reply.turnKey || item.event.sessionId !== reply.event.sessionId ||
          !item.deliveries?.every((file) => linked.has(file.assetId))) return false
      for (const file of item.deliveries) files.add(file.assetId)
      first = Math.min(first, item.event.sequence)
      last = Math.max(last, item.event.sequence)
      return true
    }
    // A CLI receipt can precede the text. Automatic delivery follows it.
    while (collect(grouped.at(-1))) grouped.pop()
    while (collect(items[i + 1])) i++
    if (!files.size) {
      grouped.push(reply)
      continue
    }
    const deliveries = [...linked.values()].filter((file) => files.has(file.assetId))
    grouped.push({ ...reply, deliveries, deliveryRange: [first, last] })
  }
  return grouped
}

export function groupTranscript(entries: readonly TranscriptItem[]): GroupedTranscriptItem[] {
  const items = groupReplyFiles(entries)
  // Collect all resource-activity items by turnKey so a turn's platform mutations
  // render together cleanly right below the turn's final assistant reply (or in place while running).
  const resourcesByTurn = new Map<string, ResourceActivityItem[]>()
  const lastAssistantIdxByTurn = new Map<string, number>()
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (item.role === 'resource-activity') {
      const list = resourcesByTurn.get(item.turnKey) ?? []
      list.push(item)
      resourcesByTurn.set(item.turnKey, list)
    } else if (item.role === 'assistant' && item.turnKey) {
      lastAssistantIdxByTurn.set(item.turnKey, i)
    }
  }

  const emittedTurnResources = new Set<string>()
  const result: GroupedTranscriptItem[] = []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (item.role === 'resource-activity') {
      if (lastAssistantIdxByTurn.has(item.turnKey)) continue
      if (emittedTurnResources.has(item.turnKey)) continue
      emittedTurnResources.add(item.turnKey)
      const list = resourcesByTurn.get(item.turnKey) ?? [item]
      result.push({ key: `resgrp:${list[0].key}`, role: 'resource-group', items: list, turnKey: item.turnKey })
      continue
    }
    if (item.role === 'detail') {
      const previous = result.at(-1)
      if (previous?.role === 'tool-group' && item.groupKey !== undefined && previous.items[0].groupKey === item.groupKey) previous.items.push(item)
      else result.push({ key: item.key, role: 'tool-group', items: [item] })
      continue
    }
    result.push(item)
    if (item.role === 'assistant' && item.turnKey && lastAssistantIdxByTurn.get(item.turnKey) === i) {
      const list = resourcesByTurn.get(item.turnKey)
      if (list && list.length > 0 && !emittedTurnResources.has(item.turnKey)) {
        emittedTurnResources.add(item.turnKey)
        result.push({ key: `resgrp:${list[0].key}`, role: 'resource-group', items: list, turnKey: item.turnKey })
      }
    }
  }
  return result
}

type RenderedEntry = {
  item: GroupedTranscriptItem
  assistantHeader?: SessionEvent
  anchorSeq: number
  seqStart: number
  seqEnd: number
}

function itemSequenceRange(item: GroupedTranscriptItem): { anchorSeq: number; seqStart: number; seqEnd: number } {
  if (item.role === 'tool-group' || item.role === 'resource-group') {
    let min = Number.POSITIVE_INFINITY
    let max = 0
    for (const child of item.items) {
      for (const ev of child.events) {
        if (ev.sequence > 0) {
          if (ev.sequence < min) min = ev.sequence
          if (ev.sequence > max) max = ev.sequence
        }
      }
    }
    return max > 0 ? { anchorSeq: max, seqStart: min, seqEnd: max } : { anchorSeq: 0, seqStart: 0, seqEnd: 0 }
  }
  if (item.role === 'detail' || item.role === 'resource-activity') {
    let min = Number.POSITIVE_INFINITY
    let max = 0
    for (const ev of item.events) {
      if (ev.sequence > 0) {
        if (ev.sequence < min) min = ev.sequence
        if (ev.sequence > max) max = ev.sequence
      }
    }
    return max > 0 ? { anchorSeq: max, seqStart: min, seqEnd: max } : { anchorSeq: 0, seqStart: 0, seqEnd: 0 }
  }
  if (item.role === 'diagnostic') {
    let min = Number.POSITIVE_INFINITY
    let max = 0
    for (const report of item.reports) {
      if (report.sequence && report.sequence > 0) {
        if (report.sequence < min) min = report.sequence
        if (report.sequence > max) max = report.sequence
      }
    }
    return max > 0 ? { anchorSeq: max, seqStart: min, seqEnd: max } : { anchorSeq: 0, seqStart: 0, seqEnd: 0 }
  }
  if (item.role === 'assistant' && item.deliveryRange) {
    const [seqStart, seqEnd] = item.deliveryRange
    return { anchorSeq: seqEnd, seqStart, seqEnd }
  }
  const start = item.event.sequence
  const end = 'endSequence' in item && item.endSequence ? Math.max(start, item.endSequence) : start
  return end > 0 ? { anchorSeq: end, seqStart: start, seqEnd: end } : { anchorSeq: 0, seqStart: 0, seqEnd: 0 }
}

function findEntryForSequence(entries: readonly RenderedEntry[], seq: number): RenderedEntry | undefined {
  if (seq <= 0) return undefined
  for (const entry of entries) {
    if (entry.seqStart > 0 && seq >= entry.seqStart && seq <= entry.seqEnd) return entry
  }
  let closestBefore: RenderedEntry | undefined
  for (const entry of entries) {
    if (entry.seqStart > 0 && entry.seqStart <= seq) closestBefore = entry
  }
  return closestBefore ?? entries.find((entry) => entry.anchorSeq > 0)
}

function DelegationCard({
  delegation,
  liveChild,
  childMachine,
  childEvents: suppliedEvents,
  onLoadChildEvents,
  onOpenChild,
  onOpenDiff,
  onAnswerPermission,
  answeredRequestIds,
  readOnly = false,
}: {
  delegation: DelegationStartedData
  liveChild?: Session
  childMachine?: Machine
  childEvents?: readonly SessionEvent[]
  onLoadChildEvents?: (childSessionId: string, signal?: AbortSignal) => Promise<SessionEvent[] | null>
  onOpenChild: (childSessionId: string) => void
  onOpenDiff?: (childSessionId: string, childTitle: string) => void
  onAnswerPermission?: (childSessionId: string, requestId: string, optionId: string) => Promise<boolean>
  answeredRequestIds?: ReadonlySet<string>
  readOnly?: boolean
}) {
  const toast = useToast()
  const liveEvents = useContext(SessionEventsContext)
  const childEvents = suppliedEvents ?? liveEvents[delegation.childSessionId]
  const [fetchedEvents, setFetchedEvents] = useState<SessionEvent[]>([])
  const [loadingPermissions, setLoadingPermissions] = useState(false)
  const [submittingRequestId, setSubmittingRequestId] = useState<string | null>(null)
  const [localAnswered, setLocalAnswered] = useState<Set<string>>(() => new Set())

  const isWaitingPermission = liveChild?.status === 'waiting_permission'
  const loadChildEventsRef = useRef(onLoadChildEvents)
  loadChildEventsRef.current = onLoadChildEvents
  const hasLoadChildEvents = Boolean(onLoadChildEvents)
  const subscribedPermissions = useMemo(
    () => (isWaitingPermission && childEvents?.length ? pendingPermissions([...childEvents]) : []),
    [isWaitingPermission, childEvents],
  )
  const needsPermissionFetch = isWaitingPermission && subscribedPermissions.length === 0 && hasLoadChildEvents

  useEffect(() => {
    const loadFn = loadChildEventsRef.current
    if (!needsPermissionFetch || !loadFn) return
    const controller = new AbortController()
    let active = true
    setLoadingPermissions(true)
    void loadFn(delegation.childSessionId, controller.signal)
      .then((loaded) => {
        if (active && loaded) setFetchedEvents(loaded)
      })
      .catch(() => {
        // Fallback link to open child in split pane remains available.
      })
      .finally(() => {
        if (active) setLoadingPermissions(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [delegation.childSessionId, needsPermissionFetch, liveChild?.updatedAt])

  const effectiveEvents = useMemo(() => {
    if (!childEvents?.length) return fetchedEvents
    if (!fetchedEvents.length) return childEvents
    const bySeq = new Map<number, SessionEvent>()
    for (const item of childEvents) bySeq.set(item.sequence, item)
    for (const item of fetchedEvents) bySeq.set(item.sequence, item)
    return [...bySeq.values()].sort((a, b) => a.sequence - b.sequence)
  }, [childEvents, fetchedEvents])
  const childPermissions = useMemo(
    () => (isWaitingPermission ? pendingPermissions([...effectiveEvents]) : []),
    [isWaitingPermission, effectiveEvents],
  )

  const childTitle = liveChild?.title || delegation.title
  const resolvedHarnessId = liveChild?.harnessId || delegation.harnessId
  const matchedHarness = childMachine?.harnesses.find((item) => item.id === resolvedHarnessId)
  const childHarness = matchedHarness ?? { id: resolvedHarnessId }
  const harnessDisplay = matchedHarness ? harnessLabel(matchedHarness, childMachine?.harnesses ?? []) : resolvedHarnessId
  const isCrossMachine = Boolean(liveChild?.routedCrossMachine ?? delegation.routedCrossMachine)
  const resolvedMachineName = childMachine?.name || delegation.machineName || delegation.machineId
  const childOnline = childMachine ? Boolean(childMachine.online && !childMachine.revoked) : true
  const isWorktree = Boolean(liveChild?.worktree ?? delegation.worktree)
  const worktreeBranch = liveChild?.worktreeBranch || delegation.worktreeBranch

  async function handleAnswer(requestId: string, optionId: string) {
    if (readOnly || !onAnswerPermission || submittingRequestId) return
    setSubmittingRequestId(requestId)
    try {
      if (await onAnswerPermission(delegation.childSessionId, requestId, optionId)) {
        setLocalAnswered((current) => new Set([...current, requestId]))
      }
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSubmittingRequestId(null)
    }
  }

  return (
    <section
      className={`delegation-card${isWaitingPermission ? ' is-waiting-permission' : ''}`}
      aria-label={`委派子会话：${childTitle}`}
    >
      <div className="delegation-card-header">
        <Tooltip content="在右侧分屏打开子会话">
          <button
            type="button"
            className="delegation-card-main"
            onClick={() => onOpenChild(delegation.childSessionId)}
          >
            <span className="delegation-card-icon" aria-hidden="true">
              <HarnessIcon harness={childHarness} size={15} />
            </span>
            <span className="delegation-card-body">
              <span className="delegation-card-title">{childTitle}</span>
              <span className="delegation-card-meta">
                <span>{harnessDisplay}</span>
                {delegation.modelId ? (
                  <>
                    <span className="delegation-card-sep" aria-hidden="true">·</span>
                    <span className="mono">{delegation.modelId}</span>
                  </>
                ) : null}
                {isWorktree ? (
                  <Tooltip content={`Git Worktree 分支：${worktreeBranch || 'Worktree'}`}>
                    <span className="worktree-pill">
                      <GitBranch size={11} aria-hidden="true" />
                      <span className="mono">{worktreeBranch || 'Worktree'}</span>
                    </span>
                  </Tooltip>
                ) : null}
                {isCrossMachine && resolvedMachineName ? (
                  <Tooltip content={`跨机运行于 ${resolvedMachineName}`}>
                    <span className="delegation-machine-pill">
                      <MachineIcon os={childMachine?.os ?? ''} kind={childMachine?.kind} size={11} />
                      <span>{resolvedMachineName}</span>
                    </span>
                  </Tooltip>
                ) : null}
              </span>
            </span>
            <span className="delegation-card-status">
              {liveChild ? <SessionActivity status={liveChild.status} accountFailureHold={liveChild.accountFailureHold} /> : null}
              {!(liveChild?.accountFailureHold && liveChild.status === 'idle') && <span>{liveChild ? statusNames[liveChild.status] : '子会话'}</span>}
              <PanelRightOpen size={13} className="delegation-card-split-icon" aria-hidden="true" />
            </span>
          </button>
        </Tooltip>
        {onOpenDiff ? (
          <div className="delegation-card-extra-actions">
            <Button
              variant="quiet"
              size="sm"
              className="icon-button"
              disabled={!childOnline}
              aria-label={`查看 ${childTitle} 代码变更`}
              title={childOnline ? '查看子会话代码变更' : '子会话所在机器离线'}
              onClick={() => onOpenDiff(delegation.childSessionId, childTitle)}
            >
              <FileDiff size={14} />
            </Button>
          </div>
        ) : null}
      </div>
      {isWaitingPermission ? (
        <div className="delegation-card-permission" role="region" aria-label={`${childTitle} 待审批请求`}>
          {childPermissions.length > 0 ? childPermissions.map((req) => {
            const devicePreview = parseDevicePermissionDetails(req.details)
            const isDevicePerm = req.requestId.startsWith('devperm_')
            return (
              <div className="delegation-permission-row" key={req.requestId}>
                <div className="delegation-permission-info">
                  <div className="delegation-permission-head">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <strong>{req.title}</strong>
                  </div>
                  {devicePreview ? <DevicePermissionContext preview={devicePreview} compact /> : null}
                </div>
                <div className="delegation-permission-actions">
                  {req.options.map((opt) => (
                    <Button
                      key={opt.id}
                      size="sm"
                      variant={isRejectPermissionOption(opt) ? 'quiet' : 'primary'}
                      disabled={
                        readOnly ||
                        !onAnswerPermission ||
                        (!isDevicePerm && (!childOnline || !liveChild.capabilities.permissions)) ||
                        submittingRequestId === req.requestId ||
                        localAnswered.has(req.requestId) ||
                        answeredRequestIds?.has(req.requestId)
                      }
                      onClick={() => void handleAnswer(req.requestId, opt.id)}
                    >
                      {opt.name}
                    </Button>
                  ))}
                </div>
              </div>
            )
          }) : (
            <div className="delegation-permission-fallback">
              <span className="delegation-permission-head">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{loadingPermissions ? '正在读取审批请求…' : '子会话正在等待审批'}</span>
              </span>
              <Button variant="quiet" size="sm" onClick={() => onOpenChild(delegation.childSessionId)}>
                <PanelRightOpen size={12} />右侧分屏处理
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </section>
  )
}

function AccountFailoverNotice({ text, data }: { text: string; data: Record<string, unknown> }) {
  const phase = typeof data.phase === 'string' ? data.phase.trim() : ''
  const fromLabel = typeof data.fromLabel === 'string' && data.fromLabel.trim() ? data.fromLabel.trim() : undefined
  const toLabel = typeof data.toLabel === 'string' && data.toLabel.trim() ? data.toLabel.trim() : undefined
  const attempt = typeof data.attempt === 'number' && Number.isFinite(data.attempt) ? data.attempt : undefined
  const maxAttempts = typeof data.maxAttempts === 'number' && Number.isFinite(data.maxAttempts) ? data.maxAttempts : undefined
  const poolName = typeof data.poolName === 'string' && data.poolName.trim() ? data.poolName.trim() : undefined
  const isFailover = phase === 'failover' || Boolean(fromLabel)
  const showAttempt = phase === 'failover' && attempt !== undefined && maxAttempts !== undefined
  const hasBadges = Boolean(poolName || (fromLabel && toLabel) || toLabel || showAttempt)

  return (
    <div className={`account-failover-notice${isFailover ? ' is-failover' : ''}`} role="status">
      <span className="account-failover-icon" aria-hidden="true">
        {isFailover ? <RefreshCw size={14} /> : <Zap size={14} />}
      </span>
      <div className="account-failover-body">
        <span className="account-failover-text">{text}</span>
        {hasBadges ? (
          <div className="account-failover-badges">
            {poolName ? <span className="account-failover-badge">{poolName}</span> : null}
            {fromLabel && toLabel ? (
              <span className="account-failover-badge is-route">{fromLabel} {'->'} {toLabel}</span>
            ) : toLabel ? (
              <span className="account-failover-badge is-route">{toLabel}</span>
            ) : null}
            {showAttempt ? (
              <span className="account-failover-badge is-attempt">{attempt}/{maxAttempts}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function PlatformContextRestoredNotice({ text, data }: { text: string; data: Record<string, unknown> }) {
  const podName = typeof data.podName === 'string' && data.podName.trim() ? data.podName.trim() : undefined
  const mode = typeof data.mode === 'string' && data.mode.trim() ? data.mode.trim() : undefined
  const restoredText = text.trim() || '已从平台加密归档自动还原工作区与会话上下文，并在弹性 Pod 中无缝续接。'
  const modeLabel = mode === 'native_resume'
    ? '原生会话还原'
    : mode === 'context_bridge'
      ? '历史上下文续接'
      : undefined
  return (
    <div className="account-failover-notice platform-restored-notice" role="status">
      <span className="account-failover-icon" aria-hidden="true">
        <Boxes size={14} />
      </span>
      <div className="account-failover-body">
        <span className="account-failover-text">{restoredText}</span>
        {podName || modeLabel ? (
          <div className="account-failover-badges">
            {modeLabel ? <span className="account-failover-badge">{modeLabel}</span> : null}
            {podName ? <span className="account-failover-badge is-route mono">{podName}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function DiagnosticCard({ item }: { item: DiagnosticItem }) {
  const toast = useToast()
  const raw = item.reports.map((report) => `${report.sequence === undefined ? '会话状态' : `事件 ${report.sequence}`}${report.createdAt ? ` · ${time(report.createdAt)}` : ''}\n${report.raw}`).join('\n\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(diagnosticCopyText({ ...item.diagnostic, raw }))
      toast.success('诊断已复制')
    } catch {
      toast.error('复制失败，请展开原始诊断后手动复制。')
    }
  }
  return (
    <section className={`diagnostic-card diagnostic-${item.diagnostic.category}`} aria-label={item.diagnostic.title}>
      <div className="diagnostic-heading">
        <AlertCircle size={17} aria-hidden="true" />
        <h3>{item.diagnostic.title}</h3>
      </div>
      <p className="diagnostic-description">{item.diagnostic.description}</p>
      {item.diagnostic.guidance ? <p className="diagnostic-guidance">{item.diagnostic.guidance}</p> : null}
      <div className="diagnostic-tools">
        <details className="diagnostic-details">
          <summary>原始诊断<ChevronDown size={14} aria-hidden="true" /></summary>
          {item.reports.length > 1 ? <p className="diagnostic-merged-note">已合并 {item.reports.length} 条重复诊断记录。</p> : null}
          <pre>{raw}</pre>
        </details>
        <div className="diagnostic-actions">
          <Button variant="quiet" onClick={() => void copy()}><Copy size={14} />复制诊断</Button>
        </div>
      </div>
    </section>
  )
}

function SessionArtifactIcon({ kind }: { kind: ResourceActivityData['resourceKind'] }) {
  if (kind === 'table') return <Table2 size={14} aria-hidden="true" />
  if (kind === 'memory') return <BookOpen size={14} aria-hidden="true" />
  if (kind === 'script' || kind === 'script_run') return <FileCode2 size={14} aria-hidden="true" />
  if (kind === 'channel_message') return <Send size={13} aria-hidden="true" />
  if (kind === 'event') return <Zap size={14} aria-hidden="true" />
  if (kind === 'drive_file') return <HardDrive size={14} aria-hidden="true" />
  if (kind === 'session') return <HarnessIcon harness={{ id: 'codex' }} size={14} />
  return <FileText size={14} aria-hidden="true" />
}

const sessionArtifactKindLabel: Record<ResourceActivityData['resourceKind'], string> = {
  table: '数据表格',
  memory: '共享记忆',
  script: '托管脚本',
  script_run: '脚本运行',
  file: '平台文件',
  drive_file: '云盘文件',
  event: '事件',
  channel_message: '渠道消息',
  session: '委派会话',
}

function SessionArtifactsPopover({
  items,
  partial,
  onSelect,
}: {
  items: readonly ResourceActivityData[]
  partial: boolean
  onSelect: (item: ResourceActivityData) => void
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'end',
    preferredSide: 'below',
    onClose: () => setOpen(false),
  })

  if (items.length === 0) return null

  return (
    <div ref={wrapperRef} className="session-artifacts-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="button button-quiet button-sm session-artifacts-btn"
        aria-label={`产出物 (${items.length})`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (!open) prepareHost()
          setOpen((prev) => !prev)
        }}
      >
        <LayoutGrid size={14} aria-hidden="true" />
        <span className="session-artifacts-label">产出物</span>
        <span className="chat-resource-count">{items.length}</span>
      </button>
      {open && host
        ? createPortal(
            <div
              ref={popupRef}
              role="dialog"
              aria-label="本会话产出物"
              className="session-artifacts-popover"
              style={{
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                visibility: position ? 'visible' : 'hidden',
              }}
            >
              <div className="session-artifacts-head">
                <span className="session-artifacts-head-title">
                  <span>{partial ? '已加载消息中的产出物' : '本会话产出物'}</span>
                  <FieldHelpTooltip
                    label="查看产出物说明"
                    content={partial ? '上翻加载更早的消息后，这里也会补充对应的产出物。' : '自动汇总本会话委派与涉及的平台资源，点击可直接定位或打开。'}
                  />
                </span>
                <Button
                  variant="quiet"
                  size="sm"
                  className="icon-button"
                  aria-label="关闭产出物列表"
                  onClick={() => setOpen(false)}
                >
                  <X size={13} />
                </Button>
              </div>
              <div className="session-artifacts-list">
                {items.map((item) => (
                  <button
                    key={resourceActivityKey(item)}
                    type="button"
                    className="session-artifacts-item"
                    onClick={() => {
                      setOpen(false)
                      onSelect(item)
                    }}
                  >
                    <SessionArtifactIcon kind={item.resourceKind} />
                    <span className="session-artifacts-item-body">
                      <span className="session-artifacts-item-title">{item.title}</span>
                      <span className="session-artifacts-item-meta">{sessionArtifactKindLabel[item.resourceKind]}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>,
            host,
          )
        : null}
    </div>
  )
}

function ConversationContextPopover({
  session,
  machine,
  projectName,
  online,
  busy,
  harness,
  harnessDisplay,
  matchedHarnessProtocol,
  onMachine,
  onProject,
  onCopyNative,
  onOpenDiff,
}: {
  session: Session
  machine?: Machine
  projectName?: string
  online: boolean
  busy: boolean
  harness: { id: string; name?: string; protocol?: string }
  harnessDisplay: string
  matchedHarnessProtocol?: string
  onMachine: () => void
  onProject?: () => void
  onCopyNative: () => void
  onOpenDiff?: () => void
}) {
  const popoverId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const open = hovered || pinned

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  useEffect(() => clearCloseTimer, [])

  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'start',
    preferredSide: 'below',
    onClose: (restoreFocus) => {
      clearCloseTimer()
      setHovered(false)
      setPinned(false)
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    },
  })

  function openHover() {
    clearCloseTimer()
    if (!open) prepareHost()
    setHovered(true)
  }

  function scheduleCloseHover() {
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      setHovered(false)
    }, 130)
  }

  function togglePinned() {
    clearCloseTimer()
    if (!open) prepareHost()
    setPinned((current) => !current)
    if (pinned) setHovered(false)
  }

  function closeAll() {
    clearCloseTimer()
    setHovered(false)
    setPinned(false)
  }

  return (
    <div
      ref={wrapperRef}
      className="conversation-info-wrap"
      onMouseEnter={openHover}
      onMouseLeave={scheduleCloseHover}
    >
      <Tooltip content="会话详情" disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          className={`button button-quiet icon-button conversation-info-trigger${open ? ' is-open' : ''}`}
          aria-label="查看会话详情"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={togglePinned}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.preventDefault()
              event.stopPropagation()
              closeAll()
            }
          }}
        >
          <Info size={15} />
        </button>
      </Tooltip>
      {open && host ? createPortal(
        <div
          ref={popupRef}
          id={popoverId}
          role="dialog"
          aria-label="会话详情"
          className="conversation-info-popover"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            maxWidth: Math.min(position?.maxWidth ?? 360, 360),
            maxHeight: position?.maxHeight ?? 'calc(100dvh - 16px)',
            visibility: position ? 'visible' : 'hidden',
          }}
          onMouseEnter={openHover}
          onMouseLeave={scheduleCloseHover}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeAll()
              triggerRef.current?.focus({ preventScroll: true })
            }
          }}
        >
          <dl className="conversation-info-list">
            {projectName ? (
              <div className="conversation-info-row">
                <dt>项目</dt>
                <dd>
                  <button
                    type="button"
                    className="conversation-info-link"
                    onClick={() => { closeAll(); onProject?.() }}
                  >
                    <FolderKanban size={13} aria-hidden="true" />
                    <span>{projectName}</span>
                  </button>
                </dd>
              </div>
            ) : null}
            <div className="conversation-info-row">
              <dt>机器</dt>
              <dd className="conversation-info-machine">
                <PresenceDot online={online} label={online ? '机器在线' : '机器离线'} />
                <button
                  type="button"
                  className="conversation-info-link"
                  onClick={() => { closeAll(); onMachine() }}
                >
                  <Monitor size={13} aria-hidden="true" />
                  <span>{machine?.name ?? session.machineId}</span>
                </button>
              </dd>
            </div>
            <div className="conversation-info-row">
              <dt>Harness</dt>
              <dd className="conversation-info-harness">
                <HarnessIcon harness={harness} size={13} />
                <span>{harnessDisplay}</span>
                {matchedHarnessProtocol ? <span className="conversation-info-tag mono">{matchedHarnessProtocol}</span> : null}
              </dd>
            </div>
            <div className="conversation-info-row">
              <dt>目录</dt>
              <dd className="conversation-info-directory">
                <span className="conversation-info-path mono">{session.cwd}</span>
                {onOpenDiff ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    className="conversation-info-action"
                    disabled={!online || busy}
                    title={!online ? '机器离线，无法读取代码变更' : undefined}
                    onClick={() => { closeAll(); onOpenDiff() }}
                  >
                    <FileDiff size={13} aria-hidden="true" />
                    <span>代码变更</span>
                  </Button>
                ) : null}
              </dd>
            </div>
            {session.workspaceName ? (
              <div className="conversation-info-row">
                <dt>工作区</dt>
                <dd className="conversation-info-harness">
                  {session.workspaceKind === 'branch' ? <GitBranch size={12} aria-hidden="true" /> : <Folder size={12} aria-hidden="true" />}
                  <span>{session.workspaceName}</span>
                  {session.workspaceBranch ? <span className="conversation-info-tag mono">{session.workspaceBranch}</span> : null}
                </dd>
              </div>
            ) : null}
            {session.workspaceOriginPath ? (
              <div className="conversation-info-row">
                <dt>派生源</dt>
                <dd className="conversation-info-path mono">{session.workspaceOriginPath}</dd>
              </div>
            ) : null}
            {session.worktree && !session.workspaceId ? (
              <div className="conversation-info-row">
                <dt>Worktree</dt>
                <dd className="conversation-info-harness">
                  <GitBranch size={12} aria-hidden="true" />
                  <span className="mono">{session.worktreeBranch || '已启用隔离分支'}</span>
                </dd>
              </div>
            ) : null}
            {session.platformArchived ? (
              <div className="conversation-info-row">
                <dt>平台归档</dt>
                <dd className="conversation-info-harness">
                  <Archive size={12} aria-hidden="true" />
                  <span>{session.archiveUpdatedAt ? `已归档 · ${time(session.archiveUpdatedAt)}` : '已由平台加密归档'}</span>
                </dd>
              </div>
            ) : null}
            {session.nativeSessionId ? (
              <div className="conversation-info-row">
                <dt>原生 ID</dt>
                <dd className="conversation-info-native">
                  <Tooltip content={session.nativeSessionId}>
                    <span className="mono">{session.nativeSessionId}</span>
                  </Tooltip>
                  <Button
                    variant="quiet"
                    size="sm"
                    className="conversation-info-action"
                    aria-label="复制原生会话 ID"
                    title={`复制原生会话 ID：${session.nativeSessionId}`}
                    onClick={onCopyNative}
                  >
                    <Copy size={12} />
                    <span>复制</span>
                  </Button>
                </dd>
              </div>
            ) : null}
          </dl>
        </div>,
        host,
      ) : null}
    </div>
  )
}

export type HandoffTriggerOptions = {
  initialPrompt?: string
  upToSequence?: number
}

function MessageCopyButton({ text, author }: { text: string; author: 'user' | 'assistant' }) {
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(text)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      setCopied(true)
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 1500)
      toast.success(author === 'user' ? '已复制消息内容' : '已复制回复内容')
    } catch {
      toast.error('复制失败，请手动选择复制。')
    }
  }

  return (
    <Tooltip content={copied ? '已复制' : '复制 Markdown 原文'}>
      <button
        type="button"
        className={`message-action-btn${copied ? ' is-copied' : ''}`}
        aria-label={author === 'user' ? '复制消息' : '复制回复'}
        onClick={() => void handleCopy()}
      >
        {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      </button>
    </Tooltip>
  )
}

const AssistantMessageActions = memo(function AssistantMessageActions({
  text,
  sequence,
  onBranch,
  onHandoff,
  onHandoffCase,
  onSaveMemory,
  disabled = false,
}: {
  text: string
  sequence: number
  onBranch?: (target: { upToSequence: number; previewText: string }) => void
  onHandoff?: ConversationProps['onHandoff']
  onHandoffCase?: ConversationProps['onHandoffCase']
  onSaveMemory?: (text: string) => void
  disabled?: boolean
}) {
  return (
    <div className="message-actions-bar" role="toolbar" aria-label="回复快捷操作">
      <MessageCopyButton text={text} author="assistant" />
      {onBranch ? (
        <Tooltip content="从本条回复创建分支会话">
          <button
            type="button"
            className="message-action-btn"
            aria-label="从此处创建分支"
            disabled={disabled}
            onClick={() => onBranch({ upToSequence: sequence, previewText: text })}
          >
            <GitBranch size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
      {onHandoff ? (
        <Tooltip content="从本条回复交接到新会话">
          <button
            type="button"
            className="message-action-btn"
            aria-label="从此处交接"
            disabled={disabled}
            onClick={() => onHandoff({ upToSequence: sequence })}
          >
            <ArrowRightLeft size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
      {onHandoffCase ? (
        <Tooltip content="转后台处理（独立事项异步推进）">
          <button
            type="button"
            className="message-action-btn"
            aria-label="转后台处理"
            disabled={disabled}
            onClick={() => onHandoffCase({ upToSequence: sequence, initialObjective: text })}
          >
            <Briefcase size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
      {onSaveMemory ? (
        <Tooltip content="将此回复存为记忆">
          <button
            type="button"
            className="message-action-btn"
            aria-label="保存此回复到记忆"
            onClick={() => onSaveMemory(text)}
          >
            <BookmarkPlus size={13} aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
    </div>
  )
})

export type ConversationWorkCases = {
  related: readonly BoardCase[]
  cases: readonly BoardCase[]
  openBoard: () => void
  openCase: (id: string) => void
}

function ConversationCaseBar({ projectId, workCases }: { projectId: string; workCases: ConversationWorkCases }) {
  const related = [...new Map(workCases.related.filter(item => item.projectId === projectId).map(item => [item.id, item])).values()]
  return (
    <nav className="conversation-case-bar" aria-label="会话关联的 Case">
      <Button size="sm" variant="quiet" aria-label="Case 看板" title="Case 看板" onClick={workCases.openBoard}>
        <FolderKanban size={14} aria-hidden="true" /><span>Case 看板</span>
      </Button>
      {related.length === 1 ? (
        <Tooltip content={`${related[0].title} · ${boardCaseStatusLabels[related[0].status]}`}>
          <button type="button" className="conversation-related-case" onClick={() => workCases.openCase(related[0].id)}>
            <span>{related[0].title}</span>
            <span className="conversation-case-status" data-status={related[0].status}>{boardCaseStatusLabels[related[0].status]}</span>
          </button>
        </Tooltip>
      ) : related.length > 1 ? (
        <SelectControl
          compact
          label="打开关联 Case"
          value=""
          placeholder={`关联 ${related.length} 个 Case`}
          options={related.map(item => ({
            value: item.id,
            label: item.title,
            description: `${boardCaseStatusLabels[item.status]} · ${item.doneCount}/${item.taskCount} 项任务`,
          }))}
          onChange={workCases.openCase}
        />
      ) : null}
    </nav>
  )
}

// Only whole IDs in prose or inline code are references. A code sample may
// contain real project IDs without referring to the work in this reply.
function mentionedCaseIds(text: string) {
  const ids = new Set<string>()
  let fence = ''
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    const marker = /^(?:`{3,}|~{3,})/.exec(trimmed)?.[0]
    if (fence) {
      if (marker === trimmed && marker.startsWith(fence)) fence = ''
      continue
    }
    if (marker) {
      fence = marker
      continue
    }
    if (!line.includes('case_') || /^(?: {4}|\t|\s*>)|示例|样例|例如|比如|\bexamples?\b/i.test(line)) continue
    for (const [token] of line.matchAll(/`[^`]*`|\bcase_[a-zA-Z0-9_-]+\b/g)) {
      const id = token.startsWith('`') ? token.slice(1, -1).trim() : token
      if (id.startsWith('case_')) ids.add(id)
    }
  }
  return [...ids]
}

function runtimeSender(event: SessionEvent) {
  const id = event.data?.senderSessionId
  return event.data?.source === 'runtime' && typeof id === 'string' ? id.trim() : ''
}

function noticeSummary(kind: unknown) {
  switch (kind) {
    case 'owner_assigned': return '此会话已接手负责这个 Case'
    case 'task_assigned': return '收到一项新任务'
    case 'task_completed': return '一项任务已完成'
    case 'dependencies_ready': return '前置任务已完成，可以继续安排工作'
    case 'review_requested': return '收到新的复查请求'
    case 'changes_requested': return '复查提出了修改意见'
    case 'repair_submitted': return '修复结果已提交'
    case 'task_turn_failed': return '执行遇到错误，任务尚未交付，已通知负责人'
    default: return undefined
  }
}

function ConversationCaseCard({ item, openCase }: {
  item: BoardCase
  openCase: ConversationWorkCases['openCase']
}) {
  return (
    <button type="button" className="conversation-case-card" onClick={() => openCase(item.id)}>
      <span className="conversation-case-heading">
        <FolderKanban size={15} aria-hidden="true" />
        <strong>{item.title}</strong>
        <span className="conversation-case-status" data-status={item.status}>{boardCaseStatusLabels[item.status]}</span>
      </span>
      <span className="conversation-case-progress">
        <span>{item.taskCount ? `已完成 ${item.doneCount}/${item.taskCount} 项任务` : '暂无任务'}</span>
        {item.taskCount > 0 ? <progress aria-label="任务进度" max={item.taskCount} value={item.doneCount} /> : null}
        <span>查看看板 <ExternalLink size={12} aria-hidden="true" /></span>
      </span>
    </button>
  )
}

function ReplyCaseCards({ text, byId, openCase }: {
  text: string
  byId: ReadonlyMap<string, BoardCase>
  openCase: ConversationWorkCases['openCase']
}) {
  const ids = useMemo(() => mentionedCaseIds(text), [text])
  return ids.map(id => {
    const item = byId.get(id)
    return item ? <ConversationCaseCard key={id} item={item} openCase={openCase} /> : null
  })
}

type ConversationProps = {
  session: Session
  machine?: Machine
  sessions?: readonly Session[]
  machines?: readonly Machine[]
  eventsBySession?: Readonly<Record<string, SessionEvent[]>>
  answeredBySession?: Readonly<Record<string, ReadonlySet<string>>>
  onLoadChildEvents?: (childSessionId: string, signal?: AbortSignal) => Promise<SessionEvent[] | null>
  onOpenSession?: (sessionId: string, placement?: 'right' | 'focused' | 'tab') => void
  onAnswerChildPermission?: (childSessionId: string, requestId: string, optionId: string) => Promise<boolean>
  onHandoff?: (options?: string | HandoffTriggerOptions) => void
  onHandoffCase?: (options?: { upToSequence?: number; initialObjective?: string }) => void
  proposalActions?: ProposalActions
  workspacesById?: Record<string, Workspace>
  sessionCases?: readonly Case[]
  workCases?: ConversationWorkCases
  onInspectCase?: (caseId: string, initialCase?: Case | null) => void
  onTakeoverCase?: (caseId: string) => Promise<void>
  onMergeBackCase?: (caseId: string) => Promise<CaseMergeBackResult>
  onBranchSession?: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
  onLoadDiff?: (signal: AbortSignal) => Promise<GitDiffResponse>
  onLoadChildDiff?: (childSessionId: string, signal: AbortSignal) => Promise<GitDiffResponse>
  onCleanupWorktree?: (force?: boolean) => Promise<void>
  workspace?: Workspace
  onLoadWorkspace?: (workspaceId: string, signal: AbortSignal) => Promise<Workspace>
  onLoadWorkspaceDiff?: (workspaceId: string, signal: AbortSignal) => Promise<WorkspaceDiffResponse>
  onMergeBackWorkspace?: (workspaceId: string, input?: MergeBackWorkspaceInput) => Promise<WorkspaceMergeBackResult>
  onDeleteWorkspace?: (workspaceId: string, force?: boolean) => Promise<void>
  onDeriveWorkspace?: (input: CreateBranchWorkspaceInput) => Promise<Workspace>
  onOpenNewSessionInWorkspace?: (workspace: Workspace) => void
  onWorkspaceMutated?: () => void
  projectName?: string
  currentUser?: User
  events: SessionEvent[]
  historyReady?: boolean
  earlierHistory?: EarlierHistory
  eventError: string | null
  busy: boolean
  starting?: boolean
  readOnly?: boolean
  startupError?: string | null
  actionError?: string | null
  onAction: (action: 'messages' | 'interrupt' | 'permissions' | 'close', payload?: object) => Promise<boolean>
  onSendMessage?: (payload: MessageInput, entries?: readonly ReviewCitation[]) => Promise<SendMessageResult | null>
  allowSteer?: boolean
  onLoadSessionInbox?: () => Promise<SessionInboxItem[]>
  onReorderQueuedMessages?: (ids: string[]) => Promise<SessionInboxItem[]>
  onSteerQueuedMessage?: (id: string) => Promise<{ mode: SteerMode }>
  onCancelQueuedMessage?: (envelopeId: string) => Promise<boolean>
  api?: PlatformApi
  apiOrigin?: string
  attachmentUrl?: (assetId: string, preview: boolean) => string
  onOpenAttachment?: (attachment: MessageAttachment) => void
  onUploadAsset?: (file: File, projectId?: string) => Promise<MessageAttachment>
  attachments?: ComposerAttachmentItem[]
  onAttachmentsChange?: Dispatch<SetStateAction<ComposerAttachmentItem[]>>
  onRevokePreviewUrl?: (url: string) => void
  referenceOptions?: readonly ComposerReferenceOption[]
  onLoadReferences?: () => void
  onSearchWorkspaceFiles?: (query: string) => void
  injectedReference?: { nonce: number; option: ComposerReferenceOption } | null
  onOpenReference?: (ref: MessageReference) => void
  onOpenResource?: (item: ResourceActivityData) => void
  onCiteResource?: (item: ResourceActivityData) => void
  onMachine: (modelId?: string) => void
  onProject?: () => void
  onResume?: () => void
  onReopen?: () => void
  onArchive?: () => void
  onUnarchive?: () => void
  onDelete?: () => void
  onReadThrough?: (sequence: number) => void
  draft?: string
  review?: ComposerReview
  onDraftChange?: Dispatch<SetStateAction<string>>
  tokens?: readonly Token[]
  inspectLoading?: boolean
  inspectError?: string | null
  modelStates?: Record<string, ModelSettingsEntryState>
  models?: readonly Model[]
  catalog?: import('./types').InspectResult
  onRefreshCatalog?: () => void
  onWarmClusterCatalog?: () => void
  onEnsureModelSettings?: (modelId: string, options?: EnsureCatalogOptions) => void
  onAutoApproveChange?: (next: boolean) => void | Promise<void>
  modelSelection?: boolean
  selectedModelId?: string
  onModelChange?: (modelId: string) => void
  persistedNativeChoices?: { scope: string; values: Record<string, string> }
  onPersistedNativeChoicesChange?: (next: { scope: string; values: Record<string, string> }) => void
  answeredRequestIds?: ReadonlySet<string>
  onPermissionAnswered?: (requestId: string) => void
  onPopout?: () => void
  leadingAction?: ReactNode
  workspaceActions?: ReactNode
  showTitle?: boolean
  onRenameSession?: (title: string) => Promise<void>
  onSaveMemory?: (initialContent?: string) => void
  viewers?: readonly PresenceViewer[]
  selfViewerKey?: string
  shareFocus?: boolean
  onShareFocusChange?: (next: boolean) => void
  onFocusSequenceChange?: (seq: number) => void
  hidePresenceBar?: boolean
  onRegisterPresenceActions?: (actions: {
    describeFocus: (focusSeq: number) => string
    jumpToSequence: (focusSeq: number) => void
  } | null) => void
  onShare?: () => void
  isShared?: boolean
  readOnlyNotice?: string
  hideContextPopover?: boolean
}

type MessageView = Pick<ConversationProps,
  'session' | 'currentUser' | 'api' | 'workCases' | 'onBranchSession' | 'onHandoff' | 'onHandoffCase' | 'onSaveMemory'
> & {
  sessionMap: ReadonlyMap<string, Session>
  harness: Pick<Harness, 'id'> & Partial<Pick<Harness, 'name'>>
  harnessDisplay: string
  readOnly: boolean
  historyReady: boolean
  skillIndex: ReadonlyMap<string, Token>
  canRetrieve: boolean
  snapshot?: ReviewSnapshotTarget
  resolveAttachmentUrl: NonNullable<ConversationProps['attachmentUrl']>
  openAttachment: NonNullable<ConversationProps['onOpenAttachment']>
  retrieve: (source: string, name: string) => Promise<MessageAttachment>
  handleReferenceClick: (ref: MessageReference) => void
  handleOpenResourceItem: (item: ResourceActivityData) => void
  openRelatedSession: (sessionId: string, placement: 'right' | 'focused') => void
  workCasesById: ReadonlyMap<string, BoardCase>
  highlightedResourceKey: string | null
  resourceCardCallbacks: ChatResourceCardCallbacks
  effectiveBusy: boolean
  setBranchTarget: (target: { upToSequence: number; previewText: string }) => void
}

function focusAttributes(anchorSeq: number, seqStart: number, seqEnd: number) {
  return anchorSeq > 0
    ? { 'data-focus-seq': anchorSeq, 'data-seq-start': seqStart, 'data-seq-end': seqEnd }
    : {}
}

function transcriptMeta(
  assistantHeader: SessionEvent | undefined, itemReaders: PresenceViewer[] | undefined,
  harness: MessageView['harness'], harnessDisplay: string,
) {
  const readers = itemReaders?.length ? <MessagePresenceReaders readers={itemReaders} /> : null
  const entryMeta = assistantHeader ? (
    <div className="message-meta">
      <span className="message-avatar" aria-hidden="true"><HarnessIcon harness={harness} size={14} /></span>
      <strong>{harnessDisplay}</strong>
      <time>{time(assistantHeader.createdAt)}</time>
      {readers}
    </div>
  ) : readers ? <div className="transcript-anchor-readers">{readers}</div> : null
  return { readers, entryMeta }
}

type TranscriptMessageProps = Omit<RenderedEntry, 'item'> & {
  item: Extract<TranscriptItem, { role: 'user' | 'assistant' | 'notice' | 'inbox' }>
  view: MessageView
  itemReaders?: PresenceViewer[]
  isHighlighted: boolean
  turnSet?: ReadonlySet<string>
}

// Streaming updates retain the previous rows' item identities. Keep the rich
// text, header, attachments and actions together behind one render boundary.
const TranscriptMessage = memo(function TranscriptMessage({
  item, view, assistantHeader, itemReaders, anchorSeq, seqStart, seqEnd, isHighlighted, turnSet,
}: TranscriptMessageProps) {
  const {
    session, sessionMap, currentUser, harness, harnessDisplay, readOnly, historyReady, skillIndex, api,
    canRetrieve, resolveAttachmentUrl, openAttachment, retrieve, handleReferenceClick, handleOpenResourceItem,
    openRelatedSession, workCases, workCasesById, highlightedResourceKey, resourceCardCallbacks, effectiveBusy,
    onBranchSession, setBranchTarget, onHandoff, onHandoffCase, onSaveMemory,
  } = view
  const { readers, entryMeta } = transcriptMeta(assistantHeader, itemReaders, harness, harnessDisplay)
  const focusAttrs = focusAttributes(anchorSeq, seqStart, seqEnd)
  const messageRefs = item.role === 'user' ? parseEventReferences(item.event.data?.references) : []
  const messageAttachments = item.role === 'user' ? parseEventAttachments(item.event.data?.attachments) : item.deliveries ?? []
  const unmatchedMessageRefs = messageRefs.filter((ref) => {
    const clean = ref.label?.trim()
    return !clean || !item.text.includes(`@${clean}`)
  })
  const handoffFrom = item.role === 'user' ? parseEventHandoffFrom(item.event.data?.handoffFrom) : null
  const senderName = item.role === 'user' && typeof item.event.data?.senderName === 'string' && item.event.data.senderName.trim()
    ? item.event.data.senderName.trim()
    : undefined
  const senderAvatar = item.role === 'user' && typeof item.event.data?.senderAvatar === 'string' && item.event.data.senderAvatar.trim()
    ? item.event.data.senderAvatar.trim()
    : undefined
  const senderAnonymous = item.role === 'user' && item.event.data?.senderAnonymous === true
  const senderUserId = item.role === 'user' && typeof item.event.data?.senderUserId === 'string'
    ? item.event.data.senderUserId
    : undefined
  const systemSender = item.role !== 'user' ? null
    : item.event.data?.notification === true ? senderName ?? '平台通知'
      : item.event.data?.source === 'resident' ? '分身职责'
        : item.event.data?.source === 'timer' ? '定时任务' : null
  const isWorkCaseNotice = item.role === 'user' && item.event.data?.source === 'work_case'
  const summary = isWorkCaseNotice && noticeSummary(item.event.data?.noticeKind)
  const noticeCase = isWorkCaseNotice && typeof item.event.data?.workCaseId === 'string'
    ? workCasesById.get(item.event.data.workCaseId)
    : undefined
  const senderSessionId = item.role === 'user' ? runtimeSender(item.event) : ''
  const senderSession = senderSessionId ? sessionMap.get(senderSessionId) : undefined
  const sessionTitle = senderSession?.projectId === session.projectId ? senderSession?.title : undefined
  const isCollaboration = isWorkCaseNotice || Boolean(systemSender) || Boolean(senderSessionId)
  const userAvatarTarget = item.role === 'user' && !isCollaboration
    ? (senderAnonymous
        ? { name: senderName ?? '访客' }
        : senderName || senderAvatar || senderUserId
          ? (senderUserId && currentUser?.id && senderUserId === currentUser.id
              ? currentUser
              : { name: senderName ?? '协作者', avatar: senderAvatar })
          : currentUser)
    : undefined
  const foundAssistantResources = item.role === 'assistant'
    ? extractResourceLinks(item.text).filter(found => !turnSet?.has(resourceActivityKey(found)))
    : []
  const isSessionStreaming = session.status === 'running' || session.status === 'opening'
  const isStreamingAssistant = item.role === 'assistant' && !item.settled && item.event.type === 'assistant_delta' && isSessionStreaming
  const isSettledAssistantReply = item.role === 'assistant' && (Boolean(item.settled) || !isSessionStreaming) && !isStreamingAssistant && Boolean(item.text.trim())
  const allowDeviceLinks = canRetrieve && isSettledAssistantReply && item.event.sessionId === session.id &&
    (item.event.type === 'assistant_message' || item.event.type === 'assistant_delta')
  const replyCutoffSequence = item.endSequence ?? item.event.sequence
  const canBranchReply = Boolean(!readOnly && !session.archivedAt && onBranchSession && replyCutoffSequence > 0)
  const canHandoffReply = Boolean(!readOnly && !session.archivedAt && onHandoff && replyCutoffSequence > 0)
  const canHandoffCaseReply = Boolean(!readOnly && !session.archivedAt && onHandoffCase && replyCutoffSequence > 0)
  const handoffLabelPrefix = handoffFrom?.mode === 'branch' ? '分支自' : '承接自'
  const handoffSeqSuffix = handoffFrom?.upToSequence ? ` · #${handoffFrom.upToSequence}` : ''
  return (
    <div>
      <article
        className={`message message-${isWorkCaseNotice ? 'work-case' : isCollaboration ? 'inbox' : item.role}${isHighlighted ? ' is-presence-jump-highlight' : ''}`}
        {...focusAttrs}
      >
        {item.role === 'assistant' ? entryMeta : (
          <div className="message-meta">
            <span className={`message-avatar${isSafeAvatarUrl(userAvatarTarget?.avatar) ? ' message-avatar-image' : ''}`} aria-hidden="true">
              {isWorkCaseNotice
                ? <FolderKanban size={14} />
                : isCollaboration
                  ? <Mail size={14} />
                  : <UserAvatar user={userAvatarTarget} size={24} iconSize={14} shape="rounded" />}
            </span>
            <strong>{isWorkCaseNotice ? 'Case 协作通知'
              : systemSender ? systemSender
              : senderSessionId ? (sessionTitle ? `来自会话 · ${sessionTitle}` : '来自协作会话')
              : senderAnonymous && senderName && !senderName.startsWith('访客 · ') && senderName !== '访客' ? `访客 · ${senderName}`
              : senderName ?? '你'}</strong>
            <time>{time(item.event.createdAt)}</time>
            {readers}
          </div>
        )}
        <div className="message-content">
          {handoffFrom ? (
            <div className="message-handoff-row">
              <Tooltip content={`在右侧分屏打开原会话：${handoffFrom.title}${handoffFrom.upToSequence ? `（截至 #${handoffFrom.upToSequence}）` : ''}`}>
                <button
                  type="button"
                  className={`message-handoff-chip${handoffFrom.mode === 'branch' ? ' is-branch' : ''}`}
                  onClick={() => openRelatedSession(handoffFrom.id, 'right')}
                >
                  {handoffFrom.mode === 'branch'
                    ? <GitBranch size={11} aria-hidden="true" />
                    : handoffFrom.harnessId
                      ? <HarnessIcon harness={{ id: handoffFrom.harnessId }} size={12} />
                      : <ArrowRightLeft size={11} aria-hidden="true" />}
                  <span>{handoffLabelPrefix} {handoffFrom.title}{handoffSeqSuffix}</span>
                </button>
              </Tooltip>
            </div>
          ) : null}
          {summary ? (
            <details className="conversation-notice">
              <summary>{summary}</summary>
              <p>{item.text}</p>
            </details>
          ) : item.text.trim() || messageAttachments.length === 0 ? (
            <MessageMarkdown
              text={item.text}
              snapshot={item.event.sessionId === session.id && (isSettledAssistantReply || item.role === 'user') ? view.snapshot : undefined}
              delivery={item.linkedFiles || allowDeviceLinks ? {
                files: item.linkedFiles ?? [],
                resolveUrl: resolveAttachmentUrl,
                onPreview: openAttachment,
                retrieve: allowDeviceLinks ? name => retrieve(item.event.eventId, name) : undefined,
                previewImage: allowDeviceLinks && api
                  ? (name, signal) => api.previewSessionImage(session.id, item.event.eventId, name, undefined, signal) : undefined,
              } : undefined}
              active={isStreamingAssistant}
              historyReady={historyReady}
              readOnly={readOnly}
              references={messageRefs}
              skills={item.role === 'user' && !isCollaboration && item.text.includes('$') ? skillIndex : undefined}
              onOpenReference={handleReferenceClick}
              onOpenResource={handleOpenResourceItem}
            />
          ) : null}
          {noticeCase && workCases ? <ConversationCaseCard item={noticeCase} openCase={workCases.openCase} /> : null}
          {isSettledAssistantReply && workCases && workCasesById.size > 0 && item.text.includes('case_') ? (
            <ReplyCaseCards text={item.text} byId={workCasesById} openCase={workCases.openCase} />
          ) : null}
          {messageAttachments.length > 0 ? (
            <MessageAttachments
              attachments={messageAttachments}
              resolveUrl={resolveAttachmentUrl}
              onPreview={openAttachment}
              delivered={Boolean(item.deliveries)}
              highlightedKey={highlightedResourceKey}
            />
          ) : null}
          {isSettledAssistantReply ? (
            <AssistantMessageActions
              text={item.text}
              sequence={replyCutoffSequence}
              disabled={effectiveBusy}
              onBranch={canBranchReply ? setBranchTarget : undefined}
              onHandoff={canHandoffReply ? onHandoff : undefined}
              onHandoffCase={canHandoffCaseReply ? onHandoffCase : undefined}
              onSaveMemory={onSaveMemory}
            />
          ) : null}
          {unmatchedMessageRefs.length > 0 ? (
            <div className="message-ref-chips" aria-label="引用资源">
              {unmatchedMessageRefs.map((ref) => (
                <Tooltip
                  key={`${ref.kind}:${ref.id}`}
                  content={ref.kind === 'file' ? `${ref.label ?? ref.id} · ${referenceKindTitle.file}` : ref.sublabel ? `${ref.label ?? ref.id} · ${ref.sublabel}` : referenceKindTitle[ref.kind]}
                >
                  <button
                    type="button"
                    className="message-ref-chip"
                    onClick={() => handleReferenceClick(ref)}
                  >
                    <ReferenceChipIcon item={ref} />
                    <span>{ref.label ?? ref.id}</span>
                  </button>
                </Tooltip>
              ))}
            </div>
          ) : null}
        </div>
        {item.role === 'user' && !isCollaboration && item.text.trim() ? (
          <div className="message-actions-bar">
            <MessageCopyButton text={item.text} author="user" />
          </div>
        ) : null}
      </article>
      {foundAssistantResources.length > 0 ? (
        <ChatResourceCardGroup
          items={foundAssistantResources}
          variant="found"
          highlightedKey={highlightedResourceKey}
          callbacks={resourceCardCallbacks}
        />
      ) : null}
    </div>
  )
})

export function Conversation(props: ConversationProps) {
  return (
    <EnsureToastProvider>
      <ConversationInner {...props} />
    </EnsureToastProvider>
  )
}

const noTokens: readonly Token[] = []

function ConversationInner({
  session,
  machine,
  sessions,
  machines,
  eventsBySession,
  answeredBySession,
  onLoadChildEvents,
  onOpenSession,
  onAnswerChildPermission,
  onHandoff,
  onHandoffCase,
  proposalActions,
  workspacesById,
  sessionCases,
  workCases,
  onInspectCase,
  onTakeoverCase,
  onMergeBackCase,
  onBranchSession,
  onLoadDiff,
  onLoadChildDiff,
  onCleanupWorktree,
  workspace,
  onLoadWorkspace,
  onLoadWorkspaceDiff,
  onMergeBackWorkspace,
  onDeleteWorkspace,
  onDeriveWorkspace,
  onOpenNewSessionInWorkspace,
  onWorkspaceMutated,
  projectName,
  currentUser,
  events,
  historyReady = true,
  earlierHistory,
  eventError,
  busy,
  starting = false,
  readOnly = false,
  startupError,
  actionError,
  onAction,
  onSendMessage,
  allowSteer = true,
  onLoadSessionInbox,
  onReorderQueuedMessages,
  onSteerQueuedMessage,
  onCancelQueuedMessage,
  api,
  apiOrigin,
  attachmentUrl,
  onOpenAttachment,
  onUploadAsset,
  attachments,
  onAttachmentsChange,
  onRevokePreviewUrl,
  referenceOptions,
  onLoadReferences,
  onSearchWorkspaceFiles,
  injectedReference,
  onOpenReference,
  onOpenResource,
  onCiteResource,
  onMachine,
  onProject,
  onReopen,
  onArchive,
  onUnarchive,
  onDelete,
  onReadThrough,
  draft,
  review,
  onDraftChange,
  tokens = noTokens,
  inspectLoading = false,
  inspectError = null,
  modelStates,
  models = [],
  catalog,
  onRefreshCatalog,
  onWarmClusterCatalog,
  onEnsureModelSettings,
  onAutoApproveChange,
  modelSelection = false,
  selectedModelId,
  onModelChange,
  persistedNativeChoices,
  onPersistedNativeChoicesChange,
  answeredRequestIds,
  onPermissionAnswered,
  onPopout,
  leadingAction,
  workspaceActions,
  showTitle = true,
  onRenameSession,
  onSaveMemory,
  viewers,
  selfViewerKey,
  shareFocus = true,
  onShareFocusChange,
  onFocusSequenceChange,
  hidePresenceBar = false,
  onRegisterPresenceActions,
  onShare,
  isShared = false,
  readOnlyNotice,
  hideContextPopover = false,
}: ConversationProps) {
  const toast = useToast()
  const [localText, setLocalText] = useState('')
  const [localModelId, setLocalModelId] = useState(session.modelId ?? '')
  const text = draft ?? localText
  const setText = onDraftChange ?? setLocalText
  const messageInputId = useId()
  const [unknownConfirmed, setUnknownConfirmed] = useState(false)
  const [nearBottom, updateNearBottom] = useState(true)
  const [answered, setAnswered] = useState<Set<string>>(new Set())
  const [queuePending, setQueuePending] = useState(false)
  const inboxRevision = useRef(0)
  const [queuedItems, setQueuedItems] = useState<QueuedFollowup[]>([])
  const [diffTarget, setDiffTarget] = useState<{ kind: 'self' } | { kind: 'child'; sessionId: string; title: string } | null>(null)
  const [workspaceDetailOpen, setWorkspaceDetailOpen] = useState(false)
  const [previewAttachment, setPreviewAttachment] = useState<(MessageAttachment & { platformAsset?: boolean }) | null>(null)
  const [branchTarget, setBranchTarget] = useState<{ upToSequence: number; previewText: string } | null>(null)
  const [composerConfigValues, setComposerConfigValues] = useState<Record<string, string>>({})

  const resolutions = useMemo(() => {
    const results = new Map<string, Resolution>()
    for (const { type, data } of events) {
      if (type === 'notice' && data?.kind === 'case_handoff_proposal_resolved' &&
        typeof data.proposalId === 'string' && (data.status === 'approved' || data.status === 'dismissed')) {
        results.set(data.proposalId, { status: data.status, caseId: typeof data.caseId === 'string' ? data.caseId : undefined })
      }
    }
    return results
  }, [events])
  const ownerCase = session.caseId && sessionCases?.find((item) => item.id === session.caseId)
  const workCasesById = useMemo(() => new Map(
    workCases?.cases.filter(item => item.projectId === session.projectId).map(item => [item.id, item]),
  ), [workCases?.cases, session.projectId])
  const effectiveWorkspace = useMemo<Workspace | null>(() => {
    if (workspace) return { ...workspace, name: friendlyWorkspace(session, workspace) }
    if (!session.workspaceId) return null
    return {
      id: session.workspaceId,
      projectId: session.projectId ?? '',
      isPersonal: !session.projectId,
      machineId: session.machineId,
      machineName: machine?.name,
      name: friendlyWorkspace(session),
      kind: session.workspaceKind ?? (session.worktree ? 'branch' : 'main'),
      path: session.cwd,
      originPath: session.workspaceOriginPath,
      branchName: session.workspaceBranch || session.worktreeBranch,
      status: 'ready',
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }
  }, [workspace, session, machine?.name])
  const effectiveApiOrigin = apiOrigin ?? (typeof window !== 'undefined' ? window.location.origin : '')
  const resolveAttachmentUrl = useCallback(
    (assetId: string, preview: boolean) =>
      attachmentUrl ? attachmentUrl(assetId, preview) : sessionAttachmentUrl(effectiveApiOrigin, session.id, assetId, preview),
    [attachmentUrl, effectiveApiOrigin, session.id],
  )
  const openAttachment = onOpenAttachment ?? setPreviewAttachment
  const canRetrieve = Boolean(api && !readOnly && !attachmentUrl && !session.sharedAccess && !session.archivedAt &&
    currentUser?.id && currentUser.id === session.ownerId)
  // Public links and pop-outs only use deliveries visible in this transcript.
  const activePreview = useMemo(() => {
    if (!previewAttachment || previewAttachment.platformAsset || deliveredPreview(previewAttachment) !== 'markdown') return previewAttachment
    const images: MessageAttachment[] = []
    let sourceEventId: string | undefined
    for (const event of events) {
      if (event.sessionId !== session.id || (event.type !== 'file_delivery' && event.type !== 'file_delivery_link')) continue
      const data = event.data
      const files = parseEventAttachments(data?.attachments)
      if (data?.markdownAssetId === previewAttachment.assetId) images.push(...files)
      if (canRetrieve && typeof data?.sourceEventId === 'string' &&
          (data.assetId === previewAttachment.assetId || files.some(file => file.assetId === previewAttachment.assetId))) {
        sourceEventId = data.sourceEventId
      }
    }
    return { ...previewAttachment, markdown: { sourceEventId, images } }
  }, [previewAttachment, events, session.id, canRetrieve])
  const retrievals = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!canRetrieve || !api) return
    const release = api.retainSessionImages(session.id)
    const controller = new AbortController()
    retrievals.current = controller
    return () => {
      controller.abort()
      release()
    }
  }, [api, canRetrieve, session.id])
  const retrieve = useCallback(async (source: string, name: string, markdownAssetId?: string) => {
    const signal = retrievals.current?.signal
    if (!canRetrieve || !api || !signal || signal.aborted) throw new Error('请在原会话中获取文件。')
    const file = await api.fetchSessionAttachment(session.id, source, name, markdownAssetId, signal)
    signal.throwIfAborted()
    return file
  }, [api, canRetrieve, session.id])
  const scroll = useRef<HTMLDivElement>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const skillIndex = useMemo(() => buildSkillHighlightIndex(tokens), [tokens])
  const syncingHistory = !historyReady && !eventError
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | undefined>(undefined)
  const focusDebounceRef = useRef<number | undefined>(undefined)
  const lastReportedFocusRef = useRef(0)
  const nearBottomRef = useRef(true)
  const lastBottom = useRef<ReturnType<typeof bottomPosition> | null>(null)
  const setNearBottom = useCallback((value: boolean) => {
    nearBottomRef.current = value
    if (!value) lastBottom.current = null
    updateNearBottom(value)
  }, [])
  const followLatest = useCallback((element: HTMLElement) => {
    if (!nearBottomRef.current) return
    // A streaming update or resize can run after the browser moves the
    // viewport but before it delivers the scroll event. Respect that motion.
    if (lastBottom.current && movedUpFromBottom(element, lastBottom.current)) {
      setNearBottom(false)
      return
    }
    if (Math.abs(distanceFromBottom(element)) >= 1) element.scrollTop = element.scrollHeight
    if (lastBottom.current) lastBottom.current = bottomPosition(element)
  }, [setNearBottom])
  const onFocusSequenceChangeRef = useRef(onFocusSequenceChange)
  onFocusSequenceChangeRef.current = onFocusSequenceChange

  const history = historyReady ? earlierHistory : undefined
  const oldestSequence = history?.before ?? 0
  const currentError = useMemo(() => {
    // The snapshot has no sequence and can outlive its turn. An unloaded
    // diagnostic must not reappear after the newest message.
    if (!session.error || session.status === 'error') return session.error
    if (session.status !== 'idle' || !historyReady || eventError) return
    if (!events.length) return !oldestSequence && !session.lastSequence ? session.error : undefined
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event.type === 'status') return event.data?.turnFailed === true ? session.error : undefined
      if (event.type === 'turn_failed') return session.error
      if (event.type === 'user_message' || event.type === 'error' || event.type.startsWith('assistant_') || event.type.startsWith('turn_')) return
    }
  }, [session.error, session.status, session.lastSequence, historyReady, eventError, oldestSequence, events])
  const items = useIncrementalTranscript(transcript, syncingHistory ? emptyHistory : events, currentError, startupError)
  const latestAssistantObjective = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      if (item.role === 'assistant' && item.text.trim()) {
        return item.text.trim()
      }
    }
    return ''
  }, [items])
  const renderedEntries = useMemo<RenderedEntry[]>(() => {
    let lastAssistantTurn: string | undefined
    return groupTranscript(items).map((item) => {
      const entry: RenderedEntry = { item, ...itemSequenceRange(item) }
      const first = item.role === 'tool-group' ? item.items[0] : item
      if (first.role === 'user' || first.role === 'inbox') lastAssistantTurn = undefined
      if (first.role === 'assistant' || first.role === 'detail') {
        if (!first.turnKey || first.turnKey !== lastAssistantTurn) {
          // A late result replaces the tool's current event, but not its start time.
          entry.assistantHeader = first.role === 'detail' ? first.events[0] : first.event
          lastAssistantTurn = first.turnKey
        }
      }
      return entry
    })
  }, [items])
  const latestAnchorSeq = useMemo(() => {
    for (let i = renderedEntries.length - 1; i >= 0; i -= 1) {
      if (renderedEntries[i].anchorSeq > 0) return renderedEntries[i].anchorSeq
    }
    return 0
  }, [renderedEntries])
  const latestAnchorSeqRef = useRef(latestAnchorSeq)
  latestAnchorSeqRef.current = latestAnchorSeq

  const readersByItemKey = useMemo(() => {
    const map = new Map<string, PresenceViewer[]>()
    if (!viewers?.length || !renderedEntries.length) return map
    for (const viewer of viewers) {
      if (isSelfViewer(viewer, currentUser?.id, selfViewerKey)) continue
      if (!viewer.focusSequence || viewer.focusSequence <= 0 || viewer.focusSequence < oldestSequence) continue
      const match = findEntryForSequence(renderedEntries, viewer.focusSequence)
      if (!match) continue
      const list = map.get(match.item.key)
      if (list) list.push(viewer)
      else map.set(match.item.key, [viewer])
    }
    return map
  }, [viewers, currentUser?.id, selfViewerKey, renderedEntries, oldestSequence])

  const sampleFocusSequence = useCallback(() => {
    const report = onFocusSequenceChangeRef.current
    if (!report) return
    const latest = latestAnchorSeqRef.current
    if (latest <= 0) return
    const emit = (seq: number) => {
      if (seq > 0 && seq !== lastReportedFocusRef.current) {
        lastReportedFocusRef.current = seq
        report(seq)
      }
    }
    if (nearBottomRef.current) {
      emit(latest)
      return
    }
    const container = scroll.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    if (rect.height <= 0) {
      emit(latest)
      return
    }
    const targetY = rect.top + rect.height * 0.35
    const nodes = container.querySelectorAll<HTMLElement>('[data-focus-seq]')
    let bestSeq = 0
    let bestDist = Number.POSITIVE_INFINITY
    for (const node of nodes) {
      const seq = Number(node.dataset.focusSeq)
      if (!Number.isFinite(seq) || seq <= 0) continue
      const nr = node.getBoundingClientRect()
      if (nr.top <= targetY && nr.bottom >= targetY) {
        bestSeq = seq
        break
      }
      const dist = nr.top > targetY ? nr.top - targetY : targetY - nr.bottom
      if (dist < bestDist) {
        bestDist = dist
        bestSeq = seq
      }
    }
    if (bestSeq > 0) emit(bestSeq)
  }, [])
  const permissions = useMemo(() => (
    historyReady && session.status === 'waiting_permission' ? pendingPermissions(events) : []
  ), [events, historyReady, session.status])
  const online = Boolean(machine?.online && !machine.revoked)
  const canDraftOffline = !online && !machine?.revoked && tokens.some(token => token.source === 'cloud')
  const effectiveBusy = busy || starting
  const harness = useMemo(() => machine?.harnesses.find((item) => item.id === session.harnessId) ?? { id: session.harnessId }, [machine, session.harnessId])
  const harnessProtocol = machine?.harnesses.find((item) => item.id === session.harnessId)?.protocol
  const isTerminal = terminalStatuses.has(session.status)
  const archiveAction = sessionArchiveAction(session)
  const configNeedsReview = session.configState === 'unknown' && !unknownConfirmed
  const canAutoResume = isTerminal && canAutoResumeSession(session)
  const showRecovery = isTerminal && !canAutoResume
  const accountHeld = session.accountFailureHold && !showRecovery
  const ownerRequired = Boolean(accountHeld && (readOnly || session.sharedAccess || !currentUser?.id || session.ownerId !== currentUser.id))
  const canSend = !ownerRequired && !configNeedsReview && !readOnly && online && session.capabilities.prompt && (session.status === 'idle' || canAutoResume) && !effectiveBusy
  const canQueue = !accountHeld && !configNeedsReview && !readOnly && online && session.capabilities.prompt && session.status === 'running' && !effectiveBusy
  const showInterrupt = !readOnly && session.capabilities.interrupt && ['running', 'waiting_permission'].includes(session.status)
  const canInterrupt = showInterrupt && online && !effectiveBusy
  const activeModelId = selectedModelId ?? localModelId
  const lastErrorSequence = latestErrorSequence(events)

  useEffect(() => {
    if (session.configState === 'confirmed') setUnknownConfirmed(false)
  }, [session.configState])

  useEffect(() => {
    setUnknownConfirmed(false)
    setQueuedItems([])
    setDiffTarget(null)
    setWorkspaceDetailOpen(false)
    setPreviewAttachment(null)
    setBranchTarget(null)
    setHighlightedKey(null)
    lastReportedFocusRef.current = 0
    window.clearTimeout(focusDebounceRef.current)
    window.clearTimeout(highlightTimerRef.current)
  }, [session.id])

  useEffect(() => () => {
    window.clearTimeout(focusDebounceRef.current)
    window.clearTimeout(highlightTimerRef.current)
  }, [])

  useEffect(() => {
    if (historyReady && latestAnchorSeq > 0) sampleFocusSequence()
  }, [historyReady, latestAnchorSeq, sampleFocusSequence])

  useEffect(() => {
    if (!onLoadSessionInbox) {
      if (session.status === 'idle' || session.queuedInboxCount === 0) setQueuedItems([])
      return
    }
    const revision = ++inboxRevision.current
    void onLoadSessionInbox().then(items => {
      if (revision !== inboxRevision.current) return
      setQueuedItems(current => mergeInbox(items, current, revision))
    }).catch(error => {
      if (revision === inboxRevision.current) toast.error(errorMessage(error))
    })
    return () => { inboxRevision.current++ }
  }, [session.id, session.status, session.queuedInboxCount, onLoadSessionInbox, toast])

  // A public viewer cannot fetch the owner's inbox. A short turn may also
  // start and finish between polls, leaving the session status unchanged.
  useEffect(() => {
    if (onLoadSessionInbox || !queuedItems.length) return
    const delivered = new Set<string>()
    for (const event of events) {
      if (event.type === 'user_message' && event.data?.source === 'public_share' && typeof event.data.envelopeId === 'string') {
        delivered.add(event.data.envelopeId)
      }
    }
    if (queuedItems.some(item => item.envelopeId && delivered.has(item.envelopeId))) {
      setQueuedItems(current => current.filter(item => !item.envelopeId || !delivered.has(item.envelopeId)))
    }
  }, [events, onLoadSessionInbox, queuedItems])

  // History can finish with an empty page. Position the first visible batch before paint.
  useLayoutEffect(() => {
    if (!syncingHistory && nearBottom && scroll.current) followLatest(scroll.current)
  }, [events, syncingHistory, nearBottom, followLatest, onReadThrough])

  const { load: loadEarlier, onHistoryScroll, onHistoryResize, scrollEarlier } = useEarlierHistory(session.id, history, scroll, nearBottomRef, setNearBottom)

  useLayoutEffect(() => {
    const container = scroll.current
    const content = transcriptRef.current
    if (!container || !content || typeof ResizeObserver === 'undefined') return
    // Hidden tabs, late attachments and composer resizing can change the bottom without a new event.
    const observer = new ResizeObserver(() => {
      if (container.clientHeight <= 0) {
        lastBottom.current = null
        return
      }
      followLatest(container)
      onHistoryResize(container)
    })
    observer.observe(container)
    observer.observe(content)
    return () => observer.disconnect()
  }, [followLatest, onHistoryResize])

  useEffect(() => {
    const element = scroll.current
    if (onReadThrough && historyReady && nearBottom && !eventError && element && element.clientHeight > 0 && element.getClientRects().length > 0 && distanceFromBottom(element) < 1) {
      onReadThrough(latestResultSequence(events))
    }
  }, [events, historyReady, nearBottom, eventError, onReadThrough])

  async function send(inputPayload: MessageInput, entries?: readonly ReviewCitation[]): Promise<boolean> {
    const submittedText = text
    const steer = allowSteer && canQueue && inputPayload.steer
    const isQueueSubmit = !steer && inputPayload.queueIfBusy && canQueue
    const hasContent = Boolean(inputPayload.text.trim() || inputPayload.attachments?.length)
    if ((!canSend && !isQueueSubmit && !steer) || !hasContent) return false
    const body: MessageInput = {
      text: inputPayload.text,
      ...(inputPayload.modelId ? { modelId: inputPayload.modelId } : {}),
      ...(inputPayload.skillIds?.length ? { skillIds: inputPayload.skillIds } : {}),
      ...(inputPayload.cloudSkillIds?.length ? { cloudSkillIds: inputPayload.cloudSkillIds } : {}),
      ...(inputPayload.configOptions ? { configOptions: inputPayload.configOptions } : {}),
      ...(inputPayload.attachments?.length ? { attachments: inputPayload.attachments } : {}),
      ...(inputPayload.references?.length ? { references: inputPayload.references } : {}),
      ...(steer ? { steer: true } : {}),
      ...(isQueueSubmit ? { queueIfBusy: true } : {}),
      ...(session.autoApprove ? { autoApprove: true } : {}),
    }
    try {
      if (onSendMessage) {
        const result = entries?.length ? await onSendMessage(body, entries) : await onSendMessage(body)
        if (result) {
          setText((current) => current === submittedText ? '' : current)
          if (result.mode) toast.success(steerNotice(result.mode))
          if (result.queued) {
            const submittedAtRevision = inboxRevision.current
            setQueuedItems(current => current.some(item => item.id === result.envelopeId) ? current : [
              ...current,
              {
                id: result.envelopeId || `local-${Date.now()}-${current.length}`,
                envelopeId: result.envelopeId,
                text: body.text,
                attachments: result.queuedAttachments ?? body.attachments,
                submittedAtRevision,
              },
            ])
          }
          return true
        }
        return false
      } else if (await onAction('messages', body)) {
        setText((current) => current === submittedText ? '' : current)
        if (isQueueSubmit) {
          setQueuedItems((current) => [
            ...current,
            { id: `local-${Date.now()}-${current.length}`, text: body.text, attachments: body.attachments },
          ])
        }
        return true
      }
      return false
    } catch (error) {
      toast.error(errorMessage(error))
      return false
    }
  }

  async function updateQueue(action: () => Promise<void>) {
    inboxRevision.current++
    setQueuePending(true)
    try {
      await action()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      inboxRevision.current++
      setQueuePending(false)
    }
  }

  function actOnQueued(item: QueuedFollowup, action: 'steer' | 'edit' | 'cancel', draft: ComposerAttachmentDraft) {
    const id = item.envelopeId
    if (!id) return
    const restored = action === 'edit' ? item.attachments?.map(file => restoreComposerAttachment(
      file, `queue-${id}-${file.assetId}`, session.projectId || undefined, resolvePlatformAssetUrl(file.assetId, true),
    )) : undefined
    const appendFiles = (current: ComposerAttachmentItem[]) => [
      ...current,
      ...(restored ?? []).filter(file => !current.some(existing => existing.assetId === file.assetId)),
    ]
    if (restored?.length && appendFiles(draft.items).length > MAX_ATTACHMENTS) {
      toast.error(`合并后将超过 ${MAX_ATTACHMENTS} 个附件，请先移除草稿中的部分附件。排队消息已保留。`)
      return
    }
    void updateQueue(async () => {
      if (action === 'steer') {
        if (!onSteerQueuedMessage) return
        const { mode } = await onSteerQueuedMessage(id)
        toast.success(steerNotice(mode))
      } else if (!await onCancelQueuedMessage?.(id)) return
      setQueuedItems(current => current.filter(entry => entry.id !== id))
      if (action === 'edit') {
        if (item.text) setText(current => current ? `${current}\n\n${item.text}` : item.text)
        if (restored?.length) draft.update(appendFiles)
        requestAnimationFrame(() => {
          const input = document.getElementById(messageInputId) as HTMLTextAreaElement | null
          input?.focus()
          input?.setSelectionRange(input.value.length, input.value.length)
        })
      }
    })
  }

  function reorderQueued(from: number, to: number) {
    if (!onReorderQueuedMessages || from === to || to < 0 || to >= queuedItems.length) return
    const next = [...queuedItems]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setQueuedItems(next)
    void updateQueue(async () => {
      const revision = inboxRevision.current
      try {
        const items = await onReorderQueuedMessages(next.map(item => item.id))
        setQueuedItems(current => mergeInbox(items, current, revision))
      } catch (error) {
        const ids = new Set(queuedItems.map(item => item.id))
        setQueuedItems(current => [...queuedItems, ...current.filter(item => !ids.has(item.id))])
        throw error
      }
    })
  }

  async function copyNative() {
    try {
      await navigator.clipboard.writeText(session.nativeSessionId ?? '')
      toast.success('已复制原生会话 ID。')
    } catch {
      toast.error(`复制失败，原生会话 ID：${session.nativeSessionId ?? ''}`)
    }
  }

  async function answerPermission(requestId: string, optionId: string) {
    if (readOnly) return
    try {
      if (await onAction('permissions', { requestId, optionId })) {
        setAnswered((current) => new Set([...current, requestId]))
        onPermissionAnswered?.(requestId)
      }
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const placeholder = ownerRequired ? '等待会话所有者恢复…' : readOnly
    ? '只读项目权限，仅可查看对话历史…'
    : starting
      ? '正在初始化对话并发送首条消息…'
      : !online
        ? (canDraftOffline ? '机器离线，可以先编辑草稿…' : '机器离线，等待重新连接…')
        : session.status === 'running'
          ? 'Agent 正在工作，输入消息可加入排队…'
          : session.status === 'waiting_permission'
            ? '请先处理上方的审批请求…'
            : configNeedsReview && session.status === 'idle'
              ? '请先确认上方的原生配置后再发送…'
              : canAutoResume
                ? '发送消息将自动恢复此对话…'
                : session.status === 'idle'
                  ? '发消息给这个 Agent…'
                  : '当前会话暂时无法发送消息'

  const matchedHarness = machine?.harnesses.find((item) => item.id === session.harnessId)
  const harnessDisplay = matchedHarness ? harnessLabel(matchedHarness, machine?.harnesses ?? []) : session.harnessId

  const describeFocus = useCallback((focusSeq: number): string => {
    if (focusSeq < oldestSequence) return '正在看更早的消息'
    const match = findEntryForSequence(renderedEntries, focusSeq)
    if (!match) return `正在看 #${focusSeq}`
    if (latestAnchorSeq > 0 && (focusSeq >= latestAnchorSeq || match.anchorSeq === latestAnchorSeq)) {
      return '正在看最新内容'
    }
    if (match.item.role === 'user') {
      if (match.item.event.data?.source === 'work_case') return '正在看：Case 协作通知'
      if (match.item.event.data?.notification === true) return '正在看：通知'
      if (match.item.event.data?.source === 'resident') return '正在看：分身职责'
      if (match.item.event.data?.source === 'timer') return '正在看：定时任务'
      if (runtimeSender(match.item.event)) return '正在看：会话消息'
      return '正在看：用户消息'
    }
    if (match.item.role === 'assistant') return `正在看：${harnessDisplay} 回复`
    if (match.item.role === 'tool-group' || match.item.role === 'detail') return '正在看：工具调用'
    if (match.item.role === 'delegation') return '正在看：子会话委派'
    if (match.item.role === 'inbox') return '正在看：协作者消息'
    return `正在看 #${focusSeq}`
  }, [renderedEntries, latestAnchorSeq, harnessDisplay, oldestSequence])

  const deferredJump = useRef<{ sessionId: string; targetSeq: number; before: number } | null>(null)
  const handleJumpToSequence = useCallback((targetSeq: number) => {
    deferredJump.current = null
    if (!Number.isSafeInteger(targetSeq) || targetSeq <= 0) return
    if (targetSeq < oldestSequence) {
      deferredJump.current = { sessionId: session.id, targetSeq, before: oldestSequence }
      loadEarlier()
      return
    }
    const match = findEntryForSequence(renderedEntries, targetSeq)
    if (!match) return
    if (latestAnchorSeq > 0 && match.anchorSeq < latestAnchorSeq) {
      setNearBottom(false)
    }
    const container = scroll.current
    const targetEl = container?.querySelector<HTMLElement>(`[data-focus-seq="${match.anchorSeq}"]`)
    targetEl?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    window.clearTimeout(highlightTimerRef.current)
    setHighlightedKey(match.item.key)
    highlightTimerRef.current = window.setTimeout(() => setHighlightedKey(null), 1600)
  }, [renderedEntries, latestAnchorSeq, session.id, oldestSequence, loadEarlier, setNearBottom])

  useEffect(() => {
    const jump = deferredJump.current
    if (!jump) return
    if (session.id !== jump.sessionId || !historyReady) {
      deferredJump.current = null
      return
    }
    // Only an explicit jump can cross multiple pages, and each must make progress.
    if (!history?.loading && oldestSequence < jump.before) handleJumpToSequence(jump.targetSeq)
  }, [session.id, historyReady, history?.loading, oldestSequence, handleJumpToSequence])

  useEffect(() => {
    if (!onRegisterPresenceActions) return
    onRegisterPresenceActions({
      describeFocus,
      jumpToSequence: handleJumpToSequence,
    })
    return () => {
      onRegisterPresenceActions(null)
    }
  }, [onRegisterPresenceActions, describeFocus, handleJumpToSequence])

  const sessionMap = useMemo(() => new Map((sessions ?? []).map((item) => [item.id, item])), [sessions])
  const machineMap = useMemo(() => new Map((machines ?? []).map((item) => [item.id, item])), [machines])

  const previousResidentSession = session.residentAgentId && session.handoffFromSessionId
    ? sessionMap.get(session.handoffFromSessionId)
    : undefined

  const openRelatedSession = useCallback((targetSessionId: string, placement: 'right' | 'focused' = 'right') => {
    if (onOpenSession) onOpenSession(targetSessionId, placement)
    else onOpenReference?.({ kind: 'session', id: targetSessionId })
  }, [onOpenSession, onOpenReference])

  const handleReferenceClick = useCallback((ref: MessageReference) => {
    if (ref.kind === 'file') {
      const path = ref.id || ref.label || ''
      if (path && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(path)
          .then(() => toast.success(`已复制路径：${path}`))
          .catch(() => toast.error(`复制失败，路径：${path}`))
      } else if (path) {
        toast.info(path)
      }
    }
    onOpenReference?.(ref)
  }, [onOpenReference, toast])

  const [highlightedResourceKey, setHighlightedResourceKey] = useState<string | null>(null)
  const resourceHighlightTimerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(resourceHighlightTimerRef.current), [])

  const assetLookup = useRef<AbortController | null>(null)
  const canPreviewPersonal = useCanPreviewPersonal()
  useEffect(() => () => assetLookup.current?.abort(), [api, readOnly, session.id])
  const handleOpenResourceItem = useCallback((item: ResourceActivityData) => {
    if (readOnly || item.action === 'deleted') return
    assetLookup.current?.abort()
    if (item.resourceKind === 'file' && !item.meta?.mediaType && api && !attachmentUrl && !session.sharedAccess) {
      const request = new AbortController()
      assetLookup.current = request
      api.getAsset(item.resourceId, request.signal).then(asset => {
        if (request.signal.aborted) return
        const file = { assetId: asset.id, name: asset.name, size: asset.size, mediaType: asset.mediaType, previewable: asset.previewable }
        if (deliveredPreview(file) || canPreviewPersonal(file)) setPreviewAttachment({ ...file, platformAsset: true })
        else onOpenResource?.({ ...item, title: asset.name })
      }, error => { if (!request.signal.aborted) toast.error(errorMessage(error)) })
      return
    }
    const file = previewableFileAttachment(item, canPreviewPersonal)
    if (file) {
      setPreviewAttachment({ ...file, platformAsset: true })
      return
    }
    if (onOpenResource) {
      onOpenResource(item)
      return
    }
    if (item.resourceKind === 'session') {
      openRelatedSession(item.resourceId, 'right')
      return
    }
    if (item.resourceKind === 'table' || item.resourceKind === 'memory' || item.resourceKind === 'drive_file') {
      onOpenReference?.({ kind: item.resourceKind, id: item.resourceId, label: item.title })
    }
  }, [readOnly, onOpenResource, onOpenReference, api, attachmentUrl, session.sharedAccess, toast, openRelatedSession, canPreviewPersonal])

  const turnActivityKeys = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const entry of renderedEntries) {
      if (entry.item.role === 'resource-group') {
        const set = map.get(entry.item.turnKey) ?? new Set<string>()
        for (const act of entry.item.items) set.add(resourceActivityKey(act.activity))
        map.set(entry.item.turnKey, set)
      }
    }
    return map
  }, [renderedEntries])

  const sessionArtifacts = useMemo(() => {
    const byKey = new Map<string, ResourceActivityData>()
    for (const entry of renderedEntries) {
      const item = entry.item
      if (item.role === 'delegation') {
        const liveChild = sessionMap.get(item.delegation.childSessionId)
        const data: ResourceActivityData = {
          resourceKind: 'session',
          action: 'created',
          resourceId: item.delegation.childSessionId,
          title: liveChild?.title || item.delegation.title,
        }
        byKey.set(resourceActivityKey(data), data)
      } else if (item.role === 'resource-group') {
        for (const act of item.items) {
          const key = resourceActivityKey(act.activity)
          if (act.activity.action === 'deleted') byKey.delete(key)
          else byKey.set(key, act.activity)
        }
      } else if (item.role === 'assistant') {
        for (const attachment of [...(item.deliveries ?? []), ...(item.linkedFiles ?? [])]) {
          const file: ResourceActivityData = {
            resourceKind: 'file', action: 'sent', resourceId: attachment.assetId,
            title: attachment.name || attachment.assetId,
          }
          byKey.set(resourceActivityKey(file), file)
        }
        for (const found of extractResourceLinks(item.text)) {
          const key = resourceActivityKey(found)
          if (!byKey.has(key)) byKey.set(key, found)
        }
      }
    }
    return [...byKey.values()]
  }, [renderedEntries, sessionMap])

  const handleSelectSessionArtifact = useCallback((item: ResourceActivityData) => {
    if (item.resourceKind === 'file') {
      for (const { item: entry } of renderedEntries) {
        if (entry.role !== 'assistant') continue
        const attachment = entry.deliveries?.find(file => file.assetId === item.resourceId) ??
          entry.linkedFiles?.find(file => file.assetId === item.resourceId)
        if (attachment && (deliveredPreview(attachment) || canPreviewPersonal(attachment))) {
          openAttachment(attachment)
          return
        }
      }
    }
    const key = resourceActivityKey(item)
    const container = scroll.current
    const targetEl = container?.querySelector<HTMLElement>(`[data-resource-key="${CSS.escape(key)}"]`)
    if (targetEl) {
      targetEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      window.clearTimeout(resourceHighlightTimerRef.current)
      setHighlightedResourceKey(key)
      resourceHighlightTimerRef.current = window.setTimeout(() => setHighlightedResourceKey(null), 1500)
    }
    if (!readOnly) handleOpenResourceItem(item)
  }, [readOnly, handleOpenResourceItem, renderedEntries, openAttachment, canPreviewPersonal])

  const resolvePlatformAssetUrl = useCallback((assetId: string, preview: boolean) => {
    return platformAssetUrl(apiOrigin ?? '', assetId, preview)
  }, [apiOrigin])

  const resourceCardCallbacks = useMemo(() => ({
    api,
    readOnly,
    resolveAssetUrl: resolvePlatformAssetUrl,
    onOpenResource: handleOpenResourceItem,
    onCiteResource: onCiteResource,
    onPreviewFile: (att: MessageAttachment) => setPreviewAttachment({ ...att, platformAsset: true }),
  }), [api, readOnly, resolvePlatformAssetUrl, handleOpenResourceItem, onCiteResource])

  const messageView = useMemo<MessageView>(() => ({
    session, sessionMap, currentUser, harness, harnessDisplay, readOnly, historyReady, skillIndex, api,
    snapshot: canRetrieve && api && !api.hasLegacyCredential && onOpenAttachment
      ? { api, sessionId: session.id, projectId: session.projectId || undefined, onReady: onOpenAttachment }
      : undefined,
    canRetrieve, resolveAttachmentUrl, openAttachment, retrieve, handleReferenceClick, handleOpenResourceItem,
    openRelatedSession, workCases, workCasesById, highlightedResourceKey, resourceCardCallbacks, effectiveBusy,
    onBranchSession, setBranchTarget, onHandoff, onHandoffCase, onSaveMemory,
  }), [
    session, sessionMap, currentUser, harness, harnessDisplay, readOnly, historyReady, skillIndex, api,
    canRetrieve, resolveAttachmentUrl, openAttachment, retrieve, handleReferenceClick, handleOpenResourceItem,
    openRelatedSession, workCases, workCasesById, highlightedResourceKey, resourceCardCallbacks, effectiveBusy,
    onBranchSession, onHandoff, onHandoffCase, onSaveMemory, onOpenAttachment,
  ])

  const emptyStateHeading = session.status === 'opening' || starting
    ? '正在准备执行环境…'
    : session.status === 'closing'
      ? '正在结束会话…'
      : isTerminal || session.status === 'disconnected'
        ? statusNames[session.status]
        : !online
          ? '机器当前离线'
          : '工作环境已准备好'
  const emptyStateDescription = session.status === 'opening' || starting
    ? '等待目标机器建立原生会话。'
    : session.status === 'closing'
      ? '正在关闭当前会话的远程连接。'
      : isTerminal || session.status === 'disconnected'
        ? '本次会话暂无对话记录。'
        : !online
          ? '等待机器恢复在线后可发送消息。'
          : '发送消息开始这次对话。'
  const showEmptyState = !items.length && (starting || !['running', 'waiting_permission'].includes(session.status))
  const nativeOnlyArchive = machine?.clusterConfig?.workspaceStorage === 'pvc'

  const conversation = (
    <>
      <div className="conversation-heading">
        <div className="conversation-title">
          {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
          <HarnessIcon harness={harness} size={16} />
          <EditableSessionTitle
            sessionId={session.id}
            title={session.title}
            showTitle={showTitle}
            editable={Boolean(onRenameSession && !readOnly && showTitle)}
            onRename={onRenameSession}
          />
          {accountHeld ? <SessionActivity status={session.status} accountFailureHold /> : <Status status={session.status} />}
          {!effectiveWorkspace && session.worktree ? (
            <Tooltip content={`Git Worktree 分支：${session.worktreeBranch || 'Worktree'}`}>
              <span className="worktree-pill">
                <GitBranch size={11} aria-hidden="true" />
                <span className="mono">{session.worktreeBranch || 'Worktree'}</span>
              </span>
            </Tooltip>
          ) : null}
          {session.platformArchived ? (
            <Tooltip
              content={
                session.archiveUpdatedAt
                  ? `${nativeOnlyArchive ? '原生会话' : '会话与工作区'}已由平台加密归档（${time(session.archiveUpdatedAt)}），跨弹性 Pod 唤醒时自动还原`
                  : `${nativeOnlyArchive ? '原生会话' : '会话与工作区'}已由平台加密归档，跨弹性 Pod 唤醒时自动还原`
              }
            >
              <span className="platform-archive-pill">
                <Archive size={11} aria-hidden="true" />
                <span>平台已归档</span>
              </span>
            </Tooltip>
          ) : null}
          {!hideContextPopover ? (
            <ConversationContextPopover
              session={session}
              machine={machine}
              projectName={projectName}
              online={online}
              busy={effectiveBusy}
              harness={harness}
              harnessDisplay={harnessDisplay}
              matchedHarnessProtocol={matchedHarness?.protocol}
              onMachine={() => onMachine()}
              onProject={onProject}
              onCopyNative={() => void copyNative()}
              onOpenDiff={onLoadDiff ? () => setDiffTarget({ kind: 'self' }) : undefined}
            />
          ) : null}
        </div>
        {effectiveWorkspace ? (
          <Button
            variant="quiet"
            size="sm"
            className={`icon-button conversation-workspace-btn${effectiveWorkspace.kind === 'branch' ? ' is-branch' : ''}`}
            aria-label={`工作区 ${effectiveWorkspace.name}`}
            title={[
              effectiveWorkspace.name,
              effectiveWorkspace.branchName ? `分支：${effectiveWorkspace.branchName}` : null,
              effectiveWorkspace.originPath ? `派生自：${effectiveWorkspace.originPath}` : null,
              effectiveWorkspace.path,
            ].filter(Boolean).join(' · ')}
            onClick={() => setWorkspaceDetailOpen(true)}
          >
            {effectiveWorkspace.kind === 'branch'
              ? <GitBranch size={14} aria-hidden="true" />
              : <Folder size={14} aria-hidden="true" />}
          </Button>
        ) : null}
        {!hidePresenceBar && viewers && viewers.length > 0 ? (
          <SessionPresenceBar
            viewers={viewers}
            currentUserId={currentUser?.id}
            selfViewerKey={selfViewerKey}
            shareFocus={shareFocus}
            onShareFocusChange={onShareFocusChange}
            describeFocus={describeFocus}
            onJumpToSequence={handleJumpToSequence}
          />
        ) : null}
        <div className="conversation-actions">
          {workCases && session.projectId ? <ConversationCaseBar projectId={session.projectId} workCases={workCases} /> : null}
          <SessionArtifactsPopover
            items={sessionArtifacts}
            partial={Boolean(history) || !historyReady}
            onSelect={handleSelectSessionArtifact}
          />
          {onShare && <ShareButton subject="会话" shared={isShared} onClick={onShare} />}
          {onPopout && !workspaceActions ? (
            <Button
              variant="quiet"
              size="sm"
              className="icon-button conversation-popout-btn"
              aria-label="在独立窗口打开此会话"
              title="在新浏览器视图打开此会话"
              onClick={onPopout}
            >
              <ExternalLink size={14} />
            </Button>
          ) : null}
          {onSaveMemory ? (
            <Button variant="quiet" aria-label="存为记忆" title="存为记忆" onClick={() => onSaveMemory()}>
              <BookmarkPlus size={15} /><span>存为记忆</span>
            </Button>
          ) : null}
          {!readOnly && !session.archivedAt && onHandoffCase ? (
            <Button
              variant="quiet"
              size="sm"
              className="conversation-handoff-case-btn"
              aria-label="转后台处理"
              title="将当前对话转为后台事项异步推进"
              disabled={effectiveBusy}
              onClick={() => onHandoffCase(latestAssistantObjective ? { initialObjective: latestAssistantObjective } : undefined)}
            >
              <Briefcase size={14} />
              <span>转后台处理</span>
            </Button>
          ) : null}
          {previousResidentSession && (onOpenSession || onOpenReference) ? (
            <Button
              variant="quiet"
              size="sm"
              title={`在右侧打开上次对话「${previousResidentSession.title}」`}
              onClick={() => openRelatedSession(previousResidentSession.id)}
            >
              <PanelRightOpen size={14} />
              上次对话
            </Button>
          ) : null}
          {!readOnly && !session.archivedAt && onHandoff ? (
            <Button
              variant="quiet"
              size="sm"
              className="icon-button conversation-handoff-btn"
              aria-label="交接到新会话…"
              title="交接到新会话…"
              disabled={effectiveBusy}
              onClick={() => onHandoff()}
            >
              <ArrowRightLeft size={14} />
            </Button>
          ) : null}
          {!readOnly && !session.archivedAt && onArchive ? (
            <Button
              variant="quiet"
              size="sm"
              className="icon-button conversation-archive-btn"
              aria-label={archiveAction.label}
              title={archiveAction.label}
              disabled={archiveAction.disabled || effectiveBusy}
              onClick={onArchive}
            >
              <Archive size={14} />
            </Button>
          ) : null}
          {!readOnly && session.archivedAt && onUnarchive ? (
            <Button
              variant="quiet"
              size="sm"
              className="icon-button conversation-archive-btn"
              aria-label="取消归档"
              title="取消归档"
              disabled={effectiveBusy}
              onClick={onUnarchive}
            >
              <ArchiveRestore size={14} />
            </Button>
          ) : null}
          {workspaceActions ? <div className="conversation-inline-actions">{workspaceActions}</div> : null}
        </div>
      </div>

      {session.caseId && <div className="case-line case-attribution">
        <span>隶属后台事项：{ownerCase ? ownerCase.title : session.title.split(' · ').slice(1).join(' · ') || '后台事项'}{session.caseRole && ` · ${session.caseRole} 节点`}</span>
        {onInspectCase && <Button size="sm" variant="quiet" onClick={() => onInspectCase(session.caseId!)}>事项总览</Button>}
      </div>}
      {eventError ? <div className="page-error"><Notice>消息同步中断：{eventError} 正在重试，已显示的历史会保留。</Notice></div> : null}

      <div
        className="conversation-scroll"
        ref={scroll}
        tabIndex={0}
        onWheel={event => {
          if (event.deltaY < 0 && !event.ctrlKey && event.currentTarget.scrollTop <= 0) scrollEarlier()
        }}
        onKeyDown={event => {
          if (event.target === event.currentTarget && ['Home', 'PageUp', 'ArrowUp'].includes(event.key) && event.currentTarget.scrollTop <= 0) scrollEarlier()
        }}
        onTouchMove={event => {
          if (event.touches.length === 1 && event.currentTarget.scrollTop <= 0) scrollEarlier()
        }}
        onScroll={(event) => {
          const element = event.currentTarget
          const previous = lastBottom.current
          const nextNearBottom = previous ? !movedUpFromBottom(element, previous) : distanceFromBottom(element) < 1
          if (nextNearBottom) {
            if (distanceFromBottom(element) >= 1) element.scrollTop = element.scrollHeight
            lastBottom.current = bottomPosition(element)
          }
          setNearBottom(nextNearBottom)
          onHistoryScroll(element)
          if (onFocusSequenceChangeRef.current) {
            window.clearTimeout(focusDebounceRef.current)
            focusDebounceRef.current = window.setTimeout(sampleFocusSequence, 700)
          }
        }}
      >
        <div className="transcript" ref={transcriptRef}>
          {history?.loading ? (
            <div className="conversation-earlier-loading" role="status">
              <span className="sr-only">正在加载更早的消息…</span>
            </div>
          ) : history?.error ? (
            <div className="conversation-earlier" role="status">
              <span className="conversation-earlier-error">加载失败，{history.error}</span>
              <Button variant="quiet" size="sm" onClick={loadEarlier}>重试加载更早的消息</Button>
            </div>
          ) : null}
          {syncingHistory ? (
            <div className="conversation-empty" role="status"><p>正在同步消息…</p></div>
          ) : showEmptyState && !history ? (
            <div className="conversation-empty">
              <div className="welcome-icon"><HarnessIcon harness={harness} size={24} /></div>
              <h3>{emptyStateHeading}</h3>
              <p>{emptyStateDescription}</p>
              <span className="mono">{session.cwd}</span>
            </div>
          ) : renderedEntries.map(({ item, assistantHeader, anchorSeq, seqStart, seqEnd }) => {
            const itemReaders = readersByItemKey.get(item.key)
            const isHighlighted = highlightedKey === item.key
            if (item.role === 'user' || item.role === 'assistant' || (item.role === 'inbox' && !item.inboxEvents?.length)) {
              return (
                <TranscriptMessage
                  key={item.key}
                  item={item}
                  view={messageView}
                  assistantHeader={assistantHeader}
                  itemReaders={itemReaders}
                  isHighlighted={isHighlighted}
                  anchorSeq={anchorSeq}
                  seqStart={seqStart}
                  seqEnd={seqEnd}
                  turnSet={item.turnKey ? turnActivityKeys.get(item.turnKey) : undefined}
                />
              )
            }
            const focusAttrs = focusAttributes(anchorSeq, seqStart, seqEnd)
            const { readers, entryMeta } = transcriptMeta(assistantHeader, itemReaders, harness, harnessDisplay)
            const wrapAnchor = (node: ReactNode) => (
              <div
                key={item.key}
                className={`transcript-focus-anchor${isHighlighted ? ' is-presence-jump-highlight' : ''}`}
                {...focusAttrs}
              >
                {entryMeta}
                {node}
              </div>
            )
            if (item.role === 'diagnostic') return wrapAnchor(<DiagnosticCard item={item} />)
            if (item.role === 'delegation') {
              const liveChild = sessionMap.get(item.delegation.childSessionId)
              const childMachineId = liveChild?.machineId || item.delegation.machineId
              const childMachine = machineMap.get(childMachineId) ?? (machine?.id === childMachineId ? machine : undefined)
              return wrapAnchor(
                <DelegationCard
                  delegation={item.delegation}
                  liveChild={liveChild}
                  childMachine={childMachine}
                  childEvents={eventsBySession?.[item.delegation.childSessionId]}
                  onLoadChildEvents={onLoadChildEvents}
                  onOpenChild={(childId) => openRelatedSession(childId, 'right')}
                  onOpenDiff={onLoadChildDiff ? (childId, title) => setDiffTarget({ kind: 'child', sessionId: childId, title }) : undefined}
                  onAnswerPermission={onAnswerChildPermission}
                  answeredRequestIds={answeredBySession?.[item.delegation.childSessionId]}
                  readOnly={readOnly}
                />,
              )
            }
            if (item.role === 'tool-group') return wrapAnchor(<ToolCallGroup items={item.items} sessionStatus={session.status} />)
            if (item.role === 'resource-group') {
              return wrapAnchor(
                <ChatResourceCardGroup
                  items={item.items.map((entry) => entry.activity)}
                  variant="activity"
                  highlightedKey={highlightedResourceKey}
                  callbacks={resourceCardCallbacks}
                />,
              )
            }
            if (item.role === 'resource-activity') {
              return wrapAnchor(
                <ChatResourceCardGroup
                  items={[item.activity]}
                  variant="activity"
                  highlightedKey={highlightedResourceKey}
                  callbacks={resourceCardCallbacks}
                />,
              )
            }
            if (item.role === 'detail') {
              return wrapAnchor(<ToolCallCard item={item} sessionStatus={session.status} />)
            }
            if (item.role === 'notice') {
              if (item.event.type === 'notice' && item.event.data?.kind === 'case_handoff_proposal_resolved') return null
              if (item.event.type === 'notice' && item.event.data?.kind === 'case_handoff_proposal') {
                const data = item.event.data
                return wrapAnchor(<ProposalCard key={item.event.eventId} data={data} session={session}
                  workspaces={workspacesById ?? (workspace ? { [workspace.id]: workspace } : undefined)}
                  actions={!readOnly && !session.archivedAt ? proposalActions : undefined}
                  resolution={resolutions.get(String(data.proposalId))} open={onInspectCase} />)
              }
              if (item.event.type === 'notice' && item.event.data?.kind === 'case_handoff') {
                const noticeCaseId = typeof item.event.data.caseId === 'string' ? item.event.data.caseId : ''
                const liveCase = noticeCaseId ? (sessionCases ?? []).find((c) => c.id === noticeCaseId) ?? null : null
                return wrapAnchor(
                  <CaseHandoffInlineCard
                    text={item.text}
                    data={item.event.data}
                    liveCase={liveCase}
                    cases={sessionCases}
                    sessions={sessions}
                    onOpenSession={onOpenSession && ((id) => onOpenSession(id, 'tab'))}
                    onViewCase={onInspectCase}
                    onTakeoverCase={onTakeoverCase}
                    onMergeBackCase={onMergeBackCase}
                  />,
                )
              }
              if (item.event.type === 'notice' && item.event.data?.kind === 'account_failover') {
                return wrapAnchor(<AccountFailoverNotice text={item.text} data={item.event.data} />)
              }
              if (item.event.type === 'notice' && item.event.data?.kind === 'platform_context_restored') {
                return wrapAnchor(<PlatformContextRestoredNotice text={item.text} data={item.event.data} />)
              }
              return wrapAnchor(<div className="event-notice"><CircleHelp size={14} /><span>{item.text}</span></div>)
            }
            if (item.role === 'inbox' && item.inboxEvents?.length) {
              const eventLevelAttachments = parseEventAttachments(item.event.data?.attachments)
              const shownAttachmentIds = new Set(
                item.inboxEvents.flatMap((entry) => (entry.attachments ?? []).map((att) => att.assetId)),
              )
              const extraEventAttachments = eventLevelAttachments.filter((att) => !shownAttachmentIds.has(att.assetId))
              return (
                <article
                  className={`message message-inbox${isHighlighted ? ' is-presence-jump-highlight' : ''}`}
                  key={item.key}
                  {...focusAttrs}
                >
                  {item.inboxEvents.map((inboxItem, idx) => {
                    const sender = inboxSenderLabel(inboxItem)
                    const bodyText = inboxItem.text || inboxItem.summary || ''
                    const refs = inboxItem.references ?? []
                    const itemAttachments = inboxItem.attachments ?? []
                    const unmatchedInboxRefs = refs.filter((ref) => {
                      const clean = ref.label?.trim()
                      return !clean || !bodyText.includes(`@${clean}`)
                    })
                    return (
                      <div className="inbox-event-block" key={inboxItem.id ?? `${item.key}-${idx}`}>
                        <div className="message-meta">
                          <span className="message-avatar message-avatar-inbox" aria-hidden="true">
                            <Mail size={13} />
                          </span>
                          <strong>来自 {sender}</strong>
                          <time>{time(inboxItem.createdAt ?? item.event.createdAt)}</time>
                          {idx === 0 ? readers : null}
                        </div>
                        {bodyText || itemAttachments.length > 0 || unmatchedInboxRefs.length > 0 ? (
                          <div className="message-content">
                            {bodyText ? (
                              <MessageMarkdown text={bodyText} active={false} historyReady={historyReady} references={refs} onOpenReference={handleReferenceClick} />
                            ) : null}
                            {itemAttachments.length > 0 ? (
                              <MessageAttachments
                                attachments={itemAttachments}
                                resolveUrl={resolveAttachmentUrl}
                                onPreview={openAttachment}
                              />
                            ) : null}
                            {unmatchedInboxRefs.length > 0 ? (
                              <div className="message-ref-chips" aria-label="引用资源">
                                {unmatchedInboxRefs.map((ref) => (
                                  <Tooltip
                                    key={`${ref.kind}:${ref.id}`}
                                    content={ref.kind === 'file' ? `${ref.label ?? ref.id} · ${referenceKindTitle.file}` : ref.sublabel ? `${ref.label ?? ref.id} · ${ref.sublabel}` : referenceKindTitle[ref.kind]}
                                  >
                                    <button
                                      type="button"
                                      className="message-ref-chip"
                                      onClick={() => handleReferenceClick(ref)}
                                    >
                                      <ReferenceChipIcon item={ref} />
                                      <span>{ref.label ?? ref.id}</span>
                                    </button>
                                  </Tooltip>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                  {extraEventAttachments.length > 0 ? (
                    <div className="message-content">
                      <MessageAttachments
                        attachments={extraEventAttachments}
                        resolveUrl={resolveAttachmentUrl}
                        onPreview={setPreviewAttachment}
                      />
                    </div>
                  ) : null}
                </article>
              )
            }
            return null
          })}
          {!syncingHistory && <ConversationActivity session={session} events={events} online={online} eventError={eventError} historyReady={historyReady} starting={starting} busy={effectiveBusy} />}
        </div>
      </div>

      {!nearBottom ? (
        <Button className="latest-button" onClick={() => { deferredJump.current = null; setNearBottom(true); if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight }}>
          <ArrowDown size={14} />回到最新
        </Button>
      ) : null}

      {api && !api.hasLegacyCredential && !readOnly && !session.sharedAccess && !session.archivedAt &&
        historyReady && !eventError && currentUser?.id && session.ownerId === currentUser.id && (
          <SessionQuestionGate sessionId={session.id}>
            <SessionQuestionCard key={session.id} api={api} sessionId={session.id} focused={Boolean(onReadThrough)} />
          </SessionQuestionGate>
        )}
      <div className="composer-wrap">
        {actionError ? <Notice tone="error">{actionError}</Notice> : null}
        {session.status === 'waiting_permission' && !permissions.length ? (
          <Notice tone="warning">
            {history?.loading ? '正在同步审批详情…' : history ? (
              <>正在等待审批，当前消息中没有请求详情。<Button variant="quiet" size="sm" onClick={loadEarlier}>查看更早的请求</Button></>
            ) : '正在等待审批，正在同步请求详情。若连接已重启，请先停止当前回合。'}
          </Notice>
        ) : null}
        {!isTerminal && configNeedsReview && !readOnly ? (
          <Notice tone="warning">
            原生配置状态未确认，请先确认或切换模型后再发送。
            <Button
              variant="quiet"
              size="sm"
              onClick={() => {
                setUnknownConfirmed(true)
                if (onModelChange) onModelChange('')
                else setLocalModelId('')
              }}
            >
              使用默认配置
            </Button>
          </Notice>
        ) : null}
        {permissions.map((request) => {
          const devicePreview = parseDevicePermissionDetails(request.details)
          const isDevicePerm = request.requestId.startsWith('devperm_')
          return (
            <div className="permission-card" key={request.requestId}>
              <div><ShieldCheck size={18} /><strong>{request.title}</strong></div>
              {devicePreview ? <DevicePermissionContext preview={devicePreview} /> : null}
              {request.details ? (
                <details className="tool-event permission-details">
                  <summary>查看请求详情<ChevronDown size={14} /></summary>
                  <pre>{JSON.stringify(request.details, null, 2)}</pre>
                </details>
              ) : null}
              <div className="permission-options">
                {request.options.map((option) => (
                  <Button
                    key={option.id}
                    variant={isRejectPermissionOption(option) ? 'quiet' : 'primary'}
                    disabled={readOnly || effectiveBusy || answered.has(request.requestId) || answeredRequestIds?.has(request.requestId) || (!isDevicePerm && (!online || !session.capabilities.permissions)) || session.status !== 'waiting_permission'}
                    onClick={() => void answerPermission(request.requestId, option.id)}
                  >
                    {option.name}
                  </Button>
                ))}
              </div>
            </div>
          )
        })}
        {session.archivedAt ? (
          <Notice tone="info" className="archived-session-notice">
            <span>{readOnly ? '此对话已归档。' : '此对话已归档，发送消息或取消归档可重新放回列表。'}</span>
            {!readOnly && onUnarchive ? (
              <Button variant="quiet" size="sm" disabled={effectiveBusy} onClick={onUnarchive}>
                <ArchiveRestore size={13} />取消归档
              </Button>
            ) : null}
            {!readOnly && onDelete ? (
              <Button variant="quiet" size="sm" disabled={effectiveBusy || isBusySession(session)} onClick={onDelete}>
                <Trash2 size={13} />永久删除
              </Button>
            ) : null}
          </Notice>
        ) : null}
        {accountHeld ? (
          <Notice tone="warning" className="archived-session-notice">
            <span>{ownerRequired
              ? '账号受限，排队消息已暂停。请等待会话所有者恢复。'
              : '排队消息已暂停。确认账号可用后，发送一条新消息恢复。新消息会优先处理。'}</span>
          </Notice>
        ) : session.circuitBroken ? (
          <Notice tone="warning" className="archived-session-notice">
            <span>连续自动唤醒已达上限并暂停，发送一条人工消息即可恢复处理信箱。</span>
          </Notice>
        ) : null}
        {showRecovery ? (
          <div className="conversation-recovery">
            {text.trim() ? (
              <div className="recovery-draft">
                <span>未发送的消息</span>
                <pre aria-label="未发送的消息">{text}</pre>
              </div>
            ) : null}
            <div className="recovery-actions">
              <span>{session.configState === 'unknown' ? '原生设置状态未确认，请重新开始并检查模型。' : text.trim() ? '草稿已保留' : statusNames[session.status]}</span>
              {!readOnly && onReopen ? (
                <Button variant="primary" disabled={!online || effectiveBusy} onClick={onReopen}>
                  <RefreshCw size={14} />重新开始
                </Button>
              ) : null}
            </div>
          </div>
        ) : readOnly && readOnlyNotice ? (
          <div className="session-readonly-banner" role="status">{readOnlyNotice}</div>
        ) : (
          <Composer
            persistedNativeChoices={persistedNativeChoices}
            onPersistedNativeChoicesChange={onPersistedNativeChoicesChange}
            id={messageInputId}
            label="会话消息"
            value={text}
            onChange={(next) => setText(next)}
            review={review}
            onSubmit={payload => send(payload, review?.entries)}
            placeholder={placeholder}
            disabled={ownerRequired || readOnly || (!online && !canDraftOffline) || !session.capabilities.prompt || showRecovery || session.status === 'closing'}
            canSend={canSend}
            canQueue={canQueue}
            steerMode={allowSteer ? (session.capabilities.steer ? 'steer' : 'interrupt_and_send') : undefined}
            queueDock={!readOnly && queuedItems.length > 0 ? draft => (
              <QueueDock
                items={queuedItems}
                resolveUrl={resolvePlatformAssetUrl}
                onPreview={file => setPreviewAttachment({ ...file, platformAsset: true })}
                disabled={Boolean(accountHeld) || queuePending || !online || effectiveBusy}
                nativeSteer={session.capabilities.steer}
                onMove={onReorderQueuedMessages && queuedItems.every(item => item.envelopeId) ? reorderQueued : undefined}
                onSteer={onSteerQueuedMessage && (item => actOnQueued(item, 'steer', draft))}
                onCancel={onCancelQueuedMessage && ((item, edit) => actOnQueued(item, edit ? 'edit' : 'cancel', draft))}
              />
            ) : undefined}
            active={showInterrupt}
            canInterrupt={canInterrupt}
            onInterrupt={() => void onAction('interrupt')}
            protocol={harnessProtocol}
            tokens={tokens}
            referenceOptions={referenceOptions}
            onLoadReferences={onLoadReferences}
            onSearchWorkspaceFiles={onSearchWorkspaceFiles}
            attachmentProjectId={session.projectId || undefined}
            onUploadAsset={onUploadAsset}
            attachments={attachments}
            onAttachmentsChange={onAttachmentsChange}
            onRevokePreviewUrl={onRevokePreviewUrl}
            injectedReference={injectedReference}
            inspectLoading={inspectLoading}
            inspectError={inspectError}
            modelStates={modelStates}
            models={models}
            catalog={catalog}
            catalogAutoSignal={catalogAutoRefreshSignal(machine, session.harnessId)}
            onRefreshCatalog={onRefreshCatalog}
            onWarmClusterCatalog={onWarmClusterCatalog}
            onEnsureModelSettings={onEnsureModelSettings}
            canSkipPermissions={Boolean(!readOnly && onAutoApproveChange && (session.capabilities.permissions || matchedHarness?.capabilities.permissions))}
            autoApprove={Boolean(session.autoApprove)}
            onAutoApproveChange={onAutoApproveChange ? (next) => { void onAutoApproveChange(next) } : undefined}
            sessionConfig={machine?.sessionConfig}
            contextKey={`${session.machineId}::${session.harnessId}::${session.cwd}::${session.projectId ?? ''}::session:${session.id}`}
            onRequestModelSettings={modelId => onMachine(modelId)}
            currentNativeModelId={session.configState === 'confirmed' ? session.modelId : undefined}
            confirmedConfigOptions={session.configState === 'confirmed' && (activeModelId || session.modelId) === session.modelId ? session.configOptions : undefined}
            configurationRevision={session.configState === 'confirmed' ? `${session.modelId ?? ''}:${JSON.stringify(session.configOptions ?? {})}:${lastErrorSequence}` : ''}
            modelSelection={modelSelection}
            selectedModelId={activeModelId}
            onModelChange={(next) => {
              setUnknownConfirmed(true)
              if (onModelChange) onModelChange(next)
              else setLocalModelId(next)
            }}
            onConfigurationChange={({ values }) => setComposerConfigValues(values)}
            contextUsage={session.contextUsage}
            onContextHandoff={!readOnly && !session.archivedAt && onHandoff ? () => onHandoff() : undefined}
          />
        )}
      </div>

      {branchTarget && onBranchSession ? (
        <BranchSessionModal
          key={`branch:${session.id}:${branchTarget.upToSequence}`}
          sourceSession={session}
          upToSequence={branchTarget.upToSequence}
          previewText={branchTarget.previewText}
          machine={machine}
          workspace={effectiveWorkspace}
          projectName={projectName}
          harnessDisplay={harnessDisplay}
          selectedModelId={activeModelId || session.modelId}
          selectedModelName={models.find((item) => item.id === (activeModelId || session.modelId))?.name}
          configOptions={{ ...(session.configOptions ?? {}), ...composerConfigValues }}
          onDeriveWorkspace={onDeriveWorkspace}
          onWorkspaceMutated={onWorkspaceMutated}
          onSubmit={onBranchSession}
          close={() => setBranchTarget(null)}
        />
      ) : null}

      {workspaceDetailOpen && effectiveWorkspace ? (
        <WorkspaceDetailModal
          key={`ws:${effectiveWorkspace.id}:${session.id}`}
          workspace={effectiveWorkspace}
          currentSession={session}
          sessions={sessions}
          machine={machine}
          projectName={projectName}
          readOnly={readOnly}
          online={online}
          loadWorkspace={onLoadWorkspace}
          loadDiff={onLoadWorkspaceDiff}
          onMergeBack={onMergeBackWorkspace}
          onDeleteWorkspace={onDeleteWorkspace}
          onDeriveWorkspace={onDeriveWorkspace}
          onOpenSession={onOpenSession}
          onNewSessionInWorkspace={onOpenNewSessionInWorkspace}
          onAskAgent={!readOnly ? async (prompt) => {
            if (canSend || canQueue) {
              const ok = await send({ text: prompt, ...(canQueue && !canSend ? { queueIfBusy: true } : {}) })
              if (ok) toast.success(canQueue && !canSend ? '已将工作区指令加入排队。' : '已向当前会话发送工作区指令。')
              return ok
            }
            setText(prompt)
            toast.info('已将工作区指令填入输入框。')
            return true
          } : undefined}
          onWorkspaceDeleted={() => {
            onWorkspaceMutated?.()
          }}
          onWorkspaceDerived={() => {
            onWorkspaceMutated?.()
          }}
          close={() => setWorkspaceDetailOpen(false)}
        />
      ) : null}

      {diffTarget?.kind === 'self' && onLoadDiff ? (
        <GitDiffModal
          key={`self:${session.id}`}
          title="代码变更"
          subtitle={session.title}
          loadDiff={onLoadDiff}
          onHandoffReview={!readOnly && !session.archivedAt && onHandoff ? (_diff, reviewPrompt) => {
            setDiffTarget(null)
            onHandoff(reviewPrompt)
          } : undefined}
          canCleanupWorktree={Boolean(session.worktree && !readOnly && online && !isBusySession(session) && onCleanupWorktree)}
          onCleanupWorktree={onCleanupWorktree}
          close={() => setDiffTarget(null)}
        />
      ) : diffTarget?.kind === 'child' && onLoadChildDiff ? (
        <GitDiffModal
          key={`child:${diffTarget.sessionId}`}
          title="代码变更"
          subtitle={diffTarget.title}
          loadDiff={(signal) => onLoadChildDiff(diffTarget.sessionId, signal)}
          close={() => setDiffTarget(null)}
        />
      ) : null}

    </>
  )

  // Standalone shares and pop-outs have no workspace layout to modify.
  return (
    <div className={previewAttachment ? 'attachment-split is-open' : 'attachment-split'}>
      <div className="attachment-split-conversation">{conversation}</div>
      {activePreview ? (
        <AttachmentPreview
          key={activePreview.assetId}
          attachment={activePreview}
          previewImage={canRetrieve && api && !activePreview.platformAsset
            ? (source, name, signal) => api.previewSessionImage(session.id, source, name, activePreview.assetId, signal) : undefined}
          resolveUrl={activePreview.platformAsset ? resolvePlatformAssetUrl : resolveAttachmentUrl}
          close={() => setPreviewAttachment(null)}
        />
      ) : null}
    </div>
  )
}

function loadedAssistantReply(events: readonly SessionEvent[]): string {
  let lastUser = -1
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === 'user_message') { lastUser = index; break }
  }
  const parts: string[] = []
  let deltaBuffer = ''
  for (const event of events.slice(lastUser + 1)) {
    if (event.type === 'assistant_delta') {
      deltaBuffer += event.text ?? ''
    } else if (event.type === 'assistant_message') {
      const text = event.text ?? ''
      const combinedSoFar = `${parts.join('')}${deltaBuffer}`
      if (text && text === combinedSoFar) {
        parts.length = 0
        parts.push(text)
      } else if (deltaBuffer) {
        if (text === deltaBuffer || deltaBuffer.endsWith(text)) {
          parts.push(deltaBuffer)
        } else if (text.startsWith(deltaBuffer)) {
          parts.push(text)
        } else {
          parts.push(deltaBuffer, text)
        }
      } else if (text) {
        parts.push(text)
      }
      deltaBuffer = ''
    }
  }
  if (deltaBuffer) parts.push(deltaBuffer)
  return parts.filter(Boolean).join('\n\n')
}

function memoryTags(value: string): string[] {
  return [...new Set(value.split(/[,，\s]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean))]
}

type SaveMemoryDialogProps = {
  api: PlatformApi
  session: Session
  projectRole?: ProjectRole
  events: readonly SessionEvent[]
  initialContent?: string
  close: () => void
  onSaved?: (item: MemoryItemDetail) => void
  onDirtyChange?: (dirty: boolean) => void
}

export function SaveMemoryDialog(props: SaveMemoryDialogProps) {
  return (
    <EnsureToastProvider>
      <SaveMemoryDialogInner {...props} />
    </EnsureToastProvider>
  )
}

function SaveMemoryDialogInner({ api, session, projectRole, events, initialContent, close, onSaved, onDirtyChange }: SaveMemoryDialogProps) {
  const toast = useToast()
  const [scopes, setScopes] = useState<MemoryScopeInfo[]>([])
  const [target, setTarget] = useState('')
  const [title, setTitle] = useState(session.title)
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState('')
  const [content, setContent] = useState(() => initialContent ?? '')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const titleId = useId()
  const summaryId = useId()
  const tagsId = useId()
  const bodyId = useId()
  const submitting = useRef(false)
  const alive = useRef(true)
  const identity = api.identityKey
  const context = `${identity}:${session.id}`
  const contextRef = useRef(context)
  contextRef.current = context
  const reply = loadedAssistantReply(events)
  const initialBody = initialContent ?? ''
  // Unsaved memory drafts must participate in the app-level unsaved-work guards.
  const bodyDirty = initialBody ? content !== initialBody : Boolean(content.trim())
  const draftDirty = title !== session.title || Boolean(summary.trim() || tags.trim()) || bodyDirty
  useEffect(() => { onDirtyChange?.(draftDirty) }, [draftDirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    if (api.hasLegacyCredential) { setLoading(false); return }
    const controller = new AbortController()
    setLoading(true)
    void api.memoryScopes(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setScopes(result.scopes)
      const projectScope = session.projectId ? result.scopes.find((entry) => entry.scope === 'project' && entry.projectId === session.projectId) : undefined
      const writableProject = Boolean(projectScope?.canWrite && (projectRole === undefined || canCreateProjectSession(projectRole)))
      const globalScope = result.scopes.find((entry) => entry.scope === 'global')
      setTarget(writableProject && projectScope ? `project:${projectScope.projectId}` : globalScope?.canWrite ? 'global' : '')
    }).catch((caught) => { if (!controller.signal.aborted) setError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [api, session.projectId, projectRole])

  const projectScope = session.projectId ? scopes.find((entry) => entry.scope === 'project' && entry.projectId === session.projectId) : undefined
  const globalScope = scopes.find((entry) => entry.scope === 'global')
  const writableProject = Boolean(projectScope?.canWrite && (projectRole === undefined || canCreateProjectSession(projectRole)))
  const options = [
    ...(globalScope?.canWrite ? [{ value: 'global', label: globalScope.name }] : []),
    ...(writableProject && projectScope ? [{ value: `project:${projectScope.projectId}`, label: projectScope.name }] : []),
  ]
  const viewer = Boolean(session.projectId && projectScope && !projectScope.canWrite)
  const targetWritable = options.some(option => option.value === target)
  const saveDisabled = busy || loading || !targetWritable || !title.trim() || !summary.trim() || !content.trim()

  async function save() {
    if (busy || submitting.current || loading || !targetWritable) return
    const trimmedTitle = title.trim()
    const trimmedSummary = summary.trim()
    if (!trimmedTitle) { setError('请填写标题。'); return }
    if (!trimmedSummary) { setError('请填写简介。'); return }
    if (!content.trim()) { setError('请填写正文。'); return }
    if (!target) { setError('请选择目标分区。'); return }
    submitting.current = true
    const expectedContext = context
    setBusy(true)
    setError(null)
    try {
      const projectId = target.startsWith('project:') ? target.slice('project:'.length) : undefined
      const result = await api.createMemoryItem({
        scope: projectId ? 'project' : 'global',
        ...(projectId ? { projectId } : {}),
        title: trimmedTitle,
        summary: trimmedSummary,
        tags: memoryTags(tags),
        content,
        status: 'active',
        sourceSessionId: session.id,
      })
      if (!alive.current || contextRef.current !== expectedContext) return
      toast.success('已存为记忆。')
      onSaved?.(result.item)
      close()
    } catch (caught) {
      if (alive.current && contextRef.current === expectedContext) setError(errorMessage(caught))
    } finally {
      submitting.current = false
      if (alive.current && contextRef.current === expectedContext) setBusy(false)
    }
  }

  function requestClose() {
    if (busy || submitting.current) return
    if (draftDirty) { setConfirmDiscard(true); return }
    close()
  }

  return (
    <>
      <Modal title="存为记忆" wide close={requestClose} preventClose={busy}>
        <form className="dialog-body memory-save-form" onSubmit={(event) => { event.preventDefault(); void save() }}>
          {error ? <Notice tone="error">{error}</Notice> : null}
          {viewer ? <Notice tone="info">你在该项目是只读成员，只能保存到个人空间记忆。</Notice> : null}
          <FormField label="目标分区">
            <SelectControl
              label="目标分区"
              value={target}
              options={options}
              onChange={setTarget}
              disabled={busy || loading}
              placeholder={loading ? '正在加载分区…' : options.length ? undefined : '没有可写分区'}
            />
          </FormField>
          <FormField label="标题" htmlFor={titleId} required>
            <input
              id={titleId}
              placeholder="给这条记忆起个标题"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={busy || loading}
            />
          </FormField>
          <FormField label="简介" htmlFor={summaryId} required>
            <input
              id={summaryId}
              placeholder="一句话说明何时需要这条记忆"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              disabled={busy || loading}
            />
          </FormField>
          <FormField label="标签" htmlFor={tagsId} hint="可选，用逗号或空格分隔">
            <input
              id={tagsId}
              placeholder="例如：部署, 排障"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              disabled={busy || loading}
            />
          </FormField>
          <FormField
            label="正文"
            labelId={`${bodyId}-label`}
            required
            action={
              <Button variant="quiet" size="sm" type="button" disabled={busy || loading || !reply} onClick={() => setContent(reply)}>
                填入已加载的最近回复
              </Button>
            }
          >
            <ContentEditor
              format="markdown"
              aria-label="正文"
              aria-labelledby={`${bodyId}-label`}
              value={content}
              onChange={setContent}
              disabled={busy || loading}
              resourceKey={`${identity}:capture:${session.id}:${target}`}
              onSave={() => { if (!saveDisabled) void save() }}
            />
          </FormField>
          <div className="dialog-actions">
            <Button variant="quiet" type="button" disabled={busy} onClick={requestClose}>取消</Button>
            <Button type="submit" variant="primary" disabled={saveDisabled}>{busy ? '保存中…' : '保存为记忆'}</Button>
          </div>
        </form>
      </Modal>
      <DiscardConfirmDialog
        open={confirmDiscard}
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => { setConfirmDiscard(false); close() }}
      />
    </>
  )
}

export type HandoffSessionModalProps = {
  api: Pick<PlatformApi, 'listWorkspaces'>
  sourceSession: Session
  machines: readonly Machine[]
  sessions: readonly Session[]
  project?: Project
  projectDetail?: ProjectDetail
  currentUserId?: string
  initialPrompt?: string
  upToSequence?: number
  inspectCache?: Record<string, { result?: InspectResult; loading: boolean; error?: string | null }>
  onLoadProject?: (projectId: string) => void
  onEnsureCatalog?: EnsureCatalogFn
  onSubmit: (input: StartConversationInput, message: MessageInput) => Promise<boolean>
  close: () => void
}

const DEFAULT_HANDOFF_PROMPT = '基于上一会话进展继续推进…'

export function HandoffSessionModal({
  api,
  sourceSession,
  machines,
  sessions,
  project,
  projectDetail,
  currentUserId,
  initialPrompt,
  upToSequence,
  inspectCache,
  onLoadProject,
  onEnsureCatalog,
  onSubmit,
  close,
}: HandoffSessionModalProps) {
  const [selectedHarnessId, setSelectedHarnessId] = useState(sourceSession.harnessId)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('')
  const workspaceList = useHandoffWorkspaces(api, sourceSession)
  const { byMachine } = workspaceList
  const [modelId, setModelId] = useState('')
  const [worktree, setWorktree] = useState(false)
  const [autoApprove, setAutoApprove] = useState(() => Boolean(sourceSession.autoApprove))
  const [prompt, setPrompt] = useState(() => initialPrompt?.trim() || DEFAULT_HANDOFF_PROMPT)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const promptId = useId()
  const submitLock = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const onLoadProjectRef = useRef(onLoadProject)
  onLoadProjectRef.current = onLoadProject

  useEffect(() => {
    if (sourceSession.projectId) onLoadProjectRef.current?.(sourceSession.projectId)
  }, [sourceSession.projectId])

  const activeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of sessions) {
      if (isCapacityBlockingSession(item)) {
        counts.set(item.machineId, (counts.get(item.machineId) ?? 0) + 1)
      }
    }
    return counts
  }, [sessions])

  const scopedMachines = useMemo(() => {
    if (sourceSession.projectId) {
      const allowedIds = new Set(projectDetail?.locations.map((loc) => loc.machineId) ?? [sourceSession.machineId])
      const priority = (id: string) => {
        const group = byMachine.get(id)
        return group?.matches.length ? 0 : group ? 1 : 2
      }
      return machines
        .filter((machine) => allowedIds.has(machine.id) || byMachine.has(machine.id))
        .sort((a, b) => priority(a.id) - priority(b.id))
    }
    return currentUserId
      ? machines.filter((machine) => !machine.ownerId || machine.ownerId === currentUserId)
      : [...machines]
  }, [sourceSession.projectId, sourceSession.machineId, projectDetail, machines, currentUserId, byMachine])

  const orderedOnlineMachines = useMemo(() => {
    const online = scopedMachines.filter((machine) => machine.online && !machine.revoked)
    const source = online.find((machine) => machine.id === sourceSession.machineId)
    return source ? [source, ...online.filter((machine) => machine.id !== source.id)] : online
  }, [scopedMachines, sourceSession.machineId])

  const harnessOptions: ChoiceOption<string>[] = useMemo(() => {
    const seen = new Map<string, { harness: Harness; machine: Machine; onSourceMachine: boolean }>()
    for (const machine of orderedOnlineMachines) {
      for (const harness of machine.harnesses) {
        if (!harness.available || !harness.capabilities.prompt) continue
        if (!seen.has(harness.id)) {
          seen.set(harness.id, { harness, machine, onSourceMachine: machine.id === sourceSession.machineId })
        }
      }
    }
    const list: ChoiceOption<string>[] = [...seen.values()].map(({ harness, machine, onSourceMachine }) => ({
      value: harness.id,
      label: harnessLabel(harness, machine.harnesses),
      description: !onSourceMachine ? `跨机运行于 ${machine.name}` : undefined,
      icon: <HarnessIcon harness={harness} />,
    }))
    if (selectedHarnessId && !seen.has(selectedHarnessId)) {
      const fallbackMachine = scopedMachines.find((machine) => machine.id === sourceSession.machineId)
      const fallbackHarness = fallbackMachine?.harnesses.find((item) => item.id === selectedHarnessId)
      list.unshift({
        value: selectedHarnessId,
        label: fallbackHarness ? harnessLabel(fallbackHarness, fallbackMachine?.harnesses ?? []) : selectedHarnessId,
        description: '当前无在线机器支持',
        disabled: true,
        icon: <HarnessIcon harness={fallbackHarness ?? { id: selectedHarnessId }} />,
      })
    }
    return list
  }, [orderedOnlineMachines, scopedMachines, sourceSession.machineId, selectedHarnessId])

  const machineSelection = useMemo(() => selectCapableMachine({
    machines: scopedMachines,
    activeCounts,
    preferredMachineId: sourceSession.machineId,
    harnessId: selectedHarnessId || undefined,
  }), [scopedMachines, activeCounts, sourceSession.machineId, selectedHarnessId])

  const targetMachine = machineSelection.machine
  const targetHarness = targetMachine?.harnesses.find((item) => item.id === selectedHarnessId)
  const group = targetMachine && byMachine.get(targetMachine.id)
  const matches = group?.matches ?? []
  const inherited = matches.length === 1 ? matches[0] : undefined
  const ambiguous = matches.length > 1
  const choices = ambiguous ? matches : group?.available ?? []
  const targetWorkspace = inherited ?? choices.find((ws) => ws.id === selectedWorkspaceId)

  const targetCwd = useMemo(() => {
    if (!targetMachine) return ''
    if (sourceSession.projectId) return targetWorkspace?.path ?? ''
    if (targetMachine.id === sourceSession.machineId) {
      return isDirectoryWithinRoots(sourceSession.cwd, targetMachine.roots, targetMachine.os)
        ? sourceSession.cwd
        : (targetMachine.roots[0] ?? sourceSession.cwd)
    }
    return targetMachine.roots[0] ?? ''
  }, [targetMachine, sourceSession.machineId, sourceSession.cwd, sourceSession.projectId, targetWorkspace])

  const targetLocation = useMemo(() => {
    if (!targetWorkspace || !projectDetail || !targetMachine) return undefined
    const locations = projectDetail.locations.filter((loc) => loc.machineId === targetMachine.id)
    return locations.find((loc) => loc.id === targetWorkspace.sourceLocationId)
      ?? locations.find((loc) => sameDirectoryPath(loc.cwd, targetWorkspace.originPath || targetCwd, targetMachine.os))
  }, [targetWorkspace, projectDetail, targetMachine, targetCwd])
  const isManagedTarget = targetLocation?.mode === 'managed'
  const effectiveWorktree = isManagedTarget || worktree

  const catalogKey = targetMachine && selectedHarnessId && targetCwd
    ? `${targetMachine.id}::${selectedHarnessId}::${targetCwd}::${sourceSession.projectId ?? ''}`
    : null
  const canInspectCatalog = Boolean(
    catalogKey && targetMachine?.online && !targetMachine.revoked && targetHarness?.available && targetHarness.capabilities.inspect,
  )
  const targetCatalogSignal = catalogAutoRefreshSignal(targetMachine, selectedHarnessId)

  useEffect(() => {
    if (!canInspectCatalog || !targetMachine || !selectedHarnessId || !targetCwd || !onEnsureCatalog) return
    onEnsureCatalog({
      machineId: targetMachine.id,
      harnessId: selectedHarnessId,
      cwd: targetCwd,
      ...(sourceSession.projectId ? { projectId: sourceSession.projectId } : {}),
    })
  }, [canInspectCatalog, targetMachine, selectedHarnessId, targetCwd, sourceSession.projectId, targetCatalogSignal, onEnsureCatalog])

  const inspectState = catalogKey ? inspectCache?.[catalogKey] : undefined
  const availableModels = useMemo(
    () => (inspectState?.result?.capabilities.modelSelection ? (inspectState.result.models ?? []).filter((item) => !item.hidden) : []),
    [inspectState?.result],
  )
  const modelOptions: ChoiceOption<string>[] = useMemo(() => [
    { value: '', label: '默认模型' },
    ...availableModels.map((item) => ({
      value: item.id,
      label: item.name,
      description: item.description,
    })),
  ], [availableModels])

  const targetActiveCount = targetMachine ? (activeCounts.get(targetMachine.id) ?? 0) : 0
  const targetAtCapacity = Boolean(targetMachine && targetActiveCount >= targetMachine.capacity)
  const canSkipPermissions = Boolean(targetHarness?.capabilities.permissions)
  const canSubmit = Boolean(
    !submitting &&
    targetMachine &&
    targetMachine.online &&
    !targetMachine.revoked &&
    !targetAtCapacity &&
    targetHarness?.available &&
    targetHarness.capabilities.prompt &&
    targetCwd &&
    prompt.trim(),
  )

  async function handleSubmit() {
    if (!canSubmit || submitLock.current || !targetMachine || !targetHarness) return
    submitLock.current = true
    setSubmitting(true)
    setError(null)
    const trimmedPrompt = prompt.trim()
    const effectiveAutoApprove = Boolean(canSkipPermissions && autoApprove)
    try {
      const ok = await onSubmit(
        {
          machineId: targetMachine.id,
          harnessId: targetHarness.id,
          cwd: targetCwd,
          title: `${sourceSession.title} · 交接`,
          ...(targetWorkspace ? { projectId: targetWorkspace.projectId, workspaceId: targetWorkspace.id } : {}),
          ...(modelId ? { modelId } : {}),
          ...(effectiveWorktree ? { worktree: true } : {}),
          autoApprove: effectiveAutoApprove,
          handoffFromSessionId: sourceSession.id,
          ...(upToSequence && upToSequence > 0 ? { handoffUpToSequence: upToSequence, handoffMode: 'handoff' as const } : {}),
        },
        {
          text: trimmedPrompt,
          ...(modelId ? { modelId } : {}),
          ...(effectiveAutoApprove ? { autoApprove: true } : {}),
        },
      )
      if (ok && alive.current) close()
    } catch (caught) {
      if (!alive.current) return
      if (targetWorkspace && caught instanceof ApiError && caught.code === 'PROJECT_DIRECTORY_DENIED') {
        setError('目标工作区或目录授权已变更，请核对刷新后的工作区再交接。')
        setSelectedWorkspaceId('')
        setModelId('')
        workspaceList.reload()
      } else {
        setError(errorMessage(caught))
      }
    } finally {
      submitLock.current = false
      if (alive.current) setSubmitting(false)
    }
  }

  return (
    <Modal title="交接到新会话" close={close} preventClose={submitting}>
      <form className="dialog-body handoff-form" onSubmit={(event) => { event.preventDefault(); void handleSubmit() }}>
        {error ? <Notice tone="error">{error}</Notice> : null}

        <div className="handoff-source-summary">
          <div className="handoff-source-row">
            <span className="handoff-summary-label">原会话</span>
            <span className="handoff-summary-value">
              <HarnessIcon harness={{ id: sourceSession.harnessId }} size={13} />
              <strong>{sourceSession.title}</strong>
              {project ? <span className="muted-tag">{project.name}</span> : null}
              {upToSequence && upToSequence > 0 ? (
                <span className="handoff-cutoff-badge">
                  从本条回复处交接
                </span>
              ) : null}
            </span>
          </div>
          {targetMachine ? (
            <div className="handoff-source-row">
              <span className="handoff-summary-label">目标环境</span>
              <span className="handoff-summary-value">
                <PresenceDot online={targetMachine.online && !targetMachine.revoked} label={targetMachine.online ? '在线' : '离线'} />
                <MachineIcon os={targetMachine.os} kind={targetMachine.kind} size={13} />
                <span>{targetMachine.name}</span>
                {targetCwd ? (
                  <Tooltip content={targetCwd}>
                    <span className="handoff-cwd mono">{summarizeDirectoryLabel(targetCwd)}</span>
                  </Tooltip>
                ) : null}
              </span>
            </div>
          ) : null}
        </div>

        <FormField label="目标 Harness" required>
          <SelectControl
            label="目标 Harness"
            value={selectedHarnessId}
            options={harnessOptions}
            disabled={submitting || harnessOptions.length === 0}
            placeholder="暂无可用 Harness"
            onChange={(next) => {
              setSelectedHarnessId(next)
              setSelectedWorkspaceId('')
              setModelId('')
              setError(null)
            }}
          />
        </FormField>

        {machineSelection.routedCrossMachine && targetMachine ? (
          <div className="handoff-cross-machine-hint" role="status">
            <MachineIcon os={targetMachine.os} size={13} />
            <span>
              原机器未安装所选 Harness 或已满载，将自动跨机运行在「{targetMachine.name}」
              {targetCwd ? `（${summarizeDirectoryLabel(targetCwd)}）` : ''}。
            </span>
          </div>
        ) : null}

        {workspaceList.loading ? (
          <span className="field-hint" role="status">正在核对项目工作区…</span>
        ) : workspaceList.error ? (
          <Notice tone="error">
            无法加载项目工作区。{workspaceList.error}
            <Button type="button" variant="quiet" size="sm" onClick={workspaceList.reload}>重试</Button>
          </Notice>
        ) : !targetMachine ? (
          <Notice tone="warning">
            当前{sourceSession.projectId ? '项目' : '账户'}下没有在线机器支持所选 Harness，请选择其他可用 Harness 或等待机器上线。
          </Notice>
        ) : targetAtCapacity ? (
          <Notice tone="warning">
            目标机器「{targetMachine.name}」已达到并发上限，请先结束其他进行中的会话。
          </Notice>
        ) : sourceSession.projectId && !inherited ? (
          choices.length ? (
            <FormField label="目标工作区" required>
              <SelectControl
                label="目标工作区"
                value={targetWorkspace?.id ?? ''}
                options={choices.map((ws) => ({ value: ws.id, label: ws.name, description: ws.path }))}
                placeholder={ambiguous ? '有多个对应目录，请选择' : '原工作区在此设备不可用，请选择'}
                disabled={submitting}
                onChange={(next) => {
                  setSelectedWorkspaceId(next)
                  setModelId('')
                  setError(null)
                }}
              />
            </FormField>
          ) : (
            <Notice tone="warning">
              目标机器「{targetMachine.name}」没有可用的项目工作区，请先创建或修复工作区。
              <Button type="button" variant="quiet" size="sm" onClick={workspaceList.reload}>重试</Button>
            </Notice>
          )
        ) : !targetCwd ? (
          <Notice tone="warning">
            目标机器「{targetMachine.name}」未绑定可用工作目录。
          </Notice>
        ) : null}

        {availableModels.length > 0 ? (
          <FormField label="模型（可选）">
            <SelectControl
              label="模型（可选）"
              value={modelId}
              options={modelOptions}
              disabled={submitting}
              onChange={setModelId}
            />
          </FormField>
        ) : null}

        <div className="handoff-worktree-row">
          <div className="handoff-toggle-chips">
            <button
              type="button"
              role="switch"
              aria-checked={effectiveWorktree}
              aria-label={isManagedTarget ? '托管仓库自动启用 Git Worktree 隔离' : '启用独立 Git Worktree 隔离'}
              className={`worktree-toggle-chip${effectiveWorktree ? ' is-active' : ''}${isManagedTarget ? ' is-locked' : ''}`}
              disabled={isManagedTarget || submitting}
              onClick={() => setWorktree((current) => !current)}
            >
              <GitBranch size={12} aria-hidden="true" />
              <span>{isManagedTarget ? '托管仓库 · 自动 Worktree' : '在独立 Git Worktree 中运行'}</span>
            </button>
            {canSkipPermissions ? (
              <Tooltip content={autoApproveHint(autoApprove, targetHarness?.protocol)}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoApprove}
                  aria-label="跳过审批"
                  className={`worktree-toggle-chip auto-approve-toggle-chip${autoApprove ? ' is-active' : ''}`}
                  disabled={submitting}
                  onClick={() => setAutoApprove((current) => !current)}
                >
                  <ShieldOff size={12} aria-hidden="true" />
                  <span>跳过审批</span>
                </button>
              </Tooltip>
            ) : null}
          </div>
          <span className="field-hint">
            {sourceSession.worktree && targetWorkspace ? '交接从目标工作区开始，原临时 Worktree 中的未提交改动不会自动带入。' : isManagedTarget ? '目标节点为托管仓库，将自动派生独立 Worktree 分支。' : '可选：在新分支目录中隔离执行，避免与当前目录改动冲突。'}
          </span>
        </div>

        <FormField label="交接说明" htmlFor={promptId} required>
          <textarea
            id={promptId}
            rows={3}
            placeholder={DEFAULT_HANDOFF_PROMPT}
            value={prompt}
            disabled={submitting}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </FormField>

        <div className="dialog-actions">
          <Button variant="quiet" type="button" disabled={submitting} onClick={close}>取消</Button>
          <Button type="submit" variant="primary" disabled={!canSubmit}>
            <ArrowRightLeft size={14} />
            {submitting ? '正在创建…' : '交接并开始'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export type BranchSessionModalProps = {
  sourceSession: Session
  upToSequence: number
  previewText?: string
  machine?: Machine
  workspace?: Workspace | null
  projectName?: string
  harnessDisplay: string
  selectedModelId?: string
  selectedModelName?: string
  configOptions?: Record<string, string>
  onDeriveWorkspace?: (input: CreateBranchWorkspaceInput) => Promise<Workspace>
  onWorkspaceMutated?: () => void
  onSubmit: (input: StartConversationInput, message?: MessageInput) => Promise<boolean>
  close: () => void
}

function summarizeReplyPreview(text?: string): string {
  if (!text) return ''
  const firstLine = text.replace(/\r\n/g, '\n').split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  const clean = firstLine.replace(/^[#>*\-\s`]+/, '').trim()
  return clean.length > 72 ? `${clean.slice(0, 72)}…` : clean
}

export function BranchSessionModal({
  sourceSession,
  upToSequence,
  previewText,
  machine,
  workspace,
  projectName,
  harnessDisplay,
  selectedModelId,
  selectedModelName,
  configOptions,
  onDeriveWorkspace,
  onWorkspaceMutated,
  onSubmit,
  close,
}: BranchSessionModalProps) {
  const canDeriveBranchWorkspace = Boolean(workspace && onDeriveWorkspace && workspace.hasGit !== false)
  const [deriveBranchWorkspace, setDeriveBranchWorkspace] = useState(false)
  const [branchWorkspaceName, setBranchWorkspaceName] = useState(() => (workspace ? `${workspace.name}-branch-${upToSequence}` : ''))
  const [useWorktree, setUseWorktree] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const promptId = useId()
  const branchNameId = useId()
  const submitLock = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const online = Boolean(machine ? machine.online && !machine.revoked : true)
  const snippet = summarizeReplyPreview(previewText)
  const effectiveModelId = selectedModelId?.trim() || sourceSession.modelId?.trim() || undefined
  const effectiveModelLabel = selectedModelName?.trim() || effectiveModelId
  const normalizedConfigOptions = useMemo(() => {
    const entries = Object.entries(configOptions ?? {}).filter(([, val]) => Boolean(val))
    return entries.length > 0 ? Object.fromEntries(entries) : undefined
  }, [configOptions])
  const suggestedGitBranch = suggestWorkspaceBranchName(branchWorkspaceName)
  const canSubmit = Boolean(
    !submitting &&
    online &&
    (!canDeriveBranchWorkspace || !deriveBranchWorkspace || branchWorkspaceName.trim()),
  )

  async function handleSubmit() {
    if (!canSubmit || submitLock.current) return
    submitLock.current = true
    setSubmitting(true)
    setError(null)
    try {
      let targetWorkspaceId = sourceSession.workspaceId
      let targetCwd = sourceSession.cwd
      let targetMachineId = sourceSession.machineId

      if (canDeriveBranchWorkspace && deriveBranchWorkspace && workspace && onDeriveWorkspace) {
        const trimmedName = branchWorkspaceName.trim()
        const derived = await onDeriveWorkspace({
          ...(workspace.projectId ? { projectId: workspace.projectId } : {}),
          machineId: workspace.machineId,
          kind: 'branch',
          parentWorkspaceId: workspace.id,
          name: trimmedName,
          ...(suggestedGitBranch ? { branchName: suggestedGitBranch } : {}),
        })
        onWorkspaceMutated?.()
        targetWorkspaceId = derived.id
        targetCwd = derived.path
        targetMachineId = derived.machineId
      }

      const trimmedPrompt = prompt.trim()
      const explicitAutoApprove = Boolean(sourceSession.autoApprove)
      const startInput: StartConversationInput = {
        machineId: targetMachineId,
        harnessId: sourceSession.harnessId,
        cwd: targetCwd,
        ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
        ...(sourceSession.projectId ? { projectId: sourceSession.projectId } : {}),
        title: `${sourceSession.title} · 分支`,
        ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
        ...(normalizedConfigOptions ? { configOptions: normalizedConfigOptions } : {}),
        ...(!canDeriveBranchWorkspace && useWorktree ? { worktree: true } : {}),
        autoApprove: explicitAutoApprove,
        handoffFromSessionId: sourceSession.id,
        handoffUpToSequence: upToSequence,
        handoffMode: 'branch',
      }
      const messagePayload: MessageInput | undefined = trimmedPrompt
        ? {
            text: trimmedPrompt,
            ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
            ...(normalizedConfigOptions ? { configOptions: normalizedConfigOptions } : {}),
            ...(explicitAutoApprove ? { autoApprove: true } : {}),
          }
        : undefined
      const ok = await onSubmit(startInput, messagePayload)
      if (ok && alive.current) close()
    } catch (caught) {
      if (alive.current) setError(errorMessage(caught))
    } finally {
      submitLock.current = false
      if (alive.current) setSubmitting(false)
    }
  }

  return (
    <Modal title="从本条回复创建分支" close={close} preventClose={submitting}>
      <form className="dialog-body handoff-form branch-form" onSubmit={(event) => { event.preventDefault(); void handleSubmit() }}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        {!online ? (
          <Notice tone="warning">目标机器当前离线，恢复在线后可创建分支会话。</Notice>
        ) : null}

        <div className="handoff-source-summary">
          <div className="handoff-source-row">
            <span className="handoff-summary-label">分支起点</span>
            <span className="handoff-summary-value">
              <HarnessIcon harness={{ id: sourceSession.harnessId }} size={13} />
              <strong>{sourceSession.title}</strong>
              {projectName ? <span className="muted-tag">{projectName}</span> : null}
              <span className="handoff-cutoff-badge">截至本条回复</span>
            </span>
          </div>
          <div className="handoff-source-row">
            <span className="handoff-summary-label">沿用配置</span>
            <span className="handoff-summary-value">
              <PresenceDot online={online} label={online ? '在线' : '离线'} />
              <MachineIcon os={machine?.os ?? ''} kind={machine?.kind} size={13} />
              <span>{machine?.name ?? sourceSession.machineId}</span>
              <span className="muted-tag">{harnessDisplay}</span>
              {effectiveModelLabel ? <span className="muted-tag">{effectiveModelLabel}</span> : null}
              <Tooltip content={sourceSession.cwd}>
                <span className="handoff-cwd mono">{workspace?.name || summarizeDirectoryLabel(sourceSession.cwd)}</span>
              </Tooltip>
            </span>
          </div>
          {snippet ? (
            <div className="branch-reply-snippet" aria-label="截断回复摘要">
              {snippet}
            </div>
          ) : null}
        </div>

        <div className="handoff-worktree-row">
          <div className="handoff-toggle-chips">
            {canDeriveBranchWorkspace && workspace ? (
              <button
                type="button"
                role="switch"
                aria-checked={deriveBranchWorkspace}
                aria-label="同步派生 Git 分支工作区"
                className={`worktree-toggle-chip${deriveBranchWorkspace ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => setDeriveBranchWorkspace((current) => !current)}
              >
                <GitBranch size={12} aria-hidden="true" />
                <span>同步派生 Git 分支工作区</span>
              </button>
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={useWorktree}
                aria-label="在独立 Git Worktree 中运行"
                className={`worktree-toggle-chip${useWorktree ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => setUseWorktree((current) => !current)}
              >
                <GitBranch size={12} aria-hidden="true" />
                <span>在独立 Git Worktree 中运行</span>
              </button>
            )}
          </div>
          <span className="field-hint">
            {canDeriveBranchWorkspace
              ? '可选：从当前工作区同步派生独立 Git 分支工作区，避免与原支线文件改动冲突。'
              : '可选：在独立 Worktree 分支目录中运行新支线。'}
          </span>
        </div>

        {canDeriveBranchWorkspace && deriveBranchWorkspace ? (
          <FormField
            label="新分支工作区名称"
            htmlFor={branchNameId}
            hint={suggestedGitBranch ? `将创建 Git 分支：${suggestedGitBranch}` : undefined}
            required
          >
            <input
              id={branchNameId}
              value={branchWorkspaceName}
              disabled={submitting}
              placeholder="例如：feature-alt"
              onChange={(event) => setBranchWorkspaceName(event.target.value)}
            />
          </FormField>
        ) : null}

        <FormField label="新支线首句" htmlFor={promptId} hint="可选；留空将仅创建并打开空分支会话，由你自行发送首句">
          <textarea
            id={promptId}
            rows={3}
            placeholder="可选：输入新支线首句；留空则仅打开分支会话…"
            value={prompt}
            disabled={submitting}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </FormField>

        <div className="dialog-actions">
          <Button variant="quiet" type="button" disabled={submitting} onClick={close}>取消</Button>
          <Button type="submit" variant="primary" disabled={!canSubmit}>
            <GitBranch size={14} />
            {submitting ? '正在创建分支…' : '创建分支会话'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
