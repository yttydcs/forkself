import {
  BarChart3, BookOpen, Box, Braces, Cpu, Database, FileArchive, FileAudio, FileCode,
  FileText, FileVideo, Globe, Image as ImageIcon, Layers, ListTree, Palette, Presentation,
  Puzzle, Sparkles, Table2, Terminal, type LucideIcon,
} from 'lucide-react'
import { usePersonalPlugins } from './personal-plugin-context'
import {
  isValidPreviewPluginIcon, pluginMatchesExtension,
  type PersonalPreviewPlugin, type PresetPluginIconName,
} from './preview-plugin-contract'
import type { PreviewSession, PreviewSessionSourceKind } from './preview-session-contract'
import { previewCandidates } from './preview-views'

const PRESET_ICON_COMPONENTS: Record<PresetPluginIconName, LucideIcon> = {
  globe: Globe,
  image: ImageIcon,
  code: FileCode,
  'file-text': FileText,
  book: BookOpen,
  table: Table2,
  presentation: Presentation,
  box: Box,
  audio: FileAudio,
  video: FileVideo,
  archive: FileArchive,
  palette: Palette,
  sparkles: Sparkles,
  layers: Layers,
  cpu: Cpu,
  database: Database,
  chart: BarChart3,
  terminal: Terminal,
  puzzle: Puzzle,
  braces: Braces,
  'list-tree': ListTree,
}

const EXTENSION_MIME_HINTS: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  markdown: 'text/markdown',
  mdx: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  glb: 'model/gltf-binary',
  stl: 'model/stl',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
}

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'less', 'vue', 'svelte',
  'go', 'py', 'rs', 'java', 'kt', 'swift', 'rb', 'php', 'c', 'cc', 'cpp', 'h', 'hpp',
  'cs', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'yaml', 'yml', 'toml', 'xml', 'dockerfile',
])

export interface PreviewPluginVisualMeta {
  pluginId: string
  pluginLabel: string
  Icon: LucideIcon
  svgDataUrl?: string
}

export interface PreviewPluginTargetLike {
  sourceKind: PreviewSessionSourceKind
  name?: string
  mediaType?: string
  size?: number
  pluginId?: string
}

function resolveCustomIconVisual(icon: string | undefined, fallback: LucideIcon = Puzzle): Pick<PreviewPluginVisualMeta, 'Icon' | 'svgDataUrl'> {
  if (!icon || !isValidPreviewPluginIcon(icon)) return { Icon: fallback }
  const trimmed = icon.trim()
  if (trimmed in PRESET_ICON_COMPONENTS) {
    return { Icon: PRESET_ICON_COMPONENTS[trimmed as PresetPluginIconName] }
  }
  if (trimmed.startsWith('<svg')) {
    const withXmlns = /^<svg\b[^>]*\bxmlns\s*=/i.test(trimmed)
      ? trimmed
      : trimmed.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    return {
      Icon: fallback,
      svgDataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(withXmlns)}`,
    }
  }
  return { Icon: fallback }
}

function inferMimeFromName(fileName?: string, explicitMediaType?: string): string {
  if (explicitMediaType?.trim()) return explicitMediaType.trim()
  const ext = /\.([a-z0-9]{1,16})$/i.exec(fileName ?? '')?.[1].toLowerCase()
  if (!ext) return 'text/plain'
  if (EXTENSION_MIME_HINTS[ext]) return EXTENSION_MIME_HINTS[ext]
  if (CODE_EXTENSIONS.has(ext)) return 'text/plain'
  return 'application/octet-stream'
}

export function resolvePersonalPluginVisual(plugin: Pick<PersonalPreviewPlugin, 'id' | 'name' | 'icon'>): PreviewPluginVisualMeta {
  return {
    pluginId: `personal:${plugin.id}`,
    pluginLabel: plugin.name,
    ...resolveCustomIconVisual(plugin.icon, Puzzle),
  }
}

export function resolvePreviewPluginMeta(
  target: PreviewPluginTargetLike,
  personalPlugins: readonly PersonalPreviewPlugin[] = [],
): PreviewPluginVisualMeta {
  if (target.sourceKind === 'url') {
    return {
      pluginId: 'builtin:web',
      pluginLabel: '网页预览',
      Icon: Globe,
    }
  }

  const fileName = target.name?.trim() || ''
  const explicitPluginId = target.pluginId?.trim()
  const enabledPlugins = personalPlugins.filter((plugin) => plugin.enabled)

  if (explicitPluginId) {
    const rawPersonalId = explicitPluginId.startsWith('personal:')
      ? explicitPluginId.slice('personal:'.length)
      : explicitPluginId
    const exactPersonal = enabledPlugins.find((plugin) => plugin.id === rawPersonalId || plugin.sha256 === rawPersonalId)
    if (exactPersonal) return resolvePersonalPluginVisual(exactPersonal)
  }

  const matchedPersonal = enabledPlugins.find((plugin) => pluginMatchesExtension(plugin, fileName))
  if (matchedPersonal) return resolvePersonalPluginVisual(matchedPersonal)

  const mediaType = inferMimeFromName(fileName, target.mediaType)
  const probeSize = target.size !== undefined && target.size > 0 ? target.size : 1
  const candidates = previewCandidates({
    assetId: 'preview-probe',
    name: fileName || 'file',
    mediaType,
    size: probeSize,
    previewable: true,
  })
  const primary = candidates.plugins[0]
  if (primary) {
    const ext = /\.([a-z0-9]{1,16})$/i.exec(fileName)?.[1].toLowerCase()
    if (primary.id === 'source' && ext && !CODE_EXTENSIONS.has(ext) && mediaType === 'text/plain') {
      return { pluginId: 'builtin:text', pluginLabel: '文本预览', Icon: FileText }
    }
    return {
      pluginId: `builtin:${primary.id}`,
      pluginLabel: primary.label,
      Icon: primary.icon,
    }
  }

  const ext = /\.([a-z0-9]{1,16})$/i.exec(fileName)?.[1].toLowerCase()
  if (ext && CODE_EXTENSIONS.has(ext)) {
    return { pluginId: 'builtin:source', pluginLabel: '源码', Icon: FileCode }
  }
  return { pluginId: 'builtin:file', pluginLabel: '文件预览', Icon: FileText }
}

export function previewSessionTarget(session: Pick<
  PreviewSession,
  'sourceKind' | 'assetName' | 'assetMediaType' | 'assetSize' | 'workspacePath' | 'title' | 'pluginId'
>): PreviewPluginTargetLike {
  const name = session.sourceKind === 'workspace_file'
    ? (session.workspacePath?.split('/').pop() || session.title)
    : (session.assetName || session.title)
  return {
    sourceKind: session.sourceKind,
    name,
    mediaType: session.assetMediaType,
    size: session.assetSize,
    pluginId: session.pluginId,
  }
}

export function PluginVisualIcon({
  visual,
  size = 14,
  className,
}: {
  visual: Pick<PreviewPluginVisualMeta, 'Icon' | 'svgDataUrl'>
  size?: number
  className?: string
}) {
  if (visual.svgDataUrl) {
    return (
      <img
        src={visual.svgDataUrl}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className={['preview-plugin-svg-icon', className].filter(Boolean).join(' ')}
        style={{ width: size, height: size, flexShrink: 0, objectFit: 'contain' }}
      />
    )
  }
  const Icon = visual.Icon
  return <Icon size={size} aria-hidden="true" className={className} />
}

export function PreviewSessionIcon({
  session,
  size = 14,
  className,
  plugins,
}: {
  session: Pick<
    PreviewSession,
    'sourceKind' | 'assetName' | 'assetMediaType' | 'assetSize' | 'workspacePath' | 'title' | 'pluginId'
  >
  size?: number
  className?: string
  plugins?: readonly PersonalPreviewPlugin[]
}) {
  const context = usePersonalPlugins()
  const visual = resolvePreviewPluginMeta(previewSessionTarget(session), plugins ?? context?.plugins ?? [])
  return <PluginVisualIcon visual={visual} size={size} className={className} />
}

export function PersonalPluginIcon({
  plugin,
  size = 14,
  className,
}: {
  plugin: Pick<PersonalPreviewPlugin, 'id' | 'name' | 'icon'>
  size?: number
  className?: string
}) {
  const visual = resolvePersonalPluginVisual(plugin)
  return <PluginVisualIcon visual={visual} size={size} className={className} />
}
