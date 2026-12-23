import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent, type RefObject } from 'react'

type Point = { x: number; y: number }
type MinimapProps = {
  image: RefObject<HTMLImageElement | null>
  view: Point & { width: number; height: number; imageWidth: number; imageHeight: number; rotation: number }
  scale: number
  onPan: (offset: Point) => void
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value))
}

export function ImageMinimap({ image, view, scale, onPan }: MinimapProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<(Point & { id: number }) | null>(null)
  const { rotation, imageWidth, imageHeight } = view
  const sideways = rotation % 180 !== 0
  const width = sideways ? imageHeight : imageWidth
  const height = sideways ? imageWidth : imageHeight
  const ratio = width / height

  // Use the decoded frame. Panning and zooming only move the overlay, never refetch the file.
  useLayoutEffect(() => {
    const source = image.current
    const thumb = canvas.current
    if (!source || !thumb || typeof CanvasRenderingContext2D === 'undefined') return
    const context = thumb.getContext('2d')
    if (!context) return
    const factor = Math.min(1, 560 / width, 240 / height)
    thumb.width = Math.max(1, Math.round(width * factor))
    thumb.height = Math.max(1, Math.round(height * factor))
    context.translate(thumb.width / 2, thumb.height / 2)
    context.rotate(rotation * Math.PI / 180)
    context.scale(factor, factor)
    context.drawImage(source, -imageWidth / 2, -imageHeight / 2)
  }, [image, width, height, rotation, imageWidth, imageHeight])

  const w = width * scale
  const h = height * scale
  const cx = .5 - view.x / w
  const cy = .5 - view.y / h
  const left = clamp(cx - view.width / (2 * w))
  const right = clamp(cx + view.width / (2 * w))
  const top = clamp(cy - view.height / (2 * h))
  const bottom = clamp(cy + view.height / (2 * h))

  function navigate(event: PointerEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      const inside = x >= left && x <= right && y >= top && y <= bottom
      drag.current = { id: event.pointerId, x: inside ? x - cx : 0, y: inside ? y - cy : 0 }
      if (inside) return
    }
    if (drag.current?.id !== event.pointerId) return
    onPan({ x: (.5 - clamp(x - drag.current.x)) * w, y: (.5 - clamp(y - drag.current.y)) * h })
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null
  }

  return <button type="button" className="image-minimap" aria-label="图片小地图"
    aria-description="点击或拖动蓝框移动视野。方向键平移，回车居中。"
    style={{ '--image-ratio': ratio } as CSSProperties}
    onPointerDown={navigate} onPointerMove={navigate} onPointerUp={end} onPointerCancel={end}
    onLostPointerCapture={end} onClick={event => { if (event.detail === 0) onPan({ x: 0, y: 0 }) }}
    onKeyDown={event => {
      const dx = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0
      const dy = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
      if (!dx && !dy) return
      event.preventDefault()
      event.stopPropagation()
      onPan({ x: view.x + dx * view.width / 8, y: view.y + dy * view.height / 8 })
    }}>
    <canvas ref={canvas} aria-hidden />
    <span className="preview-map-window" style={{
      left: left * 100 + '%', top: top * 100 + '%',
      width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%',
    }} />
  </button>
}
