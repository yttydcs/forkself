import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Maximize, Minus, Plus, RotateCw } from 'lucide-react'
import { Button } from './ui'
import './image-viewer.css'

type ImageViewerProps = {
  src: string
  alt: string
  onError?: () => void
  onBackdropClick?: () => void
}

type Point = { x: number; y: number }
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

export function ImageViewer(props: ImageViewerProps) {
  return <ImageCanvas key={props.src} {...props} />
}

function ImageCanvas({ src, alt, onError, onBackdropClick }: ImageViewerProps) {
  const viewport = useRef<HTMLButtonElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const moved = useRef(false)
  const backdrop = useRef(false)
  const [broken, setBroken] = useState(false)
  const [view, setView] = useState(initial)
  const { scale, fitted, minZoom, ready } = geometry(view)
  const isFit = view.zoom === null && view.x === 0 && view.y === 0
  const enlargeSmall = ready && fitted === 1

  useLayoutEffect(() => {
    const node = viewport.current
    if (!node) return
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
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer?.disconnect()
      if (!observer) window.removeEventListener('resize', measure)
      node.removeEventListener('wheel', wheel)
    }
  }, [broken])

  function start(event: PointerEvent<HTMLButtonElement>) {
    const active = pointers.current
    if (event.button !== 0 || active.size >= 2) return
    moved.current = active.size > 0
    backdrop.current = event.target === event.currentTarget
    active.set(event.pointerId, relativePoint(event.currentTarget, event))
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = pointers.current
    const from = active.get(event.pointerId)
    if (!from) return
    const to = relativePoint(event.currentTarget, event)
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
    pointers.current.delete(event.pointerId)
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

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case '+': case '=': setView(prev => step(prev, 1)); break
      case '-': setView(prev => step(prev, -1)); break
      case '0': reset(); break
      case '1': originalSize(); break
      case 'r': case 'R': rotate(); break
      default: {
        if (event.target !== viewport.current || isFit || !ready) return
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
  const label = isFit ? (enlargeSmall ? '放大图片' : '查看原始大小') : '恢复适应窗口'
  const percent = ready ? `${Math.round(scale * 100) || '<1'}%` : '—'
  return (
    <div className="image-viewer" onKeyDown={keyDown}>
      <button
        ref={viewport}
        type="button"
        className="image-viewer-viewport"
        aria-label={label}
        aria-pressed={!isFit}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onClick={event => {
          if (event.detail && moved.current) return
          if (event.detail && backdrop.current) { onBackdropClick?.(); return }
          if (!isFit) { reset(); return }
          const anchor = event.detail ? relativePoint(event.currentTarget, event) : center
          setView(prev => zoomTo(prev, enlargeSmall ? 2 : 1, anchor))
        }}
      >
        <img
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
      <div className="image-viewer-tools" role="group" aria-label="图片工具">
        <Button variant="quiet" className="icon-button" aria-label="缩小" title="缩小 (−)"
          disabled={scale <= minZoom} onClick={() => setView(prev => step(prev, -1))}><Minus size={16} /></Button>
        <Button variant="quiet" className="image-viewer-percent" title="原始大小 (1:1)" aria-label="原始大小"
          aria-pressed={view.zoom === 1} aria-description={ready ? `当前缩放 ${percent}` : '正在加载图片'}
          onClick={originalSize}>
          {percent}
        </Button>
        <Button variant="quiet" className="icon-button" aria-label="放大" title="放大 (+)"
          disabled={scale >= maxZoom} onClick={() => setView(prev => step(prev, 1))}><Plus size={16} /></Button>
        <span className="image-viewer-divider" aria-hidden="true" />
        <Button variant="quiet" className="icon-button" aria-label="适应窗口" title="适应窗口 (0)"
          aria-pressed={isFit} onClick={reset}><Maximize size={15} /></Button>
        <Button variant="quiet" className="icon-button" aria-label="顺时针旋转" title="顺时针旋转 (R)"
          onClick={rotate}><RotateCw size={15} /></Button>
      </div>
    </div>
  )
}
