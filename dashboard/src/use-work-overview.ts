import { useCallback, useEffect, useState } from 'react'
import type { PlatformApi } from './api'
import { subscribeKernelHints } from './kernel-hints'
import type { Project, ResidentAgent, Session } from './types'
import { errorMessage } from './use-platform'
import type { WorkOverviewData } from './work-overview-contract'

export type WorkRow = { session: Session; member?: ResidentAgent }
export type WorkGroup = { projectId: string; name: string; rows: WorkRow[]; members: ResidentAgent[] }

export function groupWorkSessions(sessions: readonly Session[], residents: readonly ResidentAgent[], projects: readonly Project[]) {
  const projectNames = new Map(projects.map(p => [p.id, p.name]))
  const bySession = new Map(residents.filter(r => r.activeSessionId).map(r => [r.activeSessionId, r]))
  const byProject = new Map<string, WorkGroup>()
  const running: WorkRow[] = []
  const members = new Set<string>()
  for (const session of sessions) {
    if (session.status !== 'running' || session.archivedAt || session.hibernated || session.platformArchived || session.shared) continue
    const projectId = session.projectId === 'personal' ? '' : session.projectId ?? ''
    let group = byProject.get(projectId)
    if (!group) {
      group = { projectId, name: projectId ? projectNames.get(projectId) ?? '其他项目' : '个人', rows: [], members: [] }
      byProject.set(projectId, group)
    }
    const resident = bySession.get(session.id)
    const member = resident && (!session.residentAgentId || session.residentAgentId === resident.id) ? resident : undefined
    if (member && !members.has(member.id)) {
      group.members.push(member)
      members.add(member.id)
    }
    const row = { session, member }
    running.push(row)
    group.rows.push(row)
  }
  return { groups: [...byProject.values()].sort((a, b) => b.rows.length - a.rows.length), running, memberCount: members.size }
}

export function useWorkOverview(api: PlatformApi, active: boolean) {
  const [{ data, now, error }, setResult] = useState<{ data?: WorkOverviewData; now: Date; error: string }>(
    () => ({ now: new Date(), error: '' }),
  )
  const [reload, setReload] = useState(0)
  const retry = useCallback(() => setReload(value => value + 1), [])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    let fetching = false
    let pending = false
    function schedule() {
      if (signal.aborted || timer !== undefined || document.hidden) return
      timer = window.setTimeout(() => {
        timer = undefined
        void refresh()
      }, 1000)
    }
    async function refresh() {
      if (document.hidden || signal.aborted) return
      if (fetching) { pending = true; return }
      fetching = true
      const now = new Date()
      const since = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      try {
        const data = await api.getWorkOverview(since, signal)
        if (!signal.aborted) setResult({ data, now, error: '' })
      } catch (error) {
        if (!signal.aborted) setResult({ now, error: errorMessage(error) })
      } finally {
        fetching = false
        if (pending) { pending = false; schedule() }
      }
    }
    const unsubscribe = subscribeKernelHints(batch => {
      if (batch.reconnect || batch.hints.some(h => h.kind === 'work_project' || h.kind === 'work_case')) schedule()
    })
    void refresh()
    const interval = window.setInterval(refresh, 20000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      window.clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api, active, reload])
  return { data, now, error, retry }
}
