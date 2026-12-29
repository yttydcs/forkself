import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlatformApi } from './api'
import type { Session, SessionEvent } from './types'
import type { EarlierHistory } from './use-earlier-history'
import { errorMessage } from './use-platform'

// Only the final message carries the native anchor, even when the transcript
// coalesces it with a stream of deltas. Never skip over an unanchored turn.
export function branchPositions(events: readonly SessionEvent[], sessionId: string, enabled: boolean, earlier = false) {
  const replies = new Set<number>()
  const edits = new Map<number, number | 'earlier'>()
  let previous: number | 'earlier' | undefined = earlier ? 'earlier' : undefined
  if (enabled) {
    for (const event of events) {
      if (event.sessionId !== sessionId) continue
      if (event.type === 'assistant_message') {
        const anchor = event.data?.forkAnchor
        previous = typeof anchor === 'string' && anchor.trim() && event.sequence > 0 ? event.sequence : undefined
        if (previous) replies.add(previous)
      } else if (event.type === 'user_message') {
        if (previous) edits.set(event.sequence, previous)
        previous = undefined
      } else if (event.type === 'assistant_delta' || event.type.startsWith('inbox_')) {
        previous = undefined
      }
    }
  }
  return { replies, edits, previous }
}

function branchSource(session: Session) {
  const cutoff = session.handoffUpToSequence
  if (session.handoffMode !== 'branch' || !session.handoffFromSessionId ||
    !cutoff || cutoff <= 0 || !Number.isSafeInteger(cutoff + 1)) return
  return { sourceId: session.handoffFromSessionId, before: cutoff + 1, native: session.nativeBranch }
}

export type BranchSegment = { source: Session; events: SessionEvent[]; native?: boolean }
type PageState = {
  key: object
  segments: BranchSegment[]
  cursor?: ReturnType<typeof branchSource>
  loading: boolean
  error?: string
  pages: number
}

// Parent sequences belong to separate streams. They never enter the child's
// inbox, presence, unread or approval state, or the public-share event cache.
export function useBranchHistory(
  api: PlatformApi | undefined, session: Session, sources: ReadonlyMap<string, Session>, ready: boolean,
) {
  const source = branchSource(session)
  const enabled = Boolean(api && source && ready)
  const key = useMemo(() => enabled ? {} : undefined, [
    enabled, api, api?.identityKey, session.id, session.projectId, session.ownerId, source?.sourceId, source?.before, source?.native,
  ])
  const [state, setState] = useState<PageState>()
  const current = key && state?.key === key ? state : undefined
  const cursor = current ? current.cursor : source
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [key, api])

  const load = useCallback(() => {
    if (!key || !api || !cursor || request.current) return
    const controller = new AbortController()
    request.current = controller
    const previous = current ?? { key, cursor, pages: 0, segments: [], loading: false }
    setState({ ...previous, error: undefined, loading: true })

    async function prepend(client: PlatformApi, target: NonNullable<typeof cursor>) {
      const { signal } = controller
      const { sourceId, before, native } = target
      const [head, ...others] = previous.segments
      const continued = head?.source.id === sourceId
      if (sourceId === session.id || others.some(item => item.source.id === sourceId) ||
          (continued && before !== head.events[0]?.sequence)) throw new Error('原会话的分支关系异常。')
      const parent = (continued ? head.source : sources.get(sourceId)) ?? await client.session(sourceId, signal)
      if (parent.id !== sourceId || parent.sharedAccess || parent.projectId !== session.projectId ||
          (session.ownerId && parent.ownerId !== session.ownerId)) throw new Error('原会话已不可用。')
      const page = await client.recentEvents(sourceId, before, signal)
      if (!page) throw new Error('此工作台暂不支持按分支位置查阅历史。')
      const segment = { source: parent, native, events: continued ? [...page.events, ...head.events] : page.events }
      const next = page.hasEarlier ? { ...target, before: page.events[0].sequence } : branchSource(parent)
      return {
        key: previous.key, loading: false, pages: previous.pages + 1, cursor: next,
        segments: [segment, ...(continued ? others : previous.segments)],
      }
    }
    void prepend(api, cursor).then(next => {
      if (!controller.signal.aborted) setState(next)
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({ ...previous, error: errorMessage(error), loading: false })
    }).finally(() => {
      if (request.current === controller) request.current = null
    })
  }, [api, current, cursor, key, session.id, session.ownerId, session.projectId, sources])

  // Load the nearest parent as soon as local history is exhausted. Older
  // pages then share the normal scroll anchor and viewport prefetch budget.
  useEffect(() => {
    if (!current) load()
  }, [current, load])
  const history = useMemo<EarlierHistory | undefined>(() => key && cursor ? {
    // useEarlierHistory tracks prepends by a decreasing cursor. Negative
    // cursors cannot collide with the child's actual event sequences.
    before: -(1 + (current?.pages ?? 0)), partialTurn: false,
    loading: current?.loading ?? true, error: current?.error, load,
  } : undefined, [key, cursor, current, load])
  return { history, segments: current?.segments, active: Boolean(key) }
}
