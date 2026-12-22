import type { MemoryItemSummary, MemoryLinkRef, MemoryNodeRef, MemoryRelatedHit, MemoryTreeNode } from './memory-contract'
import type { ChoiceOption } from './select-control'

function isCyclicParent(
  itemId: string,
  parentId: string,
  byId: ReadonlyMap<string, MemoryItemSummary>,
): boolean {
  if (parentId === itemId) return true
  const visited = new Set<string>([itemId])
  let cursor: string | undefined = parentId
  while (cursor) {
    if (visited.has(cursor)) return true
    visited.add(cursor)
    cursor = byId.get(cursor)?.parentId
  }
  return false
}

export function partitionMemoryTree(
  items: readonly MemoryItemSummary[],
  hasMoreItems = false,
): { roots: MemoryTreeNode[]; deferredNodes: MemoryTreeNode[] } {
  const byId = new Map<string, MemoryItemSummary>()
  const indexById = new Map<string, number>()
  items.forEach((item, index) => {
    byId.set(item.id, item)
    indexById.set(item.id, index)
  })

  const nodesById = new Map<string, MemoryTreeNode>()
  for (const item of items) {
    nodesById.set(item.id, { ...item, children: [] })
  }

  const roots: MemoryTreeNode[] = []
  const deferredNodes: MemoryTreeNode[] = []
  for (const item of items) {
    const node = nodesById.get(item.id)!
    const parentId = item.parentId
    if (parentId && byId.has(parentId) && !isCyclicParent(item.id, parentId, byId)) {
      nodesById.get(parentId)!.children.push(node)
    } else if (parentId && !byId.has(parentId) && hasMoreItems) {
      // Parent may reside on an unloaded page; do not misrepresent this node as a root document.
      deferredNodes.push(node)
    } else {
      roots.push(node)
    }
  }

  const compareNodes = (left: MemoryTreeNode, right: MemoryTreeNode): number => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
    const leftOrder = left.sortOrder ?? 0
    const rightOrder = right.sortOrder ?? 0
    if (leftOrder !== rightOrder) return leftOrder - rightOrder
    if (left.updatedAt !== right.updatedAt) return right.updatedAt.localeCompare(left.updatedAt)
    return (indexById.get(left.id) ?? 0) - (indexById.get(right.id) ?? 0)
  }

  const sortRecursive = (list: MemoryTreeNode[]) => {
    list.sort(compareNodes)
    for (const node of list) {
      if (node.children.length > 0) sortRecursive(node.children)
    }
  }

  sortRecursive(roots)
  sortRecursive(deferredNodes)
  return { roots, deferredNodes }
}

export function buildMemoryTree(items: readonly MemoryItemSummary[]): MemoryTreeNode[] {
  return partitionMemoryTree(items, false).roots
}

export function getMemoryAncestors(
  items: readonly MemoryItemSummary[],
  targetId: string,
): MemoryNodeRef[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  const current = byId.get(targetId)
  if (!current?.parentId) return []
  const visited = new Set<string>([targetId])
  const ancestors: MemoryNodeRef[] = []
  let cursor: string | undefined = current.parentId
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    const parent = byId.get(cursor)
    if (!parent) break
    ancestors.unshift({
      id: parent.id,
      scope: parent.scope,
      ...(parent.projectId ? { projectId: parent.projectId } : {}),
      ...(parent.libraryId ? { libraryId: parent.libraryId } : {}),
      ...(parent.parentId ? { parentId: parent.parentId } : {}),
      title: parent.title,
      summary: parent.summary,
      ...(parent.childCount !== undefined ? { childCount: parent.childCount } : {}),
    })
    cursor = parent.parentId
  }
  return ancestors
}

export function getMemoryDescendantIds(
  items: readonly MemoryItemSummary[],
  rootId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const item of items) {
    if (!item.parentId) continue
    const list = childrenByParent.get(item.parentId) ?? []
    list.push(item.id)
    childrenByParent.set(item.parentId, list)
  }
  const result = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length > 0) {
    const next = queue.shift()!
    for (const childId of childrenByParent.get(next) ?? []) {
      if (!result.has(childId)) {
        result.add(childId)
        queue.push(childId)
      }
    }
  }
  return result
}

export function buildParentOptions(
  items: readonly MemoryItemSummary[],
  excludeId?: string,
  fallbackParent?: { id: string; title: string },
): ChoiceOption<string>[] {
  const excluded = excludeId ? getMemoryDescendantIds(items, excludeId) : new Set<string>()
  const tree = buildMemoryTree(items)
  const options: ChoiceOption<string>[] = [{ value: '', label: '无（根文档）' }]
  const seen = new Set<string>([''])

  const walk = (nodes: readonly MemoryTreeNode[], depth: number) => {
    for (const node of nodes) {
      if (excluded.has(node.id)) continue
      const prefix = depth > 0 ? `${'　'.repeat(Math.min(depth, 5))}└ ` : ''
      options.push({ value: node.id, label: `${prefix}${node.title}` })
      seen.add(node.id)
      if (node.children.length > 0) walk(node.children, depth + 1)
    }
  }

  walk(tree, 0)
  if (fallbackParent?.id && !seen.has(fallbackParent.id) && !excluded.has(fallbackParent.id)) {
    options.push({ value: fallbackParent.id, label: fallbackParent.title || fallbackParent.id })
  }
  return options
}

function escapeMarkdownLinkLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]')
}

function resolveWikilinkTarget(
  rawTarget: string,
  links: readonly MemoryLinkRef[],
  items: readonly MemoryItemSummary[],
): { id: string; defaultLabel: string } | null {
  const trimmed = rawTarget.trim()
  if (!trimmed) return null

  if (/^mem_[^\s[\]|]+$/.test(trimmed)) {
    const matchedItem = items.find((entry) => entry.id === trimmed)
    const matchedLink = links.find((entry) => entry.kind === 'memory' && entry.targetId === trimmed)
    return {
      id: trimmed,
      defaultLabel: matchedItem?.title || matchedLink?.title || trimmed,
    }
  }

  const normalized = trimmed.toLocaleLowerCase()
  // 1. Prefer Controller's authoritative wikilink resolution (works even when the target doc is off-page).
  // Match strictly against link.title (NOT link.label) so [[Runbook|Ops]] cannot hijack a separate [[Ops]] wikilink.
  const wikilinkMatch = links.find(
    (entry) =>
      entry.fromWikilink === true &&
      entry.kind === 'memory' &&
      entry.resolved &&
      Boolean(entry.targetId) &&
      entry.title?.trim().toLocaleLowerCase() === normalized,
  )
  if (wikilinkMatch) {
    return { id: wikilinkMatch.targetId, defaultLabel: wikilinkMatch.title || trimmed }
  }

  // 2. Match active documents in the current scope (title first, then alias).
  // Never fall back to explicit cross-project resource links (fromWikilink !== true).
  const itemByTitle = items.find((entry) => entry.title.trim().toLocaleLowerCase() === normalized)
  if (itemByTitle) {
    return { id: itemByTitle.id, defaultLabel: itemByTitle.title }
  }
  const itemByAlias = items.find((entry) =>
    entry.aliases?.some((alias) => alias.trim().toLocaleLowerCase() === normalized),
  )
  if (itemByAlias) {
    return { id: itemByAlias.id, defaultLabel: itemByAlias.title }
  }

  return null
}

export function memoryReferenceUri(kind: 'memory' | 'table', id: string): string {
  return `forkself://${kind}/${encodeURIComponent(id)}`
}

function replaceWikilinksInPlainText(
  segment: string,
  links: readonly MemoryLinkRef[],
  items: readonly MemoryItemSummary[],
): string {
  return segment.replace(/(\\*)(\[\[([^[\]\r\n]+?)\]\])/g, (full, slashes: string, rawLink: string, inner: string) => {
    // Odd number of leading backslashes escapes the opening bracket (e.g. \[[Example]]).
    if (slashes.length % 2 === 1) return full
    const pipeIndex = inner.indexOf('|')
    const rawTarget = (pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner).trim()
    const explicitLabel = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : ''
    const resolved = resolveWikilinkTarget(rawTarget, links, items)
    if (!resolved) return `${slashes}${rawLink}`
    const label = explicitLabel || (rawTarget.startsWith('mem_') ? resolved.defaultLabel : rawTarget)
    return `${slashes}[${escapeMarkdownLinkLabel(label)}](${memoryReferenceUri('memory', resolved.id)})`
  })
}

function replaceWikilinksOutsideCodeSpans(
  text: string,
  links: readonly MemoryLinkRef[],
  items: readonly MemoryItemSummary[],
): string {
  if (!text.includes('[[')) return text
  // Scan single-line and multiline backtick code spans according to CommonMark backtick runs.
  let cursor = 0
  let plainStart = 0
  let out = ''

  while (cursor < text.length) {
    const ch = text[cursor]
    if (ch === '`') {
      // Count preceding backslashes to respect escaped opening backtick.
      let backslashes = 0
      for (let i = cursor - 1; i >= 0 && text[i] === '\\'; i -= 1) backslashes += 1
      let runEnd = cursor + 1
      while (runEnd < text.length && text[runEnd] === '`') runEnd += 1
      const runLen = runEnd - cursor

      if (backslashes % 2 === 0) {
        // Search forward (across newlines) for a matching closing backtick run of exact length runLen.
        let search = runEnd
        let closeStart = -1
        while (search < text.length) {
          if (text[search] === '`') {
            let end = search + 1
            while (end < text.length && text[end] === '`') end += 1
            if (end - search === runLen) {
              closeStart = search
              break
            }
            search = end
          } else {
            search += 1
          }
        }
        if (closeStart >= 0) {
          if (cursor > plainStart) {
            out += replaceWikilinksInPlainText(text.slice(plainStart, cursor), links, items)
          }
          const spanEnd = closeStart + runLen
          out += text.slice(cursor, spanEnd)
          cursor = spanEnd
          plainStart = spanEnd
          continue
        }
      }
      cursor = runEnd
      continue
    }
    cursor += 1
  }

  if (plainStart < text.length) {
    out += replaceWikilinksInPlainText(text.slice(plainStart), links, items)
  }
  return out
}

function stripBlockquotePrefix(line: string): { depth: number; rest: string } {
  let depth = 0
  let index = 0
  while (index < line.length) {
    let spaces = 0
    while (index + spaces < line.length && line[index + spaces] === ' ' && spaces < 3) spaces += 1
    if (line[index + spaces] === '>') {
      depth += 1
      index += spaces + 1
      if (line[index] === ' ') index += 1
    } else {
      break
    }
  }
  return { depth, rest: line.slice(index) }
}

function leadingIndentInfo(line: string, startCol = 0): { width: number; index: number } {
  let width = 0
  let index = 0
  while (index < line.length) {
    const ch = line[index]
    if (ch === ' ') {
      width += 1
      index += 1
    } else if (ch === '\t') {
      width += 4 - ((startCol + width) % 4)
      index += 1
    } else {
      break
    }
  }
  return { width, index }
}

function parseListItemMarker(
  rest: string,
  indentWidth: number,
  indentIndex: number,
): { contentIndent: number; startsIndentedCode: boolean } | null {
  const afterIndent = rest.slice(indentIndex)
  const match = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/.exec(afterIndent)
  if (!match) return null
  const markerWidth = match[1].length
  const ws = match[2]
  if (!ws) return { contentIndent: indentWidth + markerWidth + 1, startsIndentedCode: false }
  const wsWidth = leadingIndentInfo(ws, indentWidth + markerWidth).width
  // CommonMark: if 5+ columns of whitespace follow a list marker on a non-empty line,
  // the content column is marker + 1 and the remainder of that line is an indented code block.
  const hasContentAfterWs = afterIndent.length > match[0].length
  const startsIndentedCode = hasContentAfterWs && wsWidth >= 5
  const padding = startsIndentedCode ? 1 : wsWidth
  return { contentIndent: indentWidth + markerWidth + padding, startsIndentedCode }
}

export function preprocessMemoryWikilinks(
  markdown: string,
  links: readonly MemoryLinkRef[] = [],
  items: readonly MemoryItemSummary[] = [],
): string {
  if (!markdown || !markdown.includes('[[')) return markdown
  // Preserve backtick/tilde fenced blocks (including blockquote-prefixed and list-nested fences),
  // 4-space indented code blocks (both top-level and nested inside list items), and single/multiline code spans.
  const lines = markdown.split('\n')
  const output: string[] = []
  let activeFenceChar: '`' | '~' | null = null
  let activeFenceLen = 0
  let activeFenceQuoteDepth = 0
  let activeFenceIndent = 0
  let plainBuffer: string[] = []
  let prevWasBlankOrStart = true
  let listIndentStack: number[] = []
  let inIndentedCode = false

  const flushPlain = () => {
    if (plainBuffer.length === 0) return
    output.push(replaceWikilinksOutsideCodeSpans(plainBuffer.join('\n'), links, items))
    plainBuffer = []
  }

  for (const line of lines) {
    const trimmedCr = line.endsWith('\r') ? line.slice(0, -1) : line
    const { depth: quoteDepth, rest } = stripBlockquotePrefix(trimmedCr)

    if (activeFenceChar !== null) {
      if (quoteDepth < activeFenceQuoteDepth) {
        activeFenceChar = null
        activeFenceLen = 0
        activeFenceQuoteDepth = 0
        activeFenceIndent = 0
      } else {
        output.push(line)
        if (quoteDepth === activeFenceQuoteDepth) {
          const { width, index } = leadingIndentInfo(rest)
          if (width <= activeFenceIndent + 3) {
            const closeMatch = new RegExp(`^${activeFenceChar}{${activeFenceLen},}[ \\t]*$`).exec(rest.slice(index))
            if (closeMatch) {
              activeFenceChar = null
              activeFenceLen = 0
              activeFenceQuoteDepth = 0
              activeFenceIndent = 0
              prevWasBlankOrStart = false
            }
          }
        }
        continue
      }
    }

    const isBlank = rest.trim().length === 0
    if (isBlank) {
      if (inIndentedCode) {
        output.push(line)
      } else {
        plainBuffer.push(line)
      }
      prevWasBlankOrStart = true
      continue
    }

    const { width: indentWidth, index: indentIndex } = leadingIndentInfo(rest)
    const contentAfterIndent = rest.slice(indentIndex)

    // Unwind list items whose content column is strictly greater than the current line's indent
    // when we are not continuing an indented code block inside the deepest list item.
    let currentListIndent = listIndentStack.length > 0 ? listIndentStack[listIndentStack.length - 1] : 0
    const codeThreshold = currentListIndent + 4

    // Indented code block (4+ columns beyond current list item content column, or 4+ at top level).
    if (indentWidth >= codeThreshold && (prevWasBlankOrStart || inIndentedCode)) {
      flushPlain()
      inIndentedCode = true
      prevWasBlankOrStart = false
      output.push(line)
      continue
    }

    inIndentedCode = false
    while (listIndentStack.length > 0 && indentWidth < listIndentStack[listIndentStack.length - 1]) {
      listIndentStack.pop()
    }
    currentListIndent = listIndentStack.length > 0 ? listIndentStack[listIndentStack.length - 1] : 0

    // Detect fenced code blocks (backticks or tildes, optionally inside blockquotes or list items).
    if (indentWidth <= currentListIndent + 3) {
      const openMatch = /^(`{3,}|~{3,})/.exec(contentAfterIndent)
      if (openMatch) {
        const marker = openMatch[1]
        const fenceChar = marker[0] as '`' | '~'
        const info = contentAfterIndent.slice(marker.length)
        if (fenceChar === '~' || !info.includes('`')) {
          flushPlain()
          prevWasBlankOrStart = false
          activeFenceChar = fenceChar
          activeFenceLen = marker.length
          activeFenceQuoteDepth = quoteDepth
          activeFenceIndent = currentListIndent
          output.push(line)
          continue
        }
      }
    }

    // Track nested list item content columns when a list marker starts within +3 columns of current container.
    if (indentWidth <= currentListIndent + 3) {
      const markerInfo = parseListItemMarker(rest, indentWidth, indentIndex)
      if (markerInfo !== null) {
        listIndentStack = [...listIndentStack, markerInfo.contentIndent]
        if (markerInfo.startsIndentedCode) {
          flushPlain()
          inIndentedCode = true
          prevWasBlankOrStart = false
          output.push(line)
          continue
        }
      }
    }

    prevWasBlankOrStart = false
    plainBuffer.push(line)
  }

  flushPlain()
  return output.join('\n')
}

export function stripLeadingMatchingH1(markdown: string, title: string): string {
  const normalizedTitle = title.trim().toLocaleLowerCase()
  if (!markdown || !normalizedTitle) return markdown
  const lines = markdown.split('\n')
  let firstIdx = 0
  while (firstIdx < lines.length && lines[firstIdx].trim() === '') firstIdx += 1
  if (firstIdx >= lines.length) return markdown
  const match = /^ {0,3}#\s+(.+?)\s*#*\s*$/.exec(lines[firstIdx].replace(/\r$/, ''))
  if (!match) return markdown
  if (match[1].trim().toLocaleLowerCase() !== normalizedTitle) return markdown
  let nextIdx = firstIdx + 1
  while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx += 1
  return lines.slice(nextIdx).join('\n')
}

export type MergedMemoryRelatedHit = {
  item: MemoryItemSummary
  relation: 'outgoing' | 'incoming' | 'both'
  viaIds: string[]
}

export function mergeRelatedHits(hits: readonly MemoryRelatedHit[]): MergedMemoryRelatedHit[] {
  const byId = new Map<string, MergedMemoryRelatedHit>()
  const order: string[] = []
  for (const hit of hits) {
    const existing = byId.get(hit.item.id)
    if (!existing) {
      byId.set(hit.item.id, {
        item: hit.item,
        relation: hit.relation,
        viaIds: [...new Set(hit.viaIds)],
      })
      order.push(hit.item.id)
    } else {
      if (existing.relation !== hit.relation) existing.relation = 'both'
      for (const id of hit.viaIds) {
        if (!existing.viaIds.includes(id)) existing.viaIds.push(id)
      }
    }
  }
  return order.map((id) => byId.get(id)!)
}

export function parseMemoryAliases(value: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of value.split(/[,，\r\n]+/)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

export function appendReferenceLink(content: string, label: string, uri: string): string {
  const link = `[${escapeMarkdownLinkLabel(label.trim() || uri)}](${uri})`
  if (!content) return link
  if (content.endsWith('\n\n')) return `${content}${link}`
  if (content.endsWith('\n')) return `${content}\n${link}`
  return `${content}\n\n${link}`
}
