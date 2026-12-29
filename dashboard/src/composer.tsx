import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, BookOpen, FileCode, FileText, Folder, HardDrive, Loader2, Paperclip, RotateCw, ShieldOff, Square, Table2, X } from 'lucide-react'
import type { ComposerAttachmentItem, Harness, InspectResult, MessageAttachment, MessageInput, MessageReference, Model, SessionContextUsage, Token } from './types'
import { buildSkillHighlightIndex, detectComposerTrigger, detectReferenceTrigger, extractActiveReferences, extractReferencedCloudSkillIds, extractReferencedSkillIds, filterReferenceOptions, formatAttachmentSize, listActiveReferences, normalizePastedFilename, segmentReferenceHighlights } from './composer-helpers'
import { attachmentBytes, MAX_ATTACHMENTS, MAX_MESSAGE_ATTACHMENT_BYTES, type ComposerReferenceOption, type ReferenceFilterKind } from './composer-helpers'
import { describeCatalogStatus, describeModelSettingsStatus, hasModelSettingsFailure, isModelSettingsUnloaded } from './catalog-status'
import type { EnsureCatalogOptions, ModelSettingsEntryState } from './catalog-status'
import { WORKSPACE_DRAG_MIME } from './workspace-window-sync'
import { ModelPicker } from './model-picker'
import { ComposerReviewChips } from './composer-review-chips'
import { formatReviewMessage, type ComposerReview } from './review-citation'
import type { ModelPickerNativeOption, ModelPickerSettingsAction } from './model-picker'
import { ContextUsageIndicator } from './context-usage-indicator'
import { HarnessIcon } from './harness-icon'
import { autoApproveHint } from './harness-label'
import { MachineIcon } from './machine-icon'
import { DeviceIcon } from './device-icon'
import { Button, Tooltip, useFloatingPosition } from './ui'

const EMPTY_NATIVE_VALUES: Record<string, string> = {}
const EMPTY_TOKENS: readonly Token[] = []
const EMPTY_REFERENCES: readonly ComposerReferenceOption[] = []
const REFERENCE_DRAG_MIME = 'application/x-forkself-reference'
// The Controller accepts two concurrent resource writes. Keep queued files unencoded.
const MAX_CONCURRENT_UPLOADS = 2

function isExternalFileDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false
  const types = Array.from(dataTransfer.types ?? [])
  if (types.includes(WORKSPACE_DRAG_MIME) || types.includes(REFERENCE_DRAG_MIME)) return false
  if ((dataTransfer.files?.length ?? 0) > 0) return true
  return types.includes('Files')
}

export function fitComposer(input: HTMLTextAreaElement) {
  input.style.height = '0px'
  const pane = input.closest('.workspace-pane')
  const transcript = pane?.querySelector<HTMLElement>('.conversation-scroll')
  const available = transcript ? transcript.clientHeight + input.getBoundingClientRect().height : undefined
  const maximum = available === undefined ? 200 : Math.max(52, Math.min(200, available - 96))
  const height = Math.min(maximum, Math.max(52, input.scrollHeight))
  input.style.height = `${height}px`
  input.style.overflowY = input.scrollHeight > height ? 'auto' : 'hidden'
  const backdrop = input.parentElement?.querySelector<HTMLElement>('.composer-highlight-backdrop')
  if (backdrop) {
    backdrop.style.height = `${height}px`
    // Keep soft wrapping aligned when the textarea has a vertical scrollbar.
    backdrop.style.right = `${input.offsetWidth - input.clientWidth}px`
    backdrop.scrollTop = input.scrollTop
  }
}

export type ComposerAttachmentDraft = {
  items: ComposerAttachmentItem[]
  update: (updater: (current: ComposerAttachmentItem[]) => ComposerAttachmentItem[]) => void
}

type ComposerProps = {
  id?: string
  label?: string
  value: string
  onChange: (next: string) => void
  onSubmit: (input: MessageInput) => boolean | void | Promise<boolean | void>
  review?: ComposerReview
  placeholder: string
  disabled?: boolean
  canSend: boolean
  canQueue?: boolean
  steerMode?: 'steer' | 'interrupt_and_send'
  queueDock?: (draft: ComposerAttachmentDraft) => ReactNode
  queueLabel?: string
  active?: boolean
  canInterrupt?: boolean
  onInterrupt?: () => void
  protocol?: Harness['protocol']
  tokens?: readonly Token[]
  referenceOptions?: readonly ComposerReferenceOption[]
  onLoadReferences?: () => void
  onSearchWorkspaceFiles?: (query: string) => void
  injectedReference?: { nonce: number; option: ComposerReferenceOption } | null
  attachmentProjectId?: string
  onUploadAsset?: (file: File, projectId?: string) => Promise<MessageAttachment>
  attachments?: ComposerAttachmentItem[]
  onAttachmentsChange?: (next: ComposerAttachmentItem[] | ((current: ComposerAttachmentItem[]) => ComposerAttachmentItem[])) => void
  onRevokePreviewUrl?: (url: string) => void
  inspectLoading?: boolean
  inspectError?: string | null
  modelStates?: Record<string, ModelSettingsEntryState>
  models?: readonly Model[]
  modelSelection?: boolean
  selectedModelId?: string
  onModelChange?: (modelId: string) => void
  catalog?: InspectResult
  catalogAutoSignal?: string
  sessionConfig?: boolean
  contextKey?: string
  showInvalidModelWarning?: boolean
  onRequestModelSettings?: (modelId: string) => void
  onEnsureModelSettings?: (modelId: string, options?: EnsureCatalogOptions) => void
  onRefreshCatalog?: () => void
  onWarmClusterCatalog?: () => void
  canSkipPermissions?: boolean
  autoApprove?: boolean
  onAutoApproveChange?: (next: boolean) => void
  settingsAction?: ModelPickerSettingsAction
  confirmedConfigOptions?: Readonly<Record<string, string>>
  configurationRevision?: string
  currentNativeModelId?: string
  persistedNativeChoices?: { scope: string; values: Record<string, string> }
  onPersistedNativeChoicesChange?: (next: { scope: string; values: Record<string, string> }) => void
  onConfigurationChange?: (configuration: { values: Record<string, string>; valid: boolean }) => void
  contextControls?: ReactNode
  harnessControl?: ReactNode
  trailingAction?: ReactNode
  contextUsage?: SessionContextUsage
  onContextHandoff?: () => void
  submitLabel?: string
  autoFocus?: boolean
  inputRef?: { current: HTMLTextAreaElement | null }
  hintTitle?: string
}

function ComposerActionTooltip({ label, children }: { label: string; children: (props: { ariaDescribedBy?: string; onFocus: () => void; onBlur: () => void; onKeyDown: (event: KeyboardEvent) => void }) => ReactNode }) {
  const tooltipId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const open = (hovered || focused) && !dismissed
  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef: wrapperRef,
    popupRef: tooltipRef,
    wrapperRef,
    align: 'end',
    preferredSide: 'above',
    onClose: () => setDismissed(true),
  })

  function show() {
    setDismissed(false)
    prepareHost()
  }

  return (
    <span
      ref={wrapperRef}
      className="composer-action-tooltip-host"
      onMouseEnter={() => { setHovered(true); show() }}
      onMouseLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !tooltipRef.current?.contains(event.relatedTarget)) {
          setHovered(false)
        }
      }}
    >
      {children({
        ariaDescribedBy: open ? tooltipId : undefined,
        onFocus: () => { setFocused(true); show() },
        onBlur: () => setFocused(false),
        onKeyDown: event => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            setDismissed(true)
          }
        },
      })}
      {open && host
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className="form-field-tooltip"
              data-placement={position?.side}
              style={{
                position: 'fixed',
                left: position?.left ?? 0,
                top: position?.top ?? 0,
                maxWidth: Math.min(position?.maxWidth ?? 220, 220),
                visibility: position ? 'visible' : 'hidden',
              }}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={event => {
                if (!(event.relatedTarget instanceof Node) || !wrapperRef.current?.contains(event.relatedTarget)) {
                  setHovered(false)
                }
              }}
            >
              {label}
            </div>,
            host,
          )
        : null}
    </span>
  )
}

const REFERENCE_FILTER_OPTIONS: ReadonlyArray<{ id: ReferenceFilterKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'file', label: '文件' },
  { id: 'session', label: '会话' },
  { id: 'memory', label: '记忆' },
  { id: 'table', label: '表格' },
  { id: 'device', label: '设备' },
]

const REFERENCE_KIND_LABELS: Record<MessageReference['kind'], string> = {
  file: '文件',
  drive_file: '云盘',
  session: '会话',
  memory: '记忆',
  table: '表格',
  device: '设备',
  machine: '机器',
}

function ReferenceOptionIcon({ option }: { option: ComposerReferenceOption }) {
  if (option.kind === 'drive_file') return <HardDrive size={13} aria-hidden="true" />
  if (option.kind === 'file') {
    return option.sublabel === 'dir'
      ? <Folder size={13} aria-hidden="true" />
      : <FileCode size={13} aria-hidden="true" />
  }
  if (option.kind === 'session') return <HarnessIcon harness={{ id: option.harnessId ?? 'codex' }} size={14} />
  if (option.kind === 'memory') return <BookOpen size={14} aria-hidden="true" />
  if (option.kind === 'table') return <Table2 size={14} aria-hidden="true" />
  if (option.kind === 'device') return <DeviceIcon type={option.deviceType ?? 'other'} size={14} />
  return <MachineIcon os={option.os ?? ''} size={14} />
}

export function Composer({
  id,
  label = '会话消息',
  value,
  onChange,
  onSubmit,
  review,
  placeholder,
  disabled = false,
  canSend,
  canQueue = false,
  steerMode,
  queueDock,
  queueLabel = '加入排队',
  active = false,
  canInterrupt = false,
  onInterrupt,
  protocol,
  tokens = EMPTY_TOKENS,
  referenceOptions = EMPTY_REFERENCES,
  onLoadReferences,
  onSearchWorkspaceFiles,
  injectedReference,
  attachmentProjectId,
  onUploadAsset,
  attachments: controlledAttachments,
  onAttachmentsChange,
  onRevokePreviewUrl,
  inspectLoading = false,
  inspectError = null,
  modelStates,
  models = [],
  modelSelection = false,
  selectedModelId = '',
  onModelChange,
  catalog,
  catalogAutoSignal,
  sessionConfig = false,
  contextKey = '',
  showInvalidModelWarning = true,
  onRequestModelSettings,
  onEnsureModelSettings,
  onRefreshCatalog,
  onWarmClusterCatalog,
  canSkipPermissions = false,
  autoApprove = false,
  onAutoApproveChange,
  settingsAction,
  confirmedConfigOptions,
  configurationRevision = '',
  currentNativeModelId,
  persistedNativeChoices,
  onPersistedNativeChoicesChange,
  onConfigurationChange,
  contextControls,
  harnessControl,
  trailingAction,
  contextUsage,
  onContextHandoff,
  submitLabel = '发送消息',
  autoFocus = false,
  inputRef,
  hintTitle = 'Enter 发送 · Shift+Enter 换行',
}: ComposerProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const listboxId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const localInputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const mountedRef = useRef(true)
  const [isComposing, setIsComposing] = useState(false)
  const pendingSelectionRef = useRef<number | null>(null)
  const [cursor, setCursor] = useState(value.length)
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [refFilter, setRefFilter] = useState<ReferenceFilterKind>('all')
  const [trackedReferences, setTrackedReferences] = useState<MessageReference[]>([])
  const [fileDragOver, setFileDragOver] = useState(false)
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null)
  const isControlledAttachments = controlledAttachments !== undefined && onAttachmentsChange !== undefined
  const [localAttachments, setLocalAttachments] = useState<ComposerAttachmentItem[]>([])
  const effectiveAttachments = isControlledAttachments ? controlledAttachments : localAttachments
  const attachmentsRef = useRef(effectiveAttachments)
  attachmentsRef.current = effectiveAttachments
  const attachmentSeqRef = useRef(0)
  const createdUrlsRef = useRef<Set<string>>(new Set())
  const activeUploadsRef = useRef<Set<string>>(new Set())
  const onUploadAssetRef = useRef(onUploadAsset)
  onUploadAssetRef.current = onUploadAsset
  const onAttachmentsChangeRef = useRef(onAttachmentsChange)
  onAttachmentsChangeRef.current = onAttachmentsChange
  const onRevokePreviewUrlRef = useRef(onRevokePreviewUrl)
  onRevokePreviewUrlRef.current = onRevokePreviewUrl
  const isControlledAttachmentsRef = useRef(isControlledAttachments)
  isControlledAttachmentsRef.current = isControlledAttachments

  useEffect(() => {
    mountedRef.current = true
    const createdUrls = createdUrlsRef.current
    const activeUploads = activeUploadsRef.current
    return () => {
      mountedRef.current = false
      activeUploads.clear()
      if (!isControlledAttachmentsRef.current && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of createdUrls) URL.revokeObjectURL(url)
        createdUrls.clear()
      }
    }
  }, [])

  function revokePreviewUrl(url?: string) {
    if (!url) return
    const wasLocal = createdUrlsRef.current.delete(url)
    if (onRevokePreviewUrlRef.current) {
      onRevokePreviewUrlRef.current(url)
      return
    }
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
    if (wasLocal || url.startsWith('blob:')) {
      URL.revokeObjectURL(url)
    }
  }

  function updateAttachments(updater: (current: ComposerAttachmentItem[]) => ComposerAttachmentItem[]) {
    if (isControlledAttachmentsRef.current) {
      onAttachmentsChangeRef.current?.((current) => {
        const next = updater(current)
        attachmentsRef.current = next
        return next
      })
    } else {
      setLocalAttachments((current) => {
        const next = updater(current)
        attachmentsRef.current = next
        return next
      })
    }
  }

  function startAttachmentUpload(localId: string, file: File, projectId?: string) {
    const uploadFn = onUploadAssetRef.current
    if (!uploadFn || activeUploadsRef.current.has(localId) || activeUploadsRef.current.size >= MAX_CONCURRENT_UPLOADS) return
    activeUploadsRef.current.add(localId)
    const isPending = (item: ComposerAttachmentItem) =>
      item.localId === localId && item.status === 'uploading' && item.projectId === projectId
    const upload = projectId ? uploadFn(file, projectId) : uploadFn(file)
    void upload
      .finally(() => {
        activeUploadsRef.current.delete(localId)
      })
      .then((uploaded) => {
        if (!mountedRef.current) return
        updateAttachments((current) => current.map((item) => (
          isPending(item)
            ? {
                ...item,
                status: 'ready',
                assetId: uploaded.assetId,
                name: uploaded.name || item.name,
                mediaType: uploaded.mediaType || item.mediaType,
                size: uploaded.size ?? item.size,
                previewable: uploaded.previewable ?? item.mediaType.startsWith('image/'),
                error: undefined,
              }
            : item
        )))
      })
      .catch((caught) => {
        if (!mountedRef.current) return
        const message = caught instanceof Error && caught.message.trim() ? caught.message.trim() : '上传失败'
        updateAttachments((current) => current.map((item) => (
          isPending(item)
            ? { ...item, status: 'error', error: message }
            : item
        )))
      })
  }

  // Start waiting uploads as slots free up, including drafts restored after remount/move/split.
  useEffect(() => {
    const orphaned = effectiveAttachments.filter(
      (item) => item.status === 'uploading' && !activeUploadsRef.current.has(item.localId),
    )
    if (!orphaned.length) return
    const resumable: Array<{ localId: string; file: File }> = []
    const unresumableIds = new Set<string>()
    for (const item of orphaned) {
      if (item.file && onUploadAssetRef.current && item.projectId === attachmentProjectId) {
        resumable.push({ localId: item.localId, file: item.file })
      } else {
        unresumableIds.add(item.localId)
      }
    }
    if (unresumableIds.size > 0) {
      updateAttachments((current) => current.map((item) => (
        unresumableIds.has(item.localId) && item.status === 'uploading'
          ? { ...item, status: 'error', error: '上传已中断，请移除后重新添加' }
          : item
      )))
    }
    for (const item of resumable) {
      startAttachmentUpload(item.localId, item.file, attachmentProjectId)
    }
  }, [effectiveAttachments, attachmentProjectId])

  function addFiles(files: readonly File[]) {
    if (disabled || !onUploadAssetRef.current || !files.length) return
    const currentCount = attachmentsRef.current.length
    const remaining = Math.max(0, MAX_ATTACHMENTS - currentCount)
    if (remaining === 0) {
      setAttachmentNotice(`每条消息最多添加 ${MAX_ATTACHMENTS} 个附件。`)
      return
    }
    const accepted = files.slice(0, remaining)
    if (files.length > remaining) {
      setAttachmentNotice(`每条消息最多添加 ${MAX_ATTACHMENTS} 个附件，超出部分已忽略。`)
    } else {
      setAttachmentNotice(null)
    }

    const added: ComposerAttachmentItem[] = []
    const toUpload: Array<{ localId: string; file: File }> = []
    let bytes = attachmentBytes(attachmentsRef.current.filter(item => item.file || item.assetId))
    for (const file of accepted) {
      const localId = `att-${Date.now()}-${++attachmentSeqRef.current}`
      const mediaType = file.type || 'application/octet-stream'
      const isImage = mediaType.startsWith('image/')
      const exceedsLimit = bytes + file.size > MAX_MESSAGE_ATTACHMENT_BYTES
      const previewUrl = !exceedsLimit && isImage && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : undefined
      if (previewUrl) createdUrlsRef.current.add(previewUrl)
      if (exceedsLimit) {
        added.push({
          localId,
          name: file.name || '未命名文件',
          mediaType,
          size: file.size,
          previewUrl,
          status: 'error',
          error: '每条消息的附件合计不能超过 64 MiB，请分批发送。',
        })
      } else {
        bytes += file.size
        added.push({
          localId,
          name: file.name || '未命名文件',
          mediaType,
          size: file.size,
          previewUrl,
          status: 'uploading',
          projectId: attachmentProjectId,
          previewable: isImage,
          file,
        })
        toUpload.push({ localId, file })
      }
    }
    attachmentsRef.current = [...attachmentsRef.current, ...added]
    updateAttachments((current) => [...current, ...added])
    for (const item of toUpload) {
      startAttachmentUpload(item.localId, item.file, attachmentProjectId)
    }
  }

  function retryAttachment(localId: string) {
    const target = attachmentsRef.current.find((item) => item.localId === localId)
    if (!target?.file || !onUploadAssetRef.current || activeUploadsRef.current.has(localId)) return
    updateAttachments((current) => current.map((item) => (
      item.localId === localId
        ? { ...item, status: 'uploading', projectId: attachmentProjectId, assetId: undefined, error: undefined }
        : item
    )))
    startAttachmentUpload(localId, target.file, attachmentProjectId)
  }

  function removeAttachment(localId: string) {
    const target = attachmentsRef.current.find((item) => item.localId === localId)
    updateAttachments((current) => current.filter((item) => item.localId !== localId))
    if (target?.previewUrl) revokePreviewUrl(target.previewUrl)
    setAttachmentNotice(null)
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (disabled || !onUploadAssetRef.current) return
    const data = event.clipboardData
    if (!data) return
    const files: File[] = []
    if (data.items && data.items.length > 0) {
      for (const item of Array.from(data.items)) {
        if (item.kind === 'file') {
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
    }
    if (!files.length && data.files && data.files.length > 0) {
      files.push(...Array.from(data.files))
    }
    if (!files.length) return
    event.preventDefault()
    const normalized = files.map((file) => {
      const friendlyName = normalizePastedFilename(file)
      if (friendlyName === file.name) return file
      try {
        return new File([file], friendlyName, { type: file.type || 'image/png', lastModified: file.lastModified })
      } catch {
        return file
      }
    })
    addFiles(normalized)
  }

  function handleFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files ? Array.from(event.currentTarget.files) : []
    event.currentTarget.value = ''
    if (selected.length) addFiles(selected)
  }

  function handleFormDragEnter(event: DragEvent<HTMLFormElement>) {
    if (disabled || !onUploadAssetRef.current || !isExternalFileDrag(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setFileDragOver(true)
  }

  function handleFormDragOver(event: DragEvent<HTMLFormElement>) {
    if (disabled || !onUploadAssetRef.current || !isExternalFileDrag(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    if (!fileDragOver) setFileDragOver(true)
  }

  function handleFormDragLeave(event: DragEvent<HTMLFormElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFileDragOver(false)
    }
  }

  function handleFormDrop(event: DragEvent<HTMLFormElement>) {
    if (!isExternalFileDrag(event.dataTransfer)) return
    setFileDragOver(false)
    if (disabled || !onUploadAssetRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const dropped = event.dataTransfer.files ? Array.from(event.dataTransfer.files) : []
    if (dropped.length) addFiles(dropped)
  }

  const readyAttachments = useMemo(
    () => effectiveAttachments.filter((item) => item.status === 'ready' && Boolean(item.assetId)),
    [effectiveAttachments],
  )
  const hasUploadingAttachments = useMemo(
    () => effectiveAttachments.some((item) => item.status === 'uploading'),
    [effectiveAttachments],
  )
  const hasSubmittableContent = value.trim().length > 0 || readyAttachments.length > 0 || Boolean(review?.entries.length)
  const attachmentsReadyToSubmit = readyAttachments.length === effectiveAttachments.length
    && readyAttachments.every(item => item.projectId === attachmentProjectId)

  const backdropRef = useRef<HTMLDivElement>(null)
  const activeReferenceItems = useMemo(() => listActiveReferences(value, trackedReferences), [value, trackedReferences])
  const skillHighlights = useMemo(() => buildSkillHighlightIndex(tokens), [tokens])
  const highlightSegments = useMemo(() => segmentReferenceHighlights(value, activeReferenceItems, skillHighlights), [value, activeReferenceItems, skillHighlights])
  const hasHighlights = highlightSegments.some(segment => segment.highlighted)
  const effectiveNativeModel = selectedModelId || currentNativeModelId || models.find(model => model.isDefault)?.id || catalog?.catalog?.modelId || ''
  const nativeScope = `${contextKey}::${effectiveNativeModel}::${configurationRevision}`
  const [localNativeChoices, setLocalNativeChoices] = useState<{ scope: string; values: Record<string, string> }>(() => (
    persistedNativeChoices?.scope === nativeScope
      ? persistedNativeChoices
      : { scope: nativeScope, values: EMPTY_NATIVE_VALUES }
  ))
  const effectiveLocalChoices = localNativeChoices.scope === nativeScope ? localNativeChoices : undefined
  const activeChoices = persistedNativeChoices ?? effectiveLocalChoices
  const nativeValues = activeChoices && activeChoices.scope === nativeScope ? activeChoices.values : EMPTY_NATIVE_VALUES
  function updateNativeChoices(next: { scope: string; values: Record<string, string> }) {
    setLocalNativeChoices(next)
    onPersistedNativeChoicesChange?.(next)
  }
  const nativeOptions = (() => {
    if (!sessionConfig) return []
    const merged = new Map<string, InspectResult['configOptions'] extends Array<infer T> | undefined ? T : never>()
    const sources = [
      ...(catalog?.catalog?.modelId === effectiveNativeModel ? catalog.configOptions ?? [] : []),
      ...(models.find(model => model.id === effectiveNativeModel)?.configOptions ?? []),
    ]
    for (const option of sources) {
      if (option.id === 'model' || option.category === 'model') continue
      const prev = merged.get(option.id)
      if (prev && !option.currentValue && prev.currentValue && option.options.some(choice => choice.value === prev.currentValue)) {
        merged.set(option.id, { ...option, currentValue: prev.currentValue })
      } else {
        merged.set(option.id, option)
      }
    }
    return [...merged.values()]
  })()
  const settingsUnloaded = isModelSettingsUnloaded(catalog, models, effectiveNativeModel, sessionConfig)
  const validatedNativeValues = Object.fromEntries(
    Object.entries(nativeValues).filter(([id, choiceValue]) =>
      nativeOptions.some(option => option.id === id && option.options.some(choice => choice.value === choiceValue)),
    ),
  )
  const effectiveNativeValues = settingsUnloaded ? validatedNativeValues : nativeValues
  const invalidNativeOptions = !settingsUnloaded && Object.keys(validatedNativeValues).length !== Object.keys(nativeValues).length
  const invalidModel = Boolean(selectedModelId && (!modelSelection || !models.some(model => model.id === selectedModelId)))
  const sendAllowed = canSend && !invalidNativeOptions && !invalidModel
  const queueAllowed = Boolean(canQueue && !canSend && !invalidNativeOptions && !invalidModel)
  const submitAllowed = sendAllowed || queueAllowed
  const activeModelState = effectiveNativeModel ? modelStates?.[effectiveNativeModel] : undefined
  const modelSettingsLoading = Boolean(inspectLoading || activeModelState?.loading)
  const effectiveInspectError = inspectError?.trim() || catalog?.catalog?.error?.trim() || ''
  const modelSettingsStatus = describeModelSettingsStatus(catalog, inspectError, {
    canWarmCluster: Boolean(onWarmClusterCatalog),
    modelState: activeModelState,
    hasCachedOptions: !settingsUnloaded,
  })
  const showModelSettingsBanner = Boolean(
    (settingsUnloaded || hasModelSettingsFailure(activeModelState)) &&
    (onEnsureModelSettings || onRequestModelSettings || onWarmClusterCatalog),
  )
  const onEnsureModelSettingsRef = useRef(onEnsureModelSettings)
  onEnsureModelSettingsRef.current = onEnsureModelSettings
  const modelSettingsAttemptedRef = useRef<Set<string>>(new Set())
  const modelSettingsAttemptKey = effectiveNativeModel
    ? `${contextKey}::${effectiveNativeModel}::${catalogAutoSignal ?? ''}`
    : ''
  useEffect(() => {
    if (!settingsUnloaded || modelSettingsLoading || !effectiveNativeModel || !onEnsureModelSettingsRef.current) return
    if (modelSettingsAttemptedRef.current.has(modelSettingsAttemptKey)) return
    modelSettingsAttemptedRef.current.add(modelSettingsAttemptKey)
    onEnsureModelSettingsRef.current(effectiveNativeModel)
  }, [settingsUnloaded, modelSettingsLoading, effectiveNativeModel, modelSettingsAttemptKey])
  const onConfigurationChangeRef = useRef(onConfigurationChange)
  onConfigurationChangeRef.current = onConfigurationChange
  const nativeValuesKey = JSON.stringify(effectiveNativeValues)
  const lastEmittedConfigRef = useRef<{ key: string; valid: boolean } | null>(null)
  useEffect(() => {
    const valid = !invalidNativeOptions
    const prev = lastEmittedConfigRef.current
    if (prev && prev.key === nativeValuesKey && prev.valid === valid) return
    lastEmittedConfigRef.current = { key: nativeValuesKey, valid }
    onConfigurationChangeRef.current?.({ values: effectiveNativeValues, valid })
  }, [effectiveNativeValues, nativeValuesKey, invalidNativeOptions])

  const getTextarea = () => localInputRef.current
  function setTextareaRef(element: HTMLTextAreaElement | null) {
    localInputRef.current = element
    if (inputRef) inputRef.current = element
  }

  useEffect(() => {
    if (autoFocus) localInputRef.current?.focus({ preventScroll: true })
  }, [autoFocus])

  useLayoutEffect(() => {
    const element = localInputRef.current
    if (!element) return
    fitComposer(element)
    if (pendingSelectionRef.current !== null) {
      const nextPos = pendingSelectionRef.current
      pendingSelectionRef.current = null
      element.focus({ preventScroll: true })
      try {
        element.setSelectionRange(nextPos, nextPos)
      } catch {
        // Ignore selection errors in environments without range support.
      }
      setCursor(nextPos)
    }
  }, [value, hasHighlights])

  useEffect(() => {
    const element = localInputRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const container = element.closest('.workspace-pane') ?? element
    let { width, height } = container.getBoundingClientRect()
    const observer = new ResizeObserver(() => {
      const next = container.getBoundingClientRect()
      if (next.width !== width || next.height !== height) {
        width = next.width
        height = next.height
        fitComposer(element)
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!value) setTrackedReferences([])
  }, [value])

  const referenceTrigger = useMemo(() => {
    if (composing.current || isComposing || disabled) return null
    return detectReferenceTrigger(value, cursor)
  }, [value, cursor, disabled, isComposing])

  const onLoadReferencesRef = useRef(onLoadReferences)
  onLoadReferencesRef.current = onLoadReferences
  const onSearchWorkspaceFilesRef = useRef(onSearchWorkspaceFiles)
  onSearchWorkspaceFilesRef.current = onSearchWorkspaceFiles
  const refOpenRef = useRef(false)
  useEffect(() => {
    const isOpen = Boolean(referenceTrigger)
    if (isOpen && !refOpenRef.current) {
      onLoadReferencesRef.current?.()
    }
    refOpenRef.current = isOpen
  }, [referenceTrigger])

  const referenceQuery = referenceTrigger?.query ?? null
  useEffect(() => {
    if (referenceQuery !== null) {
      onSearchWorkspaceFilesRef.current?.(referenceQuery)
    }
  }, [referenceQuery])

  const refTriggerKey = referenceTrigger ? `ref:${referenceTrigger.start}:${referenceTrigger.query}` : null
  const referenceMatches = useMemo(() => {
    if (!referenceTrigger || !referenceOptions.length) return []
    return filterReferenceOptions(referenceOptions, referenceTrigger.query, refFilter, 8)
  }, [referenceTrigger, referenceOptions, refFilter])

  const showReferencePicker = Boolean(
    referenceTrigger &&
    referenceOptions.length > 0 &&
    dismissedAt !== refTriggerKey &&
    (referenceMatches.length > 0 || refFilter !== 'all' || referenceTrigger.query === ''),
  )

  const trigger = useMemo(() => {
    if (composing.current || isComposing || disabled || showReferencePicker) return null
    return detectComposerTrigger(value, cursor, tokens)
  }, [value, cursor, tokens, disabled, isComposing, showReferencePicker])

  const triggerKey = showReferencePicker
    ? refTriggerKey
    : trigger?.kind === 'autocomplete'
      ? `${trigger.start}:${trigger.prefix}:${trigger.query}`
      : null
  const showAutocomplete = Boolean(
    !showReferencePicker &&
    trigger &&
    trigger.kind === 'autocomplete' &&
    trigger.matches.length > 0 &&
    dismissedAt !== triggerKey,
  )
  const showPopover = showReferencePicker || showAutocomplete

  const { host, position, prepareHost } = useFloatingPosition({
    open: showPopover,
    triggerRef: formRef,
    popupRef,
    align: 'start',
    preferredSide: 'above',
    onClose: () => {
      if (triggerKey) setDismissedAt(triggerKey)
    },
  })

  useLayoutEffect(() => {
    if (!showPopover) return
    const expectedHost = formRef.current?.closest('dialog') ?? document.body
    if (host !== expectedHost) prepareHost()
  }, [showPopover, host, prepareHost])

  const matches = trigger?.kind === 'autocomplete' ? trigger.matches : []
  const activeOptionCount = showReferencePicker ? referenceMatches.length : matches.length
  const clampedIndex = activeOptionCount ? Math.min(activeIndex, activeOptionCount - 1) : 0
  const activeMatchId = showReferencePicker
    ? (referenceMatches[clampedIndex] ? `${listboxId}-ref-${referenceMatches[clampedIndex].kind}-${referenceMatches[clampedIndex].id}` : undefined)
    : (showAutocomplete && matches[clampedIndex] ? `${listboxId}-${matches[clampedIndex].id}` : undefined)

  useEffect(() => {
    if (!showPopover || !activeMatchId || !popupRef.current) return
    const container = popupRef.current
    const activeEl = document.getElementById(activeMatchId)
    if (!activeEl || !container.contains(activeEl)) return
    const itemBounds = activeEl.getBoundingClientRect()
    const containerBounds = container.getBoundingClientRect()
    if (containerBounds.height > 0 && itemBounds.height > 0) {
      if (itemBounds.top < containerBounds.top) {
        container.scrollTop -= containerBounds.top - itemBounds.top
      } else if (itemBounds.bottom > containerBounds.bottom) {
        container.scrollTop += itemBounds.bottom - containerBounds.bottom
      }
    }
  }, [showPopover, activeMatchId])

  function insertToken(token: Token) {
    if (!trigger || trigger.kind !== 'autocomplete') return
    const suffix = value[trigger.end] === ' ' ? '' : ' '
    const inserted = `${token.insertText}${suffix}`
    const nextValue = `${value.slice(0, trigger.start)}${inserted}${value.slice(trigger.end)}`
    pendingSelectionRef.current = trigger.start + inserted.length
    setDismissedAt(null)
    setActiveIndex(0)
    onChange(nextValue)
  }

  function insertReference(option: ComposerReferenceOption) {
    if (!referenceTrigger) return
    const cleanLabel = option.label.replace(/[\r\n]+/g, ' ').trim() || option.id
    const suffix = value[referenceTrigger.end] === ' ' ? '' : ' '
    const inserted = `@${cleanLabel}${suffix}`
    const nextValue = `${value.slice(0, referenceTrigger.start)}${inserted}${value.slice(referenceTrigger.end)}`
    pendingSelectionRef.current = referenceTrigger.start + inserted.length
    setTrackedReferences((current) => {
      if (current.some((item) => item.kind === option.kind && item.id === option.id)) return current
      return [...current, { kind: option.kind, id: option.id, label: cleanLabel, sublabel: option.sublabel }]
    })
    setDismissedAt(null)
    setActiveIndex(0)
    setRefFilter('all')
    onChange(nextValue)
  }

  function insertDroppedReference(option: ComposerReferenceOption) {
    const cleanLabel = option.label.replace(/[\r\n]+/g, ' ').trim() || option.id
    const pos = Math.max(0, Math.min(cursor, value.length))
    const before = value.slice(0, pos)
    const after = value.slice(pos)
    const leading = before.length > 0 && !/\s$/.test(before) ? ' ' : ''
    const trailing = after.length === 0 || !/^\s/.test(after) ? ' ' : ''
    const inserted = `${leading}@${cleanLabel}${trailing}`
    const nextValue = `${before}${inserted}${after}`
    pendingSelectionRef.current = before.length + inserted.length
    setTrackedReferences((current) => {
      if (current.some((item) => item.kind === option.kind && item.id === option.id)) return current
      return [...current, { kind: option.kind, id: option.id, label: cleanLabel, sublabel: option.sublabel }]
    })
    setDismissedAt(null)
    onChange(nextValue)
  }

  async function submitCurrent(event?: FormEvent, steer = false) {
    event?.preventDefault()
    if (!submitAllowed || !hasSubmittableContent || !attachmentsReadyToSubmit || composing.current) return
    const skillIds = extractReferencedSkillIds(value, tokens, protocol)
    const cloudSkillIds = extractReferencedCloudSkillIds(value, tokens)
    const effectiveModelId = modelSelection && selectedModelId ? selectedModelId : undefined
    const references = extractActiveReferences(value, trackedReferences)
    const submittedLocalIds = new Set(readyAttachments.map((item) => item.localId))
    const attachmentsPayload: MessageAttachment[] = readyAttachments.map((item) => ({
      assetId: item.assetId!,
      name: item.name,
      mediaType: item.mediaType,
      size: item.size,
      previewable: item.previewable ?? item.mediaType.startsWith('image/'),
    }))
    const shouldSteer = queueAllowed && steer && steerMode
    const payload: MessageInput = {
      text: review ? formatReviewMessage(value.trim(), review.entries) : value.trim(),
      ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
      ...(skillIds.length ? { skillIds } : {}),
      ...(cloudSkillIds.length ? { cloudSkillIds } : {}),
      ...(Object.keys(effectiveNativeValues).length ? { configOptions: { ...effectiveNativeValues } } : {}),
      ...(attachmentsPayload.length ? { attachments: attachmentsPayload } : {}),
      ...(references.length ? { references } : {}),
      ...(shouldSteer ? { steer: true } : {}),
      ...(queueAllowed && !shouldSteer ? { queueIfBusy: true } : {}),
    }
    try {
      const result = await onSubmit(payload)
      if (mountedRef.current && result !== false && submittedLocalIds.size > 0) {
        updateAttachments((current) => {
          const next: ComposerAttachmentItem[] = []
          for (const item of current) {
            if (submittedLocalIds.has(item.localId)) {
              revokePreviewUrl(item.previewUrl)
            } else {
              next.push(item)
            }
          }
          return next
        })
        setAttachmentNotice(null)
      }
    } catch {
      // Preserve attachments when submission fails so the user can retry.
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || isComposing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return
    }

    if (showPopover && activeOptionCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((current) => (current + 1) % activeOptionCount)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((current) => (current - 1 + activeOptionCount) % activeOptionCount)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault()
        if (showReferencePicker) insertReference(referenceMatches[clampedIndex])
        else insertToken(matches[clampedIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (triggerKey) setDismissedAt(triggerKey)
        return
      }
    } else if (showReferencePicker && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (triggerKey) setDismissedAt(triggerKey)
      return
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void submitCurrent(undefined, event.ctrlKey || event.metaKey)
    }
  }

  const showQueue = queueAllowed && hasSubmittableContent && attachmentsReadyToSubmit
  const showModelPicker = Boolean(onModelChange && ((modelSelection && models.length > 0) || selectedModelId))
  const showSettingsPicker = showModelPicker || nativeOptions.length > 0 || Boolean(settingsAction)
  const catalogStatus = describeCatalogStatus(catalog, inspectError, inspectLoading, {
    canWarmCluster: Boolean(onWarmClusterCatalog),
  })
  const isPlainUnloadedCatalog = Boolean(
    catalog?.catalog?.state === 'unloaded' &&
    (!catalog.catalog.activity || catalog.catalog.activity === 'idle') &&
    !catalog.catalog.errorCode &&
    !effectiveInspectError &&
    !(catalog.warnings?.length),
  )
  const showBottomAwaitingWorker = Boolean(!showModelPicker && !inspectLoading && catalog?.catalog?.activity === 'awaiting_worker')
  const showBottomAwaitingCredentials = Boolean(!showModelPicker && !inspectLoading && catalog?.catalog?.activity === 'awaiting_credentials')
  const showBottomWarmClusterButton = Boolean(!contextControls && showBottomAwaitingWorker && onWarmClusterCatalog)
  const hasComposerCatalogStatus = Boolean(
    !contextControls &&
    !showModelSettingsBanner &&
    !inspectLoading &&
    !isPlainUnloadedCatalog &&
    (catalogStatus.message || catalogStatus.warnings.length > 0),
  )
  const showBottomUnloadedRefresh = Boolean(
    !contextControls &&
    !showModelPicker &&
    !inspectLoading &&
    !showBottomAwaitingWorker &&
    !showBottomAwaitingCredentials &&
    isPlainUnloadedCatalog &&
    (onRefreshCatalog || onRequestModelSettings),
  )

  const insertDroppedReferenceRef = useRef(insertDroppedReference)
  insertDroppedReferenceRef.current = insertDroppedReference
  const lastInjectedNonceRef = useRef(0)
  useEffect(() => {
    if (!injectedReference || injectedReference.nonce === lastInjectedNonceRef.current) return
    lastInjectedNonceRef.current = injectedReference.nonce
    if (disabled) return
    insertDroppedReferenceRef.current(injectedReference.option)
  }, [injectedReference, disabled])

  const activeSuggestionId = activeMatchId
  const anchorWidth = showPopover ? (formRef.current?.getBoundingClientRect().width ?? 0) : 0
  const autocompleteWidthCap = anchorWidth > 0 ? Math.min(anchorWidth, 480) : 480
  const autocompleteMaxWidth = position ? Math.min(position.maxWidth, autocompleteWidthCap) : autocompleteWidthCap

  return (
    <div className="composer-shell">
      {queueDock?.({ items: effectiveAttachments, update: updateAttachments })}
      <form
        ref={formRef}
        className={`composer${fileDragOver ? ' is-file-drag-over' : ''}`}
        data-hint={hintTitle || undefined}
        onDragEnter={handleFormDragEnter}
        onDragOver={handleFormDragOver}
        onDragLeave={handleFormDragLeave}
        onDrop={handleFormDrop}
        onSubmit={(event) => void submitCurrent(event)}
      >
        <label className="sr-only" htmlFor={inputId}>{label}</label>
        {effectiveAttachments.length > 0 || attachmentNotice ? (
          <div className="composer-attachment-strip" aria-label="待发送附件">
            {effectiveAttachments.map((item) => {
              const isImage = item.mediaType.startsWith('image/') && Boolean(item.previewUrl)
              const wrongScope = item.status !== 'uploading' && Boolean(item.file || item.assetId) && item.projectId !== attachmentProjectId
              const hasError = item.status === 'error' || wrongScope
              const retryLabel = wrongScope
                ? attachmentProjectId ? '重新上传到当前项目' : '重新上传到个人文件'
                : '重试上传'
              const error = wrongScope ? (item.file ? '附件归属不符，请重新上传' : '请移除后重新添加') : item.error || '上传失败'
              return (
                <div
                  key={item.localId}
                  className={`composer-attachment-card${item.status === 'uploading' ? ' is-uploading' : ''}${hasError ? ' is-error' : ''}`}
                >
                  {isImage ? (
                    <img className="composer-attachment-thumb" src={item.previewUrl} alt={item.name} />
                  ) : (
                    <span className="composer-attachment-icon" aria-hidden="true">
                      <FileText size={15} />
                    </span>
                  )}
                  <div className="composer-attachment-meta">
                    <Tooltip content={item.name}>
                      <span className="composer-attachment-name">{item.name}</span>
                    </Tooltip>
                    <span className="composer-attachment-sub">
                      {item.status === 'uploading' ? (
                        <>
                          <Loader2 size={11} className="composer-attachment-spin" aria-hidden="true" />
                          <span>上传中…</span>
                        </>
                      ) : hasError ? (
                        <Tooltip content={error}>
                          <span className="composer-attachment-error" role="alert">{error}</span>
                        </Tooltip>
                      ) : (
                        <span>{formatAttachmentSize(item.size)}</span>
                      )}
                    </span>
                  </div>
                  <div className="composer-attachment-actions">
                    {hasError && item.file && onUploadAsset ? (
                      <Tooltip content={retryLabel}>
                        <button
                          type="button"
                          className="composer-attachment-btn"
                          aria-label={`${retryLabel} ${item.name}`}
                          disabled={disabled}
                          onClick={() => retryAttachment(item.localId)}
                        >
                          <RotateCw size={12} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    ) : null}
                    <Tooltip content="移除附件">
                      <button
                        type="button"
                        className="composer-attachment-btn"
                        aria-label={`移除附件 ${item.name}`}
                        onClick={() => removeAttachment(item.localId)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              )
            })}
            {attachmentProjectId && effectiveAttachments.length > 0 && (
              <span className="composer-attachment-notice">上传到项目的附件对项目成员可见。</span>
            )}
            {attachmentNotice ? (
              <span className="composer-attachment-notice" role="status">{attachmentNotice}</span>
            ) : null}
          </div>
        ) : null}
        {review && <ComposerReviewChips {...review} disabled={disabled} />}
        <div className="composer-input-stage">
          {hasHighlights ? (
            <div ref={backdropRef} className="composer-highlight-backdrop" aria-hidden="true">
              {highlightSegments.map((seg, idx) => (
                seg.highlighted
                  ? <mark key={idx} className={seg.skill ? 'composer-inline-ref-mark composer-inline-skill-mark' : 'composer-inline-ref-mark'}>{seg.text}</mark>
                  : <span key={idx}>{seg.text}</span>
              ))}
              {value.endsWith('\n') ? '\n' : null}
            </div>
          ) : null}
          <textarea
            ref={setTextareaRef}
            className="composer-input"
            id={inputId}
            placeholder={placeholder}
            value={value}
            disabled={disabled}
            maxLength={100_000}
            rows={1}
            role={showPopover ? 'combobox' : undefined}
            aria-autocomplete={showPopover ? 'list' : undefined}
            aria-expanded={showPopover ? true : undefined}
            aria-controls={showPopover ? listboxId : undefined}
            aria-activedescendant={activeSuggestionId}
            onScroll={(event) => {
              if (backdropRef.current) backdropRef.current.scrollTop = event.currentTarget.scrollTop
            }}
            onChange={(event) => {
            const nextCursor = event.target.selectionStart ?? event.target.value.length
            setCursor(nextCursor)
            setDismissedAt(null)
            setActiveIndex(0)
            onChange(event.target.value)
          }}
          onSelect={(event) => {
            const target = event.currentTarget
            setCursor(target.selectionStart ?? target.value.length)
          }}
          onCompositionStart={() => {
            composing.current = true
            setIsComposing(true)
          }}
          onCompositionEnd={() => {
            composing.current = false
            setIsComposing(false)
            const element = getTextarea()
            if (element) setCursor(element.selectionStart ?? element.value.length)
          }}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
          />
        </div>

        {inspectLoading && trigger?.kind === 'autocomplete' && !matches.length ? (
          <div className="composer-syntax-hint" role="status">
            <span>正在加载可选项…</span>
          </div>
        ) : null}

        {invalidNativeOptions ? <div className="composer-syntax-hint" role="alert">已选的原生设置不再可用。<Button variant="quiet" size="sm" onClick={() => updateNativeChoices({ scope: nativeScope, values: {} })}>恢复 Harness 默认设置</Button></div> : null}
        {invalidModel && showInvalidModelWarning ? <div className="composer-syntax-hint" role="alert">已保留所选模型，等待目录确认。<Button variant="quiet" size="sm" onClick={() => onModelChange?.('')}>使用默认模型</Button></div> : null}
        {showModelSettingsBanner ? (
          <div className="composer-syntax-hint" role="status">
            {modelSettingsLoading ? (
              <span className="text-shimmer">正在读取模型设置…</span>
            ) : (
              <>
                <span>{modelSettingsStatus.message}</span>
                {modelSettingsStatus.action === 'warm_cluster' && onWarmClusterCatalog ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    onClick={() => {
                      if (onEnsureModelSettings) onEnsureModelSettings(effectiveNativeModel, { force: true, warmCluster: true })
                      else onWarmClusterCatalog()
                    }}
                  >
                    {modelSettingsStatus.actionLabel ?? '加载模型设置'}
                  </Button>
                ) : modelSettingsStatus.action === 'refresh' && (onEnsureModelSettings || onRequestModelSettings) ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    onClick={() => {
                      if (onEnsureModelSettings) onEnsureModelSettings(effectiveNativeModel, true)
                      else onRequestModelSettings?.(effectiveNativeModel)
                    }}
                  >
                    {modelSettingsStatus.actionLabel ?? '重新读取'}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {hasComposerCatalogStatus ? (
          <div className={`composer-syntax-hint${catalogStatus.tone !== 'neutral' ? ` is-${catalogStatus.tone}` : ''}`} role="status">
            {catalogStatus.message ? <span>{catalogStatus.message}</span> : null}
            {catalogStatus.warnings.map((warning) => (
              <span key={warning} className="composer-catalog-warning">{warning}</span>
            ))}
            {catalogStatus.action === 'warm_cluster' && onWarmClusterCatalog && !showBottomWarmClusterButton ? (
              <Button variant="quiet" size="sm" onClick={onWarmClusterCatalog}>
                {catalogStatus.actionLabel ?? '加载模型'}
              </Button>
            ) : catalogStatus.action === 'refresh' && (onRefreshCatalog || onRequestModelSettings) ? (
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  if (onRefreshCatalog) onRefreshCatalog()
                  else onRequestModelSettings?.('')
                }}
              >
                {catalogStatus.actionLabel ?? '重新读取'}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="composer-bottom">
          {onUploadAsset ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={handleFileInputChange}
              />
              <Tooltip content={attachmentProjectId ? '上传到项目文件，项目成员可见' : '上传图片或文件（支持直接 Ctrl+V 粘贴截图）'}>
                <button
                  type="button"
                  className="button button-quiet icon-button composer-attach-button"
                  aria-label="上传图片或文件"
                  disabled={disabled || effectiveAttachments.length >= MAX_ATTACHMENTS}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={14} aria-hidden="true" />
                </button>
              </Tooltip>
            </>
          ) : null}
          {contextControls ? (
            <div className="composer-context-bar">
              {contextControls}
            </div>
          ) : null}
          <div className="composer-right-controls">
            {harnessControl || showSettingsPicker || (canSkipPermissions && onAutoApproveChange) || (!contextControls && inspectLoading) || showBottomAwaitingWorker || showBottomAwaitingCredentials || showBottomUnloadedRefresh ? (
              <div className="composer-model-group">
                {showSettingsPicker ? (
                  <ModelPicker
                    models={models}
                    value={selectedModelId}
                    onChange={(next) => onModelChange?.(next)}
                    harnessKey={catalog?.harnessKey}
                    currentModelId={currentNativeModelId}
                    disabled={disabled}
                    optionsDisabled={active}
                    showModelList={showModelPicker}
                    settingsLoading={modelSettingsLoading}
                    settingsAction={settingsAction}
                    align="end"
                    autoApproveControl={
                      canSkipPermissions && onAutoApproveChange
                        ? {
                            enabled: Boolean(autoApprove),
                            protocol,
                            disabled,
                            onChange: onAutoApproveChange,
                          }
                        : undefined
                    }
                    nativeOptions={nativeOptions.map((option): ModelPickerNativeOption => ({
                      option,
                      value: nativeValues[option.id] ?? confirmedConfigOptions?.[option.id] ?? option.currentValue,
                      onChange: (nextValue) => updateNativeChoices({ scope: nativeScope, values: { ...nativeValues, [option.id]: nextValue } }),
                    }))}
                  />
                ) : null}
                {showModelPicker || nativeOptions.length > 0 ? null : !contextControls && inspectLoading ? (
                  <span className="composer-model-tag text-shimmer">正在读取模型与设置…</span>
                ) : showBottomAwaitingWorker ? (
                  showBottomWarmClusterButton && onWarmClusterCatalog ? (
                    <Button variant="quiet" size="sm" type="button" disabled={disabled} onClick={onWarmClusterCatalog}>
                      加载模型
                    </Button>
                  ) : (
                    <span className="composer-model-tag">默认模型 · 待命</span>
                  )
                ) : showBottomAwaitingCredentials ? (
                  <span className="composer-model-tag">等待凭据…</span>
                ) : showBottomUnloadedRefresh ? (
                  <Button variant="quiet" size="sm" type="button" disabled={disabled} onClick={() => { if (onRefreshCatalog) onRefreshCatalog(); else onRequestModelSettings?.('') }}>
                    读取模型与设置
                  </Button>
                ) : null}
                {!showSettingsPicker && canSkipPermissions && onAutoApproveChange ? (
                  <Tooltip content={autoApproveHint(Boolean(autoApprove), protocol)}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(autoApprove)}
                      aria-label="跳过审批"
                      className={`worktree-toggle-chip auto-approve-toggle-chip${autoApprove ? ' is-active' : ''}`}
                      disabled={disabled}
                      onClick={() => onAutoApproveChange(!autoApprove)}
                    >
                      <ShieldOff size={13} aria-hidden="true" />
                      <span>跳过审批</span>
                    </button>
                  </Tooltip>
                ) : null}
                {harnessControl}
              </div>
            ) : null}
            <div className="composer-submit-group">
            <ContextUsageIndicator usage={contextUsage} onHandoff={onContextHandoff} disabled={disabled} />
            {trailingAction}
            {active && !hasSubmittableContent ? (
              <ComposerActionTooltip label="停止当前回合">
                {({ ariaDescribedBy, onFocus, onBlur, onKeyDown }) => (
                  <Button
                    key="interrupt"
                    variant="default"
                    className="composer-stop-button"
                    style={{ padding: 0 }}
                    disabled={!canInterrupt}
                    aria-label="停止回合"
                    aria-describedby={ariaDescribedBy}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    onKeyDown={onKeyDown}
                    onClick={onInterrupt}
                  >
                    <Square size={12} fill="currentColor" aria-hidden="true" />
                  </Button>
                )}
              </ComposerActionTooltip>
            ) : canQueue && !canSend ? (
              <ComposerActionTooltip label={hasUploadingAttachments ? '等待附件上传完成' : steerMode ? `加入排队（${steerMode === 'steer' ? 'Ctrl/⌘+Enter 引导当前回合' : 'Ctrl/⌘+Enter 插队立即发送'}）` : '加入排队，当前回合结束后自动发送'}>
                {({ ariaDescribedBy, onFocus, onBlur, onKeyDown }) => (
                  <Button
                    key="queue"
                    type="submit"
                    variant="primary"
                    className="composer-send-button composer-queue-button"
                    style={{ padding: 0 }}
                    disabled={!showQueue}
                    aria-label={queueLabel}
                    aria-describedby={ariaDescribedBy}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    onKeyDown={onKeyDown}
                  >
                    <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
                  </Button>
                )}
              </ComposerActionTooltip>
            ) : (
              <ComposerActionTooltip label={hasUploadingAttachments ? '等待附件上传完成' : submitLabel}>
                {({ ariaDescribedBy, onFocus, onBlur, onKeyDown }) => (
                  <Button
                    key="send"
                    type="submit"
                    variant="primary"
                    className="composer-send-button"
                    style={{ padding: 0 }}
                    disabled={!sendAllowed || !hasSubmittableContent || !attachmentsReadyToSubmit}
                    aria-label={submitLabel}
                    aria-describedby={ariaDescribedBy}
                    onFocus={onFocus}
                    onBlur={onBlur}
                    onKeyDown={onKeyDown}
                  >
                    <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
                  </Button>
                )}
              </ComposerActionTooltip>
            )}
          </div>
          </div>
        </div>
      </form>

      {showReferencePicker && host ? createPortal(
        <div
          ref={popupRef}
          id={listboxId}
          role="listbox"
          aria-label="引用平台资源"
          className="composer-autocomplete-popover composer-reference-popover"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            right: 'auto',
            maxWidth: autocompleteMaxWidth,
            maxHeight: Math.min(position?.maxHeight ?? 280, 280),
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          <div className="composer-ref-filters" role="group" aria-label="筛选资源类型">
            {REFERENCE_FILTER_OPTIONS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`composer-ref-filter${refFilter === tab.id ? ' is-active' : ''}`}
                aria-pressed={refFilter === tab.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setRefFilter(tab.id)
                  setActiveIndex(0)
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {referenceMatches.length > 0 ? referenceMatches.map((option, index) => {
            const isActive = index === clampedIndex
            const optionId = `${listboxId}-ref-${option.kind}-${option.id}`
            const badgeText = option.badge ?? (option.kind === 'file' ? (option.sublabel === 'dir' ? '目录' : '文件') : REFERENCE_KIND_LABELS[option.kind])
            const showSublabel = Boolean(option.sublabel && option.kind !== 'file')
            const tooltipText = option.kind === 'file'
              ? `${option.label}（${badgeText}）`
              : option.sublabel
                ? `${option.label} — ${option.sublabel}`
                : option.label
            return (
              <Tooltip
                key={`${option.kind}:${option.id}`}
                content={tooltipText}
              >
                <button
                  id={optionId}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`composer-autocomplete-item${isActive ? ' is-active' : ''}`}
                  onMouseDown={(event) => {
                    event.preventDefault()
                  }}
                  onClick={() => insertReference(option)}
                >
                  <span className="composer-ref-icon"><ReferenceOptionIcon option={option} /></span>
                  <span className={`composer-autocomplete-token${option.kind === 'file' ? ' mono composer-ref-file-path' : ''}`}>{option.label}</span>
                  <span className="composer-autocomplete-kind">{badgeText}</span>
                  {showSublabel ? <span className="composer-autocomplete-desc">{option.sublabel}</span> : null}
                </button>
              </Tooltip>
            )
          }) : (
            <div className="composer-ref-empty">无匹配项，按 Esc 关闭</div>
          )}
        </div>,
        host,
      ) : null}

      {showAutocomplete && host ? createPortal(
        <div
          ref={popupRef}
          id={listboxId}
          role="listbox"
          aria-label="Harness 快捷项"
          className="composer-autocomplete-popover"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            right: 'auto',
            maxWidth: autocompleteMaxWidth,
            maxHeight: Math.min(position?.maxHeight ?? 240, 240),
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          {matches.map((token, index) => {
            const isActive = index === clampedIndex
            return (
              <Tooltip
                key={token.id}
                content={token.description ? `${token.insertText} — ${token.description}` : token.insertText}
              >
                <button
                  id={`${listboxId}-${token.id}`}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`composer-autocomplete-item${isActive ? ' is-active' : ''}`}
                  onMouseDown={(event) => {
                    event.preventDefault()
                  }}
                  onClick={() => insertToken(token)}
                >
                  <span className="composer-autocomplete-token mono">{token.insertText}</span>
                  <span className="composer-autocomplete-kind">{token.badge ?? (token.kind === 'skill' ? 'Skill' : token.kind === 'command' ? '命令' : '引用')}</span>
                  {token.description ? <span className="composer-autocomplete-desc">{token.description}</span> : null}
                </button>
              </Tooltip>
            )
          })}
        </div>,
        host,
      ) : null}
    </div>
  )
}
