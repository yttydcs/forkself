import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { zipIndexType } from './api'
import type { ImageReviewOverlay } from './image-viewer'
import {
  Box,
  Download,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileSpreadsheet,
  FileText,
  FileVideo,
  X,
} from 'lucide-react'
import { deliveredPreview, formatPreview, maxSvgBytes, maxTextBytes, mediaTypeOf, previewLanguage, readPreviewBytes, validAssetId, type PreviewKind } from './attachment-preview'
import { PreviewError, type ZipIndex } from './builtin-preview-renderers'
import { ChoicePicker } from './choice-picker'
import { useCanPreviewPersonal, usePersonalPlugins } from './personal-plugin-context'
import { DeliveredPluginTrial, PersonalPreviewRenderer, usePersonalPreviewViews } from './personal-preview'
import { previewCandidates } from './preview-views'
import type { PreviewSelection } from './web-preview'
import { resourceActivityKey } from './chat-resource-card'
import { formatAttachmentSize } from './composer-helpers'
import type { MessageAttachment } from './types'
import { Button, Tooltip } from './ui'
import './conversation-attachments.css'

export { deliveredPreview }

export function parseEventAttachments(value: unknown): MessageAttachment[] {
  if (!Array.isArray(value)) return []
  const attachments: MessageAttachment[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    if (typeof obj.assetId !== 'string' || !obj.assetId.trim()) continue
    const assetId = obj.assetId.trim()
    if (!validAssetId(assetId) || seen.has(assetId)) continue
    seen.add(assetId)
    attachments.push({
      assetId,
      ...(typeof obj.name === 'string' && obj.name.trim() ? { name: obj.name.trim() } : {}),
      ...(typeof obj.mediaType === 'string' && obj.mediaType.trim() ? { mediaType: obj.mediaType.trim() } : {}),
      ...(typeof obj.size === 'number' && Number.isFinite(obj.size) && obj.size >= 0 ? { size: obj.size } : {}),
      ...(typeof obj.previewable === 'boolean' ? { previewable: obj.previewable } : {}),
    })
  }
  return attachments
}

type AttachmentUrl = (assetId: string, preview: boolean) => string
export type AttachmentActions = {
  resolveUrl: AttachmentUrl
  onPreview: (att: MessageAttachment) => void
}

const maxZipEntries = 100

function splitFilename(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot >= name.length - 1) return { stem: name, ext: '' }
  const ext = name.slice(dot)
  if (ext.length > 10 || !/^\.[a-z0-9]+$/i.test(ext)) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext }
}

function friendlyFileType(att: MessageAttachment): string | null {
  const mime = mediaTypeOf(att)
  const ext = splitFilename(att.name ?? '').ext.slice(1).toLowerCase()
  const preview = deliveredPreview(att)

  if (mime === 'image/png' || ext === 'png') return 'PNG'
  if (mime === 'image/jpeg' || ext === 'jpg' || ext === 'jpeg') return 'JPEG'
  if (mime === 'image/gif' || ext === 'gif') return 'GIF'
  if (mime === 'image/webp' || ext === 'webp') return 'WebP'
  if (mime === 'image/svg+xml' || ext === 'svg') return 'SVG'
  if (preview === 'model') return mime === 'model/stl' ? 'STL 模型' : 'GLB 模型'
  if (preview === 'markdown' || ext === 'md' || ext === 'markdown') return 'Markdown'
  if (preview === 'csv' || preview === 'tsv' || preview === 'json' || preview === 'jsonl') return preview.toUpperCase()
  if (preview === 'text' || ext === 'txt' || ext === 'log') return '纯文本'
  if (ext === 'zip') return 'ZIP 压缩包'
  if (mime === 'application/pdf' || ext === 'pdf') return 'PDF'
  if (ext) return ext.toUpperCase()
  if (preview === 'audio') return '音频'
  if (preview === 'video') return '视频'
  if (preview === 'code') return '代码'
  return null
}

function formatMeta(att: MessageAttachment, includeType = true): string | null {
  const parts: string[] = []
  if (includeType) {
    const kind = friendlyFileType(att)
    if (kind) parts.push(kind)
  }
  if (att.size !== undefined) parts.push(formatAttachmentSize(att.size))
  return parts.length ? parts.join(' · ') : null
}

function fileIconFor(att: MessageAttachment, preview: PreviewKind) {
  if (preview === 'model') return Box
  if (preview === 'archive') return FileArchive
  if (preview === 'audio') return FileAudio
  if (preview === 'video') return FileVideo
  if (preview === 'csv' || preview === 'tsv' || /\.xlsx?$/i.test(att.name ?? '')) return FileSpreadsheet
  if (preview === 'code' || preview === 'json' || preview === 'jsonl') return FileCode
  if (preview || /\.(?:md|markdown|txt|log|pdf|docx?)$/i.test(att.name ?? '')) return FileText
  return File
}

function DeliveredFileName({ name }: { name: string }) {
  const { stem, ext } = splitFilename(name)
  return (
    <span className="delivered-filename" title={name}>
      <span className="delivered-filename-stem"><bdi>{stem}</bdi></span>
      {ext ? <span className="delivered-filename-ext">{ext}</span> : null}
    </span>
  )
}

export function DeliveredFileLink({ attachment, label, resolveUrl, onPreview }: AttachmentActions & {
  attachment: MessageAttachment
  label: string
}) {
  const canPreviewPersonal = useCanPreviewPersonal()
  return deliveredPreview(attachment) || canPreviewPersonal(attachment) ? (
    <button type="button" className="markdown-file-link" onClick={() => onPreview(attachment)}>{label}</button>
  ) : (
    <a href={resolveUrl(attachment.assetId, false)} download={attachment.name}>{label}</a>
  )
}

function UserAttachmentItem({ attachment, resolveUrl, onPreview }: AttachmentActions & {
  attachment: MessageAttachment
}) {
  const { assetId, size } = attachment
  const name = attachment.name || assetId
  const [broken, setBroken] = useState(false)
  const preview = deliveredPreview(attachment)
  const canPreviewPersonal = useCanPreviewPersonal()
  if (preview === 'image' && !broken) {
    return (
      <Tooltip content={`查看大图：${name}`}>
        <button
          type="button"
          className="message-attachment-image-btn"
          aria-label={`预览图片 ${name}`}
          onClick={() => onPreview(attachment)}
        >
          <img
            className="message-attachment-thumb"
            src={resolveUrl(assetId, true)}
            alt={name}
            onError={() => setBroken(true)}
          />
        </button>
      </Tooltip>
    )
  }

  const downloadTip = `下载附件：${name}${size !== undefined ? `（${formatAttachmentSize(size)}）` : ''}`
  const Icon = fileIconFor(attachment, preview)
  const info = (
    <>
      <Icon size={14} aria-hidden="true" />
      <span className="message-attachment-file-name">{name}</span>
      {size !== undefined ? <span className="message-attachment-file-size">{formatAttachmentSize(size)}</span> : null}
    </>
  )
  if ((preview || canPreviewPersonal(attachment)) && !broken) {
    return (
      <span className="message-attachment-file">
        <button type="button" aria-label={`预览附件 ${name}`} onClick={() => onPreview(attachment)}>{info}</button>
        <Tooltip content={downloadTip}>
          <a href={resolveUrl(assetId, false)} download={name} aria-label={`下载附件 ${name}`}>
            <Download size={14} aria-hidden="true" />
          </a>
        </Tooltip>
      </span>
    )
  }
  return (
    <Tooltip content={downloadTip}>
      <a className="message-attachment-file" href={resolveUrl(assetId, false)} download={name}>
        {info}
        <Download size={12} aria-hidden="true" />
      </a>
    </Tooltip>
  )
}

function DeliveredMediaCard({ attachment, resolveUrl, onPreview, highlightedKey, compact, onBroken }: AttachmentActions & {
  attachment: MessageAttachment
  highlightedKey?: string | null
  compact: boolean
  onBroken: (assetId: string) => void
}) {
  const { assetId, size } = attachment
  const name = attachment.name || assetId
  const key = resourceActivityKey({ resourceKind: 'file', resourceId: assetId })
  const flash = key === highlightedKey ? ' is-flash' : ''
  const meta = formatMeta(attachment, true)
  const downloadTip = `下载原图：${name}${size !== undefined ? `（${formatAttachmentSize(size)}）` : ''}`

  return (
    <figure className={`delivered-media-card${flash}`} data-resource-key={key}>
      <button
        type="button"
        className="delivered-media-trigger"
        aria-label={`预览图片 ${name}`}
        onClick={() => onPreview(attachment)}
      >
        <img
          className="message-attachment-thumb delivered-media-img"
          src={resolveUrl(assetId, true)}
          alt={name}
          onError={() => onBroken(assetId)}
        />
      </button>
      <figcaption className="delivered-media-bar">
        <div className="delivered-media-info">
          <DeliveredFileName name={name} />
          {meta ? <span className="delivered-meta">{meta}</span> : null}
        </div>
        <div className="delivered-media-actions">
          <Tooltip content={downloadTip}>
            <a
              className="delivered-action-btn"
              href={resolveUrl(assetId, false)}
              download={name}
              aria-label={`下载图片 ${name}`}
            >
              <Download size={14} aria-hidden="true" />
              {!compact ? <span className="delivered-action-label">下载</span> : null}
            </a>
          </Tooltip>
        </div>
      </figcaption>
    </figure>
  )
}

function DeliveredFileRow({ attachment, resolveUrl, onPreview, highlightedKey }: AttachmentActions & {
  attachment: MessageAttachment
  highlightedKey?: string | null
}) {
  const { assetId, size } = attachment
  const name = attachment.name || assetId
  const key = resourceActivityKey({ resourceKind: 'file', resourceId: assetId })
  const flash = key === highlightedKey ? ' is-flash' : ''
  const preview = deliveredPreview(attachment)
  const canPreviewPersonal = useCanPreviewPersonal()
  const archive = preview === 'archive'
  const Icon = fileIconFor(attachment, preview)
  const meta = formatMeta(attachment, true)
  const downloadTip = `下载文件：${name}${size !== undefined ? `（${formatAttachmentSize(size)}）` : ''}`

  const info = (
    <>
      <span className="delivered-file-icon" aria-hidden="true">
        <Icon size={16} strokeWidth={1.75} />
      </span>
      <span className="delivered-file-info">
        <DeliveredFileName name={name} />
        {meta ? <span className="delivered-meta">{meta}</span> : null}
      </span>
    </>
  )

  if ((preview || canPreviewPersonal(attachment)) && preview !== 'image') {
    const previewAria = archive ? `预览压缩包 ${name}` : `预览文件 ${name}`
    const previewCue = archive ? '目录' : '预览'
    return (
      <div className={`delivered-file-row${flash}`} data-resource-key={key}>
        <button
          type="button"
          className="delivered-file-main"
          aria-label={previewAria}
          onClick={() => onPreview(attachment)}
        >
          {info}
          <span className="delivered-file-cue" aria-hidden="true">
            <Eye size={14} />
            <span className="delivered-action-label">{previewCue}</span>
          </span>
        </button>
        <div className="delivered-file-actions">
          {archive && /\.fsplugin\.zip$/i.test(name) && (
            <DeliveredPluginTrial attachment={attachment} url={resolveUrl(assetId, false)} />
          )}
          <Tooltip content={downloadTip}>
            <a
              className="delivered-action-btn"
              href={resolveUrl(assetId, false)}
              download={name}
              aria-label={`下载文件 ${name}`}
            >
              <Download size={14} aria-hidden="true" />
              <span className="delivered-action-label">下载</span>
            </a>
          </Tooltip>
        </div>
      </div>
    )
  }

  return (
    <div className={`delivered-file-row${flash}`} data-resource-key={key}>
      <a
        className="delivered-file-main"
        href={resolveUrl(assetId, false)}
        download={name}
        aria-label={`下载附件 ${name}`}
      >
        {info}
        <span className="delivered-file-cue is-download" aria-hidden="true">
          <Download size={14} />
          <span className="delivered-action-label">下载</span>
        </span>
      </a>
    </div>
  )
}

function DeliveredAttachments({ attachments, resolveUrl, onPreview, highlightedKey }: AttachmentActions & {
  attachments: readonly MessageAttachment[]
  highlightedKey?: string | null
}) {
  const [brokenIds, setBrokenIds] = useState<string[]>([])
  const brokenSet = new Set(brokenIds)

  const handleBroken = (assetId: string) => {
    setBrokenIds((prev) => (prev.includes(assetId) ? prev : [...prev, assetId]))
  }

  const media: MessageAttachment[] = []
  const files: MessageAttachment[] = []
  for (const att of attachments) {
    if (deliveredPreview(att) === 'image' && !brokenSet.has(att.assetId)) {
      media.push(att)
    } else {
      files.push(att)
    }
  }

  const mediaGridClass = media.length === 1
    ? 'delivered-media-grid is-single'
    : media.length === 3
      ? 'delivered-media-grid is-multi is-three'
      : 'delivered-media-grid is-multi'

  return (
    <div className="message-attachments is-delivered" aria-label="消息附件">
      {media.length ? (
        <div className={mediaGridClass}>
          {media.map((att, index) => (
            <DeliveredMediaCard
              key={att.assetId}
              attachment={att}
              resolveUrl={resolveUrl}
              onPreview={onPreview}
              highlightedKey={highlightedKey}
              compact={media.length > 1 && !(media.length === 3 && index === 0)}
              onBroken={handleBroken}
            />
          ))}
        </div>
      ) : null}
      {files.length ? (
        <div className="delivered-file-list">
          {files.map((att) => (
            <DeliveredFileRow
              key={att.assetId}
              attachment={att}
              resolveUrl={resolveUrl}
              onPreview={onPreview}
              highlightedKey={highlightedKey}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function MessageAttachments({ attachments, delivered, highlightedKey, resolveUrl, onPreview }: AttachmentActions & {
  attachments: readonly MessageAttachment[]
  delivered?: boolean
  highlightedKey?: string | null
}) {
  if (!attachments.length) return null
  if (delivered) {
    return (
      <DeliveredAttachments
        attachments={attachments}
        resolveUrl={resolveUrl}
        onPreview={onPreview}
        highlightedKey={highlightedKey}
      />
    )
  }
  return (
    <div className="message-attachments" aria-label="消息附件">
      {attachments.map((att) => (
        <UserAttachmentItem
          key={att.assetId}
          attachment={att}
          resolveUrl={resolveUrl}
          onPreview={onPreview}
        />
      ))}
    </div>
  )
}

function parseZipIndex(text: string): ZipIndex {
  const data = JSON.parse(text)
  if (!Array.isArray(data?.entries) || !Number.isSafeInteger(data.total) || data.total < data.entries.length ||
    typeof data.truncated !== 'boolean') throw new Error('压缩包目录无效')
  const entries = data.entries.slice(0, maxZipEntries).map((entry: Record<string, unknown>) => {
    if (typeof entry?.name !== 'string' || !entry.name || typeof entry.size !== 'number' ||
      !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error('压缩包条目无效')
    return { name: entry.name, size: entry.size }
  })
  return { entries, total: data.total, truncated: data.truncated || data.total > entries.length }
}

async function readPreview(url: string, kind: PreviewKind, signal: AbortSignal) {
  const archive = kind === 'archive'
  const bytes = await readPreviewBytes(url, signal, kind === 'svg' ? maxSvgBytes : maxTextBytes, archive ? zipIndexType : undefined)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text.includes('\0')) throw new Error('不支持二进制文件预览')
  return archive ? parseZipIndex(text) : text
}

function usePreviewContents(url: string, kind: PreviewKind, enabled: boolean) {
  const [result, setResult] = useState<{ url: string; kind: PreviewKind; content: string | ZipIndex | null }>()
  const loaded = result?.url === url && result.kind === kind
  useEffect(() => {
    if (!enabled || loaded) return
    const controller = new AbortController()
    const { signal } = controller
    readPreview(url, kind, signal).then(
      (content) => { if (!signal.aborted) setResult({ url, kind, content }) },
      () => { if (!signal.aborted) setResult({ url, kind, content: null }) },
    )
    return () => controller.abort()
  }, [url, kind, enabled, loaded])
  return loaded ? result.content : undefined
}

export function AttachmentPane({ title, children, actions, leadingAction, close }: {
  title: string
  children: ReactNode
  actions?: ReactNode
  leadingAction?: ReactNode
  close?: () => void
}) {
  return (
    <section className="attachment-preview-pane" aria-label={title}
      onKeyDown={close ? (event) => { if (event.key === 'Escape') close() } : undefined}>
      <header className="conversation-heading">
        <div className="conversation-title">
          {leadingAction && <div className="conversation-leading-action">{leadingAction}</div>}
          <h2 title={title}>{title}</h2>
        </div>
        {actions}
        {close && (
          <Button variant="quiet" className="icon-button" aria-label="关闭预览" onClick={close} autoFocus>
            <X size={16} />
          </Button>
        )}
      </header>
      {children}
    </section>
  )
}

export type AttachmentPreviewProps = {
  viewId?: string
  onViewChange?: (id: string) => void
  onOpenView?: (id: string) => void
  onPreviewSelection?: (selection: PreviewSelection | null) => void
  imageReview?: ImageReviewOverlay
  reviewBar?: ReactNode
  hideDownload?: boolean
  previewImage?: (source: string, name: string, signal: AbortSignal) => Promise<string>
  attachment: MessageAttachment
  resolveUrl: AttachmentUrl
  close?: () => void
  actions?: ReactNode
  leadingAction?: ReactNode
}

export function usePreviewView({ attachment, resolveUrl, viewId, onViewChange }: AttachmentPreviewProps) {
  const previewUrl = resolveUrl(attachment.assetId, true)
  const { kind: preview, plugins, ready } = previewCandidates(attachment)
  const loadingPlugins = usePersonalPlugins()?.loading
  const personal = usePersonalPreviewViews(attachment)
  const [local, setLocal] = useState<{ url: string; id?: string }>()
  const choice = viewId ?? (local?.url === previewUrl ? local.id : undefined)
  const pending = loadingPlugins && (!preview || choice?.startsWith('personal:'))
  // Pin a sole match once, or remember that an explicit choice is required.
  // Later changes to installed plugins must never grant access to a new one.
  const firstOpen = !preview && viewId === undefined && local?.url !== previewUrl && !pending
  const initial = firstOpen && personal.length ? (personal.length === 1 ? personal[0].id : 'choose') : undefined
  useEffect(() => {
    if (!firstOpen) return
    setLocal({ url: previewUrl, id: initial })
    if (initial) onViewChange?.(initial)
  }, [firstOpen, initial, onViewChange, previewUrl])
  const selected = personal.find(item => item.id === (choice ?? initial))
  const input = plugins[0]?.input
  const content = usePreviewContents(previewUrl, preview, !pending && !selected && (input === 'text' || input === 'archive'))
  const format = useMemo(() => typeof content === 'string' ? formatPreview(preview, content) : undefined, [preview, content])
  // A restored personal view doesn't read the document until a built-in is chosen.
  const builtins = selected && content === undefined ? plugins : ready(format)
  const builtin = pending || selected ? undefined : builtins.find(item => item.id === choice) ?? builtins[0]
  const views = [...builtins, ...personal]
  const active = builtin ?? selected
  return {
    previewUrl, preview, content, format, views, active, builtin, pending, choice,
    onViewChange: onViewChange ?? ((id: string) => setLocal({ url: previewUrl, id })),
  } as const
}

export function AttachmentPreview(props: AttachmentPreviewProps) {
  const view = usePreviewView(props)
  return <AttachmentViewer key={view.previewUrl} {...props} view={view} />
}

type ViewerProps = AttachmentPreviewProps & { view: ReturnType<typeof usePreviewView> }

function PreviewContent({ view, attachment, resolveUrl, imageReview, previewImage, onPreviewSelection, title }: ViewerProps & {
  title: string
}) {
  const { previewUrl, preview, active, builtin, content, format, pending, choice } = view
  if (pending) return <div className="attachment-preview-state" role="status">正在加载预览插件…</div>
  if (!active && choice?.startsWith('personal:')) {
    return <div className="attachment-preview-state is-error" role="alert">此插件已停用或版本已变更，请重新选择视图或下载文件。</div>
  }
  if (!active && view.views.length) {
    return <div className="attachment-preview-state" role="status">请选择预览视图。</div>
  }
  if (!active) return <PreviewError />
  if (!builtin) {
    return <PersonalPreviewRenderer key={active.id} viewId={active.id} attachment={attachment} url={resolveUrl(attachment.assetId, false)} />
  }
  if (builtin.input === 'preview' || builtin.input === 'download') {
    const Renderer = builtin.renderer
    const url = builtin.input === 'preview' ? previewUrl : resolveUrl(attachment.assetId, false)
    return <Renderer url={url} mime={mediaTypeOf(attachment)} alt={title} review={imageReview} />
  }
  if (content === undefined) {
    return <div className="attachment-preview-state"><span role="status">正在加载…</span></div>
  }
  if (builtin.input === 'archive' && content && typeof content !== 'string') {
    const Renderer = builtin.renderer
    return <Renderer content={content} />
  }
  if (builtin.input === 'text' && typeof content === 'string') {
    const Renderer = builtin.renderer
    const source = attachment.markdown?.sourceEventId
    return <Renderer source={content} language={previewLanguage(attachment, preview)} format={format} alt={title}
      review={imageReview} onSelection={onPreviewSelection} images={{
        resolveUrl, files: attachment.markdown?.images ?? [],
        load: source && previewImage ? (name, signal) => previewImage(source, name, signal) : undefined,
      }} />
  }
  return <PreviewError />
}

export function AttachmentViewer(props: ViewerProps) {
  const { attachment, resolveUrl, reviewBar, hideDownload, onOpenView, actions, leadingAction, close } = props
  const { assetId, name } = attachment
  const { preview, views, active, onViewChange } = props.view
  const image = preview === 'image'
  const title = name || (image ? '图片预览' : '文件预览')
  const meta = formatMeta(attachment, true)
  const other = active?.id === 'source'
    ? views.find(item => item.id !== 'source' && !item.id.startsWith('personal:'))
    : views.find(item => item.id === 'source')
  const picker = !props.view.pending && views.length > (active ? 1 : 0) && (
    <ChoicePicker compact align="end" className="attachment-view-picker" label="预览视图"
      value={active?.id ?? ''} placeholder="选择预览视图" onChange={onViewChange}
      options={views.map(({ id, label, icon: Icon }) => ({ value: id, label, icon: <Icon size={14} /> }))}
      footerAction={other && onOpenView ? {
        label: '在新分屏中查看' + other.label, onSelect: () => onOpenView(other.id),
      } : undefined} />
  )
  const download = !hideDownload && <a
    className="button button-sm button-quiet icon-button attachment-preview-download"
    aria-label={image ? '下载原图' : '下载文件'}
    title={image ? '下载原图' : '下载文件'}
    href={resolveUrl(assetId, false)}
    download={name || assetId}
  >
    <Download size={14} aria-hidden="true" />
  </a>

  return (
    <AttachmentPane title={title} leadingAction={leadingAction} close={close} actions={<>
      {!reviewBar && meta && <span className="attachment-preview-meta">{meta}</span>}
      {(picker || reviewBar || download) && <div className="attachment-preview-tools">{picker}{reviewBar}{download}</div>}
      {actions}
    </>}>
      <div className={'attachment-preview-stage' + (active ? ' is-' + active.layout : '')}>
        <PreviewContent {...props} title={title} />
      </div>
    </AttachmentPane>
  )
}
