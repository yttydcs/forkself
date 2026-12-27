import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DocumentAnchor, ReviewRegion } from './attachment-review-contract'
import type { ImageReviewOverlay } from './image-viewer'
import './document-review.css'

type Pin = ImageReviewOverlay['pins'][number]
type Focus = { id: string; region: ReviewRegion }
type Review = ImageReviewOverlay & { focus?: Focus; groups: Map<string, Pin[]> }
const Context = createContext<Review | undefined>(undefined)

export function useDocumentReview() {
  return useContext(Context)
}

function keyOf(anchor: DocumentAnchor) {
  if (anchor.kind === 'web') return 'web'
  if (anchor.kind === 'source') return 'source:' + anchor.line
  if (anchor.kind === 'xlsx') return 'xlsx:' + anchor.cell + ':' + anchor.sheet
  if (anchor.kind === 'docx') return 'docx:' + anchor.block
  return anchor.kind + ':' + anchor.page
}

export function DocumentReview({ overlay, focus, children }: {
  overlay?: ImageReviewOverlay; focus?: Focus; children: ReactNode
}) {
  const pins = overlay?.pins
  const groups = useMemo(() => {
    const groups = new Map<string, Pin[]>()
    for (const pin of pins ?? []) {
      if (!pin.document) continue
      const key = keyOf(pin.document)
      const group = groups.get(key)
      if (group) group.push(pin)
      else groups.set(key, [pin])
    }
    return groups
  }, [pins])
  return <Context.Provider value={overlay && { ...overlay, groups, focus }}>{children}</Context.Provider>
}

function point(box: DOMRect, event: { clientX: number; clientY: number }) {
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
}

export function placeDocumentPoint(review: Review, event: React.MouseEvent<HTMLElement>,
  anchor: Extract<DocumentAnchor, {kind:'docx' | 'xlsx'}>, text: string) {
  const box = event.currentTarget.getBoundingClientRect()
  if (!box.width || !box.height) return
  const excerpt = Array.from(text.slice(0, 500).replace(/[\p{Cc}\s]+/gu, ' ').trim()).slice(0, 240).join('')
  review.onPlace({
    ...point(box, event), width: 0, height: 0,
    document: { ...anchor, ...(excerpt && { excerpt }) },
  })
}

function markerStyle(region: ReviewRegion) {
  return {
    left: region.x * 100 + '%', top: region.y * 100 + '%',
    width: region.width * 100 + '%', height: region.height * 100 + '%',
  }
}

export function DocumentMarker({ pin, review, offset }: {
  pin: Pin; review: ImageReviewOverlay & { focus?: Focus }; offset?: {x: number; y: number}
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const selected = pin.id === review.selectedId
  useEffect(() => {
    if (pin.id === review.focus?.id) ref.current?.scrollIntoView?.({ block: 'center', inline: 'center' })
  }, [review.focus, pin.id])
  const position = pin.document?.kind === 'docx' ? { left: -16, top: pin.y * 100 + '%' }
    : pin.document?.kind === 'xlsx' ? { left: 7, top: 6 } : markerStyle(pin)
  return <span className={'document-mark' + (pin.width ? ' is-box' : '') + (selected ? ' is-selected' : '')}
    style={offset ? { ...position, translate: offset.x + 'px ' + offset.y + 'px' } : position}>
    <button ref={ref} type="button" className="document-pin" data-note-id={pin.id}
      aria-label={'标注 ' + pin.number} aria-pressed={selected} title={pin.label}
      data-resolved={pin.resolved || undefined}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); review.onSelect(pin.id) }}>{pin.number}</button>
  </span>
}

export function documentMarks(review: Review | undefined, anchor: DocumentAnchor) {
  return review?.groups.get(keyOf(anchor))?.map(pin => <DocumentMarker key={pin.id} pin={pin} review={review} />)
}

export function ReviewBlock({ block, children }: { block: number; children: ReactNode }) {
  const review = useDocumentReview()
  const anchor = { kind: 'docx', block } as const
  return <div className="document-block" data-review-block={block}
    onClick={review?.placing ? e => placeDocumentPoint(review, e, anchor, e.currentTarget.firstElementChild?.textContent ?? '') : undefined}>
    {children}
    {documentMarks(review, anchor)}
  </div>
}

function bounds(box: DOMRect, start: {x: number; y: number}, end: {x: number; y: number}) {
  const width = Math.abs(end.x - start.x)
  const height = Math.abs(end.y - start.y)
  if (width * box.width < 4 || height * box.height < 4) return { ...start, width: 0, height: 0 }
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height }
}

export function ReviewPage({ page, kind, children, disabled }: {
  page: number; kind: 'pdf' | 'pptx'; children: ReactNode; disabled?: boolean
}) {
  const review = useDocumentReview()
  const anchor = { kind, page }
  return <ReviewCanvas review={disabled ? undefined : review} anchor={() => anchor} page={page}>
    {children}
    {!disabled && documentMarks(review, anchor)}
  </ReviewCanvas>
}

export function ReviewCanvas({ review, anchor, page, children }: {
  review?: ImageReviewOverlay; anchor: (rect: DOMRect) => DocumentAnchor; page?: number; children: ReactNode
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  const [box, setBox] = useState<ReviewRegion>()
  const placing = !!review?.placing
  function reset() { start.current = null; setBox(undefined) }
  useEffect(() => { reset() }, [placing, page])
  return <div className={'document-page' + (placing ? ' is-placing' : '')}
    onPointerDown={e => {
      if (!placing || e.button !== 0 || start.current) return
      const rect = e.currentTarget.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = { id: e.pointerId, ...point(rect, e) }
    }}
    onPointerMove={e => {
      if (!placing || !start.current || start.current.id !== e.pointerId) return
      const rect = e.currentTarget.getBoundingClientRect()
      setBox(bounds(rect, start.current, point(rect, e)))
    }}
    onPointerUp={e => {
      if (!placing || !start.current || start.current.id !== e.pointerId) return
      const rect = e.currentTarget.getBoundingClientRect()
      const { x, y, width, height } = bounds(rect, start.current, point(rect, e))
      reset()
      if (rect.width && rect.height) review?.onPlace({ x, y, width, height, document: anchor(rect) })
    }}
    onLostPointerCapture={reset} onPointerCancel={reset}>
    {children}
    {placing && box && <span className="document-mark is-box" style={markerStyle(box)} />}
  </div>
}
