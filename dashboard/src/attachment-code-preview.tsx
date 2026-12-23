import { memo, type ReactNode } from 'react'
import { cssLanguage } from '@codemirror/lang-css'
import { htmlLanguage } from '@codemirror/lang-html'
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from '@codemirror/lang-javascript'
import { jsonLanguage } from '@codemirror/lang-json'
import { StreamLanguage, type Language } from '@codemirror/language'
import { c, cpp, csharp, java, kotlin } from '@codemirror/legacy-modes/mode/clike'
import { less, sCSS } from '@codemirror/legacy-modes/mode/css'
import { diff } from '@codemirror/legacy-modes/mode/diff'
import { go } from '@codemirror/legacy-modes/mode/go'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { python } from '@codemirror/legacy-modes/mode/python'
import { ruby } from '@codemirror/legacy-modes/mode/ruby'
import { rust } from '@codemirror/legacy-modes/mode/rust'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { standardSQL } from '@codemirror/legacy-modes/mode/sql'
import { swift } from '@codemirror/legacy-modes/mode/swift'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { xml } from '@codemirror/legacy-modes/mode/xml'
import { yaml } from '@codemirror/legacy-modes/mode/yaml'
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight'
import type { PreviewLanguage } from './attachment-preview'

const stream = StreamLanguage.define
const languages: Record<PreviewLanguage, Language> = {
  js: javascriptLanguage, jsx: jsxLanguage, ts: typescriptLanguage, tsx: tsxLanguage,
  html: htmlLanguage, css: cssLanguage, json: jsonLanguage, scss: stream(sCSS), less: stream(less),
  python: stream(python), go: stream(go), rust: stream(rust), ruby: stream(ruby),
  java: stream(java), kotlin: stream(kotlin), swift: stream(swift),
  c: stream(c), cpp: stream(cpp), csharp: stream(csharp), sql: stream(standardSQL),
  shell: stream(shell), powershell: stream(powerShell), xml: stream(xml), yaml: stream(yaml),
  toml: stream(toml), properties: stream(properties), diff: stream(diff),
}

const colors = tagHighlighter([
  { tag: [tags.keyword, tags.bool, tags.null, tags.modifier, tags.meta], class: 'tok-keyword' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], class: 'tok-type' },
  { tag: [tags.propertyName, tags.attributeName, tags.definition(tags.variableName), tags.function(tags.variableName)], class: 'tok-name' },
  { tag: [tags.string, tags.regexp, tags.url, tags.inserted], class: 'tok-string' },
  { tag: [tags.number, tags.atom], class: 'tok-number' },
  { tag: tags.comment, class: 'tok-comment' },
  { tag: tags.deleted, class: 'tok-deleted' },
])

// Limit DOM growth for dense generated code. Keep original text slices, including
// line endings, so copying a preview never changes the file or interprets markup.
const maxSpans = 12_000

function highlight(source: string, language: PreviewLanguage): ReactNode {
  const parts: ReactNode[] = []
  let end = 0, count = 0
  highlightTree(languages[language].parser.parse(source), colors, (from, to, className) => {
    if (++count > maxSpans) return
    if (end < from) parts.push(source.slice(end, from))
    parts.push(<span key={from} className={className}>{source.slice(from, to)}</span>)
    end = to
  })
  if (count > maxSpans) return source
  if (end < source.length) parts.push(source.slice(end))
  return parts
}

export default memo(function AttachmentCodePreview({ language, source }: { language: PreviewLanguage; source: string }) {
  return <pre className="attachment-preview-text" data-language={language}>{highlight(source, language)}</pre>
})
