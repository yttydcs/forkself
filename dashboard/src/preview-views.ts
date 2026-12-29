import {
  BookOpen, Box, Braces, FileArchive, FileAudio, FileCode, FileText, FileVideo, Globe,
  Image as ImageIcon, ListTree, Presentation, Table2, type LucideIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { deliveredPreview, mediaTypeOf, type formatPreview, type PreviewKind } from './attachment-preview'
import {
  ArchivePreview, FormattedPreview, ImagePreview, MarkdownPreview, ModelPreview, PdfPreview, SourcePreview,
  TablePreview, TreePreview, mediaPreview, officePreview, type AssetPreviewProps, type TextPreviewProps, type ZipIndex,
} from './builtin-preview-renderers'
import { SvgPreview } from './preview-views-svg'
import type { MessageAttachment } from './types'
import { WebPreview } from './web-preview'

type BuiltinViewId =
  | 'web' | 'graphic' | 'markdown' | 'table' | 'tree' | 'formatted' | 'source'
  | 'image' | 'model' | 'audio' | 'video' | 'archive' | 'pdf' | 'docx' | 'xlsx' | 'pptx'

export type PreviewViewId = BuiltinViewId | `personal:${string}`

export type PreviewView = {
  id: PreviewViewId
  label: string
  icon: LucideIcon
  layout: 'document' | 'spatial' | 'media' | 'web'
  location?: 'area' | 'line' | 'surface' | 'block' | 'cell'
  quote?: boolean
  capture?: boolean
}

type Format = ReturnType<typeof formatPreview>
const builtin = { type: 'preview', source: 'builtin', installed: true, enabled: true } as const
const textPlugin = { ...builtin, input: 'text' } as const
const assetPlugin = { ...builtin, input: 'preview' } as const
const officePlugin = { ...builtin, input: 'download' } as const

// Only trusted, bundled plugins have a React renderer. The host supplies the
// declared input, keeping text decoding and archive validation in one place.
type BuiltinView = PreviewView & typeof builtin & {
  id: BuiltinViewId
  fileTypes?: string
  accepts?: (attachment: MessageAttachment) => boolean
  ready?: (format: Format) => boolean
} & (
  | { input: 'text'; renderer: ComponentType<TextPreviewProps> }
  | { input: 'archive'; renderer: ComponentType<{ content: ZipIndex }> }
  | { input: 'preview' | 'download'; renderer: ComponentType<AssetPreviewProps> }
)

const source: BuiltinView = {
  ...textPlugin, id: 'source', label: '源码', icon: FileCode, layout: 'document', location: 'line', quote: true,
  renderer: SourcePreview,
}
const raw: BuiltinView = { ...source, label: '原文', icon: FileText }
const formatted: BuiltinView = {
  ...textPlugin, id: 'formatted', label: '格式化', icon: Braces, layout: 'document', quote: true,
  ready: format => !!format?.formatted, renderer: FormattedPreview,
}
const table: BuiltinView = {
  ...textPlugin, id: 'table', label: '表格', icon: Table2, layout: 'document', quote: true,
  ready: format => !!format?.table, renderer: TablePreview,
}

// Registration order determines the default. Never infer a runnable webpage
// just from the syntax highlighter (Vue and Svelte also use HTML highlighting).
const builtins: Record<NonNullable<PreviewKind>, BuiltinView[]> = {
  code: [
    {
      ...textPlugin, id: 'web', label: '网页预览', icon: Globe, layout: 'web', fileTypes: 'HTML',
      renderer: WebPreview, capture: true, location: 'area', quote: true,
      accepts: file => /\.html?$/i.test(file.name ?? '') || (!file.name?.includes('.') && mediaTypeOf(file) === 'text/html'),
    },
    source,
  ],
  svg: [
    { ...textPlugin, id: 'graphic', label: '图形', icon: ImageIcon, layout: 'spatial', location: 'area', renderer: SvgPreview },
    source,
  ],
  markdown: [
    { ...textPlugin, id: 'markdown', label: '文档', icon: BookOpen, layout: 'document', quote: true,
      ready: format => !!format?.markdown, renderer: MarkdownPreview },
    source,
  ],
  csv: [table, raw],
  tsv: [table, raw],
  json: [
    { ...textPlugin, id: 'tree', label: '树形', icon: ListTree, layout: 'document', quote: true,
      ready: formatted.ready, renderer: TreePreview },
    formatted,
    raw,
  ],
  jsonl: [formatted, raw],
  text: [raw],
  archive: [{ ...builtin, input: 'archive', id: 'archive', label: '目录', icon: FileArchive, layout: 'document',
    quote: true, renderer: ArchivePreview }],
  pdf: [{ ...assetPlugin, id: 'pdf', label: 'PDF', icon: FileText, layout: 'document', location: 'area', renderer: PdfPreview }],
  docx: [{ ...officePlugin, id: 'docx', label: '文档', icon: FileText, layout: 'document',
    location: 'block', quote: true, renderer: officePreview('docx') }],
  xlsx: [{ ...officePlugin, id: 'xlsx', label: '工作簿', icon: Table2, layout: 'document',
    location: 'cell', quote: true, renderer: officePreview('xlsx') }],
  pptx: [{ ...officePlugin, id: 'pptx', label: '演示文稿', icon: Presentation, layout: 'document',
    location: 'area', quote: true, renderer: officePreview('pptx') }],
  image: [{ ...assetPlugin, id: 'image', label: '图片', icon: ImageIcon, layout: 'spatial', location: 'area', renderer: ImagePreview }],
  model: [{ ...assetPlugin, id: 'model', label: '模型', icon: Box, layout: 'spatial', location: 'surface', renderer: ModelPreview }],
  audio: [{ ...assetPlugin, id: 'audio', label: '音频', icon: FileAudio, layout: 'media', renderer: mediaPreview('audio') }],
  video: [{ ...assetPlugin, id: 'video', label: '视频', icon: FileVideo, layout: 'media', renderer: mediaPreview('video') }],
}

const fileTypes: Record<NonNullable<PreviewKind>, string> = {
  code: 'HTML、代码文件', svg: 'SVG', markdown: 'Markdown', csv: 'CSV', tsv: 'TSV',
  json: 'JSON', jsonl: 'JSONL', text: '纯文本', archive: 'ZIP', pdf: 'PDF',
  docx: 'DOCX', xlsx: 'XLSX', pptx: 'PPTX', image: 'PNG、JPEG、GIF、WebP',
  model: 'GLB、STL', audio: 'MP3、WAV、OGG、M4A、WebA', video: 'MP4、WebM、OGV',
}

// A single renderer may be registered for several file kinds and labels.
// Expose only its display metadata, independent of any particular file.
export function builtinPreviewPlugins() {
  type Plugin = typeof builtin & Pick<BuiltinView, 'id' | 'icon' | 'location' | 'quote'> & { labels: string[]; formats: string[] }
  const plugins = new Map<BuiltinViewId, Plugin>()
  for (const kind of Object.keys(builtins) as Array<keyof typeof builtins>) {
    for (const { id, icon, label, location, quote, fileTypes: specific } of builtins[kind]) {
      const plugin: Plugin = plugins.get(id) ?? { ...builtin, id, icon, location, quote, labels: [], formats: [] }
      if (!plugin.labels.includes(label)) plugin.labels.push(label)
      plugin.formats.push(specific ?? fileTypes[kind])
      plugins.set(id, plugin)
    }
  }
  return Array.from(plugins.values())
}

export function previewCandidates(attachment: MessageAttachment) {
  const kind = deliveredPreview(attachment)
  const plugins = kind ? builtins[kind].filter(view =>
    view.installed && view.enabled && (!view.accepts || view.accepts(attachment))) : []
  const ready = (format?: Format) => plugins.filter(view => !view.ready || view.ready(format))
  return { kind, plugins, ready } as const
}

export function defaultPreviewViewId(attachment: MessageAttachment): PreviewViewId | undefined {
  return previewCandidates(attachment).plugins[0]?.id
}

export function previewViews(attachment: MessageAttachment, format?: Format) {
  return previewCandidates(attachment).ready(format)
}
