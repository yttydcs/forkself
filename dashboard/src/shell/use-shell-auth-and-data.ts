import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { subscribeKernelHints } from '@/kernel-hints'
import { isTerminalCaseStatus } from '@/kernel-contract'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import type {
  Case,
  CreateWorkspaceInput,
  Project,
  ProjectDetail,
  ResidentAgent,
  Session,
  SessionEvent,
  SystemSettings,
  User,
  Workspace,
} from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import type { ScriptSummary } from '@/script-contract'
import type { PrimarySection } from '@/primary-navigation'
import { extractSessionCaseHandoffIds, sessionNeedsCaseRefresh } from '@/case-handoff-modal'
import { errorMessage } from '@/use-platform'
import { EMPTY_CLOUD_SKILLS } from './types'
import type { AuthPhase } from './types'

type ToastLike = {
  error: (message: string) => void
}

export type UseShellProjectDataParams = {
  api: PlatformApi
  authPhase: AuthPhase
  identityKey: string
  accountLocked: boolean
  activeUser: User | null
  isSiteAdmin: boolean
  publicShareToken: string | null
  section: PrimarySection
  devicesVisited: boolean
  identityAbortRef: MutableRefObject<AbortController>
  toast: ToastLike
}

export function useShellProjectData({
  api,
  authPhase,
  identityKey,
  accountLocked,
  activeUser,
  isSiteAdmin,
  publicShareToken,
  section,
  devicesVisited,
  identityAbortRef,
  toast,
}: UseShellProjectDataParams) {
  const [cloudSkillCatalog, setCloudSkillCatalog] = useState<{ identity: string; skills: CloudSkillSummary[] } | null>(null)
  const cloudSkillsEnabled = authPhase === 'authenticated' && !accountLocked && Boolean(activeUser)
  const cloudSkills = cloudSkillsEnabled && cloudSkillCatalog?.identity === identityKey ? cloudSkillCatalog.skills : EMPTY_CLOUD_SKILLS

  const setCloudSkills = useCallback(
    (skills: CloudSkillSummary[]) => {
      if (api.identityKey === identityKey) setCloudSkillCatalog({ identity: identityKey, skills })
    },
    [api, identityKey],
  )

  const refreshCloudSkills = useCallback(() => {
    if (!cloudSkillsEnabled) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    void api.cloudSkills(signal).then(({ skills }) => {
      if (!signal.aborted && api.identityKey === expectedIdentity) {
        setCloudSkillCatalog({ identity: expectedIdentity, skills })
      }
    }).catch(() => {
      // Keep current cloud skill catalog if transient refresh fails.
    })
  }, [api, cloudSkillsEnabled, identityAbortRef])

  useEffect(() => {
    if (!cloudSkillsEnabled) {
      setCloudSkillCatalog(null)
      return
    }
    const controller = new AbortController()
    void api.cloudSkills(controller.signal).then(({ skills }) => {
      if (!controller.signal.aborted && api.identityKey === identityKey) {
        setCloudSkillCatalog((current) => current?.identity === identityKey ? current : { identity: identityKey, skills })
      }
    }).catch((caught) => {
      if (!controller.signal.aborted && api.identityKey === identityKey) {
        toast.error(`无法加载云端 Skill 补全。 ${errorMessage(caught)}`)
      }
    })
    return () => controller.abort()
  }, [api, identityKey, cloudSkillsEnabled, toast])

  const [systemSettingsState, setSystemSettingsState] = useState<{ identity: string; settings: SystemSettings } | null>(null)
  const nodeTargetVersion = systemSettingsState?.identity === identityKey
    ? systemSettingsState.settings.nodeUpdate.targetVersion.trim()
    : ''

  useEffect(() => {
    if (!isSiteAdmin || authPhase !== 'authenticated' || accountLocked || !devicesVisited) return
    const expectedIdentity = api.identityKey
    const controller = new AbortController()
    void api.systemSettings(controller.signal).then(({ settings }) => {
      if (!controller.signal.aborted && api.identityKey === expectedIdentity) {
        setSystemSettingsState({ identity: expectedIdentity, settings })
      }
    }).catch(() => {
      // Non-blocking: older controllers or transient errors simply omit targetVersion comparison.
    })
    return () => controller.abort()
  }, [api, isSiteAdmin, authPhase, accountLocked, devicesVisited, section])

  const handleSystemSettingsChanged = useCallback(
    (settings: SystemSettings) => {
      if (api.identityKey === identityKey) {
        setSystemSettingsState({ identity: identityKey, settings })
      }
    },
    [api, identityKey],
  )

  const [projects, setProjects] = useState<Project[]>([])
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [projectDetails, setProjectDetails] = useState<Record<string, ProjectDetail>>({})
  const [projectDetailLoading, setProjectDetailLoading] = useState<Record<string, boolean>>({})
  const [projectDetailErrors, setProjectDetailErrors] = useState<Record<string, string | null>>({})
  const projectFlightRef = useRef<Set<string>>(new Set())
  const projectLoadedRef = useRef<Set<string>>(new Set())

  const [workspacesById, setWorkspacesById] = useState<Record<string, Workspace>>({})
  const [workspacesLoading, setWorkspacesLoading] = useState(false)
  const workspaceList = useMemo(() => Object.values(workspacesById), [workspacesById])

  const [residentAgents, setResidentAgents] = useState<ResidentAgent[]>([])
  const lastResidentSyncSigRef = useRef('')

  const [projectScriptsByProject, setProjectScriptsByProject] = useState<Record<string, ScriptSummary[]>>({})
  const [projectScriptsLoading, setProjectScriptsLoading] = useState<Record<string, boolean>>({})
  const [projectCasesByProject, setProjectCasesByProject] = useState<Record<string, Case[]>>({})
  const [projectCasesLoading, setProjectCasesLoading] = useState<Record<string, boolean>>({})
  const [projectCasesError, setProjectCasesError] = useState<Record<string, string | null>>({})
  const [sessionCasesBySession, setSessionCasesBySession] = useState<Record<string, Case[]>>({})

  const loadedSessionCaseIdsRef = useRef<Set<string>>(new Set())
  const seenSessionNoticeCaseKeysRef = useRef<Set<string>>(new Set())
  const inFlightSessionCaseIdsRef = useRef<Set<string>>(new Set())
  const lastSessionCaseFetchAtRef = useRef<Map<string, number>>(new Map())

  const refreshProjects = useCallback(async () => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    try {
      const rawList = await api.projects(signal)
      const list = rawList.filter((item) => !item.isPersonal && item.id !== 'personal')
      if (api.identityKey !== expectedIdentity || signal.aborted) return
      const validIds = new Set(list.map((item) => item.id))
      for (const id of projectLoadedRef.current) {
        if (!validIds.has(id)) projectLoadedRef.current.delete(id)
      }
      setProjects(list)
      setProjectsError(null)
      setProjectDetails((current) => {
        const next: Record<string, ProjectDetail> = {}
        for (const [id, detail] of Object.entries(current)) {
          if (validIds.has(id)) next[id] = detail
        }
        return Object.keys(next).length === Object.keys(current).length ? current : next
      })
      setProjectDetailLoading((current) => {
        const next: Record<string, boolean> = {}
        for (const [id, flag] of Object.entries(current)) {
          if (validIds.has(id)) next[id] = flag
        }
        return Object.keys(next).length === Object.keys(current).length ? current : next
      })
      setProjectDetailErrors((current) => {
        const next: Record<string, string | null> = {}
        for (const [id, err] of Object.entries(current)) {
          if (validIds.has(id)) next[id] = err
        }
        return Object.keys(next).length === Object.keys(current).length ? current : next
      })
    } catch (caught) {
      if (api.identityKey !== expectedIdentity || signal.aborted) return
      if (caught instanceof ApiError && caught.status === 401) {
        void api.me().catch(() => {})
      } else {
        setProjectsError(errorMessage(caught))
      }
    }
  }, [api, authPhase, identityAbortRef])

  const loadWorkspaces = useCallback(
    async (params: { projectId?: string; machineId?: string } = {}) => {
      if (authPhase !== 'authenticated' || api.hasLegacyCredential) return
      const expectedIdentity = api.identityKey
      const signal = identityAbortRef.current.signal
      setWorkspacesLoading(true)
      try {
        const list = await api.listWorkspaces(params, signal)
        if (api.identityKey !== expectedIdentity || signal.aborted) return
        setWorkspacesById((current) => {
          const next: Record<string, Workspace> = {}
          const targetProjectId = params.projectId
          const targetMachineId = params.machineId
          for (const [id, existing] of Object.entries(current)) {
            const matchesMachine = !targetMachineId || existing.machineId === targetMachineId
            const matchesProject = !targetProjectId
              ? true
              : targetProjectId === 'personal'
                ? Boolean(existing.isPersonal || !existing.projectId)
                : existing.projectId === targetProjectId
            if (!(matchesMachine && matchesProject)) {
              next[id] = existing
            }
          }
          for (const ws of list) {
            next[ws.id] = ws
          }
          return next
        })
      } catch {
        // Gracefully keep machine/location fallback when Controller doesn't expose /workspaces yet.
      } finally {
        if (api.identityKey === expectedIdentity && !signal.aborted) {
          setWorkspacesLoading(false)
        }
      }
    },
    [api, authPhase, identityAbortRef],
  )

  const ensurePersonalWorkspace = useCallback(
    async (machineId: string): Promise<Workspace | null> => {
      if (authPhase !== 'authenticated' || api.hasLegacyCredential) return null
      const expectedIdentity = api.identityKey
      const signal = identityAbortRef.current.signal
      try {
        const ws = await api.ensurePersonalWorkspace(machineId, signal)
        if (api.identityKey !== expectedIdentity || signal.aborted) return null
        setWorkspacesById((current) => ({ ...current, [ws.id]: ws }))
        return ws
      } catch {
        return null
      }
    },
    [api, authPhase, identityAbortRef],
  )

  const createWorkspaceAction = useCallback(
    async (input: CreateWorkspaceInput): Promise<Workspace> => {
      const created = await api.createWorkspace(input)
      setWorkspacesById((current) => ({ ...current, [created.id]: created }))
      return created
    },
    [api],
  )

  const deleteWorkspaceAction = useCallback(
    async (workspaceId: string, force = false): Promise<void> => {
      await api.deleteWorkspace(workspaceId, force)
      setWorkspacesById((current) => {
        if (!(workspaceId in current)) return current
        const next = { ...current }
        delete next[workspaceId]
        return next
      })
    },
    [api],
  )

  const refreshResidentAgents = useCallback(async () => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    try {
      const res = await api.listResidentAgents({}, signal)
      if (api.identityKey !== expectedIdentity || signal.aborted) return
      setResidentAgents(res.agents)
    } catch (caught) {
      if (api.identityKey !== expectedIdentity || signal.aborted) return
      if (caught instanceof ApiError && caught.status === 404) {
        setResidentAgents([])
      }
    }
  }, [api, authPhase, identityAbortRef])

  useEffect(() => {
    if (publicShareToken || authPhase !== 'authenticated' || api.hasLegacyCredential) return
    void refreshProjects()
    void refreshResidentAgents()
  }, [publicShareToken, authPhase, api, identityKey, refreshProjects, refreshResidentAgents])

  const loadProject = useCallback(
    (projectId: string, force = false): Promise<void> => {
      if (!projectId || authPhase !== 'authenticated' || api.hasLegacyCredential) return Promise.resolve()
      if (!force && (projectLoadedRef.current.has(projectId) || projectFlightRef.current.has(projectId))) {
        return Promise.resolve()
      }
      const expectedIdentity = api.identityKey
      projectFlightRef.current.add(projectId)
      setProjectDetailLoading((current) => ({ ...current, [projectId]: true }))
      setProjectDetailErrors((current) => ({ ...current, [projectId]: null }))
      return api.project(projectId, identityAbortRef.current.signal)
        .then((detail) => {
          if (api.identityKey !== expectedIdentity) return
          projectLoadedRef.current.add(projectId)
          setProjectDetails((current) => ({ ...current, [projectId]: detail }))
        })
        .catch((caught) => {
          if (api.identityKey !== expectedIdentity || identityAbortRef.current.signal.aborted) return
          if (caught instanceof ApiError && caught.status === 401) {
            void api.me().catch(() => {})
            return
          }
          setProjectDetailErrors((current) => ({ ...current, [projectId]: errorMessage(caught) }))
        })
        .finally(() => {
          projectFlightRef.current.delete(projectId)
          if (api.identityKey === expectedIdentity) {
            setProjectDetailLoading((current) => ({ ...current, [projectId]: false }))
          }
        })
    },
    [api, authPhase, identityAbortRef],
  )

  const loadProjectScripts = useCallback(
    (projectId: string) => {
      if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
      const expectedIdentity = api.identityKey
      const signal = identityAbortRef.current.signal
      setProjectScriptsLoading((prev) => ({ ...prev, [projectId]: true }))
      void api.scripts({ scope: 'project', projectId }, signal)
        .then((res) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          setProjectScriptsByProject((prev) => ({ ...prev, [projectId]: res.scripts }))
        })
        .catch(() => {
          // Ignore gracefully when scripts backend is unavailable.
        })
        .finally(() => {
          if (api.identityKey === expectedIdentity && !signal.aborted) {
            setProjectScriptsLoading((prev) => ({ ...prev, [projectId]: false }))
          }
        })
    },
    [api, authPhase, identityAbortRef],
  )

  const caseRequests = useRef(new Map<string, AbortController>())
  const loadProjectCases = useCallback(
    (projectId: string) => {
      if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
      const expectedIdentity = api.identityKey
      if (accountLocked || publicShareToken) return
      const identitySignal = identityAbortRef.current.signal
      if (identitySignal.aborted) return
      caseRequests.current.get(projectId)?.abort()
      const controller = new AbortController()
      caseRequests.current.set(projectId, controller)
      const abort = () => controller.abort()
      identitySignal.addEventListener('abort', abort, { once: true })
      const signal = controller.signal
      setProjectCasesLoading((prev) => ({ ...prev, [projectId]: true }))
      setProjectCasesError((prev) => ({ ...prev, [projectId]: null }))
      const scope = projectId === 'personal'
        ? { scope: 'personal' as const }
        : { scope: 'project' as const, scopeId: projectId }
      async function loadTree() {
        const items: Case[] = []
        const cursors = new Set<string>()
        let cursor = ''
        do {
          const page = await api.listCases({ ...scope, allLevels: true, cursor, limit: 100 }, signal)
          items.push(...page.items)
          cursor = page.nextCursor
          if (cursor && cursors.has(cursor)) throw new Error('事项列表返回了重复的分页游标')
          cursors.add(cursor)
        } while (cursor && !signal.aborted)
        return items
      }
      void loadTree()
        .then((items) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          setProjectCasesByProject((prev) => ({ ...prev, [projectId]: items }))
        })
        .catch((caught) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          setProjectCasesError((prev) => ({ ...prev, [projectId]: errorMessage(caught) }))
        })
        .finally(() => {
          identitySignal.removeEventListener('abort', abort)
          if (caseRequests.current.get(projectId) === controller) caseRequests.current.delete(projectId)
          if (api.identityKey === expectedIdentity && !signal.aborted) {
            setProjectCasesLoading((prev) => ({ ...prev, [projectId]: false }))
          }
        })
    },
    [api, authPhase, identityAbortRef, accountLocked, publicShareToken],
  )

  const loadProjectScriptsAndCases = useCallback(
    (projectId: string) => {
      loadProjectScripts(projectId)
      loadProjectCases(projectId)
    },
    [loadProjectScripts, loadProjectCases],
  )

  const loadSessionCases = useCallback(
    (sessionId: string, projectId?: string, caseIds?: string[]) => {
      if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified) return
      if (inFlightSessionCaseIdsRef.current.has(sessionId)) return
      loadedSessionCaseIdsRef.current.add(sessionId)
      inFlightSessionCaseIdsRef.current.add(sessionId)
      lastSessionCaseFetchAtRef.current.set(sessionId, Date.now())
      const expectedIdentity = api.identityKey
      const signal = identityAbortRef.current.signal
      const params = projectId
        ? { scope: 'project' as const, scopeId: projectId, limit: 100 }
        : { scope: 'personal' as const, limit: 100 }
      const request = caseIds?.length
        ? Promise.allSettled(caseIds.map((id) => api.getCase(id, signal))).then((results) =>
            results.flatMap((result) => result.status === 'fulfilled' ? [result.value.case] : []),
          )
        : api.listCases(params, signal).then((res) => res.items)
      void request
        .then((items) => {
          if (api.identityKey !== expectedIdentity || signal.aborted) return
          const matched = items.filter((item) => item.sourceSessionId === sessionId)
          setSessionCasesBySession((prev) => {
            const cases = new Map((prev[sessionId] ?? []).map((item) => [item.id, item]))
            for (const item of matched) cases.set(item.id, item)
            return { ...prev, [sessionId]: [...cases.values()] }
          })
        })
        .catch(() => {
          // Non-fatal if session has no cases or endpoint is unavailable.
        })
        .finally(() => {
          inFlightSessionCaseIdsRef.current.delete(sessionId)
        })
    },
    [api, authPhase, identityAbortRef],
  )

  const handleCaseUpdated = useCallback(
    (updated: Case) => {
      if (updated.scope.scope === 'personal' || (updated.scope.scope === 'project' && updated.scope.id)) {
        const pid = updated.scope.scope === 'personal' ? 'personal' : updated.scope.id!
        setProjectCasesByProject((prev) => {
          const list = prev[pid] ?? []
          const exists = list.some((item) => item.id === updated.id)
          const next = exists
            ? list.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
            : [updated, ...list]
          return { ...prev, [pid]: next }
        })
      }
      if (updated.sourceSessionId) {
        const sid = updated.sourceSessionId
        setSessionCasesBySession((prev) => {
          const list = prev[sid] ?? []
          const exists = list.some((item) => item.id === updated.id)
          const next = exists
            ? list.map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
            : [updated, ...list]
          return { ...prev, [sid]: next }
        })
      }
    },
    [],
  )

  const resetProjectDataState = useCallback(() => {
    projectFlightRef.current.clear()
    projectLoadedRef.current.clear()
    setProjectScriptsByProject({})
    setProjectScriptsLoading({})
    setProjectCasesByProject({})
    setProjectCasesLoading({})
    setProjectCasesError({})
    setSessionCasesBySession({})
    loadedSessionCaseIdsRef.current.clear()
    seenSessionNoticeCaseKeysRef.current.clear()
    inFlightSessionCaseIdsRef.current.clear()
    lastSessionCaseFetchAtRef.current.clear()
    setProjects([])
    setProjectsError(null)
    setWorkspacesById({})
    setWorkspacesLoading(false)
    setResidentAgents([])
    lastResidentSyncSigRef.current = ''
    setProjectDetails({})
    setProjectDetailLoading({})
    setProjectDetailErrors({})
  }, [])

  return {
    cloudSkillsEnabled,
    cloudSkills,
    setCloudSkills,
    refreshCloudSkills,
    nodeTargetVersion,
    handleSystemSettingsChanged,
    projects,
    projectsError,
    projectDetails,
    projectDetailLoading,
    projectDetailErrors,
    projectLoadedRef,
    refreshProjects,
    loadProject,
    workspacesById,
    setWorkspacesById,
    workspaceList,
    workspacesLoading,
    loadWorkspaces,
    ensurePersonalWorkspace,
    createWorkspaceAction,
    deleteWorkspaceAction,
    residentAgents,
    setResidentAgents,
    lastResidentSyncSigRef,
    refreshResidentAgents,
    projectScriptsByProject,
    setProjectScriptsByProject,
    projectScriptsLoading,
    projectCasesByProject,
    projectCasesLoading,
    projectCasesError,
    sessionCasesBySession,
    loadedSessionCaseIdsRef,
    seenSessionNoticeCaseKeysRef,
    lastSessionCaseFetchAtRef,
    loadProjectScripts,
    loadProjectCases,
    loadProjectScriptsAndCases,
    loadSessionCases,
    handleCaseUpdated,
    resetProjectDataState,
  }
}

export function useLiveSessionCasesSync({
  api,
  authPhase,
  accountLocked,
  publicShareToken,
  foregroundSessionIds,
  platformSessions,
  eventsBySession,
  residentAgents,
  sessionCasesBySession,
  lastResidentSyncSigRef,
  loadedSessionCaseIdsRef,
  seenSessionNoticeCaseKeysRef,
  lastSessionCaseFetchAtRef,
  refreshResidentAgents,
  loadSessionCases,
}: {
  api: PlatformApi
  authPhase: AuthPhase
  accountLocked: boolean
  publicShareToken: string | null
  foregroundSessionIds: readonly string[]
  platformSessions: readonly Session[]
  eventsBySession: Readonly<Record<string, SessionEvent[]>>
  residentAgents: readonly ResidentAgent[]
  sessionCasesBySession: Readonly<Record<string, Case[]>>
  lastResidentSyncSigRef: MutableRefObject<string>
  loadedSessionCaseIdsRef: MutableRefObject<Set<string>>
  seenSessionNoticeCaseKeysRef: MutableRefObject<Set<string>>
  lastSessionCaseFetchAtRef: MutableRefObject<Map<string, number>>
  refreshResidentAgents: () => Promise<void>
  loadSessionCases: (sessionId: string, projectId?: string, caseIds?: string[]) => void
}) {
  useEffect(() => {
    if (publicShareToken || authPhase !== 'authenticated' || api.hasLegacyCredential) return
    const agentsById = new Map(residentAgents.map((agent) => [agent.id, agent]))
    const driftTokens: string[] = []
    for (const session of platformSessions) {
      if (session.archivedAt || !session.residentAgentId) continue
      const known = agentsById.get(session.residentAgentId)
      if (
        !known ||
        !known.activeSessionId ||
        known.activeSessionId !== session.id ||
        (session.residentEpoch ?? 0) > known.epoch
      ) {
        driftTokens.push(`${session.residentAgentId}:${session.id}:${session.residentEpoch ?? 0}`)
      }
    }
    if (driftTokens.length === 0) return
    const sig = driftTokens.sort().join('|')
    if (sig === lastResidentSyncSigRef.current) return
    lastResidentSyncSigRef.current = sig
    void refreshResidentAgents()
  }, [publicShareToken, authPhase, api, platformSessions, residentAgents, refreshResidentAgents, lastResidentSyncSigRef])

  const liveCaseSessionIds = useMemo(() => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || !api.accountVerified || accountLocked) {
      return [] as string[]
    }
    const ids: string[] = []
    for (const sid of foregroundSessionIds) {
      if (ids.includes(sid)) continue
      if (sessionNeedsCaseRefresh(eventsBySession[sid], sessionCasesBySession[sid])) {
        ids.push(sid)
      }
    }
    return ids
  }, [
    accountLocked,
    api.accountVerified,
    api.hasLegacyCredential,
    authPhase,
    foregroundSessionIds,
    eventsBySession,
    sessionCasesBySession,
  ])

  const liveData = useRef({ eventsBySession, sessionCasesBySession })
  liveData.current = { eventsBySession, sessionCasesBySession }
  const refreshSession = useCallback((sid: string) => {
    const data = liveData.current
    const known = data.sessionCasesBySession[sid] ?? []
    const ids = new Set(extractSessionCaseHandoffIds(data.eventsBySession[sid]))
    for (const item of known) {
      if (isTerminalCaseStatus(item.status)) ids.delete(item.id)
      else ids.add(item.id)
    }
    const session = platformSessions.find((s) => s.id === sid)
    loadSessionCases(sid, session?.projectId, [...ids])
  }, [loadSessionCases, platformSessions])

  const liveCaseSessionKey = liveCaseSessionIds.join('|')

  useEffect(() => {
    if (!liveCaseSessionKey) return
    const ids = liveCaseSessionKey.split('|')
    for (const sid of ids) {
      const noticeIds = extractSessionCaseHandoffIds(eventsBySession[sid])
      let hasNewNotice = false
      for (const cid of noticeIds) {
        const key = `${sid}:${cid}`
        if (!seenSessionNoticeCaseKeysRef.current.has(key)) {
          seenSessionNoticeCaseKeysRef.current.add(key)
          hasNewNotice = true
        }
      }
      if (!loadedSessionCaseIdsRef.current.has(sid) || hasNewNotice) {
        refreshSession(sid)
      }
    }
  }, [liveCaseSessionKey, refreshSession, eventsBySession, loadedSessionCaseIdsRef, seenSessionNoticeCaseKeysRef])

  useEffect(() => {
    if (!liveCaseSessionKey) return
    const ids = liveCaseSessionKey.split('|')
    const refreshAll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      for (const sid of ids) {
        refreshSession(sid)
      }
    }
    const timer = window.setInterval(refreshAll, 4500)
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') refreshAll()
    }
    window.addEventListener('focus', refreshAll)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshAll)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [liveCaseSessionKey, refreshSession])

  useEffect(() => {
    if (!liveCaseSessionKey) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const ids = liveCaseSessionKey.split('|')
    const now = Date.now()
    for (const sid of ids) {
      const last = lastSessionCaseFetchAtRef.current.get(sid) ?? 0
      if (now - last >= 1000) {
        refreshSession(sid)
      }
    }
  }, [liveCaseSessionKey, refreshSession, lastSessionCaseFetchAtRef])
}

export function useCaseTreeSync(
  projects: readonly { id: string }[],
  sessions: readonly Session[],
  trees: Record<string, Case[]>,
  load: (scope: string) => void,
) {
  const scopeKey = JSON.stringify([...new Set(['personal', ...projects.map((project) => project.id)])].sort())
  const scopes = useMemo<string[]>(() => JSON.parse(scopeKey), [scopeKey])
  const current = useRef(trees)
  current.current = trees
  const workers = useRef(new Map<string, string>())
  const pending = useRef(new Set<string>())
  useEffect(() => {
    for (const scope of scopes) load(scope)
    let timer: number | undefined
    const unsubscribe = subscribeKernelHints((batch) => {
      if (batch.reconnect) scopes.forEach((scope) => pending.current.add(scope))
      for (const hint of batch.hints) {
        if (hint.kind !== 'case') continue
        const owner = scopes.find((scope) => current.current[scope]?.some((item) => item.id === hint.id))
        if (owner) pending.current.add(owner)
        else scopes.forEach((scope) => pending.current.add(scope))
      }
      if (timer === undefined && pending.current.size) {
        timer = window.setTimeout(() => {
          timer = undefined
          for (const scope of pending.current) load(scope)
          pending.current.clear()
        }, 250)
      }
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      pending.current.clear()
    }
  }, [scopes, load])

  useEffect(() => {
    const next = new Map<string, string>()
    for (const session of sessions) {
      if (!session.caseId) continue
      const scope = session.projectId || 'personal'
      next.set(scope, (next.get(scope) ?? '') + JSON.stringify([session.id, session.caseId, session.status]))
    }
    const previous = workers.current
    workers.current = next
    for (const scope of new Set([...previous.keys(), ...next.keys()])) {
      if (previous.get(scope) !== next.get(scope) && current.current[scope]) load(scope)
    }
  }, [sessions, load])
}
