import { useEffect, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Download,
  Eye,
  File,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { resourceActivityKey } from './chat-resource-card'
import { formatAttachmentSize } from './composer-helpers'
import type { MessageAttachment } from './types'
import { Button, Tooltip } from './ui'
import './conversation-attachments.css'

export function parseEventAttachments(value: unknown): MessageAttachment[] {
  if (!Array.isArray(value)) return []
  const attachments: MessageAttachment[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    if (typeof obj.assetId !== 'string' || !obj.assetId.trim()) continue
    const assetId = obj.assetId.trim()
    if (!/^[\w.-]{1,128}$/.test(assetId) || assetId === '.' || assetId === '..' || seen.has(assetId)) continue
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

const maxPreviewBytes = 1 << 20
const zipIndexType = 'application/vnd.forkself.zip-index+json'
const maxZipEntries = 100
const rasterTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function mediaTypeOf(att: MessageAttachment) {
  return att.mediaType?.split(';', 1)[0].trim().toLowerCase() ?? ''
}

function isReport(att: MessageAttachment) {
  return /^(?:text\/(?:plain|markdown|x-markdown|csv)|application\/json)$/.test(mediaTypeOf(att))
}

function isZip(att: MessageAttachment) {
  return mediaTypeOf(att) === 'application/zip' && /\.zip$/i.test(att.name ?? '')
}

export function deliveredPreview(att: MessageAttachment) {
  if (att.previewable && rasterTypes.has(mediaTypeOf(att))) return 'image'
  if (isReport(att) && att.size !== undefined && att.size <= maxPreviewBytes) return 'report'
  if (isZip(att)) return 'archive'
}

function splitFilename(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot >= name.length - 1) return { stem: name, ext: '' }
  const ext = name.slice(dot)
  if (ext.length > 10 || !/^\.[a-z0-9]+$/i.test(ext)) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext }
}

function isMarkdown(att: MessageAttachment) {
  return /^text\/(?:x-)?markdown$/.test(mediaTypeOf(att)) || /\.(md|markdown)$/i.test(att.name ?? '')
}

function friendlyFileType(att: MessageAttachment): string | null {
  const mime = mediaTypeOf(att)
  const ext = splitFilename(att.name ?? '').ext.slice(1).toLowerCase()

  if (mime === 'image/png' || ext === 'png') return 'PNG'
  if (mime === 'image/jpeg' || ext === 'jpg' || ext === 'jpeg') return 'JPEG'
  if (mime === 'image/gif' || ext === 'gif') return 'GIF'
  if (mime === 'image/webp' || ext === 'webp') return 'WebP'
  if (mime === 'image/svg+xml' || ext === 'svg') return 'SVG'
  if (isMarkdown(att)) return 'Markdown'
  if (mime === 'text/csv' || ext === 'csv') return 'CSV'
  if (mime === 'application/json' || ext === 'json') return 'JSON'
  if (mime === 'text/plain' || ext === 'txt' || ext === 'log') return '纯文本'
  if (isZip(att) || ext === 'zip') return 'ZIP 压缩包'
  if (mime === 'application/pdf' || ext === 'pdf') return 'PDF'
  if (ext && /^[a-z0-9]{1,5}$/.test(ext)) return ext.toUpperCase()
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

function fileIconFor(att: MessageAttachment, archive: boolean) {
  if (archive) return FileArchive
  const mime = mediaTypeOf(att)
  const ext = splitFilename(att.name ?? '').ext.slice(1).toLowerCase()
  if (mime === 'text/csv' || ext === 'csv' || ext === 'tsv' || ext === 'xls' || ext === 'xlsx') {
    return FileSpreadsheet
  }
  if (
    mime === 'application/json' ||
    /^(?:json|ya?ml|xml|html|css|js|jsx|ts|tsx|py|sql|sh)$/.test(ext)
  ) {
    return FileCode
  }
  if (isReport(att) || /^(?:md|markdown|txt|log|pdf|doc|docx)$/.test(ext)) {
    return FileText
  }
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
  const image = attachment.previewable || mediaTypeOf(attachment).startsWith('image/')
  if (image && !broken) {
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
  return (
    <Tooltip content={downloadTip}>
      <a className="message-attachment-file" href={resolveUrl(assetId, false)} download={name}>
        <FileText size={14} aria-hidden="true" />
        <span className="message-attachment-file-name">{name}</span>
        {size !== undefined ? <span className="message-attachment-file-size">{formatAttachmentSize(size)}</span> : null}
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
  const report = preview === 'report'
  const archive = preview === 'archive'
  const Icon = fileIconFor(attachment, archive)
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

  if (report || archive) {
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

async function readPreview(url: string, archive: boolean, signal: AbortSignal) {
  const response = await fetch(url, {
    method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store', signal,
    headers: archive ? { Accept: zipIndexType } : undefined,
  })
  if (!response.ok || !response.body) throw new Error('无法读取文件')
  if (archive && response.headers.get('Content-Type')?.split(';', 1)[0].trim() !== zipIndexType) {
    await response.body.cancel()
    throw new Error('不支持压缩包目录预览')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        text += decoder.decode()
        return archive ? parseZipIndex(text) : text
      }
      bytes += value.byteLength
      if (bytes > maxPreviewBytes) throw new Error('超出预览大小限制')
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}

function usePreviewContents(url: string | undefined, archive: boolean) {
  const [result, setResult] = useState<{ url: string; content: string | ZipIndex | null }>()
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    const { signal } = controller
    readPreview(url, archive, signal).then(
      (content) => { if (!signal.aborted) setResult({ url, content }) },
      () => { if (!signal.aborted) setResult({ url, content: null }) },
    )
    return () => controller.abort()
  }, [url, archive])
  return result?.url === url ? result?.content : undefined
}

// Reports are inert. A nested link cannot grant access to a local path,
// render active HTML or make requests on behalf of a viewer.
const reportComponents: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: ({ alt }) => <span className="markdown-image"><ImageIcon size={14} aria-hidden="true" />{alt || '图片'}</span>,
  table: ({ children }) => <div className="markdown-table-scroll"><table>{children}</table></div>,
}
const reportPlugins = [remarkGfm]

function FileContents({ content, formatted }: { content: string | ZipIndex | null | undefined; formatted: boolean }) {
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
    if (formatted) {
      return (
        <article className="attachment-preview-report message-markdown" aria-label="报告预览">
          <Markdown skipHtml remarkPlugins={reportPlugins} components={reportComponents} urlTransform={() => ''}>{content}</Markdown>
        </article>
      )
    }
    return <pre className="attachment-preview-text">{content || '文件内容为空'}</pre>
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

export function AttachmentPreview({ attachment, resolveUrl, ...pane }: {
  attachment: MessageAttachment
  resolveUrl: AttachmentUrl
  close?: () => void
  actions?: ReactNode
  leadingAction?: ReactNode
}) {
  const { assetId, name } = attachment
  const [broken, setBroken] = useState(false)
  const [actualSize, setActualSize] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const toggleZoom = () => setActualSize((value) => !value)
  const zoomLabel = actualSize ? '适应窗口' : '查看原始大小'
  const archive = isZip(attachment)
  const isDocument = archive || isReport(attachment)
  const title = name || (isDocument ? '文件预览' : '图片预览')
  const previewUrl = resolveUrl(assetId, true)
  const content = usePreviewContents(isDocument ? previewUrl : undefined, archive)
  const canFormat = isMarkdown(attachment) && typeof content === 'string' && content.length <= 128 * 1024 && !!content.trim()
  const meta = formatMeta(attachment, true)

  return (
    <AttachmentPane title={title} {...pane}>
      <div
        className={`attachment-preview-stage${isDocument ? ' is-document' : ''}${actualSize ? ' is-actual-size' : ''}`}
      >
        {isDocument ? (
          <FileContents content={content} formatted={canFormat && !showSource} />
        ) : broken ? (
          <div className="attachment-preview-state is-error">
            <span role="alert">无法预览此图片，请尝试下载。</span>
          </div>
        ) : (
          <Tooltip content={zoomLabel}>
            <button
              type="button"
              className="attachment-preview-zoom"
              aria-label={zoomLabel}
              aria-pressed={actualSize}
              onClick={toggleZoom}
            >
              <img
                className="attachment-preview-full"
                src={previewUrl}
                alt={title}
                onError={() => setBroken(true)}
              />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="attachment-preview-actions">
        {meta ? <span className="attachment-preview-meta">{meta}</span> : null}
        <div className="attachment-preview-actions-group">
          {canFormat ? (
            <button type="button" className="button button-quiet button-sm" onClick={() => setShowSource((value) => !value)}>
              {showSource ? '查看排版' : '查看原文'}
            </button>
          ) : null}
          {!isDocument && !broken ? (
            <button
              type="button"
              className="button button-quiet button-sm"
              aria-label="原始大小"
              aria-pressed={actualSize}
              onClick={toggleZoom}
            >
              {actualSize ? <ZoomOut size={14} aria-hidden="true" /> : <ZoomIn size={14} aria-hidden="true" />}
              <span>{actualSize ? '适应窗口' : '原始大小'}</span>
            </button>
          ) : null}
          <a
            className="button button-default button-sm attachment-preview-download"
            href={resolveUrl(assetId, false)}
            download={name || assetId}
          >
            <Download size={14} aria-hidden="true" />
            <span>{isDocument ? '下载文件' : '下载原图'}</span>
          </a>
        </div>
      </div>
    </AttachmentPane>
  )
}
