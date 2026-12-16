import { useState } from 'react'

export type StreamingRange = { id: number; start: number; end: number }

// Offsets refer to the full Markdown source so parsing remains identical to history.
export function useStreamingRanges(text: string, active: boolean, historyReady: boolean): readonly StreamingRange[] {
  const [snapshot, setSnapshot] = useState({ text, active, historyReady, ranges: [] as StreamingRange[], nextId: 0 })
  if (snapshot.text !== text || snapshot.active !== active || snapshot.historyReady !== historyReady) {
    const appended = active && snapshot.active && snapshot.historyReady && historyReady && text.length > snapshot.text.length && text.startsWith(snapshot.text)
    setSnapshot({
      text,
      active,
      historyReady,
      ranges: appended ? [...snapshot.ranges, { id: snapshot.nextId, start: snapshot.text.length, end: text.length }].slice(-32) : [],
      nextId: snapshot.nextId + 1,
    })
  }
  return active ? snapshot.ranges : []
}
