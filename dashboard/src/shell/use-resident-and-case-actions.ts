import { useCallback, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type {
  CreateResidentAgentInput,
  Project,
  ResidentAgent,
  ResidentAgentScope,
  Session,
  UpdateResidentAgentInput,
} from '@/types'
import { currentResidentSession } from '@/resident-agent-helpers'
import type { ResidentAgentSubmitOptions } from '@/resident-agent-modal'
import { bootstrapProjectResidentTeam } from '@/resident-agent-bootstrap'
import { errorMessage } from '@/use-platform'
import { activeWorkspace, focusedSessionId, workspaceOpenLimit } from '@/workspace-state'
import type { Resource, WorkspaceState } from '@/workspace-state'
import type { PlatformRefreshFn, ResidentAgentModalState, ShellOpenPlacement } from './types'

type ToastLike = {
  success: (message: string) => void
  warning: (message: string) => void
  error: (message: string) => void
}

export type UseResidentAndCaseActionsParams = {
  api: PlatformApi
  projects: readonly Project[]
  allSessions: readonly Session[]
  residentAgents: readonly ResidentAgent[]
  setResidentAgents: Dispatch<SetStateAction<ResidentAgent[]>>
  setResidentAgentModal: Dispatch<SetStateAction<ResidentAgentModalState>>
  updatePlatformSession: (session: Session) => void
  refreshPlatform: PlatformRefreshFn
  refreshProjects: () => Promise<void>
  refreshResidentAgents: () => Promise<void>
  ensureOwnerDevicesRef: MutableRefObject<(force?: boolean) => void>
  workspaceRef: MutableRefObject<WorkspaceState>
  openRef: MutableRefObject<(resource: Resource, placement?: ShellOpenPlacement) => void>
  toast: ToastLike
}

export function useResidentAndCaseActions({
  api,
  projects,
  allSessions,
  residentAgents,
  setResidentAgents,
  setResidentAgentModal,
  updatePlatformSession,
  refreshPlatform,
  refreshProjects,
  refreshResidentAgents,
  ensureOwnerDevicesRef,
  workspaceRef,
  openRef,
  toast,
}: UseResidentAndCaseActionsParams) {
  const [deleteAgentTarget, setDeleteAgentTarget] = useState<ResidentAgent | null>(null)
  const [deletingAgent, setDeletingAgent] = useState(false)

  const handleOpenResidentAgent = useCallback(
    async (agent: ResidentAgent, placement?: ShellOpenPlacement) => {
      const liveMatched = [...allSessions]
        .filter((item) => !item.archivedAt && item.residentAgentId === agent.id)
        .sort((a, b) => ((b.residentEpoch ?? 0) - (a.residentEpoch ?? 0)) || b.updatedAt.localeCompare(a.updatedAt))[0]
      const configured = agent.activeSessionId
        ? allSessions.find((item) => item.id === agent.activeSessionId && !item.archivedAt)
        : undefined
      const existing = currentResidentSession(agent, configured, liveMatched)
      if (existing) {
        openRef.current({ kind: 'session', sessionId: existing.id }, placement)
        return
      }
      // ensure may create a session. Check capacity before that side effect, then route
      // against the latest workspace again when the response arrives.
      if (placement === 'tab' || (typeof placement === 'object' && placement.lockedAtClick)) {
        const limit = workspaceOpenLimit(workspaceRef.current, 'tab')
        if (limit) {
          if (placement !== 'tab' && agent.activeSessionId && agent.activeSessionId === focusedSessionId(activeWorkspace(workspaceRef.current))) {
            openRef.current({ kind: 'session', sessionId: agent.activeSessionId }, placement)
          } else {
            toast.warning(limit)
          }
          return
        }
      }
      try {
        const res = await api.ensureResidentAgentSession(agent.id)
        setResidentAgents((current) =>
          current.some((item) => item.id === res.agent.id)
            ? current.map((item) => (item.id === res.agent.id ? res.agent : item))
            : [...current, res.agent],
        )
        updatePlatformSession(res.session)
        openRef.current({ kind: 'session', sessionId: res.session.id }, placement)
        if (res.agent.scope === 'project' && res.agent.projectId) {
          void refreshProjects()
        }
      } catch (caught) {
        toast.error(`无法打开分身的对话：${errorMessage(caught)}`)
      }
    },
    [allSessions, api, openRef, refreshProjects, setResidentAgents, toast, updatePlatformSession, workspaceRef],
  )

  const handleSetResidentManagement = useCallback(async (sessionId: string, enabled: boolean) => {
    const session = await api.setResidentManagement(sessionId, enabled)
    updatePlatformSession(session)
    toast.success(enabled ? '已允许这条对话管理分身' : '已撤销分身管理权限')
  }, [api, toast, updatePlatformSession])

  const handleOpenCreateResidentAgent = useCallback(
    (params: { scope: ResidentAgentScope; projectId?: string; parentAgentId?: string; bindSession?: Session }) => {
      if (!params.bindSession) ensureOwnerDevicesRef.current()
      setResidentAgentModal({ mode: 'create', ...params })
    },
    [ensureOwnerDevicesRef, setResidentAgentModal],
  )

  const handleOpenEditResidentAgent = useCallback(
    (agent: ResidentAgent) => {
      ensureOwnerDevicesRef.current()
      setResidentAgentModal({ mode: 'edit', agent })
    },
    [ensureOwnerDevicesRef, setResidentAgentModal],
  )

  const handleSaveResidentAgent = useCallback(
    async (
      payload: CreateResidentAgentInput | UpdateResidentAgentInput,
      editingId?: string,
      options?: ResidentAgentSubmitOptions,
    ) => {
      if (editingId) {
        const res = await api.updateResidentAgent(editingId, payload as UpdateResidentAgentInput)
        setResidentAgents((current) => current.map((item) => (item.id === res.agent.id ? res.agent : item)))
        if (options?.rolloverAfterSave) {
          const rolled = await api.rolloverResidentAgent(
            res.agent.id,
            '运行环境配置已更新，分身已切换到新对话',
            res.agent.epoch,
          )
          setResidentAgents((current) => current.map((item) => (item.id === rolled.agent.id ? rolled.agent : item)))
          updatePlatformSession(rolled.session)
          void refreshPlatform().catch(() => {})
          openRef.current({ kind: 'session', sessionId: rolled.session.id })
          toast.success(`已保存配置，并为「${rolled.agent.name}」开启新对话`)
          return
        }
        toast.success(`已更新分身「${res.agent.name}」`)
        return
      }
      const res = await api.createResidentAgent(payload as CreateResidentAgentInput)
      setResidentAgents((current) => [...current.filter((item) => item.id !== res.agent.id), res.agent])
      if (res.session) {
        updatePlatformSession(res.session)
        openRef.current({ kind: 'session', sessionId: res.session.id })
      }
      if (res.agent.scope === 'project' && res.agent.projectId) {
        void refreshProjects()
      }
      toast.success(`已创建分身「${res.agent.name}」`)
    },
    [api, openRef, refreshPlatform, refreshProjects, setResidentAgents, toast, updatePlatformSession],
  )

  const handleToggleResidentAgentEnabled = useCallback(
    async (agent: ResidentAgent, enabled: boolean) => {
      try {
        const res = await api.updateResidentAgent(agent.id, { enabled })
        setResidentAgents((current) => current.map((item) => (item.id === res.agent.id ? res.agent : item)))
        toast.success(enabled ? `已恢复「${agent.name}」自动唤醒` : `已暂停「${agent.name}」自动唤醒`)
      } catch (caught) {
        toast.error(errorMessage(caught))
      }
    },
    [api, setResidentAgents, toast],
  )

  const handleConfirmRolloverResidentAgent = useCallback(
    async (agent: ResidentAgent, note: string) => {
      const res = await api.rolloverResidentAgent(agent.id, note || undefined, agent.epoch)
      setResidentAgents((current) => current.map((item) => (item.id === res.agent.id ? res.agent : item)))
      updatePlatformSession(res.session)
      void refreshPlatform().catch(() => {})
      if (res.agent.scope === 'project' && res.agent.projectId) {
        void refreshProjects()
      }
      openRef.current({ kind: 'session', sessionId: res.session.id })
      toast.success(`已为「${res.agent.name}」开启新对话`)
    },
    [api, openRef, refreshPlatform, refreshProjects, setResidentAgents, toast, updatePlatformSession],
  )

  const handleConfirmDeleteResidentAgent = useCallback(async () => {
    if (!deleteAgentTarget || deletingAgent) return
    const target = deleteAgentTarget
    setDeletingAgent(true)
    try {
      await api.deleteResidentAgent(target.id, true)
      setDeleteAgentTarget(null)
      await refreshResidentAgents()
      void refreshPlatform().catch(() => {})
      if (target.scope === 'project' && target.projectId) {
        void refreshProjects()
      }
      toast.success(`已移除分身「${target.name}」`)
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setDeletingAgent(false)
    }
  }, [api, deleteAgentTarget, deletingAgent, refreshPlatform, refreshProjects, refreshResidentAgents, toast])

  const handleBootstrapProjectResidentTeam = useCallback(
    async (projectId: string) => {
      const project = projects.find((item) => item.id === projectId) ?? { id: projectId }
      const knownProjectAgents = residentAgents.filter((item) => item.scope === 'project' && item.projectId === projectId)
      const result = await bootstrapProjectResidentTeam(api, project, knownProjectAgents)
      const updatedIds = new Set(result.agents.map((item) => item.id))
      setResidentAgents((current) => [...current.filter((item) => !updatedIds.has(item.id)), ...result.agents])
      void refreshProjects()
      toast.success(result.createdAgents > 0 ? '已创建默认项目分身' : '已有默认项目分身')
    },
    [api, projects, refreshProjects, residentAgents, setResidentAgents, toast],
  )

  const resetResidentActionState = useCallback(() => {
    setDeleteAgentTarget(null)
    setDeletingAgent(false)
  }, [])

  return {
    deleteAgentTarget,
    setDeleteAgentTarget,
    deletingAgent,
    handleOpenResidentAgent,
    handleSetResidentManagement,
    handleOpenCreateResidentAgent,
    handleOpenEditResidentAgent,
    handleSaveResidentAgent,
    handleToggleResidentAgentEnabled,
    handleConfirmRolloverResidentAgent,
    handleConfirmDeleteResidentAgent,
    handleBootstrapProjectResidentTeam,
    resetResidentActionState,
  }
}
