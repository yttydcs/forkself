import { createElement, type ComponentType } from 'react'
import builtinHarnessPlugins from './builtin-harness-plugins.json'
import { HarnessIcon } from './harness-icon'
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
    icon: ComponentType<{ size: number; strokeWidth: number }>
    tone?: PluginTone
    description: string
    detail?: string
    keywords?: readonly string[]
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

const protocolNames: Record<string, string> = {
  acp: 'ACP', 'codex-app-server': 'Codex App Server', 'pi-rpc': 'Pi RPC',
}

const harnessGroup: PluginGroup = {
  id: 'harness',
  name: 'Harness',
  detailLabel: '原生同步',
  originLabel: '内置 · 按设备检测',
  entries: builtinHarnessPlugins.map(({ id, name, protocol, command, skillSync, mcpSync }) => ({
    id,
    name,
    icon: ({ size }) => createElement(HarnessIcon, { harness: { id, name }, size }),
    description: `${protocolNames[protocol] ?? protocol} · ${command}`,
    detail: [skillSync && 'Skill', mcpSync && 'MCP'].filter(Boolean).join('、') || '暂不支持',
    keywords: [protocol],
  })),
}

export const builtinPluginGroups: readonly PluginGroup[] = [previewGroup, harnessGroup]

export function filterPluginGroups(groups: readonly PluginGroup[], filter: string) {
  const query = filter.trim().toLowerCase()
  return groups.map(group => {
    if (!query || [group.name, group.id, group.detailLabel].some(value => value?.toLowerCase().includes(query))) return group
    const entries = group.entries.filter(({ id, name, description, detail, keywords = [] }) =>
      [id, name, description, detail, ...keywords].some(value => value?.toLowerCase().includes(query)))
    return { ...group, entries }
  }).filter(group => group.entries.length > 0)
}
