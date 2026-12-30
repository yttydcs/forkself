import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { subscribeKernelHints } from '@/kernel-hints'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import type {
  CreateWorkspaceInput,
  Project,
  ProjectDetail,
  ResidentAgent,
  Session,
  SystemSettings,
  User,
  Workspace,
} from '@/types'
import type { CloudSkillSummary } from '@/cloud-skill-contract'
import type { ScriptSummary } from '@/script-contract'
import type { CreatePreviewSessionInput, PreviewSession, UpdatePreviewSessionInput } from '@/preview-session-contract'
import type { PrimarySection } from '@/primary-navigation'
import { errorMessage } from '@/use-platform'
import { EMPTY_CLOUD_SKILLS } from './types'
import type { AuthPhase } from './types'

const EMPTY_PROJECTS: Project[] = []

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

  const [projects, setProjects] = useState<Project[] | null>(null)
  const projectRequest = useRef(0)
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

  const [previewSessions, setPreviewSessions] = useState<PreviewSession[]>([])
  const [previewSessionsLoaded, setPreviewSessionsLoaded] = useState(false)
  const previewSessionRequestRef = useRef(0)

  const [projectScriptsByProject, setProjectScriptsByProject] = useState<Record<string, ScriptSummary[]>>({})
  const [projectScriptsLoading, setProjectScriptsLoading] = useState<Record<string, boolean>>({})
  const refreshProjects = useCallback(async () => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    const request = ++projectRequest.current
    const stale = () => request !== projectRequest.current || api.identityKey !== expectedIdentity || signal.aborted
    try {
      const rawList = await api.projects(signal)
      const list = rawList.filter((item) => !item.isPersonal && item.id !== 'personal')
      if (stale()) return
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
      if (stale()) return
      setProjectsError(errorMessage(caught))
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

  const refreshPreviewSessions = useCallback(async () => {
    if (authPhase !== 'authenticated' || api.hasLegacyCredential || accountLocked) return
    const expectedIdentity = api.identityKey
    const signal = identityAbortRef.current.signal
    const reqId = ++previewSessionRequestRef.current
    try {
      const items = await api.previewSessions(signal)
      if (reqId !== previewSessionRequestRef.current || api.identityKey !== expectedIdentity || signal.aborted) return
      setPreviewSessions(items)
      setPreviewSessionsLoaded(true)
    } catch (caught) {
      if (reqId !== previewSessionRequestRef.current || api.identityKey !== expectedIdentity || signal.aborted) return
      if (caught instanceof ApiError && caught.status === 404) {
        setPreviewSessions([])
        setPreviewSessionsLoaded(true)
      }
    }
  }, [accountLocked, api, authPhase, identityAbortRef])

  const createPreviewSessionAction = useCallback(async (input: CreatePreviewSessionInput): Promise<PreviewSession> => {
    const created = await api.createPreviewSession(input)
    setPreviewSessions((current) => (current.some((item) => item.id === created.id) ? current : [...current, created]))
    setPreviewSessionsLoaded(true)
    return created
  }, [api])

  const syncPreviewSessionAction = useCallback(async (id: string): Promise<PreviewSession> => {
    const synced = await api.syncPreviewSession(id)
    setPreviewSessions((current) => current.map((item) => (item.id === id ? synced : item)))
    return synced
  }, [api])

  const updatePreviewSessionAction = useCallback(async (id: string, input: UpdatePreviewSessionInput): Promise<PreviewSession> => {
    const updated = await api.updatePreviewSession(id, input)
    setPreviewSessions((current) => current.map((item) => (item.id === id ? updated : item)))
    return updated
  }, [api])

  const deletePreviewSessionAction = useCallback(async (id: string): Promise<void> => {
    await api.deletePreviewSession(id)
    setPreviewSessions((current) => current.filter((item) => item.id !== id))
  }, [api])

  useEffect(() => {
    if (publicShareToken || authPhase !== 'authenticated' || api.hasLegacyCredential) return
    void refreshProjects()
    void refreshResidentAgents()
    if (!accountLocked) void refreshPreviewSessions()
  }, [publicShareToken, authPhase, accountLocked, api, identityKey, refreshProjects, refreshResidentAgents, refreshPreviewSessions])

  useEffect(() => {
    if (publicShareToken || authPhase !== 'authenticated' || api.hasLegacyCredential || accountLocked) return
    return subscribeKernelHints(({ hints, reconnect }) => {
      if (reconnect || hints.some(({ kind }) => kind === 'preview_session_personal' || kind === 'preview_session_project' || kind === 'work_project')) {
        void refreshPreviewSessions()
      }
    })
  }, [accountLocked, api, authPhase, identityKey, publicShareToken, refreshPreviewSessions])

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

  const resetProjectDataState = useCallback(() => {
    projectFlightRef.current.clear()
    projectLoadedRef.current.clear()
    setProjectScriptsByProject({})
    setProjectScriptsLoading({})
    projectRequest.current++
    setProjects(null)
    setProjectsError(null)
    setWorkspacesById({})
    setWorkspacesLoading(false)
    setResidentAgents([])
    lastResidentSyncSigRef.current = ''
    previewSessionRequestRef.current++
    setPreviewSessions([])
    setPreviewSessionsLoaded(false)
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
    projects: projects ?? EMPTY_PROJECTS,
    projectListReady: projects !== null || projectsError !== null,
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
    previewSessions,
    previewSessionsLoaded,
    refreshPreviewSessions,
    createPreviewSessionAction,
    syncPreviewSessionAction,
    updatePreviewSessionAction,
    deletePreviewSessionAction,
    projectScriptsByProject,
    setProjectScriptsByProject,
    projectScriptsLoading,
    loadProjectScripts,
    resetProjectDataState,
  }
}

export function useProjectListSync(
  api: PlatformApi | null,
  identityKey: string,
  projects: readonly Project[],
  sessions: readonly Session[],
  refresh: () => Promise<void>,
) {
  const known = useMemo(() => new Set(projects.map((project) => project.id)), [projects])
  const missing = useMemo(() => {
    const ids = new Set<string>()
    for (const { projectId } of sessions) {
      if (projectId && projectId !== 'personal' && !known.has(projectId)) ids.add(projectId)
    }
    return [...ids].sort().join('|')
  }, [known, sessions])

  const lastMissing = useRef('')

  useEffect(() => {
    if (!api || api.hasLegacyCredential) {
      lastMissing.current = ''
      return
    }
    let timer: number | undefined
    const schedule = () => {
      if (document.visibilityState === 'hidden' || timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        lastMissing.current = missing
        void refresh()
      }, 150)
    }
    // A permanently inaccessible project must not trigger requests on every session event.
    if (!missing) lastMissing.current = ''
    else if (lastMissing.current !== missing) schedule()
    // A newly-created empty project has no session or Case events to announce it.
    const poll = window.setInterval(schedule, 60_000)
    const unsubscribe = subscribeKernelHints(({ hints, reconnect }) => {
      if (reconnect || hints.some(({ kind, id }) => kind === 'work_project' && !known.has(id))) schedule()
    })
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', schedule)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(poll)
      unsubscribe()
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', schedule)
    }
  }, [api, identityKey, known, missing, refresh])
}

export function useResidentSessionSync({
  api,
  authPhase,
  publicShareToken,
  platformSessions,
  residentAgents,
  lastResidentSyncSigRef,
  refreshResidentAgents,
}: {
  api: PlatformApi
  authPhase: AuthPhase
  publicShareToken: string | null
  platformSessions: readonly Session[]
  residentAgents: readonly ResidentAgent[]
  lastResidentSyncSigRef: MutableRefObject<string>
  refreshResidentAgents: () => Promise<void>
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
}
