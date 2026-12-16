import { useEffect, useId, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Briefcase, ExternalLink, FolderGit2, GitMerge, Hand, Workflow } from 'lucide-react'
import { ApiError } from './api'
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
import { friendlyWorkspace, LiveMilestones } from './case-chat'
import { ProtocolSteps, WorkerLinks } from './case-tree'
import { caseStatusBadgeVariant, caseStatusLabel } from './case-detail-modal'
import { FormField } from './form-controls'
import type {
  AutomationInventoryItem,
  Case,
  CaseMergeBackResult,
  CaseStatus,
  HandoffCaseInput,
  ScopeRef,
  Session,
  SessionEvent,
  Workspace,
} from './types'
import {
  caseQueueReasonLabel,
  caseStatuses,
  extractProtocolAttributes,
  isTerminalCaseStatus,
  protocolAutonomyLabels,
} from './types'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import './resident-agents.css'

const NO_WORKSPACE = '__none__'
const INITIAL_OBJECTIVE_MAX_LENGTH = 4000

function protocolAutonomyTooltip(autonomy?: string): string | undefined {
  if (autonomy === 'L0' || autonomy === 'L1' || autonomy === 'L2') {
    return protocolAutonomyLabels[autonomy]
  }
  return autonomy
}

export function extractSessionCaseHandoffIds(events?: readonly SessionEvent[]): string[] {
  if (!events || events.length === 0) return []
  const ids: string[] = []
  for (const ev of events) {
    if (ev.type === 'notice' && ev.data?.kind === 'case_handoff' && typeof ev.data.caseId === 'string') {
      const id = ev.data.caseId.trim()
      if (id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
}

export function sessionNeedsCaseRefresh(
  events?: readonly SessionEvent[],
  cases?: readonly Case[],
): boolean {
  const noticeIds = extractSessionCaseHandoffIds(events)
  if (cases === undefined) return noticeIds.length > 0
  if (cases.some((item) => !isTerminalCaseStatus(item.status))) return true
  if (noticeIds.some((id) => !cases.some((item) => item.id === id))) return true
  return false
}

export type CaseHandoffModalProps = {
  session: Session
  initialObjective?: string
  protocols?: readonly AutomationInventoryItem[]
  onLoadProtocols?: (scope: ScopeRef, signal?: AbortSignal) => Promise<AutomationInventoryItem[]>
  workspaces?: readonly Workspace[]
  onLoadWorkspaces?: (projectId: string, signal?: AbortSignal) => Promise<Workspace[]>
  onOpenAutomation?: (scope: ScopeRef) => void
  onSubmit: (input: HandoffCaseInput) => Promise<Case>
  onClose: () => void
}

export function CaseHandoffModal({
  session,
  initialObjective = '',
  protocols: providedProtocols,
  onLoadProtocols,
  workspaces: providedWorkspaces,
  onLoadWorkspaces,
  onOpenAutomation,
  onSubmit,
  onClose,
}: CaseHandoffModalProps) {
  const formId = useId()
  const projectId = session.projectId?.trim() || ''
  const sessionWorkspaceId = session.workspaceId?.trim() || ''
  const needsWorkspaceName = Boolean(projectId && sessionWorkspaceId && !session.workspaceName && !session.workspaceBranch)
  const canPickWorkspace = Boolean(projectId && !sessionWorkspaceId)
  const scope: ScopeRef = projectId
    ? { scope: 'project', id: projectId }
    : { scope: 'personal' }
  const scopeKey = `${scope.scope}:${scope.id ?? ''}`

  const [title, setTitle] = useState(session.title || '后台处理事项')
  const [protocols, setProtocols] = useState<AutomationInventoryItem[]>(() => [...(providedProtocols ?? [])])
  const [loadingProtocols, setLoadingProtocols] = useState(Boolean(!providedProtocols && onLoadProtocols))
  const [protocolId, setProtocolId] = useState(() => providedProtocols?.[0]?.id ?? '')
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => [...(providedWorkspaces ?? [])])
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(
    Boolean(canPickWorkspace && !providedWorkspaces && onLoadWorkspaces),
  )
  const [workspacesError, setWorkspacesError] = useState<string | null>(null)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(NO_WORKSPACE)
  const [objective, setObjective] = useState(() => {
    const clean = initialObjective.trim()
    return clean.length > INITIAL_OBJECTIVE_MAX_LENGTH
      ? `${clean.slice(0, INITIAL_OBJECTIVE_MAX_LENGTH)}…`
      : clean
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (providedProtocols) {
      setProtocols([...providedProtocols])
      setProtocolId((current) => current || providedProtocols[0]?.id || '')
      setLoadingProtocols(false)
      return
    }
    if (!onLoadProtocols) {
      setLoadingProtocols(false)
      return
    }
    const controller = new AbortController()
    setLoadingProtocols(true)
    const targetScope: ScopeRef = projectId
      ? { scope: 'project', id: projectId }
      : { scope: 'personal' }
    void onLoadProtocols(targetScope, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return
        setProtocols(items)
        setProtocolId((current) => current || items[0]?.id || '')
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingProtocols(false)
      })
    return () => controller.abort()
  }, [providedProtocols, onLoadProtocols, scopeKey, projectId])

  useEffect(() => {
    if (!canPickWorkspace && !needsWorkspaceName) {
      setWorkspaces([])
      setLoadingWorkspaces(false)
      setWorkspacesError(null)
      return
    }
    if (providedWorkspaces) {
      setWorkspaces([...providedWorkspaces])
      setLoadingWorkspaces(false)
      setWorkspacesError(null)
      return
    }
    if (!onLoadWorkspaces) {
      setLoadingWorkspaces(false)
      return
    }
    const controller = new AbortController()
    setLoadingWorkspaces(true)
    setWorkspacesError(null)
    void onLoadWorkspaces(projectId, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setWorkspaces(items)
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setWorkspaces([])
          setWorkspacesError(errorMessage(caught))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingWorkspaces(false)
      })
    return () => controller.abort()
  }, [canPickWorkspace, needsWorkspaceName, providedWorkspaces, onLoadWorkspaces, projectId])

  const usableWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.status === 'ready' && !ws.needsRebuild),
    [workspaces],
  )

  const selectedProtocol = useMemo(
    () => protocols.find((item) => item.id === protocolId),
    [protocols, protocolId],
  )
  const selectedProtocolAttrs = useMemo(
    () => extractProtocolAttributes(selectedProtocol?.attributes),
    [selectedProtocol],
  )
  const requiresWorkspace = Boolean(canPickWorkspace && selectedProtocolAttrs.requiresWorkspace === true)

  useEffect(() => {
    if (!canPickWorkspace) return
    setSelectedWorkspaceId((current) => {
      const stillValid = current !== NO_WORKSPACE && usableWorkspaces.some((ws) => ws.id === current)
      if (stillValid) return current
      if (requiresWorkspace) {
        return usableWorkspaces.find((ws) => ws.isDefault)?.id ?? usableWorkspaces[0]?.id ?? NO_WORKSPACE
      }
      return NO_WORKSPACE
    })
  }, [canPickWorkspace, requiresWorkspace, usableWorkspaces])

  const effectivePickedWorkspaceId =
    canPickWorkspace && selectedWorkspaceId && selectedWorkspaceId !== NO_WORKSPACE
      ? selectedWorkspaceId
      : undefined
  const resolvedWorkspaceId = sessionWorkspaceId || effectivePickedWorkspaceId

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const trimmedTitle = title.trim()
    const trimmedProtocol = protocolId.trim()
    const trimmedObjective = objective.trim()
    if (!trimmedTitle) {
      setError('请填写事项标题。')
      return
    }
    if (!trimmedProtocol) {
      setError('请选择已发布的自动化协议。')
      return
    }
    if (requiresWorkspace && !resolvedWorkspaceId) {
      setError('该协议需要绑定项目工作区，请先选择目标工作区。')
      return
    }
    if (!trimmedObjective) {
      setError('请填写明确的交付目标与验收要求。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSubmit({
        scope,
        protocolId: trimmedProtocol,
        title: trimmedTitle,
        objective: trimmedObjective,
        sessionId: session.id,
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
      })
      onClose()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="转后台处理" close={onClose} preventClose={busy}>
      <form className="dialog-body" onSubmit={(event) => void handleSubmit(event)}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Notice tone="info">
          将按已发布协议创建后台事项并在当前对话同步进度卡片，前台对话可继续交流不受影响。
        </Notice>

        <FormField label="事项标题" htmlFor={`${formId}-title`} required>
          <Input
            id={`${formId}-title`}
            autoFocus
            required
            maxLength={120}
            value={title}
            disabled={busy}
            placeholder="例如：修复工作区滚动跳动并补齐回归测试"
            onChange={(event) => {
              setTitle(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        <FormField label="执行协议" required>
          {loadingProtocols ? (
            <p className="muted-note" role="status">正在读取当前空间已发布的协议…</p>
          ) : protocols.length > 0 ? (
            <div className="grid gap-1.5">
              <Select
                value={protocolId}
                disabled={busy}
                onValueChange={(val) => {
                  setProtocolId(val)
                  setError(null)
                }}
              >
                <SelectTrigger aria-label="执行协议">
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
              {selectedProtocol && (selectedProtocolAttrs.autonomy || selectedProtocolAttrs.requiresWorkspace) ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {selectedProtocolAttrs.autonomy ? (
                    <Badge variant="secondary" title={protocolAutonomyTooltip(selectedProtocolAttrs.autonomy)}>
                      {selectedProtocolAttrs.autonomy}
                    </Badge>
                  ) : null}
                  {selectedProtocolAttrs.requiresWorkspace ? (
                    <Badge variant="outline">需工作区</Badge>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <Notice tone="warning">
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <span>
                  {onOpenAutomation
                    ? '当前空间尚未发布可用的自动化协议，请先前往自动化工作台创建并发布协议。'
                    : '当前空间尚未发布可用的自动化协议，请先前往「配置 → 自动化配置」创建并发布协议后再转后台处理。'}
                </span>
                {onOpenAutomation ? (
                  <UIButton
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    onClick={() => {
                      onClose()
                      onOpenAutomation(scope)
                    }}
                  >
                    <Workflow size={12} />
                    前往自动化工作台创建
                  </UIButton>
                ) : null}
              </div>
            </Notice>
          )}
        </FormField>

        {sessionWorkspaceId ? (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FolderGit2 size={13} aria-hidden="true" />
            <span>
              已沿用当前会话工作区：
              <strong className="font-medium text-foreground">
                {friendlyWorkspace(session, workspaces.find((ws) => ws.id === sessionWorkspaceId))}
              </strong>
              {session.workspaceName && session.workspaceBranch ? ` (${session.workspaceBranch})` : ''}
            </span>
          </div>
        ) : canPickWorkspace && (loadingWorkspaces || usableWorkspaces.length > 0 || requiresWorkspace || workspacesError) ? (
          <FormField
            label={requiresWorkspace ? '目标工作区' : '目标工作区（选填）'}
            required={requiresWorkspace}
          >
            {loadingWorkspaces ? (
              <p className="muted-note" role="status">正在加载项目工作区…</p>
            ) : workspacesError ? (
              <Notice tone="warning">加载项目工作区失败：{workspacesError}</Notice>
            ) : usableWorkspaces.length > 0 ? (
              <div className="grid gap-1">
                <Select
                  value={selectedWorkspaceId}
                  disabled={busy}
                  onValueChange={(value) => {
                    setSelectedWorkspaceId(value)
                    setError(null)
                  }}
                >
                  <SelectTrigger aria-label="目标工作区">
                    <SelectValue placeholder="选择项目工作区" />
                  </SelectTrigger>
                  <SelectContent>
                    {!requiresWorkspace ? (
                      <SelectItem value={NO_WORKSPACE}>不指定工作区</SelectItem>
                    ) : null}
                    {usableWorkspaces.map((ws) => (
                      <SelectItem key={ws.id} value={ws.id}>
                        {ws.name}
                        {ws.branchName ? ` (${ws.branchName})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {requiresWorkspace ? (
                  <p className="muted-note">该协议需要绑定项目工作区才能执行。</p>
                ) : (
                  <p className="muted-note">非代码类协议可不指定工作区；如需在代码仓库中推进，可在此补选工作区。</p>
                )}
              </div>
            ) : (
              <Notice tone="warning">
                该项目尚未创建可用工作区，请先在项目中创建工作区后再转后台处理。
              </Notice>
            )}
          </FormField>
        ) : null}

        <FormField label="交付目标" htmlFor={`${formId}-objective`} required>
          <Textarea
            id={`${formId}-objective`}
            rows={5}
            required
            disabled={busy}
            placeholder="描述期望达成的交付结果与检查标准…"
            value={objective}
            onChange={(event) => {
              setObjective(event.target.value)
              setError(null)
            }}
          />
        </FormField>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={
              busy ||
              loadingProtocols ||
              (requiresWorkspace && (loadingWorkspaces || usableWorkspaces.length === 0)) ||
              !title.trim() ||
              !protocolId.trim() ||
              !objective.trim()
            }
          >
            <Briefcase size={13} />
            {busy ? '正在转后台…' : '确认转后台处理'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function shortCommit(sha?: string): string {
  if (!sha) return ''
  const trimmed = sha.trim()
  return trimmed.length > 10 ? trimmed.slice(0, 10) : trimmed
}

function extractInlineConflictFiles(details?: Record<string, unknown>): string[] {
  if (!details) return []
  const out: string[] = []
  if (Array.isArray(details.conflictFiles)) {
    for (const entry of details.conflictFiles) {
      if (typeof entry === 'string' && entry.trim()) out.push(entry.trim())
    }
  }
  return out
}

export type CaseHandoffInlineCardProps = {
  text?: string
  data: Record<string, unknown>
  cases?: readonly Case[]
  sessions?: readonly Session[]
  onOpenSession?: (id: string) => void
  liveCase?: Case | null
  onViewCase?: (caseId: string, liveCase?: Case | null) => void
  onTakeoverCase?: (caseId: string) => Promise<void>
  onMergeBackCase?: (caseId: string) => Promise<CaseMergeBackResult>
}

export function CaseHandoffInlineCard({
  text,
  data,
  cases = [],
  sessions = [],
  onOpenSession,
  liveCase = null,
  onViewCase,
  onTakeoverCase,
  onMergeBackCase,
}: CaseHandoffInlineCardProps) {
  const [takingOver, setTakingOver] = useState(false)
  const [takeoverError, setTakeoverError] = useState<string | null>(null)
  const [mergingBack, setMergingBack] = useState(false)
  const [mergeResult, setMergeResult] = useState<CaseMergeBackResult | null>(null)
  const [mergeError, setMergeError] = useState<{
    tone: 'warning' | 'error'
    message: string
    conflictFiles?: string[]
  } | null>(null)

  const caseId = liveCase?.id || (typeof data.caseId === 'string' ? data.caseId.trim() : '')
  const rawTitle = liveCase?.title || (typeof data.title === 'string' ? data.title.trim() : '')
  const displayTitle = rawTitle && !rawTitle.startsWith('case_') ? rawTitle : '后台处理事项'
  const rawStatus = liveCase?.status || (typeof data.status === 'string' ? data.status.trim() : 'queued')
  const status: CaseStatus = (caseStatuses as readonly string[]).includes(rawStatus)
    ? (rawStatus as CaseStatus)
    : 'queued'
  const nodeId = liveCase?.nodeId || (typeof data.nodeId === 'string' ? data.nodeId.trim() : '')
  const queueText = liveCase?.queueReason ? caseQueueReasonLabel(liveCase.queueReason) : ''
  const trimmedText = text?.trim() || ''
  const isRedundantNoticeText = trimmedText === `已交接后台事项：${displayTitle}` || trimmedText === `已交接后台事项：${rawTitle}`
  const summary = queueText || (isRedundantNoticeText ? '' : trimmedText)
  const isTerminal = isTerminalCaseStatus(status)
  const parentCaseId = liveCase?.parentCaseId || (typeof data.parentCaseId === 'string' ? data.parentCaseId.trim() : '')
  const candidateCommit = liveCase?.candidateCommit?.trim() || (typeof data.candidateCommit === 'string' ? data.candidateCommit.trim() : '')
  const integrationBranch = liveCase?.integrationBranch?.trim() || (typeof data.integrationBranch === 'string' ? data.integrationBranch.trim() : '')
  const mergedBackCommit =
    mergeResult?.headCommit?.trim() ||
    mergeResult?.candidateCommit?.trim() ||
    liveCase?.mergedBackCommit?.trim() ||
    (typeof data.mergedBackCommit === 'string' ? data.mergedBackCommit.trim() : '')
  const mergedBackBranch =
    mergeResult?.targetBranch?.trim() ||
    mergeResult?.branch?.trim() ||
    liveCase?.mergedBackBranch?.trim() ||
    (typeof data.mergedBackBranch === 'string' ? data.mergedBackBranch.trim() : '')
  const isMergedBack = Boolean(mergedBackCommit || mergeResult?.merged)
  const isCodeCase = Boolean(candidateCommit || integrationBranch)
  const canMergeBack = Boolean(
    caseId && !parentCaseId && status === 'succeeded' && isCodeCase && !isMergedBack && onMergeBackCase,
  )
  const rootWorkers = sessions.filter((s) => s.caseId === caseId && !s.archivedAt)
  const showFooterActions = Boolean(caseId && (rootWorkers.length > 0 || (!isTerminal && onTakeoverCase) || canMergeBack))

  async function handleTakeover() {
    if (!caseId || !onTakeoverCase || takingOver) return
    setTakingOver(true)
    setTakeoverError(null)
    try {
      await onTakeoverCase(caseId)
    } catch (caught) {
      setTakeoverError(errorMessage(caught))
    } finally {
      setTakingOver(false)
    }
  }

  async function handleMergeBack() {
    if (!caseId || !onMergeBackCase || mergingBack) return
    setMergingBack(true)
    setMergeError(null)
    try {
      const res = await onMergeBackCase(caseId)
      setMergeResult(res)
    } catch (caught) {
      if (caught instanceof ApiError && (caught.code === 'ORIGIN_DIRTY' || caught.code === 'MERGE_CONFLICT')) {
        const conflictFiles = extractInlineConflictFiles(caught.details)
        setMergeError({
          tone: 'warning',
          message:
            caught.message ||
            (caught.code === 'ORIGIN_DIRTY'
              ? '目标工作区存在未提交改动，无法安全合回。'
              : '合回工作区时存在代码冲突，请先解决冲突。'),
          conflictFiles,
        })
      } else {
        setMergeError({ tone: 'error', message: errorMessage(caught) })
      }
    } finally {
      setMergingBack(false)
    }
  }

  return (
    <div className="case-handoff-card" role="region" aria-label={`后台事项：${displayTitle}`}>
      <div className="case-handoff-card-top">
        <span className="case-handoff-card-title">
          <Briefcase size={14} aria-hidden="true" />
          <span>{displayTitle}</span>
        </span>
        <div className="case-handoff-card-badges">
          <Badge variant={caseStatusBadgeVariant(status)}>{caseStatusLabel(status)}</Badge>
          {isMergedBack ? (
            <span
              className="case-detail-meta-text case-handoff-merged-meta"
              title={mergedBackBranch ? `已合回至 ${mergedBackBranch}${mergedBackCommit ? `（${mergedBackCommit}）` : ''}` : mergedBackCommit ? `已合回 ${mergedBackCommit}` : '已合回目标工作区'}
            >
              已合回{mergedBackCommit ? <> <span className="mono">{shortCommit(mergedBackCommit)}</span></> : null}
            </span>
          ) : null}
          {nodeId && !liveCase?.protocolNodes?.length ? <span className="case-detail-meta-text">{nodeId}</span> : null}
          {liveCase && liveCase.attempt > 1 ? <span className="case-detail-meta-text">第 {liveCase.attempt} 轮</span> : null}
          {caseId && onViewCase ? (
            <UIButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onViewCase(caseId, liveCase)}
            >
              <ExternalLink size={12} />事项总览
            </UIButton>
          ) : null}
        </div>
      </div>
      {summary ? <p className="case-handoff-card-summary">{summary}</p> : null}
      {liveCase && <ProtocolSteps item={liveCase} />}
      <LiveMilestones root={caseId} raw={data.children} cases={cases} sessions={sessions} open={onViewCase} openSession={onOpenSession} />
      {takeoverError ? <Notice tone="error">{takeoverError}</Notice> : null}
      {mergeError ? (
        <Notice tone={mergeError.tone}>
          <span>
            {mergeError.message}
            {mergeError.conflictFiles && mergeError.conflictFiles.length > 0 ? (
              <>
                {' '}冲突文件：<span className="mono">{mergeError.conflictFiles.join('、')}</span>
              </>
            ) : null}
          </span>
        </Notice>
      ) : null}
      {showFooterActions ? (
        <div className="case-handoff-card-actions">
          <WorkerLinks workers={rootWorkers} open={onOpenSession} />
          {canMergeBack ? (
            <UIButton
              type="button"
              variant="outline"
              size="sm"
              disabled={mergingBack}
              onClick={() => void handleMergeBack()}
            >
              <GitMerge size={13} />{mergingBack ? '合回中…' : '合回工作区'}
            </UIButton>
          ) : null}
          {!isTerminal && onTakeoverCase ? (
            <UIButton
              type="button"
              variant="ghost"
              size="sm"
              disabled={takingOver}
              onClick={() => void handleTakeover()}
            >
              <Hand size={13} />{takingOver ? '接管中…' : '人工接管'}
            </UIButton>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
