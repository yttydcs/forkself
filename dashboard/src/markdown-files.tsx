import { useState } from 'react'
import type { Element, Root } from 'hast'
import { CloudDownload, LoaderCircle } from 'lucide-react'
import type { MessageAttachment } from './types'
import { deliveredPreview } from './attachment-preview'
import { Tooltip } from './ui'

export type RetrieveFile = (name: string) => Promise<MessageAttachment>

export function supportedFile(name: string) {
  return !name.startsWith('.') && !/[\p{Cc}\p{Bidi_Control}]/u.test(name) &&
    /\.(?:png|jpe?g|webp|gif|pdf|zip|docx|xlsx|pptx|md|markdown|mdx|txt|[ct]sv|jsonl?|ndjson|[mc]?js|jsx|tsx?|py|go|rs|java|c|cpp|hpp|h|css|html?|xml|sql|ya?ml|toml|log|sh|ps1|vue|ini|bash|rb|php|kt|swift|scss|less|mp3|wav|ogg|mp4|webm)$/i.test(name)
}

export function localDestination(value: string) {
  const raw = value.split('#', 1)[0]
  if (!raw || raw.includes('?')) return
  let path: string
  try {
    path = decodeURIComponent(raw.replace(/^file:\/\/\//i, '/'))
  } catch { return }
  if (path.includes('?') || (/^file:/i.test(raw) && path.includes('\\'))) return
  path = path.replaceAll('\\', '/')
  if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1)
  if (/^(?:[a-z]:)?\/\//i.test(path) || path.replace(/^[a-z]:\//i, '').includes(':')) return
  const parts = path.split('/')
  if (parts.some((part) => part === '..')) return
  return { path, name: parts.at(-1) }
}

// Match only the source reply's parsed links. Two paths with the same basename
// cannot be disambiguated by an attachment name, so leave both as local text.
export function linkDeliveredFiles({ files, allowDevice, imagesOnly }: {
  files: readonly MessageAttachment[]
  allowDevice?: boolean
  imagesOnly?: boolean
}) {
  return (tree: Root) => {
    const matches = new Map<string, { index: number; path?: string; nodes: Element[] }>()
    files.forEach(({ name, assetId }, index) => {
      if (!name) return
      const match = matches.get(name)
      if (!match) matches.set(name, { index, nodes: [] })
      else if (files[match.index]?.assetId !== assetId) match.index = -1
    })
    function visit(parent: Root | Element) {
      for (const node of parent.children) {
        if (node.type !== 'element' || node.tagName === 'blockquote') continue
        if (node.tagName !== 'a' && node.tagName !== 'img') {
          visit(node)
          continue
        }
        const key = node.tagName === 'a' ? 'href' : 'src'
        const value = node.properties[key]
        if (typeof value !== 'string') continue
        const destination = localDestination(value)
        if (!destination?.name) continue
        if (imagesOnly && (node.tagName !== 'img' || !/\.(?:png|jpe?g|webp|gif)$/i.test(destination.name))) continue
        let match = matches.get(destination.name)
        if (!match) {
          if (!allowDevice || !supportedFile(destination.name)) continue
          match = { index: -2, nodes: [] }
          matches.set(destination.name, match)
        }
        if (match.path && match.path !== destination.path) match.index = -1
        match.path = destination.path
        match.nodes.push(node)
        node.properties['data-local-file'] = true
        delete node.properties[key]
      }
    }
    visit(tree)
    for (const [name, { index, nodes }] of matches) {
      for (const node of nodes) {
        if (index >= 0) node.properties['data-file-index'] = index
        if (index === -2) node.properties['data-device-file'] = name
      }
    }
  }
}

type FileActions = {
  resolveUrl: (id: string, preview: boolean) => string
  onPreview?: (attachment: MessageAttachment) => void
  label?: string
}

export function InlineFileImage({ attachment, label, resolveUrl, onPreview }: FileActions & { attachment: MessageAttachment }) {
  const [failed, setFailed] = useState(false)
  const alt = label || attachment.name || '图片'
  if (failed || deliveredPreview(attachment) !== 'image') {
    return <a href={resolveUrl(attachment.assetId, false)} download={attachment.name}>下载 {alt}</a>
  }
  const image = <img className="markdown-preview-image" src={resolveUrl(attachment.assetId, true)} loading="lazy"
    referrerPolicy="no-referrer" alt={alt} onError={() => setFailed(true)} />
  return onPreview ? (
    <button type="button" className="markdown-image-link" onClick={() => onPreview(attachment)}>{image}</button>
  ) : image
}

export function DeviceFileLink({ name, retrieve, ...actions }: FileActions & {
  name: string
  retrieve: RetrieveFile
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [file, setFile] = useState<MessageAttachment>()
  const open = async () => {
    if (pending) return
    setError('')
    setPending(true)
    try {
      const saved = await retrieve(name)
      setFile(saved)
      if (deliveredPreview(saved)) actions.onPreview?.(saved)
    } catch (cause) {
      setError(cause instanceof Error && /[\u4e00-\u9fff]/.test(cause.message) ? cause.message : '无法获取文件，请确认原文件仍在设备上并重试。')
    } finally {
      setPending(false)
    }
  }
  if (file) {
    return deliveredPreview(file) && actions.onPreview
      ? <button type="button" className="markdown-file-link" onClick={() => actions.onPreview?.(file)}>{actions.label || name}</button>
      : <a href={actions.resolveUrl(file.assetId, false)} download={name}>下载 {name}</a>
  }
  const Icon = pending ? LoaderCircle : CloudDownload
  return (
    <>
      <Tooltip content="获取设备上的当前版本，保存到会话。能查看新消息的人也能查看此文件。">
        <button type="button" className="markdown-file-link markdown-device-file" onClick={open} disabled={pending}
          aria-label={`${pending ? '正在获取' : error ? '重试获取' : '从设备获取'} ${name}`} aria-busy={pending}>
          <Icon size={14} aria-hidden="true" />{name}
        </button>
      </Tooltip>
      {error && <span className="markdown-device-error" role="alert">{error}</span>}
    </>
  )
}
