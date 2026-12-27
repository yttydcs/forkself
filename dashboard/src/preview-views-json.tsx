import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import './preview-views-json.css'

const pageSize = 100
type TreeRow = { text: string; children?: TreeRow[] }

// formatConfigurationJSON has already validated and bounded the input, and
// puts each member on its own line. Keep those lexemes, including duplicate
// keys, escape sequences and integers outside JavaScript's safe range.
function indexRows(formatted: string) {
  const roots: TreeRow[] = []
  const stack = [roots]
  for (const line of formatted.split('\n')) {
    const text = line.trimStart().replace(/,$/, '')
    if (text[0] === '}' || text[0] === ']') {
      stack.pop()
      continue
    }
    const row: TreeRow = { text }
    stack[stack.length - 1].push(row)
    if (text.endsWith('{') || text.endsWith('[')) {
      row.children = []
      stack.push(row.children)
    }
  }
  return roots[0]
}

function JsonRow({ row, index, root }: { row: TreeRow; index?: number; root?: boolean }) {
  const [expanded, setExpanded] = useState(!!root)
  const [limit, setLimit] = useState(pageSize)
  const { text, children } = row
  const name = /^"(?:\\[\s\S]|[^"\\])*": /.exec(text)?.[0]
  const value = text.slice(name?.length ?? 0)
  const label = index !== undefined
    ? <span className="tok-comment">[{index}] </span>
    : name && <span className="tok-name">{name}</span>
  if (!children) {
    const color = value.startsWith('"') ? 'tok-string' : /^[-\d]/.test(value) ? 'tok-number' : 'tok-keyword'
    return <div className="json-value">{label}<span className={color}>{value}</span></div>
  }
  const array = value === '['
  return (
    <div>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}>
        <ChevronRight size={14} aria-hidden="true" />
        {label}
        <span className="tok-comment">{array ? '数组' : '对象'} · {children.length} 项</span>
      </button>
      {expanded && (
        <div className="json-children">
          {children.slice(0, limit).map((child, i) => (
            <JsonRow key={i} row={child} index={array ? i : undefined} />
          ))}
          {children.length > limit && (
            <button type="button" className="json-more" onClick={() => setLimit(limit + pageSize)}>
              再显示 {Math.min(pageSize, children.length - limit)} 项
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function JsonTreePreview({ formatted }: { formatted: string }) {
  const tree = useMemo(() => indexRows(formatted), [formatted])
  return (
    <section className="attachment-preview-text preview-json-tree" aria-label="JSON 树形预览">
      <JsonRow row={tree} root />
    </section>
  )
}
