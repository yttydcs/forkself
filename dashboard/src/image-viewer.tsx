import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ImageMinimap } from './image-minimap'
import type { ReviewRegion } from './attachment-review-contract'
import { PreviewNavigator } from './preview-navigator'
import './image-viewer.css'

type ImageViewerProps = {
  src: string
  alt: string
  onError?: () => void
  onBackdropClick?: () => void
  compactTools?: boolean
  review?: ImageReviewOverlay
}

type Point = { x: number; y: number }
export type ImageReviewRegion = ReviewRegion
export type ImageReviewOverlay = {
  elements?: readonly ReviewRegion[]
  dismissNote?: () => void
  pins: readonly (ImageReviewRegion & { id: string; number: number; label?: string; resolved?: boolean })[]
  selectedId?: string
  placing: boolean
  onPlace: (region: ImageReviewRegion) => void
  onSelect: (id: string) => void
}

type View = Point & {
  width: number
  height: number
  imageWidth: number
  imageHeight: number
  rotation: number
  zoom: number | null
}

const center = { x: 0, y: 0 }
const fit = { ...center, zoom: null }
const initial: View = { ...fit, width: 0, height: 0, imageWidth: 0, imageHeight: 0, rotation: 0 }
const steps = [0.1, 0.125, 0.2, 0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8]
const maxZoom = steps[steps.length - 1]

// Allow blank space on either side, but leave enough of the image to grab.
function panLimit(viewport: number, image: number) {
  return (viewport + image) / 2 - Math.min(40, viewport / 2, image)
}

function geometry(view: View) {
  const sideways = view.rotation % 180 !== 0
  const w = sideways ? view.imageHeight : view.imageWidth
  const h = sideways ? view.imageWidth : view.imageHeight
  const ready = w > 0 && h > 0 && view.width > 0 && view.height > 0
  const fitted = ready ? Math.min(1, view.width / w, view.height / h) : 1
  const scale = view.zoom ?? fitted
  return {
    ready, scale, fitted, minZoom: Math.min(steps[0], fitted / 2),
    limitX: ready ? panLimit(view.width, w * scale) : 0,
    limitY: ready ? panLimit(view.height, h * scale) : 0,
  }
}

function bounded(view: View): View {
  const { limitX, limitY } = geometry(view)
  return { ...view, x: Math.max(-limitX, Math.min(limitX, view.x)), y: Math.max(-limitY, Math.min(limitY, view.y)) }
}

// Points are relative to the viewport center. Keep the same image pixel under
// the cursor or pinch midpoint while staying within reach.
function zoomTo(view: View, target: number, from = center, to = from): View {
  const { minZoom, scale } = geometry(view)
  const zoom = Math.max(minZoom, Math.min(maxZoom, target))
  const ratio = zoom / scale
  return bounded({ ...view, zoom, x: to.x + (view.x - from.x) * ratio, y: to.y + (view.y - from.y) * ratio })
}

function step(view: View, direction: 1 | -1) {
  const { scale, minZoom, fitted } = geometry(view)
  const stops = [...steps, fitted].sort((a, b) => a - b)
  const next = direction > 0
    ? stops.find(value => value > scale + 0.0001) ?? maxZoom
    : stops.filter(value => value < scale - 0.0001).at(-1) ?? minZoom
  return next === fitted ? { ...view, ...fit } : zoomTo(view, next)
}

function relativePoint(element: HTMLElement, event: { clientX: number; clientY: number }): Point {
  const rect = element.getBoundingClientRect()
  return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 }
}

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

// Mirror the image transform in both directions. Coordinates on the wire stay
// relative to the unrotated image, while numbers remain upright at any zoom.
function rotatePoint({ x, y }: Point, degrees: number): Point {
  switch (degrees % 360) {
    case 90: return { x: -y, y: x }
    case 180: return { x: -x, y: -y }
    case 270: return { x: y, y: -x }
    default: return { x, y }
  }
}

function imagePoint(view: View, scale: number, p: Point) {
  const { x, y } = rotatePoint({ x: p.x - view.x, y: p.y - view.y }, 360 - view.rotation)
  return { x: x / (view.imageWidth * scale) + .5, y: y / (view.imageHeight * scale) + .5 }
}

function clampPoint({ x, y }: Point) {
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
}

function markRegion(start: Point, end: Point, view: View, scale: number): ImageReviewRegion {
  const width = Math.abs(end.x - start.x)
  const height = Math.abs(end.y - start.y)
  if (width * view.imageWidth * scale < 3 || height * view.imageHeight * scale < 3) return { ...start, width: 0, height: 0 }
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height }
}

const interactiveTags = new Set(['a', 'button', 'label', 'summary'])

// A control usually includes its text and icon. Prefer it to those descendants,
// then choose the tightest match regardless of the order returned by the frame.
function elementAt(elements: readonly ReviewRegion[] | undefined, point: Point) {
  if (!elements) return
  let match: ReviewRegion | undefined
  let interactive = false
  for (const region of elements) {
    if (!region.element || region.width <= 0 || region.height <= 0 ||
      point.x < region.x || point.y < region.y || point.x >= region.x + region.width || point.y >= region.y + region.height) continue
    const control = interactiveTags.has(region.element.tag)
    if (!match || (control !== interactive ? control : region.width * region.height < match.width * match.height)) {
      match = region
      interactive = control
    }
  }
  return match
}

function regionStyle(view: View, scale: number, region: ImageReviewRegion) {
  const { x, y } = rotatePoint({
    x: (region.x + region.width / 2 - .5) * view.imageWidth * scale,
    y: (region.y + region.height / 2 - .5) * view.imageHeight * scale,
  }, view.rotation)
  const sideways = view.rotation % 180 !== 0
  const w = region.width * view.imageWidth * scale
  const h = region.height * view.imageHeight * scale
  const width = sideways ? h : w
  const height = sideways ? w : h
  return { left: view.width / 2 + view.x + x - width / 2, top: view.height / 2 + view.y + y - height / 2, width, height }
}

export function ImageViewer(props: ImageViewerProps) {
  return <ImageCanvas key={props.src} {...props} />
}

function ImageCanvas({ src, alt, onError, onBackdropClick, review, compactTools }: ImageViewerProps) {
  const image = useRef<HTMLImageElement>(null)
  const viewport = useRef<HTMLButtonElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const moved = useRef(false)
  const backdrop = useRef(false)
  const [broken, setBroken] = useState(false)
  const [view, setView] = useState(initial)
  const { scale, fitted, minZoom, ready } = geometry(view)
  const [drawing, setDrawing] = useState<{
    pointerId: number; start: Point; region: ImageReviewRegion; tapOrigin?: Point
  } | null>(null)
  const [hover, setHover] = useState<{ view: View; region: ReviewRegion }>()
  const placing = ready && review?.placing
  const elements = placing && review.elements?.length ? review.elements : undefined
  const hovered = hover?.view === view && elements?.includes(hover.region) ? hover.region : undefined
  const lastSelection = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!ready || lastSelection.current === review?.selectedId) return
    lastSelection.current = review?.selectedId
    const pin = review?.pins.find(item => item.id === review.selectedId)
    if (pin) revealPin(pin)
  }, [ready, review, view, scale])
  const isFit = view.zoom === null && view.x === 0 && view.y === 0
  const enlargeSmall = ready && fitted === 1

  useLayoutEffect(() => {
    const node = viewport.current
    const surface = node?.parentElement
    if (!node || !surface) return
    function measure() {
      if (!node) return
      const { clientWidth: width, clientHeight: height } = node
      if (width && height) setView(prev => bounded({ ...prev, width, height }))
    }
    function wheel(event: WheelEvent) {
      if (!node || !event.deltaY || event.metaKey || event.shiftKey) return
      event.preventDefault()
      const anchor = relativePoint(node, event)
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1
      const factor = Math.exp(Math.max(-0.5, Math.min(0.5, -event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.002))))
      setView(prev => zoomTo(prev, geometry(prev).scale * factor, anchor))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(node)
    if (!observer) window.addEventListener('resize', measure)
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', measure)
      surface.removeEventListener('wheel', wheel)
    }
  }, [broken])

  function start(event: PointerEvent<HTMLButtonElement>) {
    const active = pointers.current
    if (event.button !== 0 || active.size >= 2) return
    if (hover) setHover(undefined)
    moved.current = active.size > 0 || Boolean(placing || review?.dismissNote)
    review?.dismissNote?.()
    backdrop.current = event.target === event.currentTarget
    const p = relativePoint(event.currentTarget, event)
    active.set(event.pointerId, p)
    event.currentTarget.setPointerCapture(event.pointerId)
    if (placing && active.size === 1) {
      const start = imagePoint(view, scale, p)
      if (start.x >= 0 && start.y >= 0 && start.x <= 1 && start.y <= 1) {
        const tapOrigin = elements && !event.altKey ? p : undefined
        setDrawing({ pointerId: event.pointerId, start, tapOrigin, region: { ...start, width: 0, height: 0 } })
      }
    } else if (drawing) {
      setDrawing(null)
    }
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = pointers.current
    const from = active.get(event.pointerId)
    if (!from) {
      if (!elements || active.size || event.pointerType === 'touch') return
      const hit = event.altKey ? undefined : elementAt(elements, imagePoint(view, scale, relativePoint(event.currentTarget, event)))
      if (hit !== hovered) setHover(hit && { view, region: hit })
      return
    }
    const to = relativePoint(event.currentTarget, event)
    if (placing && drawing?.pointerId === event.pointerId) {
      active.set(event.pointerId, to)
      const region = markRegion(drawing.start, clampPoint(imagePoint(view, scale, to)), view, scale)
      const tapOrigin = drawing.tapOrigin && distance(drawing.tapOrigin, to) < 3 ? drawing.tapOrigin : undefined
      setDrawing({ ...drawing, region, tapOrigin })
      return
    }
    if (!moved.current && distance(from, to) < (event.pointerType === 'touch' ? 4 : 2)) return
    moved.current = true
    const other = active.size === 2 ? Array.from(active.values()).find(point => point !== from) : undefined
    active.set(event.pointerId, to)
    if (other) {
      const ratio = distance(to, other) / Math.max(1, distance(from, other))
      setView(prev => zoomTo(prev, geometry(prev).scale * ratio, midpoint(from, other), midpoint(to, other)))
    } else {
      setView(prev => bounded({ ...prev, x: prev.x + to.x - from.x, y: prev.y + to.y - from.y }))
    }
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    if (!pointers.current.delete(event.pointerId) || drawing?.pointerId !== event.pointerId) return
    setDrawing(null)
    if (event.type === 'pointerup' && placing) {
      const to = relativePoint(event.currentTarget, event)
      const end = clampPoint(imagePoint(view, scale, to))
      const { start, tapOrigin } = drawing
      const hit = tapOrigin && !event.altKey && distance(tapOrigin, to) < 3 ? elementAt(elements, start) : undefined
      review.onPlace(hit ?? markRegion(start, end, view, scale))
    }
  }

  function reset() {
    setView(prev => ({ ...prev, ...fit }))
  }

  function originalSize() {
    setView(prev => ({ ...prev, ...center, zoom: 1 }))
  }

  function rotate() {
    setView(prev => bounded({ ...prev, ...center, rotation: (prev.rotation + 90) % 360 }))
  }

  function revealPin(pin: ImageReviewRegion) {
    const { left, top } = regionStyle(view, scale, pin)
    if (left >= 0 && left <= view.width && top >= 0 && top <= view.height) {
      const host = viewport.current?.closest('.review-host')
      const rect = viewport.current?.getBoundingClientRect()
      if (!host || !rect) return
      const covered = Array.from(host.querySelectorAll('.preview-navigator, .review-dock:not([hidden])')).some(el => {
        const box = el.getBoundingClientRect()
        const x = left + rect.left
        const y = top + rect.top
        return x + 24 > box.left && x - 24 < box.right && y + 24 > box.top && y - 24 < box.bottom
      })
      if (!covered) return
    }
    setView(bounded({ ...view, x: view.x + view.width / 2 - left, y: view.y + view.height / 2 - top }))
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case '+': case '=': setView(prev => step(prev, 1)); break
      case '-': setView(prev => step(prev, -1)); break
      case '0': reset(); break
      case '1': originalSize(); break
      case 'r': case 'R': rotate(); break
      default: {
        if (event.target !== viewport.current || (isFit && !placing) || !ready) return
        const dx = event.key === 'ArrowLeft' ? 48 : event.key === 'ArrowRight' ? -48 : 0
        const dy = event.key === 'ArrowUp' ? 48 : event.key === 'ArrowDown' ? -48 : 0
        if (!dx && !dy) return
        setView(prev => bounded({ ...prev, x: prev.x + dx, y: prev.y + dy }))
      }
    }
    event.preventDefault()
    event.stopPropagation()
  }

  if (broken) return <div className="image-viewer-error" role="alert">无法预览此图片，请尝试下载。</div>
  const label = placing ? '在图片上标注' : isFit ? (enlargeSmall ? '放大图片' : '查看原始大小') : '恢复适应窗口'
  const keyboardPoint = placing ? { ...clampPoint(imagePoint(view, scale, center)), width: 0, height: 0 } : null
  const keyboardHit = keyboardPoint && !drawing ? elementAt(elements, keyboardPoint) : undefined
  const description = elements
    ? '单击选择元素，按住 Alt 单击标记位置，拖动自由框选。方向键移动图片，回车选择准星处的元素或位置。'
    : '单击标注位置，拖动框选区域。也可以用方向键移动图片，按回车标注准星位置。'
  const percent = ready ? `${Math.round(scale * 100) || '<1'}%` : '—'
  return (
    <div className="image-viewer" onKeyDown={keyDown}>
      <div className="image-viewer-surface">
        <button
          ref={viewport}
          type="button"
          className={`image-viewer-viewport${placing ? ' is-placing' : ''}`}
          aria-label={label}
          aria-pressed={placing ? undefined : !isFit}
          aria-description={placing ? description : undefined}
          onPointerLeave={() => { if (hover) setHover(undefined) }}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          onClick={event => {
            if (review?.placing) {
              if (!event.detail && keyboardPoint) review.onPlace(event.altKey ? keyboardPoint : keyboardHit ?? keyboardPoint)
              return
            }
            if (event.detail && moved.current) return
            if (event.detail && backdrop.current) { onBackdropClick?.(); return }
            if (!isFit) { reset(); return }
            const anchor = event.detail ? relativePoint(event.currentTarget, event) : center
            setView(prev => zoomTo(prev, enlargeSmall ? 2 : 1, anchor))
          }}
        >
          <img
            ref={image}
            src={src}
            alt={alt}
            className="image-viewer-image"
            draggable={false}
            onError={() => { setBroken(true); onError?.() }}
            onLoad={event => {
              const { naturalWidth: imageWidth, naturalHeight: imageHeight } = event.currentTarget
              setView(prev => bounded({ ...prev, imageWidth, imageHeight }))
            }}
            style={{ transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) rotate(${view.rotation}deg) scale(${scale})` }}
          />
        </button>
        {review && ready && (
          <div className="image-review-overlay">
            {review.pins.map(pin => {
              const position = regionStyle(view, scale, pin)
              return <div key={pin.id} className={`image-review-region${pin.width ? ' is-box' : ''}${pin.id === review.selectedId ? ' is-selected' : ''}`}
                style={position}>
                <button type="button" className="image-review-pin" aria-label={`标注 ${pin.number}`} title={pin.label}
                  data-note-id={pin.id} data-resolved={pin.resolved || undefined}
                  data-below={position.top < 30 || undefined} data-left={position.left > view.width - 42 || undefined}
                  aria-pressed={pin.id === review.selectedId} onFocus={() => revealPin(pin)} onClick={() => review.onSelect(pin.id)}>
                  {pin.number}
                </button>
              </div>
            })}
            {placing && drawing && <div className={`image-review-region is-draft${drawing.region.width ? ' is-box' : ''}`}
              style={regionStyle(view, scale, drawing.region)} />}
            {hovered && !drawing && <div className="image-review-region is-box is-hovered" aria-hidden
              style={regionStyle(view, scale, hovered)} />}
            {keyboardPoint && !drawing && !hovered && <div aria-hidden
              className={keyboardHit ? 'image-review-target image-review-region is-box' : 'image-review-target'}
              style={regionStyle(view, scale, keyboardHit ?? keyboardPoint)} />}
          </div>
        )}
      </div>
      <PreviewNavigator label="图片工具" percent={percent} compact={!!compactTools || view.height < 310 || view.width < 295}
        overview={ready && <ImageMinimap image={image} view={view} scale={scale}
          onPan={offset => setView(prev => bounded({ ...prev, ...offset }))} />}
        min={scale <= minZoom} max={scale >= maxZoom} original={view.zoom === 1}
        onZoom={direction => setView(prev => step(prev, direction))} onOriginal={originalSize}
        onRotate={rotate}
        onReset={() => setView(prev => ({ ...prev, ...fit, rotation: 0 }))} />
    </div>
  )
}
