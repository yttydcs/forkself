import { useLayoutEffect, type RefObject } from 'react'

export type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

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

// Align to the header controls, reserving the navigator's corner where space permits.
export function dockPosition(stage: Bounds, nav: Bounds | undefined, bar: Bounds, width: number) {
  const gap = 10
  let left = Math.max(stage.left + gap, Math.min(bar.right, stage.right - gap) - width)
  let top = stage.top + gap
  if (nav && left + width + gap > nav.left) {
    if (nav.left - gap - width >= stage.left + gap) left = nav.left - gap - width
    else if (stage.bottom - nav.bottom >= 180) top = nav.bottom + gap
  }
  return { left, top, maxHeight: Math.max(0, stage.bottom - top - gap) }
}

function pinBounds(pin: HTMLElement) {
  const button = pin.getBoundingClientRect()
  const box = pin.parentElement?.classList.contains('is-box') && pin.parentElement.getBoundingClientRect()
  return box ? {
    left: Math.min(box.left, button.left), right: Math.max(box.right, button.right),
    top: Math.min(box.top, button.top), bottom: Math.max(box.bottom, button.bottom),
  } : button
}

export function useReviewCallout(popover: RefObject<HTMLElement | null>, open: boolean, pinId?: string, anchor?: Bounds, scope?: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const card = popover.current
    const bar = card?.parentElement
    const stage = scope?.current ?? bar?.closest('.review-host')?.querySelector('.attachment-preview-stage')
    if (!open || !card || !stage || !bar) return
    const nav = stage.querySelector('.preview-navigator')
    const position = () => {
      const viewport = stage.getBoundingClientRect()
      const origin = bar.getBoundingClientRect()
      const avoid = nav?.getBoundingClientRect()
      const width = card.offsetWidth
      const dock = dockPosition(viewport, avoid, origin, width)
      const pin = pinId ? stage.querySelector<HTMLElement>('[data-note-id][aria-pressed="true"]') : null
      const mark = pin && pin.dataset.noteId === pinId ? pinBounds(pin) : anchor
      card.style.setProperty('--review-room', dock.maxHeight + 'px')
      const point = mark && calloutPosition(viewport, mark, width, card.offsetHeight, avoid)
      card.style.left = Math.round((point?.left ?? dock.left) - origin.left) + 'px'
      card.style.top = Math.round((point?.top ?? dock.top) - origin.top) + 'px'
    }
    position()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    for (const element of [stage, bar, card, nav]) if (element) resize?.observe(element)
    // Document pages can mount after selection. Zooming and orbiting also move pins without resizing the stage.
    const movement = pinId ? new MutationObserver(position) : undefined
    movement?.observe(stage, { childList: true, subtree: true, attributeFilter: ['style', 'aria-pressed'] })
    stage.addEventListener('scroll', position, true)
    return () => {
      resize?.disconnect()
      movement?.disconnect()
      stage.removeEventListener('scroll', position, true)
    }
  }, [popover, open, pinId, anchor, scope])
}
