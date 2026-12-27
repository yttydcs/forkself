import {
  BookOpen, Box, Braces, FileArchive, FileAudio, FileCode, FileText, FileVideo, Globe,
  Image as ImageIcon, ListTree, Presentation, Table2, type LucideIcon,
} from 'lucide-react'
import { deliveredPreview, mediaTypeOf, type formatPreview, type PreviewKind } from './attachment-preview'
import { createElement, type ComponentType } from 'react'
import type { ImageReviewOverlay } from './image-viewer'
import { JsonTreePreview } from './preview-views-json'
import { SvgPreview } from './preview-views-svg'
import { WebPreview, type PreviewSelection } from './web-preview'
import type { MessageAttachment } from './types'

export type PreviewViewId =
  | 'web' | 'graphic' | 'markdown' | 'table' | 'tree' | 'formatted' | 'source'
  | 'image' | 'model' | 'audio' | 'video' | 'archive' | 'pdf' | 'docx' | 'xlsx' | 'pptx'

export type PreviewView = {
  id: PreviewViewId
  label: string
  icon: LucideIcon
  layout: 'document' | 'spatial' | 'media' | 'web'
  location?: 'area' | 'line' | 'surface' | 'block' | 'cell'
  quote?: boolean
  // Text plugins receive decoded data and view callbacks, never an API client
  // or the guest's signed URL. Binary viewers retain their own bounded loaders.
  renderer?: ComponentType<{
    source: string
    alt: string
    format: Format
    review?: ImageReviewOverlay
    onSelection?: (selection: PreviewSelection | null) => void
  }>
}

type Format = ReturnType<typeof formatPreview>
type BuiltinView = PreviewView & {
  accepts?: (attachment: MessageAttachment) => boolean
  ready?: (format: Format) => boolean
}

const source: BuiltinView = { id: 'source', label: '源码', icon: FileCode, layout: 'document', location: 'line', quote: true }
const raw: BuiltinView = { ...source, label: '原文', icon: FileText }
const formatted: BuiltinView = {
  id: 'formatted', label: '格式化', icon: Braces, layout: 'document', quote: true, ready: format => !!format?.formatted,
}
const table: BuiltinView = {
  id: 'table', label: '表格', icon: Table2, layout: 'document', quote: true, ready: format => !!format?.table,
}

// Registration order determines the default. Never infer a runnable webpage
// just from the syntax highlighter (Vue and Svelte also use HTML highlighting).
const builtins: Record<NonNullable<PreviewKind>, BuiltinView[]> = {
  code: [
    {
      id: 'web', label: '网页预览', icon: Globe, layout: 'web',
      renderer: WebPreview, location: 'area', quote: true,
      accepts: file => /\.html?$/i.test(file.name ?? '') || (!file.name?.includes('.') && mediaTypeOf(file) === 'text/html'),
    },
    source,
  ],
  svg: [{ id: 'graphic', label: '图形', icon: ImageIcon, layout: 'spatial', location: 'area', renderer: SvgPreview }, source],
  markdown: [
    { id: 'markdown', label: '文档', icon: BookOpen, layout: 'document', quote: true, ready: format => !!format?.markdown },
    source,
  ],
  csv: [table, raw],
  tsv: [table, raw],
  json: [
    { id: 'tree', label: '树形', icon: ListTree, layout: 'document', quote: true, ready: formatted.ready,
      renderer: ({ format }) => createElement(JsonTreePreview, { formatted: format!.formatted! }) },
    formatted,
    raw,
  ],
  jsonl: [formatted, raw],
  text: [raw],
  archive: [{ id: 'archive', label: '目录', icon: FileArchive, layout: 'document', quote: true }],
  pdf: [{ id: 'pdf', label: 'PDF', icon: FileText, layout: 'document', location: 'area' }],
  docx: [{ id: 'docx', label: '文档', icon: FileText, layout: 'document', location: 'block', quote: true }],
  xlsx: [{ id: 'xlsx', label: '工作簿', icon: Table2, layout: 'document', location: 'cell', quote: true }],
  pptx: [{ id: 'pptx', label: '演示文稿', icon: Presentation, layout: 'document', location: 'area', quote: true }],
  image: [{ id: 'image', label: '图片', icon: ImageIcon, layout: 'spatial', location: 'area' }],
  model: [{ id: 'model', label: '模型', icon: Box, layout: 'spatial', location: 'surface' }],
  audio: [{ id: 'audio', label: '音频', icon: FileAudio, layout: 'media' }],
  video: [{ id: 'video', label: '视频', icon: FileVideo, layout: 'media' }],
}

function candidates(attachment: MessageAttachment): BuiltinView[] {
  const kind = deliveredPreview(attachment)
  return kind ? builtins[kind].filter(view => !view.accepts || view.accepts(attachment)) : []
}

export function defaultPreviewViewId(attachment: MessageAttachment): PreviewViewId | undefined {
  return candidates(attachment)[0]?.id
}

export function previewViews(attachment: MessageAttachment, format?: Format): PreviewView[] {
  return candidates(attachment).filter(view => !view.ready || view.ready(format))
}
