const MAX_NORMALIZE_LENGTH = 32_768

export function hasExternalMermaidImage(source: string): boolean {
  if (/<img\b/i.test(source)) return true
  if (source.includes('@{') && /["']?\bimg["']?\s*:/i.test(source)) return true
  return false
}

function escapeQuoted(text: string): string {
  return text.replace(/"/g, '&quot;')
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function isSimpleQuoted(raw: string): boolean {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return false
  for (let i = 1; i < raw.length - 1; i += 1) {
    if (raw[i] === '"' && raw[i - 1] !== '\\') return false
  }
  return true
}

function isHorizontalSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t'
}

/**
 * Normalize Chinese curly double quotes (“...”) ONLY in structural delimiter positions
 * ([“...”], (“...”), : “...”) outside standard ASCII double-quoted strings.
 * Monotonic closing-quote pointer guarantees strict O(n) time per line.
 */
function normalizeStructuralCurlyQuotes(line: string): string {
  if (!line.includes('\u201c')) return line
  let nextCloseQuote = line.indexOf('\u201d')
  if (nextCloseQuote === -1) return line

  let out = ''
  let inQuote = false
  let changed = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuote) {
      out += ch
      if (ch === '"' && line[i - 1] !== '\\') inQuote = false
      continue
    }
    if (ch === '"') {
      inQuote = true
      out += ch
      continue
    }
    if (nextCloseQuote !== -1 && (ch === '[' || ch === '(' || ch === ':')) {
      out += ch
      let wsEnd = i + 1
      while (wsEnd < line.length && isHorizontalSpace(line[wsEnd])) wsEnd += 1
      if (wsEnd < line.length && line[wsEnd] === '\u201c') {
        if (nextCloseQuote <= wsEnd) {
          nextCloseQuote = line.indexOf('\u201d', wsEnd + 1)
        }
        if (nextCloseQuote !== -1) {
          let afterWs = nextCloseQuote + 1
          while (afterWs < line.length && isHorizontalSpace(line[afterWs])) afterWs += 1
          const matchesDelimiter =
            (ch === '[' && afterWs < line.length && line[afterWs] === ']') ||
            (ch === '(' && afterWs < line.length && line[afterWs] === ')') ||
            (ch === ':' && afterWs === line.length)
          if (matchesDelimiter) {
            const inner = line.slice(wsEnd + 1, nextCloseQuote)
            out += line.slice(i + 1, wsEnd) + '"' + escapeQuoted(inner) + '"'
            i = nextCloseQuote
            changed = true
          }
        }
      }
      continue
    }
    out += ch
  }

  return changed ? out : line
}

type DiagramKind = 'er' | 'flowchart' | 'other'

function detectDiagramHeader(lines: readonly string[]): { kind: DiagramKind; headerIndex: number } {
  let i = 0
  while (i < lines.length && lines[i].trim() === '') i += 1
  if (i < lines.length && lines[i].trim() === '---') {
    let end = i + 1
    while (end < lines.length && lines[end].trim() !== '---') end += 1
    if (end < lines.length) i = end + 1
  }

  let inDirectiveBlock = false
  for (; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed === '') continue
    if (inDirectiveBlock) {
      if (trimmed.includes('%%')) inDirectiveBlock = false
      continue
    }
    if (trimmed.startsWith('%%')) {
      if (trimmed.startsWith('%%{') && !trimmed.includes('}%%')) {
        inDirectiveBlock = true
      }
      continue
    }
    if (/^erDiagram(?:\s|$)/.test(trimmed)) {
      return { kind: 'er', headerIndex: i }
    }
    if (/^(?:flowchart|graph)(?:\s|$)/.test(trimmed)) {
      return { kind: 'flowchart', headerIndex: i }
    }
    return { kind: 'other', headerIndex: i }
  }
  return { kind: 'other', headerIndex: -1 }
}

function isErCardChar(ch: string): boolean {
  return ch === '|' || ch === 'o' || ch === '{' || ch === '}'
}

const ER_ENTITY_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u
const ER_SIMPLE_LABEL_RE = /^[A-Za-z0-9_-]+$/

function parseEntityAndInlineAlias(part: string): { entity: string; alias?: string } | null {
  const trimmed = part.trim()
  if (!trimmed) return null
  if (trimmed.endsWith(']')) {
    let openIdx = -1
    let inQuote = false
    for (let i = 0; i < trimmed.length - 1; i += 1) {
      const ch = trimmed[i]
      if (ch === '"' && trimmed[i - 1] !== '\\') {
        inQuote = !inQuote
      } else if (!inQuote && ch === '[') {
        openIdx = i
        break
      }
    }
    if (openIdx > 0) {
      const entity = trimmed.slice(0, openIdx).trim()
      if (ER_ENTITY_RE.test(entity) || isSimpleQuoted(entity)) {
        return { entity, alias: trimmed.slice(openIdx + 1, -1) }
      }
    }
    return null
  }
  if (ER_ENTITY_RE.test(trimmed) || isSimpleQuoted(trimmed)) {
    return { entity: trimmed }
  }
  return null
}

function findErRelationOperator(line: string): { start: number; end: number } | null {
  let inQuote = false
  let bracketDepth = 0
  for (let i = 0; i < line.length - 1; i += 1) {
    const ch = line[i]
    if (ch === '"' && line[i - 1] !== '\\') {
      inQuote = !inQuote
      continue
    }
    if (inQuote) continue
    if (ch === '[') {
      bracketDepth += 1
      continue
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1
      continue
    }
    if (bracketDepth > 0) continue

    const next = line[i + 1]
    if ((ch === '-' && next === '-') || (ch === '.' && next === '.')) {
      let start = i
      while (start > 0 && i - start < 2 && isErCardChar(line[start - 1])) start -= 1
      let end = i + 2
      while (end < line.length && end - (i + 2) < 2 && isErCardChar(line[end])) end += 1
      if (start < i && end > i + 2) {
        return { start, end }
      }
      i += 1
    }
  }
  return null
}

function findTopLevelColon(text: string): number {
  let inQuote = false
  let bracketDepth = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '"' && text[i - 1] !== '\\') {
      inQuote = !inQuote
      continue
    }
    if (inQuote) continue
    if (ch === '[') bracketDepth += 1
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1
    else if (ch === ':' && bracketDepth === 0) return i
  }
  return -1
}

function parseStandaloneErAliasLine(line: string): {
  indent: string
  entity: string
  rawAlias: string
  rest: string
} | null {
  const indentLen = line.length - line.trimStart().length
  const indent = line.slice(0, indentLen)
  const trimmed = line.slice(indentLen)
  if (!trimmed || trimmed.startsWith('%%')) return null

  const openIdx = trimmed.indexOf('[')
  if (openIdx <= 0) return null
  const entity = trimmed.slice(0, openIdx).trim()
  if (!ER_ENTITY_RE.test(entity)) return null

  let closeIdx = -1
  let inQuote = false
  for (let i = openIdx + 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (ch === '"' && trimmed[i - 1] !== '\\') {
      inQuote = !inQuote
    } else if (!inQuote && ch === ']') {
      closeIdx = i
      break
    }
  }
  if (closeIdx === -1) return null

  const rest = trimmed.slice(closeIdx + 1)
  const restTrimmed = rest.trim()
  if (restTrimmed !== '' && !restTrimmed.startsWith('{')) return null

  return {
    indent,
    entity,
    rawAlias: trimmed.slice(openIdx + 1, closeIdx),
    rest,
  }
}

function opensErAttributeBlock(trimmed: string): boolean {
  if (!trimmed || trimmed.startsWith('%%')) return false
  let inQuote = false
  let bracketDepth = 0
  let openBrace = -1
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]
    if (ch === '"' && trimmed[i - 1] !== '\\') {
      inQuote = !inQuote
      continue
    }
    if (inQuote) continue
    if (ch === '[') bracketDepth += 1
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1
    else if (bracketDepth === 0 && ch === '{') {
      openBrace = i
      break
    }
  }
  if (openBrace === -1) return false
  return trimmed.indexOf('}', openBrace + 1) === -1
}

function normalizeErDiagram(lines: string[], headerIndex: number): string[] {
  const declaredAliases = new Set<string>()
  let inBlock = false

  // Pass 1: collect existing standalone entity alias declarations outside attribute blocks.
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (inBlock) {
      if (trimmed === '}' || trimmed.endsWith('}')) inBlock = false
      continue
    }
    if (!trimmed || trimmed.startsWith('%%')) continue
    if (!findErRelationOperator(line)) {
      const standalone = parseStandaloneErAliasLine(line)
      if (standalone) declaredAliases.add(standalone.entity)
      if (opensErAttributeBlock(trimmed)) inBlock = true
    }
  }

  // Pass 2: normalize standalone complex aliases, strip inline relation aliases, quote complex labels.
  const extractedAliases = new Map<string, string>()
  const output = [...lines]
  let bodyIndent = '  '
  let sawBodyIndent = false
  inBlock = false

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (inBlock) {
      if (trimmed === '}' || trimmed.endsWith('}')) inBlock = false
      continue
    }
    if (!trimmed || trimmed.startsWith('%%')) continue

    const indentLen = line.length - line.trimStart().length
    const indent = line.slice(0, indentLen)
    if (!sawBodyIndent && indentLen > 0) {
      bodyIndent = indent
      sawBodyIndent = true
    }

    const op = findErRelationOperator(line)
    if (op) {
      const leftParsed = parseEntityAndInlineAlias(line.slice(indentLen, op.start))
      const afterOp = line.slice(op.end)
      const colonIdx = findTopLevelColon(afterOp)
      const rightRaw = colonIdx === -1 ? afterOp : afterOp.slice(0, colonIdx)
      const rightParsed = parseEntityAndInlineAlias(rightRaw)

      if (leftParsed && rightParsed) {
        if (leftParsed.alias !== undefined) {
          const clean = stripOuterQuotes(leftParsed.alias)
          if (clean && !declaredAliases.has(leftParsed.entity) && !extractedAliases.has(leftParsed.entity)) {
            extractedAliases.set(leftParsed.entity, clean)
          }
        }
        if (rightParsed.alias !== undefined) {
          const clean = stripOuterQuotes(rightParsed.alias)
          if (clean && !declaredAliases.has(rightParsed.entity) && !extractedAliases.has(rightParsed.entity)) {
            extractedAliases.set(rightParsed.entity, clean)
          }
        }

        const operator = line.slice(op.start, op.end)
        let labelPart = ''
        let labelChanged = false
        if (colonIdx !== -1) {
          const rawLabel = afterOp.slice(colonIdx + 1).trim()
          if (rawLabel === '') {
            labelPart = ' : ""'
            labelChanged = true
          } else if (isSimpleQuoted(rawLabel) || ER_SIMPLE_LABEL_RE.test(rawLabel)) {
            labelPart = ` : ${rawLabel}`
          } else {
            labelPart = ` : "${escapeQuoted(rawLabel)}"`
            labelChanged = true
          }
        }

        if (leftParsed.alias !== undefined || rightParsed.alias !== undefined || labelChanged) {
          output[i] = `${indent}${leftParsed.entity} ${operator} ${rightParsed.entity}${labelPart}`
        }
      }
      continue
    }

    const standalone = parseStandaloneErAliasLine(line)
    if (standalone) {
      const rawTrimmed = standalone.rawAlias.trim()
      if (!isSimpleQuoted(rawTrimmed) && !ER_SIMPLE_LABEL_RE.test(rawTrimmed)) {
        const clean = stripOuterQuotes(rawTrimmed)
        output[i] = `${standalone.indent}${standalone.entity}["${escapeQuoted(clean)}"]${standalone.rest}`
      }
    }
    if (opensErAttributeBlock(trimmed)) inBlock = true
  }

  if (extractedAliases.size === 0) return output

  const aliasLines = [...extractedAliases.entries()].map(
    ([entity, alias]) => `${bodyIndent}${entity}["${escapeQuoted(alias)}"]`,
  )
  output.splice(headerIndex + 1, 0, ...aliasLines)
  return output
}

const FLOWCHART_SKIP_LINE_RE = /^(?:%%|(?:classDef|class|style|linkStyle|click|direction)(?:\s|$))/
const FLOWCHART_UNSAFE_LABEL_RE = /[()/\\:;{}]/
const FLOW_ID_CHAR_RE = /[\p{L}\p{N}_-]/u

function hasNodeIdBeforeBracket(line: string, bracketIdx: number): boolean {
  let end = bracketIdx - 1
  while (end >= 0 && isHorizontalSpace(line[end])) end -= 1
  if (end < 0 || !FLOW_ID_CHAR_RE.test(line[end])) return false
  let start = end
  let hasNonHyphen = false
  while (start >= 0 && FLOW_ID_CHAR_RE.test(line[start])) {
    if (line[start] !== '-') hasNonHyphen = true
    start -= 1
  }
  return hasNonHyphen
}

/**
 * Single-pass O(n) normalizer for unquoted single-bracket rectangle nodes `ID[...]`
 * containing lexer-breaking punctuation such as `(`, `)`, `/`, `\`, `:`, `;`, `{`, `}`.
 */
function normalizeFlowchartLine(line: string): string {
  const trimmed = line.trimStart()
  if (!trimmed || FLOWCHART_SKIP_LINE_RE.test(trimmed)) return line
  if (!line.includes('[') || !line.includes(']')) return line

  // Precompute matching closing `]` for every `[` in one linear stack pass,
  // skipping double-quoted strings and `|...|` edge labels without O(n^2) re-scanning.
  const matchClose = new Int32Array(line.length).fill(-1)
  const stack: number[] = []
  let noMoreQuotes = false
  let noMorePipes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"' && !noMoreQuotes) {
      let j = i + 1
      while (j < line.length && !(line[j] === '"' && line[j - 1] !== '\\')) j += 1
      if (j < line.length) {
        i = j
        continue
      }
      noMoreQuotes = true
    }
    if (ch === '|' && stack.length === 0 && !noMorePipes) {
      const nextPipe = line.indexOf('|', i + 1)
      if (nextPipe !== -1) {
        i = nextPipe
        continue
      }
      noMorePipes = true
    }
    if (ch === '[') {
      stack.push(i)
    } else if (ch === ']' && stack.length > 0) {
      const openIdx = stack.pop()!
      matchClose[openIdx] = i
    }
  }

  let out = ''
  let changed = false
  noMoreQuotes = false
  noMorePipes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"' && !noMoreQuotes) {
      let j = i + 1
      while (j < line.length && !(line[j] === '"' && line[j - 1] !== '\\')) j += 1
      if (j < line.length) {
        out += line.slice(i, j + 1)
        i = j
        continue
      }
      noMoreQuotes = true
    }
    if (ch === '|' && !noMorePipes) {
      const nextPipe = line.indexOf('|', i + 1)
      if (nextPipe !== -1) {
        out += line.slice(i, nextPipe + 1)
        i = nextPipe
        continue
      }
      noMorePipes = true
    }

    if (ch === '[' && hasNodeIdBeforeBracket(line, i)) {
      const next = line[i + 1]
      const closeIdx = matchClose[i]
      const isSpecialOrQuoted =
        next === '"' || next === '[' || next === '(' || next === '/' || next === '\\' || next === '`'
      if (!isSpecialOrQuoted && closeIdx > i + 1) {
        const inner = line.slice(i + 1, closeIdx)
        if (FLOWCHART_UNSAFE_LABEL_RE.test(inner)) {
          out += `["${escapeQuoted(inner)}"]`
          i = closeIdx
          changed = true
          continue
        }
      }
    }

    out += ch
  }

  return changed ? out : line
}

export function normalizeMermaidFallback(source: string): string | null {
  if (source.length > MAX_NORMALIZE_LENGTH) return null
  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n'
  const rawLines = source.split(/\r?\n/)
  const { kind, headerIndex } = detectDiagramHeader(rawLines)
  if (headerIndex === -1) return null

  // Only normalize structural curly quotes on body lines after the diagram header,
  // skipping comments and directive lines (and preserving YAML frontmatter).
  const lines = rawLines.map((line, index) => {
    if (index <= headerIndex) return line
    const trimmed = line.trimStart()
    if (!trimmed || trimmed.startsWith('%%')) return line
    if (kind === 'flowchart' && FLOWCHART_SKIP_LINE_RE.test(trimmed)) return line
    return normalizeStructuralCurlyQuotes(line)
  })

  let normalizedLines = lines
  if (kind === 'er') {
    normalizedLines = normalizeErDiagram(lines, headerIndex)
  } else if (kind === 'flowchart') {
    normalizedLines = lines.map((line, index) => (index > headerIndex ? normalizeFlowchartLine(line) : line))
  }

  const result = normalizedLines.join(lineEnding)
  return result === source ? null : result
}
