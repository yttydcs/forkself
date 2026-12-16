import type { ConfigurationCategory, ConfigurationKind } from './resource-contract'
import { ContentEditor } from './content-editor'
import type { ContentEditorProps } from './content-editor'

export type ConfigurationContentEditorProps = Omit<ContentEditorProps, 'format'> & {
  kind: ConfigurationKind
  category?: ConfigurationCategory
  filename?: string
}

function resolveEditorFormat(kind: ConfigurationKind, category?: ConfigurationCategory, filename?: string): ContentEditorProps['format'] {
  if (kind === 'json') return 'json'
  if (kind === 'skill' || category === 'skill' || category === 'instructions' || category === 'command') return 'markdown'
  if (filename && filename.trim().toLowerCase().endsWith('.md')) return 'markdown'
  return 'text'
}

export function ConfigurationContentEditor({ kind, category, filename, ...props }: ConfigurationContentEditorProps) {
  return <ContentEditor {...props} format={resolveEditorFormat(kind, category, filename)} aria-label={props['aria-label'] ?? '配置内容'} />
}
