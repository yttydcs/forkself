import { useEffect, useMemo, useState } from 'react'
import type { PlatformApi } from './api'
import type { BoardCase } from './case-board-contract'
import type { ConversationWorkCases } from './conversation'
import { subscribeKernelHints } from './kernel-hints'
import type { Session } from './types'
import type { OpenPlacement, Resource } from './workspace-state'

type Listener = (cases: readonly BoardCase[]) => void
type Index = { subscribe: (notify: Listener) => () => void }
const indexes = new WeakMap<PlatformApi, Map<string, Index>>()

// Tabs of the same project share a single subscription. No detail requests per message.
function watchProject(api: PlatformApi, projectId: string, userId: string, notify: Listener) {
  const key = JSON.stringify([userId, projectId])
  const projects = indexes.get(api) ?? new Map<string, Index>()
  indexes.set(api, projects)
  const existing = projects.get(key)
  if (existing) return existing.subscribe(notify)

  const listeners = new Set<Listener>()
  let cases: readonly BoardCase[] = []
  let pending: AbortController | undefined
  let dirty = false
  const refresh = () => {
    if (document.hidden) return
    if (pending) { dirty = true; return }
    const controller = new AbortController()
    pending = controller
    const publish = (items: readonly BoardCase[]) => {
      if (controller.signal.aborted) return
      cases = items
      listeners.forEach(fn => fn(cases))
    }
    // The project page displays load failures and retry controls. Don't retain private titles on access loss.
    api.getCaseBoard(projectId, controller.signal).then(data => publish(data.cases), () => publish([])).finally(() => {
      pending = undefined
      if (dirty && listeners.size) { dirty = false; refresh() }
    })
  }
  const unsubscribe = subscribeKernelHints(batch => {
    if (batch.reconnect || batch.hints.some(hint =>
      (hint.kind === 'work_project' && hint.id === projectId) ||
      (hint.kind === 'work_case' && cases.some(item => item.id === hint.id))
    )) refresh()
  })
  const timer = window.setInterval(refresh, 20000)
  document.addEventListener('visibilitychange', refresh)
  const index: Index = {
    subscribe(fn) {
      listeners.add(fn)
      fn(cases)
      return () => {
        listeners.delete(fn)
        if (listeners.size) return
        projects.delete(key)
        pending?.abort()
        unsubscribe()
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', refresh)
      }
    },
  }
  projects.set(key, index)
  const stop = index.subscribe(notify)
  refresh()
  return stop
}

export function useSessionWorkCases(
  api: PlatformApi, projectId: string | undefined, session: Session, userId: string | undefined,
  open: (resource: Resource, placement?: OpenPlacement) => void,
): ConversationWorkCases | undefined {
  const [index, setIndex] = useState<{ api: PlatformApi; projectId: string; userId: string; cases: readonly BoardCase[] }>()
  useEffect(() => {
    if (!projectId || !userId) return
    return watchProject(api, projectId, userId, cases => setIndex({ api, projectId, userId, cases }))
  }, [api, projectId, userId])
  return useMemo(() => {
    if (!projectId || !userId) return
    const cases = index?.api === api && index.projectId === projectId && index.userId === userId ? index.cases : []
    return {
      cases,
      related: cases.filter(c => c.ownerSessionId === session.id || c.sourceSessionId === session.id || c.sessionIds.includes(session.id)),
      openBoard: () => open({ kind: 'new', projectId }),
      openCase: (caseId: string) => {
        const item = cases.find(c => c.id === caseId && c.projectId === projectId)
        if (item) open({ kind: 'case', projectId, caseId, title: item.title })
      },
    }
  }, [api, index, open, projectId, session.id, userId])
}
