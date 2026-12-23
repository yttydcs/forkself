import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, type PlatformApi } from './api'
import type { ReviewData, ReviewNote, ReviewTarget } from './attachment-review-contract'
import { errorMessage } from './use-platform'

// An in-flight refresh must never replace a newer mutation or a revocation.
export function useAttachmentReview(api: PlatformApi, target: ReviewTarget, active: boolean, initial?: ReviewData) {
  const [data, setData] = useState(initial)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const guest = 'token' in target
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
  }, [refresh])

  const disabled = !!error && !data
  useEffect(() => {
    if (!active || disabled) return
    refresh()
    function ifVisible() {
      if (!document.hidden && !pending.current) refresh()
    }
    const timer = window.setInterval(ifVisible, 15000)
    document.addEventListener('visibilitychange', ifVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', ifVisible)
      pending.current?.abort()
    }
  }, [active, disabled, refresh])
  return { data, error, refresh, save, fail }
}
