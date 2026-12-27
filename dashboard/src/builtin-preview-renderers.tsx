import { createContext, useContext, useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { maxFormattedChars, type formatPreview, type OfficeKind, type PreviewLanguage } from './attachment-preview'
import { formatAttachmentSize } from './composer-helpers'
import { DeviceInlineImage } from './device-inline-image'
import { ImageViewer, type ImageReviewOverlay } from './image-viewer'
import { LazyBoundary, lazyRetryable } from './lazy-boundary'
import { InlineFileImage, linkDeliveredFiles } from './markdown-files'
import { JsonTreePreview } from './preview-views-json'
import { SourceReview } from './source-review'
import type { MessageAttachment } from './types'
import type { PreviewSelection } from './web-preview'

const AttachmentCodePreview = lazyRetryable(() => import('./attachment-code-preview'))
const AttachmentPdfPreview = lazyRetryable(() => import('./attachment-pdf-preview'))
const AttachmentOfficePreview = lazyRetryable(() => import('./attachment-office-preview'))
const ModelViewer = lazyRetryable(() => import('./model-viewer'))

export type ZipIndex = { entries: { name: string; size: number }[]; total: number; truncated: boolean }

export type TextPreviewProps = {
  source: string
  alt: string
  format: ReturnType<typeof formatPreview>
  language?: PreviewLanguage
  images: ReportImages
  review?: ImageReviewOverlay
  onSelection?: (selection: PreviewSelection | null) => void
}

export type AssetPreviewProps = {
  url: string
  mime: string
  alt: string
  review?: ImageReviewOverlay
}

export function PreviewError({ image }: { image?: boolean }) {
  return (
    <div className="attachment-preview-state is-error">
      <span role="alert">{image ? '无法预览此图片，请尝试下载。' : '无法预览此文件，请尝试下载。'}</span>
    </div>
  )
}

type ReportImages = {
  resolveUrl: (assetId: string, preview: boolean) => string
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

export function MarkdownPreview({ source, images }: TextPreviewProps) {
  return (
    <article className="attachment-preview-report message-markdown" aria-label="报告预览">
      <ReportContext.Provider value={images}>
        <Markdown skipHtml remarkPlugins={reportPlugins} components={reportComponents}
          rehypePlugins={[[linkDeliveredFiles, { files: images.files, imagesOnly: true, allowDevice: !!images.load }]]}
          urlTransform={() => ''}>{source}</Markdown>
      </ReportContext.Provider>
    </article>
  )
}

export function TablePreview({ format }: TextPreviewProps) {
  const { rows, truncated } = format!.table!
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

export function TreePreview({ format }: TextPreviewProps) {
  return <JsonTreePreview formatted={format!.formatted!} />
}

export function FormattedPreview(props: TextPreviewProps) {
  return <SourcePreview {...props} source={props.format!.formatted!} review={undefined} />
}

export function SourcePreview({ source, language, format, review }: TextPreviewProps) {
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

export function ArchivePreview({ content }: { content: ZipIndex }) {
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

export function officePreview(kind: OfficeKind) {
  return function OfficePreview({ url, mime }: AssetPreviewProps) {
    return (
      <LazyBoundary label="文档预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载文档…</div>}>
        <AttachmentOfficePreview url={url} kind={kind} mime={mime} />
      </LazyBoundary>
    )
  }
}

export function PdfPreview({ url }: AssetPreviewProps) {
  return (
    <LazyBoundary label="PDF 预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载 PDF…</div>}>
      <AttachmentPdfPreview url={url} />
    </LazyBoundary>
  )
}

export function ModelPreview({ url, mime, alt, review }: AssetPreviewProps) {
  return (
    <LazyBoundary label="3D 模型预览" compact fallback={<div className="attachment-preview-state" role="status">正在加载模型…</div>}>
      <ModelViewer src={url} mime={mime} alt={alt} review={review} />
    </LazyBoundary>
  )
}

export function ImagePreview({ url, alt, review }: AssetPreviewProps) {
  const [broken, setBroken] = useState(false)
  if (broken) return <PreviewError image />
  return <ImageViewer src={url} alt={alt} onError={() => setBroken(true)} review={review} />
}

export function mediaPreview(Media: 'audio' | 'video') {
  return function MediaPreview({ url, alt }: AssetPreviewProps) {
    const [broken, setBroken] = useState(false)
    if (broken) return <PreviewError />
    return <Media className="attachment-preview-media" aria-label={alt} src={url}
      controls preload="metadata" playsInline onError={() => setBroken(true)} />
  }
}
