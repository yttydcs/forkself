import { useLayoutEffect, useMemo, useRef } from 'react'
import type { SessionEvent } from './types'

type Item = { role: string; text: string; event?: SessionEvent; settled?: boolean; endSequence?: number }
type Builder<T> = (events: SessionEvent[], sessionError?: string, startupError?: string | null) => T[]
type Snapshot<T> = { build: Builder<T>; events: SessionEvent[]; items: T[] }

function turnId(event: SessionEvent) {
  return typeof event.data?.turnId === 'string' ? event.data.turnId : event.data?.turn_id
}

function extendReply<T extends Item>(previous: Snapshot<T>, events: SessionEvent[]): T[] | undefined {
  const { events: prefix, items } = previous
  const last = prefix.at(-1)
  const tail = items.at(-1)
  if (events.length <= prefix.length || last?.type !== 'assistant_delta' ||
      tail?.role !== 'assistant' || tail.event?.type !== 'assistant_delta' || tail.settled ||
      tail.endSequence !== last.sequence || tail.event.sessionId !== last.sessionId) return

  // A reconnect can correct a middle event while leaving both ends intact.
  // mergeEvents preserves object identity for the unchanged prefix.
  for (let i = 0; i < prefix.length; i++) {
    if (events[i] !== prefix[i]) return
  }

  const currentTurn = turnId(last)
  let text = tail.text
  let endSequence = last.sequence
  for (let i = prefix.length; i < events.length; i++) {
    const event = events[i]
    if (event.type !== 'assistant_delta' || event.sessionId !== last.sessionId || !(event.sequence > endSequence)) return
    const turn = turnId(event)
    if (turn && turn !== currentTurn) return
    text += event.text ?? ''
    endSequence = event.sequence
  }
  const next = items.slice()
  next[next.length - 1] = { ...tail, text, endSequence }
  return next
}

export function useIncrementalTranscript<T extends Item>(
  build: Builder<T>, events: SessionEvent[], sessionError?: string, startupError?: string | null,
): T[] {
  // Only committed results can become the base of another render. All other
  // transitions, including replay, diagnostics and receipts, use the full builder.
  const committed = useRef<Snapshot<T> | null>(null)
  const items = useMemo(() => {
    const previous = committed.current
    if (previous?.build === build && !sessionError && !startupError) {
      const next = extendReply(previous, events)
      if (next) return next
    }
    return build(events, sessionError, startupError)
  }, [build, events, sessionError, startupError])
  useLayoutEffect(() => {
    committed.current = sessionError || startupError ? null : { build, events, items }
  }, [build, events, items, sessionError, startupError])
  return items
}
