import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DocumentMarker, ReviewCanvas } from './document-review'
import type { ImageReviewOverlay } from './image-viewer'
import { PreviewCaptureContext } from './preview-capture-context'
import { IsolatedHtmlPreview } from './isolated-html-preview'

export type PreviewSelection = { text: string; x: number; y: number }

type Size = { width: number; height: number }

function fitWebRegion(view: Size, pin: Size & { x: number; y: number }, pane: Size) {
  // Keep a small target legible on a phone. For a large selection, zoom out
  // just enough to include the full box and its marker.
  const scale = Math.min(1,
    Math.max(0.8, Math.min(pane.width / view.width, pane.height / view.height)),
    Math.max(1, pane.width - 32) / Math.max(1, pin.width * view.width),
    Math.max(1, pane.height - 32) / Math.max(1, pin.height * view.height))
  const w = view.width * scale, h = view.height * scale
  const left = w <= pane.width ? (pane.width - w) / 2
    : Math.max(pane.width - w, Math.min(0, pane.width / 2 - (pin.x + pin.width / 2) * w))
  const top = h <= pane.height ? 0
    : Math.max(pane.height - h, Math.min(0, pane.height / 2 - (pin.y + pin.height / 2) * h))
  return { scale, left, top }
}

export function WebPreview({ source, review, onSelection }: {
  source: string
  review?: ImageReviewOverlay
  onSelection?: (selection: PreviewSelection | null) => void
}) {
  const capture = useContext(PreviewCaptureContext)
  const host = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState({ x: 0, y: 0 })
  const [size, setSize] = useState<Size>()
  const focused = review?.pins.find(pin => pin.id === review.selectedId)
  const selected = focused?.document
  const view = selected?.kind === 'web' ? selected.viewport : undefined
  const x = view?.scrollX, y = view?.scrollY
  // Polling notes must not move a prototype the user has already scrolled.
  const target = useMemo(() => x !== undefined && y !== undefined ? { x, y } : undefined, [x, y, review?.selectedId])
  useEffect(() => () => onSelection?.(null), [onSelection])

  // A responsive page may place the same control somewhere else at a different
  // width. Inspect existing pins at the original viewport, without reloading it.
  const inspect = !!view && !review?.placing
  useLayoutEffect(() => {
    const element = host.current
    if (!element || !inspect) return
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [inspect])
  const fit = inspect && view && focused && size?.width && size.height
    ? fitWebRegion(view, focused, size) : undefined
  const scale = fit?.scale ?? 1
  const style = fit && view ? {
    width: view.width, height: view.height, left: fit.left, top: fit.top,
    transform: 'scale(' + scale + ')', '--pin-size': 1 / scale,
  } : undefined

  return <div ref={host} className="web-preview">
    <div ref={surface} className="web-preview-surface" style={style}>
      <ReviewCanvas review={review} anchor={rect => ({
        kind: 'web', viewport: {
          width: Math.round(rect.width), height: Math.round(rect.height), scrollX: scroll.x, scrollY: scroll.y,
        },
      })}>
        <IsolatedHtmlPreview source={source} registerCapture={capture?.registerCapture}
          inactive={capture?.reading || review?.placing} scrollToPosition={target}
          onScrollPosition={(x, y) => setScroll(current => x === current.x && y === current.y ? current : { x, y })}
          onTextSelection={selection => {
            const rect = surface.current?.getBoundingClientRect()
            onSelection?.(selection && rect
              ? { text: selection.text, x: rect.left + selection.x * scale, y: rect.top + selection.y * scale }
              : null)
          }} />
        {!capture?.reading && review?.pins.map(pin => {
          if (pin.document?.kind !== 'web') return null
          const { scrollX, scrollY } = pin.document.viewport
          return <DocumentMarker key={pin.id} pin={pin} review={review}
            offset={{ x: scrollX - scroll.x, y: scrollY - scroll.y }} />
        })}
      </ReviewCanvas>
    </div>
  </div>
}
