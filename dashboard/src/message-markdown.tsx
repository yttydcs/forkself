import { createContext, memo, useContext, useMemo, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { BookOpen, Check, Copy, FileCode, FileCode2, FileText, Folder, Globe, HardDrive, Image as ImageIcon, Table2 } from 'lucide-react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import type { Components, ExtraProps, Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Element, Root, RootContent, Text } from 'hast'
import type { MessageAttachment, MessageReference, ResourceActivityData, ResourceActivityKind, Token } from './types'
import { DeliveredFileLink, type AttachmentActions } from './conversation-attachments'
import { DeviceInlineImage } from './device-inline-image'
import { ReviewSnapshotButton, reviewSnapshotSource, type ReviewSnapshotTarget } from './review-snapshot'
import { DeviceFileLink, InlineFileImage, linkDeliveredFiles, localDestination, supportedFile, type RetrieveFile } from './markdown-files'
import { parseResourceUri, resourceActivityActionTip } from './chat-resource-card'
import { segmentReferenceHighlights } from './composer-helpers'
import { DeviceIcon } from './device-icon'
import { HarnessIcon } from './harness-icon'
import { MachineIcon } from './machine-icon'
import { Button, Tooltip } from './ui'
import { MermaidBlock } from './mermaid-block'
import { useStreamingRanges } from './streaming-text'
import type { StreamingRange } from './streaming-text'
import './message-markdown.css'

const remarkPlugins = [remarkGfm]

type ReplyDelivery = AttachmentActions & {
  files: readonly MessageAttachment[]
  retrieve?: RetrieveFile
  previewImage?: (name: string, signal: AbortSignal) => Promise<string>
}

const devicePath = /^(?:file:|[a-z]:(?:[\\/]|%5c)(?![\\/]))/i

function safeUrl(value: string, _key: string, node: Element): string {
  const local = localDestination(value)
  if (devicePath.test(value.trim()) || (local?.name && supportedFile(local.name))) {
    node.properties['data-local-file'] = true
    return ''
  }
  if (parseResourceUri(value)) return value.trim()
  const transformed = defaultUrlTransform(value)
  return /^(?:https?:|mailto:)/i.test(transformed) || !/^[a-z][a-z\d+.-]*:/i.test(transformed) ? transformed : ''
}

// Run after attachment matching. Matched and ambiguous files no longer have
// an href. Keep only a display flag, never the original destination.
function markDevicePaths() {
  return (tree: Root) => {
    const paths = new Map<string, { path: string; nodes: Element[] } | null>()
    function visit(parent: Root | Element) {
      for (const node of parent.children) {
        if (node.type !== 'element' || node.tagName === 'blockquote') continue
        if (node.tagName !== 'a') { visit(node); continue }
        const href = node.properties.href
        if (typeof href !== 'string' || !devicePath.test(href)) continue
        const local = localDestination(href)
        if (!local || /[\p{Cc}\p{Bidi_Control}]/u.test(local.path)) continue
        const name = local.path.replace(/\/+$/, '').split('/').at(-1)
        if (!name || name.includes('.') || name.includes(':')) continue
        const match = paths.get(name)
        if (match === undefined) paths.set(name, { path: local.path, nodes: [node] })
        else if (match?.path === local.path) match.nodes.push(node)
        else paths.set(name, null)
      }
    }
    visit(tree)
    for (const match of paths.values()) {
      if (match) for (const node of match.nodes) node.properties['data-local-path'] = true
    }
  }
}

function nodeText(node: RootContent): string {
  if (node.type === 'text') return node.value
  return 'children' in node ? node.children.map(nodeText).join('') : ''
}

function MarkdownCodeBlock({ children, node }: ComponentProps<'pre'> & ExtraProps) {
  const code = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code')
  const source = code ? nodeText(code) : ''
  const classes = code?.properties.className
  const language = (Array.isArray(classes) ? classes : []).find((value) => typeof value === 'string' && value.startsWith('language-'))?.toString().slice(9)
  const [copied, setCopied] = useState<{ source: string; result: 'success' | 'error' } | null>(null)
  if (language?.toLowerCase() === 'mermaid') {
    return <MermaidBlock source={source}>{children}</MermaidBlock>
  }
  const result = copied?.source === source ? copied.result : undefined
  async function copy() {
    try { await navigator.clipboard.writeText(source); setCopied({ source, result: 'success' }) }
    catch { setCopied({ source, result: 'error' }) }
  }
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-heading">
        <span>{language || '代码'}</span>
        <Tooltip content={result === 'success' ? '已复制' : '复制代码'}>
          <button type="button" onClick={() => void copy()} aria-label={result === 'success' ? '代码已复制' : '复制代码'}>
            {result === 'success' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          </button>
        </Tooltip>
      </div>
      <pre tabIndex={0}>{children}</pre>
      {result === 'error' ? <span className="markdown-copy-feedback" role="status">复制失败，请选中代码手动复制。</span> : null}
    </div>
  )
}

function ResourceInlineIcon({ kind }: { kind: ResourceActivityKind }) {
  if (kind === 'table') return <Table2 size={12} aria-hidden="true" />
  if (kind === 'memory') return <BookOpen size={12} aria-hidden="true" />
  if (kind === 'script' || kind === 'script_run') return <FileCode2 size={12} aria-hidden="true" />
  if (kind === 'drive_file') return <HardDrive size={12} aria-hidden="true" />
  if (kind === 'session') return <HarnessIcon harness={{ id: 'codex' }} size={12} />
  return <FileText size={12} aria-hidden="true" />
}

// Focusing a split pane on pointer-down can replace the callbacks before click.
// Keep the link component types stable so the pressed DOM node survives.
const MarkdownLinkContext = createContext<{
  readOnly: boolean
  onOpenResource?: (item: ResourceActivityData) => void
  onOpenReference?: (ref: MessageReference) => void
  referencesByKey?: ReadonlyMap<string, MessageReference>
  delivery?: ReplyDelivery
  snapshot?: ReviewSnapshotTarget
}>({ readOnly: true })

function MarkdownLink({ href, node, title, children }: {
  href?: string
  node?: Element
  title?: string
  children?: ReactNode
}) {
  const { readOnly, onOpenResource, delivery, snapshot } = useContext(MarkdownLinkContext)
  if (node?.properties['data-local-file']) {
    const label = node.tagName === 'img' ? String(node.properties.alt ?? '') : nodeText(node)
    const name = label.trim().split(/[\\/]/).at(-1)
    const index = node.properties['data-file-index']
    const file = typeof index === 'number' ? delivery?.files[index] : undefined
    const deviceFile = node.properties['data-device-file']
    if (delivery && file) {
      if (node.tagName === 'img' && file.previewable) {
        return <InlineFileImage attachment={file} label={name} resolveUrl={delivery.resolveUrl} onPreview={delivery.onPreview} />
      }
      return <DeliveredFileLink attachment={file} label={name || file.name || '查看文件'} resolveUrl={delivery.resolveUrl} onPreview={delivery.onPreview} />
    }
    if (!readOnly && delivery && typeof deviceFile === 'string') {
      if (node.tagName === 'img' && delivery.previewImage && /\.(png|jpe?g|webp|gif)$/i.test(deviceFile)) {
        return <DeviceInlineImage key={deviceFile} name={deviceFile} label={name} load={delivery.previewImage} />
      }
      if (delivery.retrieve) {
        return <DeviceFileLink key={deviceFile} name={deviceFile} retrieve={delivery.retrieve} label={name}
          resolveUrl={delivery.resolveUrl} onPreview={delivery.onPreview} />
      }
    }
    if (name && node.properties['data-local-path']) {
      return (
        <Tooltip content="执行设备上的路径，未作为附件提供">
          <span className="markdown-local-path" tabIndex={0}>{name}</span>
        </Tooltip>
      )
    }
    return <span>{name || '本地文件'} <small className="markdown-local-file">仅在执行设备上</small></span>
  }
  if (!href) return <span>{children}</span>
  const parsedResource = parseResourceUri(href)
  if (parsedResource) {
    const labelText = typeof children === 'string' && children.trim() ? children.trim() : parsedResource.id
    const item: ResourceActivityData = {
      resourceKind: parsedResource.kind,
      action: 'found',
      resourceId: parsedResource.id,
      title: labelText,
    }
    if (readOnly || !onOpenResource) {
      return (
        <span className="message-inline-ref">
          <ResourceInlineIcon kind={parsedResource.kind} />
          <span>{children}</span>
        </span>
      )
    }
    return (
      <Tooltip content={resourceActivityActionTip(item)}>
        <button
          type="button"
          className="message-inline-ref"
          onClick={() => onOpenResource(item)}
        >
          <ResourceInlineIcon kind={parsedResource.kind} />
          <span>{children}</span>
        </button>
      </Tooltip>
    )
  }
  const link = <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
  const labeledLink = title ? <Tooltip content={title}>{link}</Tooltip> : link
  if (!snapshot || node?.tagName !== 'a') return labeledLink
  const source = reviewSnapshotSource(href)
  if (!source) return labeledLink
  const preview = snapshot.onOpenWebsite && source.origin !== window.location.origin && source.origin !== snapshot.api.origin
  return <>
    {labeledLink}
    {preview && <Button variant="quiet" size="sm" className="review-snapshot-inline"
      aria-label="在工作台预览并标注网页" title="在工作台预览并标注网页"
      onClick={event => { event.stopPropagation(); snapshot.onOpenWebsite?.(source.href) }}>
      <Globe size={14} aria-hidden />
    </Button>}
    <ReviewSnapshotButton {...snapshot} inline sourceUrl={href} />
  </>
}

function InlineRefIcon({ item }: { item: MessageReference }) {
  if (item.kind === 'drive_file') return <HardDrive size={12} aria-hidden="true" />
  if (item.kind === 'file') {
    return item.sublabel === 'dir'
      ? <Folder size={12} aria-hidden="true" />
      : <FileCode size={12} aria-hidden="true" />
  }
  if (item.kind === 'session') return <HarnessIcon harness={{ id: item.sublabel || 'codex' }} size={12} />
  if (item.kind === 'memory') return <BookOpen size={12} aria-hidden="true" />
  if (item.kind === 'table') return <Table2 size={12} aria-hidden="true" />
  if (item.kind === 'device') return <DeviceIcon type="other" size={12} />
  return <MachineIcon os={item.sublabel ?? ''} size={12} />
}

const inlineRefHint: Record<MessageReference['kind'], string> = {
  file: '点击复制相对路径',
  drive_file: '打开云盘空间查看',
  session: '在右侧分屏打开会话',
  memory: '查看记忆',
  table: '查看数据表格',
  device: '查看设备',
  machine: '查看机器',
}

function MarkdownReference({ refKey, children }: { refKey: string; children?: ReactNode }) {
  const { referencesByKey, onOpenReference } = useContext(MarkdownLinkContext)
  const item = referencesByKey?.get(refKey)
  if (!item) return <span>{children}</span>
  const tip = item.kind === 'file'
    ? `${item.label ?? item.id} · ${inlineRefHint.file}`
    : item.sublabel
      ? `${item.label ?? item.id} · ${item.sublabel}`
      : inlineRefHint[item.kind]
  return (
    <Tooltip content={tip}>
      <button type="button" className="message-inline-ref" onClick={() => onOpenReference?.(item)}>
        <InlineRefIcon item={item} />
        <span>{item.label ?? item.id}</span>
      </button>
    </Tooltip>
  )
}

// Agent output must not silently request arbitrary remote images or tracking URLs.
function MarkdownImage({ src, alt, node }: ComponentProps<'img'> & ExtraProps) {
  if (node?.properties['data-file-index'] !== undefined || node?.properties['data-device-file']) {
    return <MarkdownLink node={node}>{alt || '查看图片'}</MarkdownLink>
  }
  return (
    <span className="markdown-image">
      <ImageIcon size={14} aria-hidden="true" />
      <MarkdownLink node={node} href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</MarkdownLink>
    </span>
  )
}

const baseComponents: Components = {
  pre: MarkdownCodeBlock,
  a: MarkdownLink,
  img: MarkdownImage,
  table: ({ children }) => <div className="markdown-table-scroll" tabIndex={0} role="region" aria-label="表格"><table>{children}</table></div>,
  span: ({ children, className, node }) => {
    const refKey = node?.properties['data-ref-key']
    if (typeof refKey === 'string') return <MarkdownReference refKey={refKey}>{children}</MarkdownReference>
    const id = node?.properties['data-stream-id']
    return <span key={id?.toString()} className={className} data-stream-id={id}>{children}</span>
  },
}

type InlineMentions = {
  references?: readonly MessageReference[]
  skills?: ReadonlyMap<string, Token>
}

function inlineReferencesPlugin({ references = [], skills }: InlineMentions) {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      if (parent.type === 'element' && ['code', 'pre', 'a'].includes(parent.tagName)) return
      parent.children = parent.children.flatMap((node): RootContent[] => {
        if (node.type === 'element') {
          visit(node)
          return [node]
        }
        if (node.type !== 'text') return [node]
        const segs = segmentReferenceHighlights(node.value, references, skills)
        if (!segs.some((seg) => seg.highlighted)) return [node]
        return segs.map((seg): RootContent => {
          if (!seg.ref && !seg.skill) return { type: 'text', value: seg.text }
          return {
            type: 'element',
            tagName: 'span',
            properties: seg.ref
              ? { 'data-ref-key': `${seg.ref.kind}:${seg.ref.id}` }
              : { className: ['message-inline-skill'] },
            children: [{ type: 'text', value: seg.text }],
          }
        })
      }) as typeof parent.children
    }
    visit(tree)
  }
}

type AnimationOptions = { source: string; ranges: readonly StreamingRange[] }

function textStart(node: Text, parent: Root | Element, source: string): number | undefined {
  const offset = node.position?.start.offset
  if (offset !== undefined && source.slice(offset, offset + node.value.length) === node.value) return offset
  // Fenced-code text has no own position. The parser may add one terminal newline.
  if (parent.type !== 'element' || parent.tagName !== 'code' || parent.position?.start.offset === undefined) return undefined
  const start = parent.position.start.offset
  const raw = source.slice(start, parent.position.end.offset)
  const bodyStart = /^ {0,3}(?:`{3,}|~{3,})/.test(raw) ? raw.indexOf('\n') + 1 : 0
  const body = node.value.endsWith('\n') ? node.value.slice(0, -1) : node.value
  return body && raw.slice(bodyStart).startsWith(body) ? start + bodyStart : undefined
}

function animateAppendedText({ source, ranges }: AnimationOptions) {
  return (tree: Root) => {
    const latestId = ranges.at(-1)?.id
    function visit(parent: Root | Element) {
      parent.children = parent.children.flatMap((node): RootContent[] => {
        if (node.type === 'element') { visit(node); return [node] }
        if (node.type !== 'text') return [node]
        const offset = textStart(node, parent, source)
        if (offset === undefined) return [node]
        const parts: RootContent[] = []
        let cursor = 0
        for (const range of ranges) {
          const from = Math.max(0, range.start - offset)
          const to = Math.min(node.value.length, range.end - offset)
          if (from >= to) continue
          if (from > cursor) parts.push({ type: 'text', value: node.value.slice(cursor, from) })
          parts.push({
            type: 'element', tagName: 'span',
            properties: { className: range.id === latestId ? ['streaming-text-part', 'streaming-text-chunk'] : ['streaming-text-part'], 'data-stream-id': range.id },
            children: [{ type: 'text', value: node.value.slice(from, to) }],
          })
          cursor = to
        }
        if (!parts.length) return [node]
        if (cursor < node.value.length) parts.push({ type: 'text', value: node.value.slice(cursor) })
        return parts
      }) as typeof parent.children
    }
    visit(tree)
  }
}

type MarkdownBodyProps = {
  text: string
  active: boolean
  historyReady: boolean
  files: readonly MessageAttachment[]
  canRetrieve: boolean
  allowDevice: boolean
  references: readonly MessageReference[]
  skills?: ReadonlyMap<string, Token>
}

// The transcript rebuilds arrays as messages arrive. Only the ordered names
// and IDs affect link matching. Actions and preview data stay live via context.
function sameMarkdownBody(prev: MarkdownBodyProps, next: MarkdownBodyProps) {
  return prev.text === next.text && prev.active === next.active && prev.historyReady === next.historyReady &&
    prev.canRetrieve === next.canRetrieve && prev.allowDevice === next.allowDevice && prev.skills === next.skills &&
    prev.files.length === next.files.length && prev.files.every((file, i) =>
      file.assetId === next.files[i].assetId && file.name === next.files[i].name) &&
    prev.references.length === next.references.length && prev.references.every((ref, i) =>
      ref.kind === next.references[i].kind && ref.id === next.references[i].id && ref.label === next.references[i].label)
}

const MarkdownBody = memo(function MarkdownBody({
  text, active, historyReady, files, canRetrieve, allowDevice, references, skills,
}: MarkdownBodyProps) {
  const ranges = useStreamingRanges(text, active, historyReady)
  const plugins: NonNullable<Options['rehypePlugins']> = []
  if (files.length || allowDevice) plugins.push([linkDeliveredFiles, { files, allowDevice }])
  if (canRetrieve) plugins.push(markDevicePaths)
  if (ranges.length) plugins.push([animateAppendedText, { source: text, ranges }])
  if (references.length || skills?.size) plugins.push([inlineReferencesPlugin, { references, skills }])
  return <Markdown remarkPlugins={remarkPlugins} rehypePlugins={plugins} components={baseComponents} urlTransform={safeUrl} skipHtml>{text}</Markdown>
}, sameMarkdownBody)

export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  delivery,
  snapshot,
  active = false,
  historyReady = true,
  readOnly = false,
  references,
  skills,
  onOpenReference,
  onOpenResource,
}: InlineMentions & {
  text: string
  delivery?: ReplyDelivery
  snapshot?: ReviewSnapshotTarget
  active?: boolean
  historyReady?: boolean
  readOnly?: boolean
  onOpenReference?: (ref: MessageReference) => void
  onOpenResource?: (item: ResourceActivityData) => void
}) {
  const referencesByKey = useMemo(() => references?.length
    ? new Map(references.map(item => [`${item.kind}:${item.id}`, item]))
    : undefined, [references])
  return (
    <MarkdownLinkContext.Provider value={{ readOnly, onOpenResource, onOpenReference, referencesByKey, delivery,
      snapshot: readOnly || active ? undefined : snapshot }}>
      <div className="message-markdown">
        <MarkdownBody
          text={text}
          active={active}
          historyReady={historyReady}
          references={references ?? []}
          skills={skills}
          files={delivery?.files ?? []}
          allowDevice={Boolean((delivery?.retrieve || delivery?.previewImage) && !readOnly)}
          canRetrieve={Boolean(delivery?.retrieve && !readOnly)}
        />
      </div>
    </MarkdownLinkContext.Provider>
  )
})
