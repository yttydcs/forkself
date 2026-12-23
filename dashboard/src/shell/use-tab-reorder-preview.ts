import { useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, RefObject } from 'react'
import type { WorkspaceTab } from '@/workspace-state'

export const TAB_WIDTH = 160
export const TAB_GAP = 3
export const TAB_STEP = TAB_WIDTH + TAB_GAP

type Preview = { from: number; to: number; shift: number; step: number }

// CSS transforms move the previews, but never change these hit targets.
function placement(list: HTMLElement, clientX: number, grip: number, from: number, count: number, virtual: boolean): Preview {
  const draggedLeft = clientX - grip - list.getBoundingClientRect().left + list.scrollLeft
  const tabs = virtual ? null : list.querySelectorAll<HTMLElement>('.workspace-tab')
  const left = (i: number) => tabs ? tabs[i].offsetLeft : i * TAB_STEP
  const width = (i: number) => tabs ? tabs[i].offsetWidth : TAB_WIDTH
  // A neighbour yields when the leading edge crosses its original midpoint,
  // regardless of where the user grabbed the tab.
  const edge = draggedLeft < left(from) ? draggedLeft : draggedLeft + width(from)
  let slot = 0
  if (virtual) {
    slot = Math.max(0, Math.min(count, Math.floor((edge + TAB_WIDTH / 2 + TAB_GAP) / TAB_STEP)))
  } else {
    while (slot < count && edge >= left(slot) + width(slot) / 2) slot++
  }
  const to = slot > from ? slot - 1 : slot
  const shift = left(to) - left(from) + (to > from ? width(to) - width(from) : 0)
  return { from, to, shift, step: width(from) + TAB_GAP }
}

export function useTabReorderPreview(
  tabList: RefObject<HTMLDivElement | null>,
  tabs: readonly WorkspaceTab[],
  sourceId: string | undefined,
  virtual: boolean,
) {
  const from = sourceId ? tabs.findIndex(tab => tab.id === sourceId) : -1
  const [preview, setPreview] = useState<Preview | null>(null)
  const [pending, setPending] = useState<(Preview & { source: WorkspaceTab }) | null>(null)
  const frame = useRef<number | null>(null)
  const grip = useRef(0)
  function begin(offsetX: number) {
    clear()
    grip.current = offsetX
  }
  function stopScroll() {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }
  useLayoutEffect(() => stopScroll, [tabs, from])

  function hover(clientX: number) {
    stopScroll()
    const list = tabList.current
    if (!list || from < 0) return
    const bounds = list.getBoundingClientRect()
    const edge = Math.min(32, bounds.width / 4)
    const direction = clientX < bounds.left + edge ? -1 : clientX > bounds.right - edge ? 1 : 0
    const last = list.scrollLeft
    if (direction) list.scrollLeft += direction * 8
    if (list.scrollLeft !== last) frame.current = requestAnimationFrame(() => hover(clientX))
    const next = placement(list, clientX, grip.current, from, tabs.length, virtual)
    setPreview(prev => prev?.from === next.from && prev.to === next.to && prev.step === next.step && prev.shift === next.shift ? prev : next)
  }
  function clear() {
    stopScroll()
    setPreview(null)
  }
  async function drop(event: DragEvent<HTMLElement>, onDrop: (event: DragEvent<HTMLElement>, index?: number) => void) {
    const list = tabList.current
    if (!list || from < 0) return
    clear()
    // Account confirmation can be asynchronous. Hold the preview until the
    // real order arrives so tabs don't spring back between drop and commit.
    const next = { ...placement(list, event.clientX, grip.current, from, tabs.length, virtual), source: tabs[from] }
    setPending(next)
    try {
      await onDrop(event, next.to)
    } finally {
      setPending(current => current === next ? null : current)
    }
  }
  const current = pending && tabs[pending.from]?.id === pending.source.id ? pending
    : preview?.from === from ? preview : null
  function offset(index: number) {
    if (!current) return 0
    const { from, to, shift, step } = current
    if (index === from) return shift
    if (index > from && index <= to) return -step
    if (index < from && index >= to) return step
    return 0
  }
  return { begin, hover, clear, drop, offset, source: current?.from }
}
