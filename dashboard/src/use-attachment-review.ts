import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, type PlatformApi } from './api'
import type { ReviewData, ReviewNote, ReviewTarget } from './attachment-review-contract'
import { errorMessage } from './use-platform'

// Keep sibling panes current without copying review data between viewers.
// Each refresh still goes through the owner's normal authorization check.
const panes = new WeakMap<PlatformApi, Map<string, Set<() => void>>>()

// An in-flight refresh must never replace a newer mutation or a revocation.
export function useAttachmentReview(api: PlatformApi, target: ReviewTarget, initial?: ReviewData) {
  const [data, setData] = useState(initial)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const guest = 'token' in target
  const channel = guest ? undefined : JSON.stringify([api.identityKey, target.sessionId, target.assetId])
  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && [401, 403, 404, 410].includes(err.status)) {
      pending.current?.abort()
      setData(undefined)
      setError(guest ? '链接已失效或无权访问，请向分享人索取新链接。' : '无法访问这份文件的标注。')
    } else {
      setError(errorMessage(err))
    }
  }, [guest])

  const refresh = useCallback(() => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    api.getAttachmentReview(target, request.signal).then(result => {
      if (request.signal.aborted) return
      setData(result)
      setError('')
    }, err => {
      if (!request.signal.aborted) fail(err)
    }).finally(() => {
      if (pending.current === request) pending.current = null
    })
  }, [api, target, fail])

  const save = useCallback((note: ReviewNote) => {
    setData(current => {
      if (!current) return current
      const notes = current.notes.some(n => n.id === note.id)
        ? current.notes.map(n => n.id === note.id ? note : n) : [...current.notes, note]
      return { ...current, notes }
    })
    refresh()
    if (channel) {
      for (const notify of panes.get(api)?.get(channel) ?? []) {
        if (notify !== refresh) notify()
      }
    }
  }, [refresh, api, channel])

  const disabled = !!error && !data
  useEffect(() => {
    if (disabled) return
    const channels = panes.get(api) ?? new Map<string, Set<() => void>>()
    if (channel) {
      panes.set(api, channels)
      const listeners = channels.get(channel) ?? new Set()
      listeners.add(refresh)
      channels.set(channel, listeners)
    }
    refresh()
    function ifVisible() {
      if (!document.hidden && !pending.current) refresh()
    }
    const timer = window.setInterval(ifVisible, 15000)
    document.addEventListener('visibilitychange', ifVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', ifVisible)
      if (channel) {
        const listeners = channels.get(channel)
        listeners?.delete(refresh)
        if (!listeners?.size) channels.delete(channel)
      }
      pending.current?.abort()
    }
  }, [disabled, refresh, api, channel])
  return { data, error, refresh, save, fail }
}
