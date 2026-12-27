import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ImageReviewOverlay } from './image-viewer'

function sourcePoint(pre: HTMLElement, x: number, y: number) {
  const doc = pre.ownerDocument
  const pos = doc.caretPositionFromPoint?.(x, y)
  const range = pos ? undefined : doc.caretRangeFromPoint?.(x, y)
  const node = pos?.offsetNode ?? range?.startContainer
  if (!node || !pre.contains(node)) return
  const prefix = doc.createRange()
  prefix.selectNodeContents(pre)
  prefix.setEnd(node, pos?.offset ?? range!.startOffset)
  const before = prefix.toString()
  const text = pre.textContent ?? ''
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1
  const excerpt = Array.from(text.slice(start, start + 500).split(/[\r\n]/, 1)[0]
    .replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, 240).join('')
  let line = 1
  const breaks = /\r\n?|\n/g
  while (breaks.test(before)) line++
  return { kind: 'source' as const, line, ...(excerpt && { excerpt }) }
}

// Measure only annotated lines. Splitting the highlighter's spans into a DOM
// element per line can create a million nodes even in a small text file.
function measureLines(pre: HTMLElement, source: string, lines: number[]) {
  const positions = new Map<number, number>()
  const breaks = /\r\n?|\n/g
  const walker = pre.ownerDocument.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
  const range = pre.ownerDocument.createRange()
  const top = pre.getBoundingClientRect().top
  const height = parseFloat(getComputedStyle(pre).lineHeight) || 20
  let node = walker.nextNode(), start = 0, line = 1
  for (const target of lines) {
    while (line < target) {
      if (!breaks.exec(source)) return positions
      line++
    }
    const offset = breaks.lastIndex
    while (node && offset >= start + (node.nodeValue?.length ?? 0) && offset < source.length) {
      start += node.nodeValue?.length ?? 0
      node = walker.nextNode()
    }
    if (!node || offset - start > (node.nodeValue?.length ?? 0)) break
    range.setStart(node, offset - start)
    range.collapse(true)
    const rect = range.getBoundingClientRect?.()
    positions.set(line, rect?.height ? rect.top - top + rect.height / 2 : (line - 0.5) * height + pre.offsetTop)
  }
  return positions
}

export function SourceReview({ review, source, children }: {
  review?: ImageReviewOverlay; source: string; children: ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  const pins = useMemo(() => review?.pins.flatMap(pin =>
    pin.document?.kind === 'source' ? [{ ...pin, line: pin.document.line }] : []) ?? [], [review?.pins])
  const [positions, setPositions] = useState(new Map<number, number>())
  const selected = pins.find(p => p.id === review?.selectedId)
  useLayoutEffect(() => {
    const parent = host.current
    if (!parent || !pins.length) return
    const lines = Array.from(new Set(pins.map(pin => pin.line))).sort((a, b) => a - b)
    function update() {
      const pre = parent?.querySelector('pre')
      if (pre) setPositions(measureLines(pre, source, lines))
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(parent)
    return () => observer?.disconnect()
  }, [pins, source])
  const ready = !!selected && positions.has(selected.line)
  useLayoutEffect(() => {
    if (ready) host.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: 'center' })
  }, [ready, selected?.id])

  if (!review || !source) return children
  return <div className={'source-review' + (review.placing ? ' is-placing' : '')} ref={host}
    onClick={review.placing ? event => {
      const pre = event.currentTarget.querySelector('pre')
      if (!pre || !pre.contains(event.target as Node)) return
      const document = sourcePoint(pre, event.clientX, event.clientY)
      if (document) review.onPlace({ x: 0, y: 0, width: 0, height: 0, document })
    } : undefined}>
    {children}
    {pins.map(pin => positions.has(pin.line) &&
      <button type="button" className="document-pin" key={pin.id} data-note-id={pin.id}
        style={{ top: positions.get(pin.line) }} data-resolved={pin.resolved || undefined}
        aria-label={'标注 ' + pin.number + '，第 ' + pin.line + ' 行'} title={pin.label}
        aria-pressed={pin.id === review.selectedId} onClick={() => review.onSelect(pin.id)}>{pin.number}</button>)}
  </div>
}
