import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DeviceInlineImage } from './device-inline-image'
import { zipIndexType } from './api'
import { ImageViewer, type ImageReviewOverlay } from './image-viewer'
import { InlineFileImage, linkDeliveredFiles } from './markdown-files'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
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
  Image as ImageIcon,
  X,
} from 'lucide-react'
import { deliveredPreview, formatPreview, isOfficeKind, maxFormattedChars, maxSvgBytes, maxTextBytes, mediaTypeOf, previewLanguage, readPreviewBytes, validAssetId, type PreviewKind, type PreviewLanguage } from './attachment-preview'
import { ChoicePicker } from './choice-picker'
import { previewViews } from './preview-views'
import type { PreviewSelection } from './web-preview'
import { SourceReview } from './source-review'
import { resourceActivityKey } from './chat-resource-card'
import { formatAttachmentSize } from './composer-helpers'
import { LazyBoundary, lazyRetryable } from './lazy-boundary'
import type { MessageAttachment } from './types'
import { Button, Tooltip } from './ui'
import './conversation-attachments.css'

export { deliveredPreview }

const AttachmentCodePreview = lazyRetryable(() => import('./attachment-code-preview'))
const AttachmentPdfPreview = lazyRetryable(() => import('./attachment-pdf-preview'))
const AttachmentOfficePreview = lazyRetryable(() => import('./attachment-office-preview'))
const ModelViewer = lazyRetryable(() => import('./model-viewer'))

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
  return deliveredPreview(attachment) ? (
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
  if (preview && !broken) {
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

  if (preview && preview !== 'image') {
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

type ZipIndex = { entries: { name: string; size: number }[]; total: number; truncated: boolean }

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

function usePreviewContents(url: string | undefined, kind: PreviewKind) {
  const [result, setResult] = useState<{ url: string; content: string | ZipIndex | null }>()
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    const { signal } = controller
    readPreview(url, kind, signal).then(
      (content) => { if (!signal.aborted) setResult({ url, content }) },
      () => { if (!signal.aborted) setResult({ url, content: null }) },
    )
    return () => controller.abort()
  }, [url, kind])
  return result?.url === url ? result?.content : undefined
}

type ReportImages = {
  resolveUrl: AttachmentUrl
  files: readonly MessageAttachment[]
  load?: (name: string, signal: AbortSignal) => Promise<string>
}
const ReportContext = createContext<ReportImages | null>(null)

// Only verified attachment URLs can become image sources. Markdown itself
// cannot request external sites or supply a device path to the API.
const reportComponents: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: function ReportImage({ alt, node }) {
    const ctx = useContext(ReportContext)
    const index = node?.properties['data-file-index']
    const name = node?.properties['data-device-file']
    const image = typeof index === 'number' && ctx?.files[index]
    if (ctx && image) return <InlineFileImage attachment={image} label={alt} resolveUrl={ctx.resolveUrl} />
    if (ctx?.load && typeof name === 'string') {
      return <DeviceInlineImage key={name} name={name} label={alt} load={ctx.load} />
    }
    return <span className="markdown-image"><ImageIcon size={14} aria-hidden="true" />{alt || '图片'}</span>
  },
  table: ({ children }) => <div className="markdown-table-scroll"><table>{children}</table></div>,
}
const reportPlugins = [remarkGfm]

function FileContents({ content, format, images, language, review }: {
  review?: ImageReviewOverlay
  language?: PreviewLanguage
  images: ReportImages
  content: string | ZipIndex | null | undefined
  format: ReturnType<typeof formatPreview>
}) {
  if (content === null) {
    return (
      <div className="attachment-preview-state is-error">
        <span role="alert">无法预览此文件，请尝试下载。</span>
      </div>
    )
  }
  if (content === undefined) {
    return (
      <div className="attachment-preview-state">
        <span role="status">正在加载…</span>
      </div>
    )
  }
  if (typeof content === 'string') {
    if (format?.markdown) {
      return (
        <article className="attachment-preview-report message-markdown" aria-label="报告预览">
          <ReportContext.Provider value={images}>
            <Markdown skipHtml remarkPlugins={reportPlugins} components={reportComponents}
              rehypePlugins={[[linkDeliveredFiles, { files: images.files, imagesOnly: true, allowDevice: !!images.load }]]}
              urlTransform={() => ''}>{content}</Markdown>
          </ReportContext.Provider>
        </article>
      )
    }
    if (format?.table) {
      const { rows, truncated } = format.table
      return (
        <>
          {truncated && <div className="attachment-preview-notice">仅显示部分表格，查看原文可读完整内容。</div>}
          <table className="attachment-preview-table" aria-label="表格预览">
            <thead><tr>{rows[0].map((cell, i) => <th key={i} scope="col">{cell}</th>)}</tr></thead>
            <tbody>
              {rows.slice(1).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}
            </tbody>
          </table>
        </>
      )
    }
    const source = format?.formatted ?? content
    const plain = <pre className="attachment-preview-text">{source || '文件内容为空'}</pre>
    return (
      <>
        {format?.notice && <div className="attachment-preview-notice" role="status">{format.notice}</div>}
        <SourceReview review={review} source={source}>
          {language && source && source.length <= maxFormattedChars ? (
            <LazyBoundary label="代码高亮" compact fallback={plain}>
              <AttachmentCodePreview language={language} source={source} />
            </LazyBoundary>
          ) : plain}
        </SourceReview>
      </>
    )
  }
  return (
    <div className="attachment-archive-index">
      <div className="attachment-archive-summary">
        <span className="attachment-preview-meta">
          共 {content.total} 项{content.truncated ? `，仅显示前 ${content.entries.length} 项` : ''}
        </span>
      </div>
      <ul aria-label="压缩包目录">
        {content.entries.map((entry, index) => (
          <li key={index}>
            <bdi>{entry.name}</bdi>
            <span className="attachment-preview-meta">{formatAttachmentSize(entry.size)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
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
  const preview = deliveredPreview(attachment)
  const [local, setLocal] = useState<{ url: string; id: string }>()
  const choice = viewId ?? (local?.url === previewUrl ? local.id : undefined)
  const isDocument = !!preview && !['image', 'audio', 'video', 'model'].includes(preview)
  const content = usePreviewContents(isDocument && preview !== 'pdf' && !isOfficeKind(preview) ? previewUrl : undefined, preview)
  const format = useMemo(() => typeof content === 'string' ? formatPreview(preview, content) : undefined, [preview, content])
  const views = previewViews(attachment, format)
  const active = views.find(item => item.id === choice) ?? views[0]
  return {
    previewUrl, preview, isDocument, content, format, views, active,
    onViewChange: onViewChange ?? ((id: string) => setLocal({ url: previewUrl, id })),
  } as const
}

export function AttachmentPreview(props: AttachmentPreviewProps) {
  const view = usePreviewView(props)
  return <AttachmentViewer key={view.previewUrl} {...props} view={view} />
}

export function AttachmentViewer(props: AttachmentPreviewProps & { view: ReturnType<typeof usePreviewView> }) {
  const { attachment, resolveUrl, previewImage, imageReview, reviewBar, hideDownload,
    onOpenView, onPreviewSelection, actions, leadingAction, close } = props
  const { assetId, name } = attachment
  const [broken, setBroken] = useState(false)
  const { previewUrl, preview, isDocument, content, format, views, active, onViewChange } = props.view
  const Renderer = active?.renderer
  const source = attachment.markdown?.sourceEventId
  const images: ReportImages = {
    resolveUrl, files: attachment.markdown?.images ?? [],
    load: source && previewImage ? (name, signal) => previewImage(source, name, signal) : undefined,
  }
  const image = preview === 'image'
  const Media = preview === 'audio' || preview === 'video' ? preview : undefined
  const title = name || (image ? '图片预览' : '文件预览')
  const office = isOfficeKind(preview)
  const meta = formatMeta(attachment, true)
  const other = active?.id === 'source' ? views[0] : views.find(item => item.id === 'source')
  const picker = views.length > 1 && (
    <ChoicePicker compact align="end" className="attachment-view-picker" label="预览视图"
      value={active.id} onChange={onViewChange}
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
        {office ? (
          <LazyBoundary label="文档预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载文档…</div>}>
            <AttachmentOfficePreview url={resolveUrl(assetId, false)} kind={preview} mime={mediaTypeOf(attachment)} />
          </LazyBoundary>
        ) : preview === 'pdf' ? (
          <LazyBoundary label="PDF 预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载 PDF…</div>}>
            <AttachmentPdfPreview url={previewUrl} />
          </LazyBoundary>
        ) : preview === 'model' ? (
          <LazyBoundary label="3D 模型预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载模型…</div>}>
            <ModelViewer src={previewUrl} mime={mediaTypeOf(attachment)} alt={title} review={imageReview} />
          </LazyBoundary>
        ) : Renderer && typeof content === 'string' ? (
          <Renderer source={content} format={format} alt={title} review={imageReview} onSelection={onPreviewSelection} />
        ) : isDocument ? (
          <FileContents content={content} language={previewLanguage(attachment, preview)}
            format={active?.id === 'source' && !format?.notice ? undefined : format}
            review={active?.id === 'source' ? imageReview : undefined} images={images} />
        ) : broken || !preview ? (
          <div className="attachment-preview-state is-error">
            <span role="alert">{image ? '无法预览此图片，请尝试下载。' : '无法预览此文件，请尝试下载。'}</span>
          </div>
        ) : Media ? (
          <Media className="attachment-preview-media" aria-label={title} src={previewUrl}
            controls preload="metadata" playsInline onError={() => setBroken(true)} />
        ) : (
          <ImageViewer src={previewUrl} alt={title} onError={() => setBroken(true)} review={imageReview} />
        )}
      </div>
    </AttachmentPane>
  )
}
