import { useEffect, useRef } from 'react'
import { ApiError, type PlatformApi, type RecentEventPage } from './api'
import type { EarlierHistory } from './use-earlier-history'
import type { Session, SessionEvent } from './types'

export type HistoryWindow = Omit<EarlierHistory, 'load'> & { pendingRequestIds?: string[] }
type Read = [id: string, before: number | null, token: string | null]
type Job = { controller: AbortController; timer?: number }

// Don't subscribe at zero while the first HTTP page is in flight. An open
// background tab still gets live updates, but shouldn't crowd out a split.
export function planHistory(
  ids: string[], foreground: Set<string>, api: PlatformApi | null,
  sessions: Session[], events: Record<string, SessionEvent[]>, windows: Record<string, HistoryWindow>,
  errors: Record<string, string | null>,
) {
  if (!api?.recentEvents) return { live: ids, reads: '[]' }
  const cold = new Set(ids.filter(id => events[id] === undefined))
  const long = new Set<string>()
  if (cold.size) {
    for (const session of sessions) {
      if (cold.has(session.id) && (session.lastSequence ?? 0) >= 200) long.add(session.id)
    }
  }
  const live: string[] = []
  const visible: Read[] = []
  const hidden: Read[] = []
  const retrying: Read[] = []
  for (const id of ids) {
    const window = windows[id]
    const token = cold.has(id) || window?.loading ? api.getShareViewToken?.(id) ?? null : null
    const initial = cold.has(id) && (long.has(id) || token || api.hasLegacyCredential)
    if (!initial) live.push(id)
    if (initial || window?.loading) {
      // Jobs in retry backoff shouldn't starve healthy panes or be restarted.
      const queue = initial && errors[id] ? retrying : foreground.has(id) ? visible : hidden
      queue.push([id, initial ? null : window.before, token])
    }
  }
  const opening = visible.some(([, before]) => before === null)
  const requested = visible.length ? visible.slice(0, 4) : hidden.slice(0, 2)
  return {
    live: opening ? live.filter(id => foreground.has(id) || !cold.has(id)) : live,
    reads: JSON.stringify(requested.concat(retrying)),
  }
}

export type PublishHistory = (id: string, before: number | null, result: { page: RecentEventPage | null } | { error: unknown }) => void

export function useHistoryPages(api: PlatformApi | null, epoch: number, reads: string, publish: PublishHistory) {
  const jobs = useRef(new Map<string, Job>())
  useEffect(() => {
    const active = jobs.current
    return () => {
      for (const job of active.values()) {
        job.controller.abort()
        clearTimeout(job.timer)
      }
      active.clear()
    }
  }, [api, epoch])

  useEffect(() => {
    if (!api) return
    const active = jobs.current
    // A sibling finishing or a split changing must not restart other reads.
    const wanted = new Map((JSON.parse(reads) as Read[]).map(read => [JSON.stringify(read), read]))
    for (const [key, job] of active) {
      if (wanted.has(key)) continue
      job.controller.abort()
      clearTimeout(job.timer)
      active.delete(key)
    }
    for (const [key, [id, before, token]] of wanted) {
      if (active.has(key)) continue
      const job: Job = { controller: new AbortController() }
      active.set(key, job)
      const { signal } = job.controller
      const current = () => !signal.aborted && (api.getShareViewToken?.(id) ?? null) === token
      const read = async (retry = 3000) => {
        if (!current()) return
        try {
          const page = await api.recentEvents(id, before ?? undefined, signal)
          if (before !== null && !page) throw new Error('当前服务暂不支持向前翻页，请刷新后重试。')
          if (current()) publish(id, before, { page })
        } catch (error) {
          if (!current()) return
          publish(id, before, { error })
          if (before !== null || (error instanceof ApiError && (error.status === 410 || error.code === 'SHARE_EXPIRED'))) return
          job.timer = window.setTimeout(() => { void read(Math.min(retry * 2, 15000)) }, retry)
        }
      }
      void read()
    }
  }, [api, epoch, reads, publish])
}
