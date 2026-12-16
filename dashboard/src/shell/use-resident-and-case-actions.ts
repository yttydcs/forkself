import { useCallback, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { PlatformApi } from '@/api'
import type {
  Case,
  CaseActionResult,
  CaseMergeBackResult,
  CaseTakeoverResult,
  CreateResidentAgentInput,
  DecideCaseInput,
  HandoffCaseInput,
  Project,
  ResidentAgent,
  ResidentAgentScope,
  Session,
  UpdateResidentAgentInput,
} from '@/types'
import type { ResidentAgentSubmitOptions } from '@/resident-agent-modal'
import { bootstrapProjectResidentTeam } from '@/resident-agent-bootstrap'
import { errorMessage } from '@/use-platform'
import type { OpenPlacement, Resource } from '@/workspace-state'
import type { PlatformRefreshFn, ResidentAgentModalState } from './types'

type ToastLike = {
  success: (message: string) => void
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
  loadSessionCases: (sessionId: string, projectId?: string, caseIds?: string[]) => void
  handleCaseUpdated: (updated: Case) => void
  openRef: MutableRefObject<(resource: Resource, placement?: OpenPlacement) => void>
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
  loadSessionCases,
  handleCaseUpdated,
  openRef,
  toast,
}: UseResidentAndCaseActionsParams) {
  const [deleteAgentTarget, setDeleteAgentTarget] = useState<ResidentAgent | null>(null)
  const [deletingAgent, setDeletingAgent] = useState(false)

  const handleOpenResidentAgent = useCallback(
    async (agent: ResidentAgent, placement?: OpenPlacement) => {
      const liveMatched = [...allSessions]
        .filter((item) => !item.archivedAt && item.residentAgentId === agent.id)
        .sort((a, b) => ((b.residentEpoch ?? 0) - (a.residentEpoch ?? 0)) || b.updatedAt.localeCompare(a.updatedAt))[0]
      const configured = agent.activeSessionId
        ? allSessions.find((item) => item.id === agent.activeSessionId && !item.archivedAt)
        : undefined
      const existing =
        liveMatched && (!configured || (liveMatched.residentEpoch ?? 0) >= agent.epoch)
          ? liveMatched
          : configured
      if (existing) {
        openRef.current({ kind: 'session', sessionId: existing.id }, placement)
        return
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
        toast.error(`无法打开常驻智能体会话：${errorMessage(caught)}`)
      }
    },
    [allSessions, api, openRef, refreshProjects, setResidentAgents, toast, updatePlatformSession],
  )

  const handleOpenCreateResidentAgent = useCallback(
    (params: { scope: ResidentAgentScope; projectId?: string; parentAgentId?: string }) => {
      ensureOwnerDevicesRef.current()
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
            '运行环境配置已更新，自动换新上下文生效',
            res.agent.epoch,
          )
          setResidentAgents((current) => current.map((item) => (item.id === rolled.agent.id ? rolled.agent : item)))
          updatePlatformSession(rolled.session)
          void refreshPlatform().catch(() => {})
          openRef.current({ kind: 'session', sessionId: rolled.session.id })
          toast.success(`已保存并换新上下文至第 ${rolled.agent.epoch} 代会话`)
          return
        }
        toast.success(`已更新常驻职责「${res.agent.name}」`)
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
      toast.success(`已创建常驻职责「${res.agent.name}」`)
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
      toast.success(`「${res.agent.name}」已换页交接至第 ${res.agent.epoch} 代会话`)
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
      toast.success(`已移除常驻槽位「${target.name}」`)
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
      toast.success(result.createdAgents > 0 ? '已开启「项目常驻助手」' : '项目常驻助手已就绪')
    },
    [api, projects, refreshProjects, residentAgents, setResidentAgents, toast],
  )

  const handleDecideCase = useCallback(
    async (caseId: string, input: DecideCaseInput): Promise<CaseActionResult> => {
      const res = await api.decideCase(caseId, input)
      void api.getCase(caseId).then((detail) => handleCaseUpdated(detail.case)).catch(() => {})
      toast.success('已记录事项决策')
      return res
    },
    [api, handleCaseUpdated, toast],
  )

  const handleRetryCase = useCallback(
    async (caseId: string, reason: string): Promise<CaseActionResult> => {
      const res = await api.retryCase(caseId, reason)
      void api.getCase(caseId).then((detail) => handleCaseUpdated(detail.case)).catch(() => {})
      toast.success('已发起重试执行')
      return res
    },
    [api, handleCaseUpdated, toast],
  )

  const handleCancelCase = useCallback(
    async (caseId: string, reason: string): Promise<CaseActionResult> => {
      const res = await api.cancelCase(caseId, reason)
      void api.getCase(caseId).then((detail) => handleCaseUpdated(detail.case)).catch(() => {})
      toast.success('已取消该后台事项')
      return res
    },
    [api, handleCaseUpdated, toast],
  )

  const handleTakeoverCase = useCallback(
    async (caseId: string): Promise<CaseTakeoverResult> => {
      const res = await api.takeoverCase(caseId)
      void api.getCase(caseId).then((detail) => handleCaseUpdated(detail.case)).catch(() => {})
      toast.success(
        res.branch
          ? `已转交人工接管（分支 ${res.branch}）`
          : '已停止自动执行并转交人工接管',
      )
      return res
    },
    [api, handleCaseUpdated, toast],
  )

  const handleMergeBackCase = useCallback(
    async (caseId: string, strategy?: 'ff' | 'merge'): Promise<CaseMergeBackResult> => {
      const res = await api.mergeBackCase(caseId, strategy)
      void api.getCase(caseId).then((detail) => handleCaseUpdated(detail.case)).catch(() => {})
      const target = res.targetBranch || res.branch || '目标工作区'
      const sha = (res.headCommit || res.candidateCommit || '').trim()
      const shortSha = sha.length > 10 ? sha.slice(0, 10) : sha
      toast.success(shortSha ? `已合回至 ${target}（${shortSha}）` : `已合回至 ${target}`)
      return res
    },
    [api, handleCaseUpdated, toast],
  )

  const handleHandoffCaseSubmit = useCallback(
    async (input: HandoffCaseInput): Promise<Case> => {
      const created = await api.handoffCase(input)
      handleCaseUpdated(created)
      loadSessionCases(input.sessionId, input.scope.scope === 'project' ? input.scope.id : undefined, [created.id])
      toast.success(`已转为后台事项「${created.title}」`)
      return created
    },
    [api, handleCaseUpdated, loadSessionCases, toast],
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
    handleOpenCreateResidentAgent,
    handleOpenEditResidentAgent,
    handleSaveResidentAgent,
    handleToggleResidentAgentEnabled,
    handleConfirmRolloverResidentAgent,
    handleConfirmDeleteResidentAgent,
    handleBootstrapProjectResidentTeam,
    handleDecideCase,
    handleRetryCase,
    handleCancelCase,
    handleTakeoverCase,
    handleMergeBackCase,
    handleHandoffCaseSubmit,
    resetResidentActionState,
  }
}
