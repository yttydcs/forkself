import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

export type EarlierHistory = {
  before: number
  partialTurn: boolean
  loading: boolean
  error?: string
  load: () => void
}

const initialScreens = 2.25
// A long sequence of status updates can yield pages with no visible rows.
// Limit speculative reads until the reader asks to scroll further.
const maxAutomaticPages = 6

function closeToTop(element: HTMLElement) {
  return element.scrollTop <= Math.min(480, element.clientHeight * 0.65)
}

function snapshot(container: HTMLElement) {
  const viewport = container.getBoundingClientRect()
  const fallback = { top: container.scrollTop, height: container.scrollHeight }
  for (const row of container.querySelectorAll<HTMLElement>('[data-focus-seq], [data-history-anchor]')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue
    return {
      ...fallback,
      anchor: {
        seq: row.dataset.focusSeq,
        history: row.dataset.historyAnchor,
        start: row.dataset.seqStart,
        top: rect.top - viewport.top,
        bottom: rect.bottom - viewport.top,
      },
    }
  }
  return { ...fallback, anchor: undefined }
}

function restore(container: HTMLElement, previous: ReturnType<typeof snapshot>) {
  const { anchor } = previous
  const row = anchor && container.querySelector<HTMLElement>(anchor.history
    ? `[data-history-anchor="${anchor.history}"]` : `[data-focus-seq="${anchor.seq}"]`)
  if (row) {
    const rect = row.getBoundingClientRect()
    const viewport = container.getBoundingClientRect()
    // A split assistant reply can grow upwards while keeping the same end sequence.
    const edge = row.dataset.seqStart === anchor.start ? 'top' : 'bottom'
    const shift = rect[edge] - viewport.top - anchor[edge]
    if (Math.abs(shift) >= 0.5) container.scrollTop += shift
    return true
  }
  return false
}

export function useEarlierHistory(
  sessionId: string,
  history: EarlierHistory | undefined,
  scroll: RefObject<HTMLDivElement | null>,
  nearBottom: RefObject<boolean>,
  setNearBottom: (value: boolean) => void,
) {
  const lastTop = useRef(0)
  const automaticPages = useRef(0)
  const pending = useRef<{ sessionId: string; before: number; position: ReturnType<typeof snapshot> } | null>(null)
  const settling = useRef<ReturnType<typeof snapshot> | null>(null)
  const before = history?.before
  const loading = history?.loading
  const error = history?.error

  const request = useCallback((followBottom: boolean) => {
    const element = scroll.current
    if (!element || !history || history.loading || pending.current) return
    settling.current = null
    pending.current = { sessionId, before: history.before, position: snapshot(element) }
    if (!followBottom) {
      setNearBottom(false)
    }
    history.load()
  }, [history, scroll, sessionId, setNearBottom])

  const load = useCallback(() => request(false), [request])

  const fill = useCallback(() => {
    const element = scroll.current
    if (!history || history.loading || history.error || pending.current || !element || element.clientHeight <= 0) return
    const follow = nearBottom.current || element.scrollHeight <= element.clientHeight
    const needsMore = follow ? element.scrollHeight < element.clientHeight * initialScreens : closeToTop(element)
    if (!needsMore) {
      automaticPages.current = 0
      return
    }
    if (automaticPages.current >= maxAutomaticPages) return
    automaticPages.current++
    request(follow)
  }, [history, nearBottom, request, scroll])

  useLayoutEffect(() => { automaticPages.current = 0 }, [sessionId])

  useLayoutEffect(() => {
    const element = scroll.current
    if (!element) return
    settling.current = null
    lastTop.current = element.scrollTop
    if (pending.current?.sessionId !== sessionId) pending.current = null
    // Another pane showing this session may have requested the same page.
    if (loading && before && !pending.current && !nearBottom.current) {
      pending.current = { sessionId, before, position: snapshot(element) }
    }
    const request = pending.current
    if (!request || (loading && request.before === before)) return
    pending.current = null
    if (nearBottom.current) return
    if (before === undefined || before < request.before) {
      const position = request.position
      if (restore(element, position)) {
        position.height = element.scrollHeight
        settling.current = position
      } else {
        element.scrollTop = position.top + element.scrollHeight - position.height
      }
    }
    lastTop.current = element.scrollTop
    if (element.clientHeight > 0 && element.scrollHeight <= element.clientHeight) {
      setNearBottom(true)
    } else if (loading && before) {
      // The session may be catching up on older, still-active approval requests.
      pending.current = { sessionId, before, position: snapshot(element) }
    }
  }, [sessionId, before, loading, error, nearBottom, scroll, setNearBottom])

  // A short page may produce neither a scrollbar nor a resize. Recheck after
  // each completed page, once the latest row or reading anchor is in position.
  useLayoutEffect(() => {
    if (!before || loading || error) return
    const frame = requestAnimationFrame(fill)
    return () => cancelAnimationFrame(frame)
  }, [before, loading, error, fill])

  // content-visibility replaces estimated row heights across several frames.
  // Keep the same row pinned through those resizes until the reader moves.
  const onHistoryResize = useCallback((element: HTMLElement) => {
    const position = settling.current
    if (position && position.height !== element.scrollHeight) {
      if (nearBottom.current || !restore(element, position)) {
        settling.current = null
      } else {
        position.height = element.scrollHeight
        lastTop.current = element.scrollTop
      }
    }
    fill()
  }, [nearBottom, fill])

  function scrollEarlier() {
    if (!history || loading || error || pending.current) return
    automaticPages.current = 0
    fill()
  }

  function onHistoryScroll(element: HTMLElement) {
    const previous = lastTop.current
    lastTop.current = element.scrollTop
    if (settling.current) {
      if (previous === element.scrollTop || settling.current.height !== element.scrollHeight) return
      settling.current = null
    }
    if (!history || element.clientHeight <= 0 || element.scrollHeight <= element.clientHeight) return
    if (pending.current) {
      const position = pending.current.position
      if (position.height !== element.scrollHeight) {
        pending.current.position = snapshot(element)
      } else {
        // Track user motion without measuring every row on every scroll event.
        if (position.anchor) {
          const delta = position.top - element.scrollTop
          position.anchor.top += delta
          position.anchor.bottom += delta
        }
        position.top = element.scrollTop
      }
      return
    }
    if (element.scrollTop < previous && closeToTop(element)) scrollEarlier()
  }

  return { load, onHistoryScroll, onHistoryResize, scrollEarlier }
}
