import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { CircleHelp } from 'lucide-react'
import type { PlatformApi } from './api'
import { subscribeKernelHints } from './kernel-hints'
import { Tooltip } from './ui'
import { errorMessage } from './use-platform'
import { useToast } from './toast'

const Pending = createContext<ReadonlySet<string>>(new Set())

export function SessionQuestionProvider({ api, children }: { api: PlatformApi; children: ReactNode }) {
  const owner = api.currentUser?.id
  const toast = useToast()
  const [sessions, setSessions] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!owner || api.hasLegacyCredential) return
    const controller = new AbortController()
    let loading = false
    let again = false
    async function refresh() {
      if (document.hidden || controller.signal.aborted) return
      if (loading) { again = true; return }
      loading = true
      try {
        const ids = await api.questionSessions(controller.signal)
        if (!controller.signal.aborted) {
          setSessions(previous => previous.size === ids.length && ids.every(id => previous.has(id)) ? previous : new Set(ids))
        }
      } catch (error) {
        if (!controller.signal.aborted) toast.warning('待决策会话加载失败。' + errorMessage(error), { id: 'question-index' })
      } finally {
        loading = false
        if (again) { again = false; void refresh() }
      }
    }
    const unsubscribe = subscribeKernelHints(({ reconnect, hints }) => {
      if (reconnect || hints.some(hint => hint.kind === 'question' && hint.id === owner)) {
        window.dispatchEvent(new Event('forkself:questions-changed'))
      }
    })
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('forkself:questions-changed', refresh)
    return () => {
      controller.abort()
      unsubscribe()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('forkself:questions-changed', refresh)
    }
  }, [api, owner, toast])
  return <Pending.Provider value={sessions}>{children}</Pending.Provider>
}

export function SessionQuestionMark({ sessionId }: { sessionId: string }) {
  const pending = useContext(Pending)
  if (!pending.has(sessionId)) return null
  return <Tooltip content="有待决策的问题"><span className="inline-flex" role="img" aria-label="有待决策的问题">
    <CircleHelp size={14} aria-hidden="true" />
  </span></Tooltip>
}

export function SessionQuestionGate({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const pending = useContext(Pending)
  return pending.has(sessionId) ? children : null
}
