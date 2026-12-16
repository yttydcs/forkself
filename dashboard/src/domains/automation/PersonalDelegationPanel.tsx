import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CheckCheck, ExternalLink, FolderSearch, RefreshCw, Send } from 'lucide-react'
import { ApiError } from '@/api'
import type { PlatformApi } from '@/api'
import {
  Badge,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  UIButton,
} from '@/components/ui'
import { CaseDetailModal, caseStatusBadgeVariant, caseStatusLabel } from '@/case-detail-modal'
import { FormField } from '@/form-controls'
import { subscribeKernelHints } from '@/kernel-hints'
import type {
  AutomationInventoryItem,
  Case,
  CaseInboxEntry,
  VisibleProject,
} from '@/kernel-contract'
import { caseQueueReasonLabel, extractProtocolAttributes } from '@/kernel-contract'
import { useToast } from '@/toast'
import type { Workspace } from '@/workspace-contract'
import { Modal, Notice, time } from '@/ui'
import { errorMessage } from '@/use-platform'

const NO_WORKSPACE = '__none__'

export type PersonalDelegationPanelProps = {
  api: PlatformApi
  active: boolean
  onOpenSession?: (sessionId: string) => void
}

function parseCandidatesFromError(error: ApiError): VisibleProject[] {
  const raw = error.details?.candidates
  if (!Array.isArray(raw)) return []
  const out: VisibleProject[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    if (typeof obj.projectId === 'string' && typeof obj.name === 'string') {
      out.push({
        projectId: obj.projectId,
        name: obj.name,
        writable: obj.writable === true,
      })
    }
  }
  return out
}

export const PersonalDelegationPanel = memo(function PersonalDelegationPanel({
  api,
  active,
  onOpenSession,
}: PersonalDelegationPanelProps) {
  const toast = useToast()
  const formId = useId()

  const [inbox, setInbox] = useState<CaseInboxEntry[]>([])
  const [inboxCursor, setInboxCursor] = useState('')
  const inboxRequest = useRef<AbortController | null>(null)
  const [inboxLoading, setInboxLoading] = useState(false)
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [markingReadId, setMarkingReadId] = useState<string | null>(null)
  const [selectedCase, setSelectedCase] = useState<Case | null>(null)

  const [projectQuery, setProjectQuery] = useState('')
  const [selectedProject, setSelectedProject] = useState<VisibleProject | null>(null)
  const [candidateModalProjects, setCandidateModalProjects] = useState<VisibleProject[] | null>(null)
  const [searchingProjects, setSearchingProjects] = useState(false)

  const [protocols, setProtocols] = useState<AutomationInventoryItem[]>([])
  const [protocolsLoading, setProtocolsLoading] = useState(false)
  const [protocolsError, setProtocolsError] = useState<string | null>(null)
  const [protocolsReloadTick, setProtocolsReloadTick] = useState(0)
  const [protocolId, setProtocolId] = useState('')
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [workspacesLoading, setWorkspacesLoading] = useState(false)
  const [workspacesError, setWorkspacesError] = useState<string | null>(null)
  const [workspacesReloadTick, setWorkspacesReloadTick] = useState(0)
  const [workspaceId, setWorkspaceId] = useState(NO_WORKSPACE)
  const [title, setTitle] = useState('')
  const [objective, setObjective] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const loadInbox = useCallback(
    async (cursor?: string) => {
      if (api.hasLegacyCredential) return
      inboxRequest.current?.abort()
      const controller = new AbortController()
      inboxRequest.current = controller
      const { signal } = controller
      setInboxLoading(true)
      setInboxError(null)
      try {
        const res = await api.listMyCaseInbox({ limit: 50, cursor }, signal)
        if (signal.aborted) return
        setInbox((prev) => cursor ? [...prev, ...res.items] : res.items)
        setInboxCursor(res.nextCursor)
      } catch (caught) {
        if (!signal.aborted) setInboxError(errorMessage(caught))
      } finally {
        if (!signal.aborted) setInboxLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    if (!active) return
    void loadInbox()
    return () => inboxRequest.current?.abort()
  }, [active, loadInbox])

  useEffect(() => {
    if (!active) return
    return subscribeKernelHints((batch) => {
      if (batch.reconnect || batch.hints.some((h) => h.kind === 'case')) {
        void loadInbox()
      }
    })
  }, [active, loadInbox])

  useEffect(() => {
    if (!selectedProject || !selectedProject.writable || api.hasLegacyCredential) {
      setProtocols([])
      setProtocolsError(null)
      setProtocolId('')
      return
    }
    const controller = new AbortController()
    setProtocolsLoading(true)
    setProtocolsError(null)
    void api
      .discoverAutomation({ scope: 'project', scopeId: selectedProject.projectId, kind: 'protocols' }, controller.signal)
      .then((inv) => {
        if (controller.signal.aborted) return
        setProtocols(inv.items)
        setProtocolsError(null)
        setProtocolId((cur) => (inv.items.some((item) => item.id === cur) ? cur : (inv.items[0]?.id ?? '')))
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setProtocols([])
          setProtocolId('')
          setProtocolsError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setProtocolsLoading(false)
      })
    return () => controller.abort()
  }, [api, selectedProject, protocolsReloadTick])

  useEffect(() => {
    if (
      !selectedProject ||
      !selectedProject.writable ||
      api.hasLegacyCredential ||
      typeof api.listWorkspaces !== 'function'
    ) {
      setWorkspaces([])
      setWorkspacesError(null)
      setWorkspacesLoading(false)
      setWorkspaceId(NO_WORKSPACE)
      return
    }
    const controller = new AbortController()
    setWorkspaces([])
    setWorkspacesLoading(true)
    setWorkspacesError(null)
    void api
      .listWorkspaces({ projectId: selectedProject.projectId }, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        const usable = list.filter((ws) => ws.status === 'ready' && !ws.needsRebuild)
        setWorkspaces(usable)
        setWorkspacesError(null)
        setWorkspaceId((cur) => (cur !== NO_WORKSPACE && usable.some((ws) => ws.id === cur) ? cur : NO_WORKSPACE))
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setWorkspaces([])
          setWorkspaceId(NO_WORKSPACE)
          setWorkspacesError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkspacesLoading(false)
      })
    return () => controller.abort()
  }, [api, selectedProject, workspacesReloadTick])

  const selectedProtocol = useMemo(
    () => protocols.find((item) => item.id === protocolId) ?? null,
    [protocols, protocolId],
  )
  const selectedProtocolAttrs = useMemo(
    () => extractProtocolAttributes(selectedProtocol?.attributes),
    [selectedProtocol],
  )
  const requiresWorkspace = selectedProtocolAttrs.requiresWorkspace === true

  async function resolveProjectByQuery() {
    if (searchingProjects) return
    setSearchingProjects(true)
    setFormError(null)
    try {
      const res = await api.listMyProjects(projectQuery.trim())
      if (res.items.length === 0) {
        setSelectedProject(null)
        setFormError('未找到匹配的可见项目，请调整项目名称后再试。')
        return
      }
      if (res.items.length === 1) {
        const only = res.items[0]
        if (!only.writable) {
          setSelectedProject(null)
          setFormError(`你在项目「${only.name}」为只读权限，无法跨项目委派后台事项。`)
          return
        }
        setSelectedProject(only)
        setProjectQuery(only.name)
        return
      }
      setCandidateModalProjects(res.items)
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'PROJECT_CONFIRMATION_REQUIRED') {
        const candidates = parseCandidatesFromError(caught)
        if (candidates.length > 0) {
          setCandidateModalProjects(candidates)
          return
        }
      }
      setFormError(errorMessage(caught))
    } finally {
      setSearchingProjects(false)
    }
  }

  async function submitDelegation(event: FormEvent) {
    event.preventDefault()
    if (submitting) return
    setFormError(null)

    let target = selectedProject
    if (!target) {
      const trimmedQuery = projectQuery.trim()
      if (!trimmedQuery) {
        setFormError('请先输入或选择目标项目。')
        return
      }
      setSearchingProjects(true)
      try {
        const res = await api.listMyProjects(trimmedQuery)
        if (res.items.length === 0) {
          setFormError('未找到匹配的可见项目。')
          return
        }
        if (res.items.length > 1) {
          setCandidateModalProjects(res.items)
          return
        }
        target = res.items[0]
        if (!target.writable) {
          setFormError(`你在项目「${target.name}」为只读权限，无法委派后台事项。`)
          return
        }
        setSelectedProject(target)
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'PROJECT_CONFIRMATION_REQUIRED') {
          const candidates = parseCandidatesFromError(caught)
          if (candidates.length > 0) {
            setCandidateModalProjects(candidates)
            return
          }
        }
        setFormError(errorMessage(caught))
        return
      } finally {
        setSearchingProjects(false)
      }
    }

    if (!target.writable) {
      setFormError(`你在项目「${target.name}」为只读权限，无法委派后台事项。`)
      return
    }
    if (!protocolId.trim()) {
      setFormError('请选择目标项目已发布的自动化协议。')
      return
    }
    const effectiveWorkspaceId = workspaces.some((ws) => ws.id === workspaceId) ? workspaceId : undefined
    if (requiresWorkspace && !effectiveWorkspaceId) {
      setFormError('所选协议要求绑定项目工作区，请先选择目标工作区。')
      return
    }
    if (!title.trim() || !objective.trim()) {
      setFormError('请填写委派标题与明确目标。')
      return
    }

    setSubmitting(true)
    try {
      await api.delegateCase({
        projectId: target.projectId,
        protocolId: protocolId.trim(),
        title: title.trim(),
        objective: objective.trim(),
        ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      })
      toast.success(`已委派至项目「${target.name}」`)
      setTitle('')
      setObjective('')
      void loadInbox()
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'PROJECT_CONFIRMATION_REQUIRED') {
        const candidates = parseCandidatesFromError(caught)
        if (candidates.length > 0) {
          setCandidateModalProjects(candidates)
          return
        }
      }
      if (caught instanceof ApiError && caught.code === 'PROJECT_WRITE_REQUIRED') {
        setFormError('你在目标项目没有写入权限，无法委派后台事项。')
      } else {
        setFormError(errorMessage(caught))
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function handleMarkRead(entry: CaseInboxEntry) {
    if (markingReadId) return
    setMarkingReadId(entry.caseId)
    try {
      await api.markCaseInboxRead(entry.caseId, entry.lastSeq)
      setInbox((prev) =>
        prev.map((item) => (item.caseId === entry.caseId ? { ...item, readSeq: entry.lastSeq } : item)),
      )
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) {
        setInbox((prev) => prev.filter((item) => item.caseId !== entry.caseId))
        toast.info('该事项已失去访问权限，已从收件箱移除。')
      } else {
        toast.error(errorMessage(caught))
      }
    } finally {
      setMarkingReadId(null)
    }
  }

  return (
    <>
      <section className="automation-section" aria-label="跨项目委派后台事项">
        <div className="automation-section-head">
          <h2>跨项目快捷委派</h2>
        </div>
        <div className="automation-panel">
          <form className="automation-panel-body" onSubmit={(event) => void submitDelegation(event)}>
            {formError ? <Notice tone="error">{formError}</Notice> : null}

            <FormField label="目标项目" htmlFor={`${formId}-proj`} required>
              <div className="flex items-center gap-2">
                <Input
                  id={`${formId}-proj`}
                  placeholder="输入项目名称检索，重名时将展示候选列表"
                  value={projectQuery}
                  disabled={submitting || searchingProjects}
                  onChange={(event) => {
                    setProjectQuery(event.target.value)
                    setSelectedProject(null)
                    setFormError(null)
                  }}
                />
                <UIButton
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting || searchingProjects}
                  onClick={() => void resolveProjectByQuery()}
                >
                  <FolderSearch size={13} />
                  {searchingProjects ? '查找中…' : '查找项目'}
                </UIButton>
              </div>
              {selectedProject ? (
                <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                  <Badge variant="success">已选定项目</Badge>
                  <span className="font-medium text-foreground">{selectedProject.name}</span>
                </div>
              ) : null}
            </FormField>

            {selectedProject ? (
              <>
                <FormField label="执行协议" required>
                  {protocolsLoading ? (
                    <p className="muted-note" role="status">正在读取目标项目已发布协议…</p>
                  ) : protocolsError ? (
                    <Notice tone="error">
                      <span>读取目标项目协议失败：{protocolsError}</span>
                      <UIButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setProtocolsReloadTick((n) => n + 1)}
                      >
                        重试
                      </UIButton>
                    </Notice>
                  ) : protocols.length > 0 ? (
                    <div className="grid gap-1.5">
                      <Select
                        value={protocolId}
                        disabled={submitting}
                        onValueChange={(next) => {
                          setProtocolId(next)
                          setFormError(null)
                        }}
                      >
                        <SelectTrigger aria-label="目标项目执行协议">
                          <SelectValue placeholder="选择已发布协议" />
                        </SelectTrigger>
                        <SelectContent>
                          {protocols.map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.name && item.name !== item.id ? `${item.name} · ${item.id}` : item.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {selectedProtocolAttrs.autonomy || requiresWorkspace ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          {selectedProtocolAttrs.autonomy ? (
                            <Badge variant="secondary">{selectedProtocolAttrs.autonomy}</Badge>
                          ) : null}
                          {requiresWorkspace ? <Badge variant="outline">需选择工作区</Badge> : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <Notice tone="warning">目标项目尚未发布可用协议，请先在该项目中发布协议。</Notice>
                  )}
                </FormField>

                {workspacesLoading || workspacesError || workspaces.length > 0 || requiresWorkspace ? (
                  <FormField
                    label={requiresWorkspace ? '目标工作区' : '目标工作区（选填）'}
                    required={requiresWorkspace}
                    hint={requiresWorkspace ? '当前所选协议需要工作区，请选择目标工作区后再委派。' : undefined}
                  >
                    {workspacesLoading ? (
                      <p className="muted-note" role="status">正在读取目标项目工作区…</p>
                    ) : workspacesError ? (
                      <Notice tone="error">
                        <span>读取目标项目工作区失败：{workspacesError}</span>
                        <UIButton
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setWorkspacesReloadTick((n) => n + 1)}
                        >
                          重试
                        </UIButton>
                      </Notice>
                    ) : workspaces.length > 0 ? (
                      <Select
                        value={workspaceId}
                        disabled={submitting}
                        onValueChange={(next) => {
                          setWorkspaceId(next)
                          setFormError(null)
                        }}
                      >
                        <SelectTrigger aria-label="目标项目工作区">
                          <SelectValue placeholder="选择目标工作区" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_WORKSPACE}>不指定工作区</SelectItem>
                          {workspaces.map((ws) => (
                            <SelectItem key={ws.id} value={ws.id}>
                              {ws.name}
                              {ws.branchName ? ` (${ws.branchName})` : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Notice tone="warning">所选协议需要工作区，但目标项目暂无可用工作区。</Notice>
                    )}
                  </FormField>
                ) : null}
              </>
            ) : null}

            <FormField label="事项标题" htmlFor={`${formId}-title`} required>
              <Input
                id={`${formId}-title`}
                maxLength={120}
                placeholder="例如：排查支付回调偶发超时并补充回归测试"
                value={title}
                disabled={submitting}
                onChange={(event) => {
                  setTitle(event.target.value)
                  setFormError(null)
                }}
              />
            </FormField>

            <FormField label="目标说明" htmlFor={`${formId}-obj`} required>
              <Textarea
                id={`${formId}-obj`}
                rows={2}
                placeholder="仅传递明确的任务目标与项目内引用，不会泄露你的个人凭据或私人数据…"
                value={objective}
                disabled={submitting}
                onChange={(event) => {
                  setObjective(event.target.value)
                  setFormError(null)
                }}
              />
            </FormField>

            <div className="flex justify-end">
              <UIButton type="submit" variant="default" size="sm" disabled={submitting || searchingProjects}>
                <Send size={13} />
                {submitting ? '委派中…' : '创建跨项目事项'}
              </UIButton>
            </div>
          </form>
        </div>
      </section>

      <section className="automation-section" aria-label="个人事项收件箱">
        <div className="automation-section-head">
          <h2>个人事项收件箱</h2>
          <UIButton
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="刷新个人事项收件箱"
            disabled={inboxLoading}
            onClick={() => void loadInbox()}
          >
            <RefreshCw size={14} className={inboxLoading ? 'animate-spin' : undefined} />
          </UIButton>
        </div>

        {inboxError ? (
          <Notice tone="error">
            <span>加载收件箱失败：{inboxError}</span>
            <UIButton type="button" variant="ghost" size="sm" onClick={() => void loadInbox()}>重试</UIButton>
          </Notice>
        ) : null}

        <div className="automation-panel">
          {inboxLoading && inbox.length === 0 ? (
            <div className="automation-panel-body">
              <p className="muted-note" role="status">正在加载个人事项收件箱…</p>
            </div>
          ) : inbox.length > 0 ? (
            <div className="automation-divided-list" role="list" aria-label="收件箱事项列表">
              {inbox.map((entry) => {
                const unread = entry.readSeq < entry.lastSeq
                const queueText = caseQueueReasonLabel(entry.case.queueReason)
                return (
                  <div key={entry.caseId} role="listitem" className="automation-row">
                    <div className="automation-row-main">
                      <div className="automation-row-title">
                        {unread ? <span className="automation-unread-dot" aria-label="有未读进展" /> : null}
                        <span>{entry.case.title}</span>
                        <Badge variant={caseStatusBadgeVariant(entry.case.status)}>
                          {caseStatusLabel(entry.case.status)}
                        </Badge>
                      </div>
                      <span className="automation-row-sub">
                        {[
                          entry.case.nodeId ? `节点 ${entry.case.nodeId}` : null,
                          `第 ${entry.case.attempt} 轮`,
                          queueText || null,
                          entry.case.updatedAt ? time(entry.case.updatedAt) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <div className="automation-row-actions">
                      <UIButton
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setSelectedCase(entry.case)}
                      >
                        <ExternalLink size={13} />查看详情
                      </UIButton>
                      {unread ? (
                        <UIButton
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={markingReadId === entry.caseId}
                          onClick={() => void handleMarkRead(entry)}
                        >
                          <CheckCheck size={13} />
                          {markingReadId === entry.caseId ? '处理中…' : '标记已读'}
                        </UIButton>
                      ) : (
                        <span className="text-xs text-muted-foreground">已读</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="automation-panel-body">
              <p className="muted-note">收件箱为空。通过个人入口委派的跨项目后台事项进展会汇总在这里。</p>
            </div>
          )}
          {inboxCursor ? (
            <UIButton type="button" variant="ghost" size="sm" disabled={inboxLoading} onClick={() => void loadInbox(inboxCursor)}>
              加载更多
            </UIButton>
          ) : null}
        </div>
      </section>

      {candidateModalProjects ? (
        <Modal title="请选择目标项目" close={() => setCandidateModalProjects(null)}>
          <div className="dialog-body">
            <p className="muted-note">命中多个重名或候选项目，请确认需要委派的具体项目：</p>
            <div className="automation-panel">
              <div className="automation-divided-list" role="list" aria-label="候选项目列表">
                {candidateModalProjects.map((candidate) => (
                  <div key={candidate.projectId} role="listitem" className="automation-row">
                    <div className="automation-row-main">
                      <div className="automation-row-title">
                        <span>{candidate.name}</span>
                        <Badge variant={candidate.writable ? 'success' : 'secondary'}>
                          {candidate.writable ? '可委派' : '只读不可委派'}
                        </Badge>
                      </div>
                    </div>
                    <UIButton
                      type="button"
                      variant={candidate.writable ? 'default' : 'ghost'}
                      size="sm"
                      disabled={!candidate.writable}
                      onClick={() => {
                        setSelectedProject(candidate)
                        setProjectQuery(candidate.name)
                        setCandidateModalProjects(null)
                        setFormError(null)
                      }}
                    >
                      选择
                    </UIButton>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Modal>
      ) : null}

      {selectedCase ? (
        <CaseDetailModal
          caseId={selectedCase.id}
          initialCase={selectedCase}
          onLoadDetail={(id, signal) => api.getCase(id, signal)}
          onLoadEvents={(id, afterSeq, signal) => api.listCaseEvents(id, { afterSeq, limit: 100 }, signal)}
          onDecide={(id, input) => api.decideCase(id, input)}
          onRetry={(id, reason) => api.retryCase(id, reason)}
          onCancel={(id, reason) => api.cancelCase(id, reason)}
          onTakeover={(id) => api.takeoverCase(id)}
          onOpenSession={onOpenSession}
          onCaseUpdated={() => void loadInbox()}
          onClose={() => setSelectedCase(null)}
        />
      ) : null}
    </>
  )
})
