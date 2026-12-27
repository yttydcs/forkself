import type { LucideIcon } from 'lucide-react'
import { builtinPreviewPlugins, type PreviewView } from './preview-views'

type PluginTone = 'blue' | 'teal' | 'amber' | 'rose' | 'violet' | 'indigo'

export type PluginGroup = {
  id: string
  name: string
  detailLabel?: string
  originLabel?: string
  entries: readonly {
    id: string
    name: string
    icon: LucideIcon
    tone?: PluginTone
    description: string
    detail?: string
  }[]
}

const locations: Record<NonNullable<PreviewView['location']>, string> = {
  area: '点选、框选', line: '按行', surface: '模型表面', block: '段落', cell: '单元格',
}

const names: Partial<Record<PreviewView['id'], string>> = {
  docx: 'Word 文档', xlsx: 'Excel 工作簿', pptx: 'PowerPoint 演示文稿',
  markdown: 'Markdown 文档', tree: 'JSON 树形视图', archive: '压缩包目录',
}

const previewTones: Partial<Record<PreviewView['id'], PluginTone>> = {
  web: 'blue', graphic: 'amber', markdown: 'indigo', table: 'teal', tree: 'violet',
  archive: 'amber', pdf: 'rose', docx: 'blue', xlsx: 'teal', pptx: 'amber',
  image: 'rose', model: 'teal', audio: 'violet', video: 'indigo',
}

const previewGroup: PluginGroup = {
  id: 'preview',
  name: '文件预览',
  detailLabel: '标注方式',
  originLabel: '内置 · 默认启用',
  entries: builtinPreviewPlugins().map(({ id, icon, labels, formats, location, quote }) => ({
    id,
    icon,
    tone: previewTones[id],
    name: names[id] ?? labels.join(' / '),
    description: formats.join('、'),
    detail: [location && locations[location], quote && '选中文字'].filter(Boolean).join('、') || '整份文件',
  })),
}

export const builtinPluginGroups: readonly PluginGroup[] = [previewGroup]

export function filterPluginGroups(groups: readonly PluginGroup[], filter: string) {
  const query = filter.trim().toLowerCase()
  return groups.map(group => {
    if (!query || group.name.toLowerCase().includes(query) || group.id.toLowerCase().includes(query)) return group
    const entries = group.entries.filter(({ id, name, description, detail }) =>
      [id, name, description, detail].some(value => value?.toLowerCase().includes(query)))
    return { ...group, entries }
  }).filter(group => group.entries.length > 0)
}
