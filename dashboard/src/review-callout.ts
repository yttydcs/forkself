import { useLayoutEffect, type RefObject } from 'react'

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

// Try the sides of the entire selection before falling back to the space above or below it.
export function calloutPosition(stage: Bounds, mark: Bounds, width: number, height: number, nav?: Bounds) {
  const gap = 12
  const minX = stage.left + gap
  const minY = stage.top + gap
  const maxX = stage.right - gap - width
  const maxY = stage.bottom - gap - height
  if (maxX < minX || maxY < minY || mark.left > stage.right || mark.top > stage.bottom ||
    mark.right < stage.left || mark.bottom < stage.top) return

  const top = Math.max(minY, Math.min(mark.top, maxY))
  const left = Math.max(minX, Math.min(mark.left, maxX))
  return [
    { left: mark.right + gap, top },
    { left: mark.left - gap - width, top },
    { left, top: mark.bottom + gap },
    { left, top: mark.top - gap - height },
  ].find(p => p.left >= minX && p.left <= maxX && p.top >= minY && p.top <= maxY &&
    (!nav || p.left + width <= nav.left - gap || p.top >= nav.bottom + gap))
}

// The list opens above its button. In a narrow split its scroll area ends below the map.
export function dockPosition(stage: Bounds, nav: Bounds, dock: Bounds, width: number) {
  const gap = 10
  const left = Math.max(stage.left + gap, Math.min(dock.left, stage.right - width - gap))
  const bottom = Math.min(stage.bottom, dock.top) - gap
  const top = left + width + gap > nav.left ? nav.bottom : stage.top
  return { left, bottom, maxHeight: Math.max(64, bottom - top - gap) }
}

export function useReviewCallout(popover: RefObject<HTMLDivElement | null>, open: boolean, pinId?: string) {
  useLayoutEffect(() => {
    const card = popover.current
    const bar = card?.parentElement
    const dock = bar?.closest('.review-dock')
    const stage = dock?.closest('.review-host')?.querySelector('.attachment-preview-stage')
    if (!open || !card || !stage || !bar || !dock) return
    const nav = stage.querySelector('.preview-navigator')
    if (!nav) return
    const pin = pinId ? stage.querySelector<HTMLElement>('.image-review-region.is-selected .image-review-pin') : null
    const area = pin?.parentElement
    const clear = () => {
      card.style.removeProperty('left')
      card.style.removeProperty('bottom')
      card.style.removeProperty('--review-room')
    }
    const position = () => {
      const viewport = stage.getBoundingClientRect()
      const origin = bar.getBoundingClientRect()
      const toolbar = dock.getBoundingClientRect()
      const avoid = nav.getBoundingClientRect()
      const width = card.offsetWidth
      const list = dockPosition(viewport, avoid, toolbar, width)
      card.style.setProperty('--review-room', list.maxHeight + 'px')
      const height = card.offsetHeight
      let point
      if (area && pin?.isConnected && pin.dataset.noteId === pinId) {
        const button = pin.getBoundingClientRect()
        const box = area.getBoundingClientRect()
        const bounds = {
          left: Math.min(box.left, button.left), right: Math.max(box.right, button.right),
          top: Math.min(box.top, button.top), bottom: Math.max(box.bottom, button.bottom),
        }
        const { left, right, top, bottom } = viewport
        point = calloutPosition({ left, right, top, bottom: Math.min(bottom, toolbar.top) }, bounds, width, height, avoid)
      }
      card.style.left = Math.round((point?.left ?? list.left) - origin.left) + 'px'
      card.style.bottom = Math.round(origin.bottom - (point ? point.top + height : list.bottom)) + 'px'
    }
    position()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    for (const element of [stage, dock, bar, card, nav, pin]) if (element) resize?.observe(element)
    // Wheel zoom and rotation move regions without necessarily resizing the preview.
    const movement = area && new MutationObserver(position)
    if (area) movement?.observe(area, { attributes: true, attributeFilter: ['style', 'class'] })
    return () => { resize?.disconnect(); movement?.disconnect(); clear() }
  }, [popover, open, pinId])
}
