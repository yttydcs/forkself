import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

export type EarlierHistory = {
  before: number
  partialTurn: boolean
  loading: boolean
  error?: string
  load: () => void
}

const topThreshold = 40

function snapshot(container: HTMLElement) {
  const viewport = container.getBoundingClientRect()
  const fallback = { top: container.scrollTop, height: container.scrollHeight }
  for (const row of container.querySelectorAll<HTMLElement>('[data-focus-seq]')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue
    return {
      ...fallback,
      anchor: {
        seq: row.dataset.focusSeq,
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
  const row = anchor && container.querySelector<HTMLElement>(`[data-focus-seq="${anchor.seq}"]`)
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
  const pending = useRef<{ sessionId: string; before: number; position: ReturnType<typeof snapshot> } | null>(null)
  const settling = useRef<ReturnType<typeof snapshot> | null>(null)
  const before = history?.before
  const loading = history?.loading
  const error = history?.error

  const load = useCallback(() => {
    const element = scroll.current
    if (!element || !history || history.loading || pending.current) return
    settling.current = null
    pending.current = { sessionId, before: history.before, position: snapshot(element) }
    // Even a short first page may be expanded explicitly, while still at the bottom.
    nearBottom.current = false
    setNearBottom(false)
    history.load()
  }, [history, nearBottom, scroll, sessionId, setNearBottom])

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
      nearBottom.current = true
      setNearBottom(true)
    } else if (loading && before) {
      // The session may be catching up on older, still-active approval requests.
      pending.current = { sessionId, before, position: snapshot(element) }
    }
  }, [sessionId, before, loading, error, nearBottom, scroll, setNearBottom])

  // content-visibility replaces estimated row heights across several frames.
  // Keep the same row pinned through those resizes until the reader moves.
  const onHistoryResize = useCallback((element: HTMLElement) => {
    const position = settling.current
    if (!position || position.height === element.scrollHeight) return
    if (nearBottom.current || !restore(element, position)) {
      settling.current = null
      return
    }
    position.height = element.scrollHeight
    lastTop.current = element.scrollTop
  }, [nearBottom])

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
    // Only a crossing from below triggers a fetch. Mounting, short pages and
    // the scroll event after restoring an anchor must not drain the archive.
    if (previous > topThreshold && element.scrollTop <= topThreshold && !error) load()
  }

  return { load, onHistoryScroll, onHistoryResize }
}
