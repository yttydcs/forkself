import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Hand,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { CaseMark, groupByOwner, ProtocolSteps } from './case-tree'
import { CaseDagGraph, formatCaseDuration, formatCaseTokens, type DagNode } from './case-dag'
import { SessionActivity } from './session-activity'
import { statusNames } from './ui'
import { ApiError } from './api'
import { Badge, Textarea, UIButton } from '@/components/ui'
import { formatCaseEvent, formatEvidenceValue } from './domains/automation/case-event-format'
import type { CaseEventCategory } from './domains/automation/case-event-format'
import { subscribeKernelHints } from './kernel-hints'
import type {
  Case,
  CaseActionResult,
  CaseDetailResponse,
  CaseEvent,
  CaseEventsResponse,
  CaseMergeBackResult,
  CaseStatus,
  Session,
  CaseTakeoverResult,
  DecideCaseInput,
  DecisionOption,
} from './types'
import {
  caseQueueReasonLabel,
  caseStatusLabels,
  isTerminalCaseStatus,
} from './types'
import { Modal, Notice, SegmentedControl, time } from './ui'
import { errorMessage } from './use-platform'
import './resident-agents.css'

type TimelineFilter = 'all' | CaseEventCategory

export function caseStatusLabel(status: CaseStatus): string {
  return caseStatusLabels[status] ?? status
}

export function caseStatusBadgeVariant(status: CaseStatus): 'warning' | 'pill' | 'success' | 'secondary' | 'destructive' {
  switch (status) {
    case 'waiting_decision':
    case 'waiting_human':
    case 'blocked':
      return 'warning'
    case 'running':
    case 'observing':
    case 'queued':
    case 'waiting_dependencies':
      return 'pill'
    case 'succeeded':
      return 'success'
    case 'failed':
      return 'destructive'
    case 'canceled':
    default:
      return 'secondary'
  }
}

function decisionButtonVariant(option: DecisionOption): 'default' | 'destructive' | 'outline' {
  const id = option.id.toLowerCase()
  if (id === 'approve' || id === 'accept') return 'default'
  if (id === 'reject' || id === 'cancel') return 'destructive'
  return 'outline'
}

function shortCommit(sha?: string): string {
  if (!sha) return ''
  const trimmed = sha.trim()
  return trimmed.length > 10 ? trimmed.slice(0, 10) : trimmed
}

function extractCandidateCommit(
  item: Case | null,
  detail: CaseDetailResponse | null,
  events: readonly CaseEvent[],
): string {
  if (detail?.candidateCommit?.trim()) return detail.candidateCommit.trim()
  if (item?.candidateCommit?.trim()) return item.candidateCommit.trim()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (!ev.payload || typeof ev.payload !== 'object' || Array.isArray(ev.payload)) continue
    const payload = ev.payload as Record<string, unknown>
    if (ev.type === 'case.candidate_pinned' && typeof payload.headCommit === 'string' && payload.headCommit.trim()) {
      return payload.headCommit.trim()
    }
    if (ev.type === 'case.fact_recorded' && payload.values && typeof payload.values === 'object' && !Array.isArray(payload.values)) {
      const values = payload.values as Record<string, unknown>
      if (payload.kind === 'integration' && typeof values.integratedHead === 'string' && values.integratedHead.trim()) {
        return values.integratedHead.trim()
      }
      if (payload.kind === 'git_diff' && typeof values.headCommit === 'string' && values.headCommit.trim()) {
        return values.headCommit.trim()
      }
    }
  }
  return ''
}

function extractMergedBackInfo(
  item: Case | null,
  events: readonly CaseEvent[],
  mergeBackInfo: CaseMergeBackResult | null,
): { commit: string; branch: string } {
  if (mergeBackInfo?.merged) {
    const commit = (mergeBackInfo.headCommit || mergeBackInfo.candidateCommit || '').trim()
    const branch = (mergeBackInfo.targetBranch || mergeBackInfo.branch || '').trim()
    if (commit) return { commit, branch }
  }
  if (item?.mergedBackCommit?.trim()) {
    return { commit: item.mergedBackCommit.trim(), branch: (item.mergedBackBranch || '').trim() }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev.type !== 'case.merged_back') continue
    if (!ev.payload || typeof ev.payload !== 'object' || Array.isArray(ev.payload)) continue
    const payload = ev.payload as Record<string, unknown>
    const commit = [payload.headCommit, payload.mergedBackCommit, payload.candidateCommit]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() ?? ''
    const branch = [payload.targetBranch, payload.branch]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim() ?? ''
    if (commit) return { commit, branch }
  }
  return { commit: '', branch: '' }
}

function extractMergeConflictFiles(details?: Record<string, unknown>): string[] {
  if (!details) return []
  const out: string[] = []
  const raw = details.conflictFiles
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string' && entry.trim()) out.push(entry.trim())
    }
  }
  if (out.length === 0 && Array.isArray(details.repos)) {
    for (const repo of details.repos) {
      if (!repo || typeof repo !== 'object' || Array.isArray(repo)) continue
      const files = (repo as Record<string, unknown>).conflictFiles
      if (Array.isArray(files)) {
        for (const f of files) {
          if (typeof f === 'string' && f.trim()) out.push(f.trim())
        }
      }
    }
  }
  return out
}

type MergeBackWarningState = {
  code: string
  message: string
  conflictFiles: string[]
}

export type CaseDetailModalProps = {
  caseId: string
  initialCase?: Case | null
  canDecide?: boolean
  onLoadDetail?: (caseId: string, signal?: AbortSignal) => Promise<CaseDetailResponse>
  onLoadEvents?: (caseId: string, afterSeq: number, signal?: AbortSignal) => Promise<CaseEventsResponse>
  onDecide?: (caseId: string, input: DecideCaseInput) => Promise<CaseActionResult>
  onRetry?: (caseId: string, reason: string) => Promise<CaseActionResult>
  onCancel?: (caseId: string, reason: string) => Promise<CaseActionResult>
  onTakeover?: (caseId: string) => Promise<CaseTakeoverResult>
  onMergeBack?: (caseId: string, strategy?: 'ff' | 'merge') => Promise<CaseMergeBackResult>
  onOpenSession?: (sessionId: string) => void
  onCaseUpdated?: (updated: Case) => void
  onClose: () => void
}

type RoomProps = {
  cases: readonly Case[]
  sessions: readonly Session[]
  onOpenCase: (id: string) => void
  leadingAction?: ReactNode
  workspaceActions?: ReactNode
}

export function CaseWarRoom(props: Omit<CaseDetailModalProps, 'onClose'> & RoomProps) {
  return <CaseDetail key={props.caseId} {...props} />
}

export function CaseDetailModal(props: CaseDetailModalProps) {
  return <CaseDetail {...props} />
}

function CaseDetail({
  cases = [],
  sessions = [],
  onOpenCase,
  leadingAction,
  workspaceActions,
  caseId,
  initialCase = null,
  canDecide = true,
  onLoadDetail,
  onLoadEvents,
  onDecide,
  onRetry,
  onCancel,
  onTakeover,
  onMergeBack,
  onOpenSession,
  onCaseUpdated,
  onClose,
}: Omit<CaseDetailModalProps, 'onClose'> & Partial<RoomProps> & { onClose?: () => void }) {
  const commentId = useId()
  const [navStack, setNavStack] = useState<string[]>([])
  const activeCaseId = navStack.length > 0 ? navStack[navStack.length - 1] : caseId

  const [loadedDetail, setDetail] = useState<CaseDetailResponse | null>(() =>
    initialCase && activeCaseId === initialCase.id
      ? { case: initialCase, protocolId: '', protocolHash: '', configVersion: 0, children: [], dependsOn: [] }
      : null,
  )
  const detail = loadedDetail?.case.id === activeCaseId ? loadedDetail : null
  const lastSeqRef = useRef(0)
  const [events, setEvents] = useState<CaseEvent[]>([])
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('all')
  const [loading, setLoading] = useState(Boolean(onLoadDetail))
  const [loadError, setLoadError] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [conflictNotice, setConflictNotice] = useState<string | null>(null)
  const [takeoverInfo, setTakeoverInfo] = useState<CaseTakeoverResult | null>(null)
  const [mergeBackInfo, setMergeBackInfo] = useState<CaseMergeBackResult | null>(null)
  const [mergeBackWarning, setMergeBackWarning] = useState<MergeBackWarningState | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const loadDetailRef = useRef(onLoadDetail)
  loadDetailRef.current = onLoadDetail
  const loadEventsRef = useRef(onLoadEvents)
  loadEventsRef.current = onLoadEvents
  const updatedRef = useRef(onCaseUpdated)
  updatedRef.current = onCaseUpdated

  useEffect(() => {
    setNavStack([])
  }, [caseId])

  useEffect(() => {
    setComment('')
    setActionError(null)
    setConflictNotice(null)
    setTakeoverInfo(null)
    setMergeBackInfo(null)
    setMergeBackWarning(null)
    lastSeqRef.current = 0
    setEvents([])
  }, [activeCaseId])

  const triggerReload = useCallback(() => {
    setReloadTick((tick) => tick + 1)
  }, [])

  useEffect(() => {
    const loader = loadDetailRef.current
    const eventLoader = loadEventsRef.current
    if (!loader) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    async function loadEvents() {
      const incoming: CaseEvent[] = []
      let afterSeq = lastSeqRef.current
      while (eventLoader && !controller.signal.aborted) {
        const page = await eventLoader(activeCaseId, afterSeq, controller.signal)
        incoming.push(...page.items)
        if (page.items.length < 100 || page.nextAfterSeq <= afterSeq) break
        afterSeq = page.nextAfterSeq
      }
      return incoming
    }
    void Promise.all([
      loader(activeCaseId, controller.signal),
      loadEvents(),
    ])
      .then(([detailRes, eventsRes]) => {
        if (controller.signal.aborted) return
        setDetail(detailRes)
        updatedRef.current?.(detailRes.case)
        if (eventsRes.length) {
          for (const event of eventsRes) lastSeqRef.current = Math.max(lastSeqRef.current, event.seq)
          setEvents((previous) => {
            const bySeq = new Map(previous.map((event) => [event.seq, event]))
            for (const event of eventsRes) bySeq.set(event.seq, event)
            return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
          })
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(caught))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [activeCaseId, reloadTick])

  const childIdSet = useMemo(() => new Set((detail?.children ?? []).map((c) => c.id)), [detail?.children])

  useEffect(() => {
    return subscribeKernelHints((batch) => {
      if (batch.reconnect) {
        triggerReload()
        return
      }
      if (batch.hints.some((h) => h.kind === 'case' && (h.id === activeCaseId || childIdSet.has(h.id)))) {
        triggerReload()
      }
    })
  }, [activeCaseId, childIdSet, triggerReload])

  const item = detail?.case ?? (activeCaseId === initialCase?.id ? initialCase : null)
  const actionsDisabled = loading || !detail || Boolean(loadError || actionBusy)
  const packet = detail?.decisionPacket
  const index = useMemo(() => new Map(cases.map((entry) => [entry.id, entry])), [cases])
  const ancestors: { id: string; title: string }[] = []
  const seen = new Set([activeCaseId])
  for (let id = item?.parentCaseId; id && !seen.has(id); id = index.get(id)?.parentCaseId) {
    seen.add(id)
    ancestors.unshift({ id, title: index.get(id)?.title || id })
  }
  const byParent = useMemo(() => groupByOwner(cases, (entry) => entry.parentCaseId), [cases])
  const workers = useMemo(() => groupByOwner(sessions, (session) => session.caseId), [sessions])
  const children = new Map((byParent.get(activeCaseId) ?? []).map((entry) => [entry.id, entry]))
  for (const child of detail?.children ?? []) {
    const cached = children.get(child.id)
    if (!cached || child.lastSeq >= cached.lastSeq) children.set(child.id, { ...cached, ...child })
  }
  const childList = [...children.values()]
  const metricsByCase = detail?.metrics?.byCase
  const treeMetrics = detail?.metrics?.tree
  const selfMetrics = detail?.metrics?.self
  const roomDagNodes: DagNode[] = childList.map((child) => ({
    id: child.id,
    title: child.title,
    status: child.status,
    dependsOn: child.dependsOn,
    childCount: child.childCount ?? byParent.get(child.id)?.length,
    workers: workers.get(child.id),
    metrics: metricsByCase?.[child.id],
  }))
  const retryableChildren = childList.filter((child) => child.status === 'failed' || child.status === 'blocked')
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null)
  const dependsOn = detail?.dependsOn.length ? detail.dependsOn : item?.dependsOn ?? []
  const navigate = onOpenCase ?? ((id: string) => setNavStack((prev) => [...prev, id]))
  const candidateCommit = useMemo(() => extractCandidateCommit(item, detail, events), [item, detail, events])
  const integrationBranch = detail?.integrationBranch?.trim() || item?.integrationBranch?.trim() || ''
  const mergedBack = useMemo(() => extractMergedBackInfo(item, events, mergeBackInfo), [item, events, mergeBackInfo])
  const mergedBackCommit = mergedBack.commit
  const mergedBackBranch = mergedBack.branch
  const isCodeCase = Boolean(candidateCommit || integrationBranch)
  const isRootSucceededCodeCase = Boolean(item && !item.parentCaseId && item.status === 'succeeded' && isCodeCase)
  const canMergeBack = Boolean(isRootSucceededCodeCase && !mergedBackCommit && !mergeBackInfo?.merged && canDecide && onMergeBack)
  const formattedEvents = useMemo(() => events.map(formatCaseEvent), [events])
  const visibleEvents = useMemo(
    () => (timelineFilter === 'all' ? formattedEvents : formattedEvents.filter((ev) => ev.category === timelineFilter)),
    [formattedEvents, timelineFilter],
  )

  async function submitDecision(option: DecisionOption) {
    if (!item || !packet || !onDecide || actionsDisabled) return
    setActionBusy(`decide:${option.id}`)
    setActionError(null)
    setConflictNotice(null)
    try {
      await onDecide(item.id, {
        packetId: packet.id,
        expectedSeq: packet.expectedSeq,
        optionId: option.id,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      })
      setComment('')
      triggerReload()
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409 && caught.code === 'DECISION_ALREADY_RECORDED') {
        setConflictNotice('该审批决策已由其他入口或协作者完成，已自动刷新为最新状态，无需重复提交。')
        triggerReload()
      } else {
        setActionError(errorMessage(caught))
      }
    } finally {
      setActionBusy(null)
    }
  }

  async function handleRetry() {
    if (!item || !onRetry || actionsDisabled) return
    setActionBusy('retry')
    setActionError(null)
    try {
      await onRetry(item.id, comment.trim() || '人工发起重试')
      setComment('')
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setActionBusy(null)
    }
  }

  async function handleCancel() {
    if (!item || !onCancel || actionsDisabled) return
    setActionBusy('cancel')
    setActionError(null)
    try {
      await onCancel(item.id, comment.trim() || '人工取消事项')
      setComment('')
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setActionBusy(null)
    }
  }

  async function handleTakeover() {
    if (!item || !onTakeover || actionsDisabled) return
    setActionBusy('takeover')
    setActionError(null)
    try {
      const res = await onTakeover(item.id)
      setTakeoverInfo(res)
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setActionBusy(null)
    }
  }

  async function handleMergeBack() {
    if (!item || !onMergeBack || actionsDisabled) return
    setActionBusy('merge-back')
    setActionError(null)
    setMergeBackWarning(null)
    try {
      const res = await onMergeBack(item.id)
      setMergeBackInfo(res)
      triggerReload()
    } catch (caught) {
      if (caught instanceof ApiError && (caught.code === 'ORIGIN_DIRTY' || caught.code === 'MERGE_CONFLICT')) {
        setMergeBackWarning({
          code: caught.code,
          message:
            caught.message ||
            (caught.code === 'ORIGIN_DIRTY'
              ? '目标工作区存在未提交改动，无法安全合回。'
              : '合回工作区时发生代码冲突，请先解决冲突。'),
          conflictFiles: extractMergeConflictFiles(caught.details),
        })
      } else {
        setActionError(errorMessage(caught))
      }
    } finally {
      setActionBusy(null)
    }
  }

  async function handleRetryNode(targetId: string) {
    if (!onRetry || busyNodeId || actionsDisabled) return
    setBusyNodeId(targetId)
    setActionError(null)
    try {
      await onRetry(targetId, '人工发起单节点重试')
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setBusyNodeId(null)
    }
  }

  async function handleCancelNode(targetId: string) {
    if (!onCancel || busyNodeId || actionsDisabled) return
    setBusyNodeId(targetId)
    setActionError(null)
    try {
      await onCancel(targetId, '人工中止该里程碑')
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setBusyNodeId(null)
    }
  }

  async function handleRetryFailedChildren() {
    if (!onRetry || retryableChildren.length === 0 || actionsDisabled) return
    setActionBusy('retry-children')
    setActionError(null)
    try {
      for (const child of retryableChildren) {
        await onRetry(child.id, '人工批量重试失败子事项')
      }
      triggerReload()
    } catch (caught) {
      setActionError(errorMessage(caught))
    } finally {
      setActionBusy(null)
    }
  }

  const isTerminal = item ? isTerminalCaseStatus(item.status) : false
  const canRetryCurrent = Boolean(item && canDecide && onRetry && (item.status === 'blocked' || item.status === 'failed'))
  const queueText = item?.queueReason ? caseQueueReasonLabel(item.queueReason) : ''
  const rootWorkers = item ? (workers.get(item.id) ?? []) : []
  const succeededChildren = childList.filter((child) => child.status === 'succeeded').length

  const decisionPanel = item && canDecide && !isTerminal && packet ? (
    <div className={onClose ? 'case-decision-panel' : 'case-overview-panel case-overview-decision'} role="region" aria-label="待人工确认决策">
      <div className="case-overview-decision-head">
        <strong className="text-sm font-semibold text-foreground">
          {caseQueueReasonLabel(packet.reason) || '请确认后续执行动作'}
        </strong>
        <Badge variant="warning">第 {packet.attempt} 轮 · {packet.nodeId || '人工审批'}</Badge>
      </div>
      {packet.facts.length > 0 ? (
        <div className="case-decision-facts" aria-label="受信平台事实摘要">
          {packet.facts.map((fact) => (
            <div key={`${fact.seq}-${fact.kind}`} className="case-decision-fact-row">
              <span className="text-muted-foreground">{fact.label || fact.kind}</span>
              <span className="font-medium text-foreground">{formatEvidenceValue(fact.value)}</span>
            </div>
          ))}
        </div>
      ) : null}
      {!onClose ? (
        <>
          <div className="case-field-stack">
            <label className="case-field-label" htmlFor={commentId}>审批备注（选填）</label>
            <Textarea
              id={commentId}
              rows={2}
              disabled={actionsDisabled}
              placeholder="填写审批意见或补充说明…"
              value={comment}
              onChange={(event) => {
                setComment(event.target.value)
                setActionError(null)
              }}
            />
          </div>
          {onDecide ? (
            <div className="case-action-buttons">
              {packet.options.map((option) => (
                <UIButton
                  key={option.id}
                  type="button"
                  variant={decisionButtonVariant(option)}
                  size="sm"
                  title={option.description || undefined}
                  disabled={actionsDisabled}
                  onClick={() => void submitDecision(option)}
                >
                  <CheckCircle2 size={13} />
                  {actionBusy === `decide:${option.id}` ? '提交中…' : option.label}
                </UIButton>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  ) : null

  const modalActions = onClose && item && canDecide && ((!isTerminal && (packet || onRetry || onCancel || onTakeover)) || canRetryCurrent) ? (
    <div className="case-sticky-actions">
      <div className="grid gap-3">
        {actionError ? <Notice tone="error">{actionError}</Notice> : null}
        {decisionPanel}

        <div className="case-field-stack">
          <label className="case-field-label" htmlFor={commentId}>操作备注（选填）</label>
          <Textarea
            id={commentId}
            rows={2}
            disabled={actionsDisabled}
            placeholder="填写审批意见、重试原因或取消说明…"
            value={comment}
            onChange={(event) => {
              setComment(event.target.value)
              setActionError(null)
            }}
          />
        </div>

        <div className="case-action-buttons">
          {packet && onDecide
            ? packet.options.map((option) => (
                <UIButton
                  key={option.id}
                  type="button"
                  variant={decisionButtonVariant(option)}
                  size="sm"
                  title={option.description || undefined}
                  disabled={actionsDisabled}
                  onClick={() => void submitDecision(option)}
                >
                  <CheckCircle2 size={13} />
                  {actionBusy === `decide:${option.id}` ? '提交中…' : option.label}
                </UIButton>
              ))
            : null}
          {canRetryCurrent ? (
            <UIButton
              type="button"
              variant="outline"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => void handleRetry()}
            >
              <RotateCcw size={13} />
              {actionBusy === 'retry' ? '重试中…' : '重试执行'}
            </UIButton>
          ) : null}
          {!isTerminal && onTakeover ? (
            <UIButton
              type="button"
              variant="outline"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => void handleTakeover()}
            >
              <Hand size={13} />
              {actionBusy === 'takeover' ? '接管中…' : '人工接管'}
            </UIButton>
          ) : null}
          {!isTerminal && onCancel ? (
            <UIButton
              type="button"
              variant="ghost"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => void handleCancel()}
            >
              <XCircle size={13} />
              {actionBusy === 'cancel' ? '取消中…' : '取消事项'}
            </UIButton>
          ) : null}
        </div>
      </div>
    </div>
  ) : null

  if (!onClose) {
    const metaParts = item
      ? [
          item.attempt > 1 ? `第 ${item.attempt} 轮` : null,
          item.updatedAt ? `更新于 ${time(item.updatedAt)}` : null,
        ].filter(Boolean)
      : []

    return (
      <div className="new-chat-shell case-overview-shell">
        <header className="remote-pane-header">
          <div className="remote-pane-title">
            {leadingAction ? <div className="conversation-leading-action">{leadingAction}</div> : null}
            {item ? <CaseMark status={item.status} /> : null}
            {ancestors.length > 0 ? (
              <nav className="case-overview-crumb" aria-label="事项路径">
                {ancestors.map((ancestor) => (
                  <span key={ancestor.id} className="case-overview-crumb-item">
                    <button type="button" onClick={() => navigate(ancestor.id)}>{ancestor.title}</button>
                    <ChevronRight size={12} aria-hidden="true" />
                  </span>
                ))}
              </nav>
            ) : null}
            <h2 aria-current="page" className="case-overview-title">{item?.title || '事项总览'}</h2>
            {item ? <Badge variant={caseStatusBadgeVariant(item.status)}>{caseStatusLabel(item.status)}</Badge> : null}
          </div>
          <div className="remote-pane-actions">
            {canMergeBack ? (
              <UIButton
                type="button"
                variant="default"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => void handleMergeBack()}
              >
                <GitMerge size={13} />{actionBusy === 'merge-back' ? '合回中…' : '合回工作区'}
              </UIButton>
            ) : null}
            {item?.sourceSessionId && onOpenSession ? (
              <UIButton type="button" variant="ghost" size="sm" onClick={() => onOpenSession(item.sourceSessionId!)}>
                <ExternalLink size={13} />来源对话
              </UIButton>
            ) : null}
            {canRetryCurrent ? (
              <UIButton type="button" variant="outline" size="sm" disabled={actionsDisabled} onClick={() => void handleRetry()}>
                <RotateCcw size={13} />{actionBusy === 'retry' ? '重试中…' : '重试执行'}
              </UIButton>
            ) : null}
            {item && canDecide && !isTerminal && onTakeover ? (
              <UIButton type="button" variant="ghost" size="sm" disabled={actionsDisabled} onClick={() => void handleTakeover()}>
                <Hand size={13} />{actionBusy === 'takeover' ? '接管中…' : '人工接管'}
              </UIButton>
            ) : null}
            {item && canDecide && !isTerminal && onCancel ? (
              <UIButton type="button" variant="ghost" size="sm" disabled={actionsDisabled} onClick={() => void handleCancel()}>
                <XCircle size={13} />{actionBusy === 'cancel' ? '取消中…' : '取消'}
              </UIButton>
            ) : null}
            <UIButton
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="刷新事项详情"
              disabled={loading}
              onClick={triggerReload}
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
            {workspaceActions ? <div className="remote-inline-actions">{workspaceActions}</div> : null}
          </div>
        </header>

        <div className="case-room">
          <div className="case-overview-main">
            {loadError ? (
              <Notice tone="error">
                <span>加载事项详情失败：{loadError}</span>
                <UIButton type="button" variant="ghost" size="sm" onClick={triggerReload}>重试</UIButton>
              </Notice>
            ) : null}
            {actionError ? <Notice tone="error">{actionError}</Notice> : null}
            {conflictNotice ? <Notice tone="warning">{conflictNotice}</Notice> : null}
            {takeoverInfo ? (
              <Notice tone="info">
                <span>
                  已停止自动执行并转交人工接管
                  {takeoverInfo.branch ? `（分支 ${takeoverInfo.branch}）` : ''}
                  {takeoverInfo.candidate ? `，候选提交 ${takeoverInfo.candidate.slice(0, 10)}` : ''}。
                </span>
              </Notice>
            ) : null}
            {mergeBackInfo ? (
              <Notice tone="success">
                <span>
                  已合回至 {mergeBackInfo.targetBranch || mergeBackInfo.branch || '目标工作区'}
                  {shortCommit(mergeBackInfo.headCommit || mergeBackInfo.candidateCommit)
                    ? `（${shortCommit(mergeBackInfo.headCommit || mergeBackInfo.candidateCommit)}）`
                    : ''}
                </span>
              </Notice>
            ) : null}
            {mergeBackWarning ? (
              <Notice tone="warning">
                <span>
                  {mergeBackWarning.message}
                  {mergeBackWarning.conflictFiles.length > 0 ? (
                    <>
                      {' '}冲突文件：<span className="mono">{mergeBackWarning.conflictFiles.join('、')}</span>
                    </>
                  ) : null}
                </span>
                {item?.sourceSessionId && onOpenSession ? (
                  <UIButton type="button" variant="ghost" size="sm" onClick={() => onOpenSession(item.sourceSessionId!)}>
                    打开来源对话
                  </UIButton>
                ) : null}
              </Notice>
            ) : null}

            {loading && !item ? (
              <p className="muted-note" role="status">正在加载事项详情…</p>
            ) : item ? (
              <>
                {decisionPanel}

                {queueText ? (
                  <Notice tone={item.status === 'blocked' || item.queueReason === 'merge_conflict' || item.queueReason === 'child_failed' ? 'warning' : 'info'}>
                    <span>当前状态说明：{queueText}</span>
                  </Notice>
                ) : null}

                {(item.protocolNodes?.length || detail?.protocolNodes?.length || index.get(item.id)?.protocolNodes?.length || candidateCommit || mergedBackCommit || treeMetrics || metaParts.length > 0 || dependsOn.length > 0) ? (
                  <section className="case-overview-panel case-overview-summary" aria-label="执行摘要">
                    <ProtocolSteps item={{ ...item, protocolNodes: detail?.protocolNodes ?? item.protocolNodes ?? index.get(item.id)?.protocolNodes }} />
                    {(candidateCommit || mergedBackCommit || treeMetrics || metaParts.length > 0 || dependsOn.length > 0) ? (
                      <div className="case-overview-meta">
                        {candidateCommit ? (
                          <span className="case-overview-meta-chip" title={`提交 ${candidateCommit}`}>
                            <GitCommitHorizontal size={12} aria-hidden="true" />
                            <span className="mono">{shortCommit(candidateCommit)}</span>
                          </span>
                        ) : null}
                        {mergedBackCommit ? (
                          <span
                            className="case-overview-meta-chip is-merged"
                            title={mergedBackBranch ? `已合回至 ${mergedBackBranch}（${mergedBackCommit}）` : `已合回 ${mergedBackCommit}`}
                          >
                            <GitMerge size={12} aria-hidden="true" />
                            <span>
                              已合回 <span className="mono">{shortCommit(mergedBackCommit)}</span>
                            </span>
                          </span>
                        ) : null}
                        {treeMetrics && formatCaseDuration(treeMetrics.durationMs) ? (
                          <span className="case-overview-meta-chip" title={treeMetrics.active ? '当前已运行耗时' : '任务总耗时'}>
                            <Clock size={12} aria-hidden="true" />
                            <span>耗时 {formatCaseDuration(treeMetrics.durationMs)}</span>
                          </span>
                        ) : null}
                        {treeMetrics && treeMetrics.totalTokens > 0 ? (
                          <span
                            className="case-overview-meta-chip"
                            title={`输入 ${treeMetrics.inputTokens.toLocaleString()} · 缓存 ${treeMetrics.cachedTokens.toLocaleString()} · 输出 ${treeMetrics.outputTokens.toLocaleString()} · 共 ${treeMetrics.sessionCount} 个执行对话`}
                          >
                            <Cpu size={12} aria-hidden="true" />
                            <span>{formatCaseTokens(treeMetrics.totalTokens)} tok</span>
                          </span>
                        ) : null}
                        {selfMetrics && selfMetrics.maxLoops > 0 && selfMetrics.loops > 0 ? (
                          <span className="case-overview-meta-chip" title="已消耗自动/人工重试轮次上限">
                            <RotateCcw size={11} aria-hidden="true" />
                            <span>重试 {selfMetrics.loops}/{selfMetrics.maxLoops}</span>
                          </span>
                        ) : null}
                        {metaParts.map((part) => (
                          <span key={part}>{part}</span>
                        ))}
                        {dependsOn.length > 0 ? (
                          <span className="case-overview-deps">
                            <span>前置依赖</span>
                            {dependsOn.map((id) => (
                              <UIButton key={id} variant="outline" size="xs" onClick={() => navigate(id)}>
                                <GitMerge size={11} />{index.get(id)?.title ?? id}
                              </UIButton>
                            ))}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                ) : null}

                {roomDagNodes.length > 0 ? (
                  <section className="case-overview-section">
                    <div className="case-overview-section-head">
                      <h3>里程碑与依赖</h3>
                      <div className="case-overview-section-actions">
                        {canDecide && onRetry && retryableChildren.length > 0 ? (
                          <UIButton
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={actionsDisabled}
                            onClick={() => void handleRetryFailedChildren()}
                          >
                            <RotateCcw size={11} />
                            {actionBusy === 'retry-children' ? '重试中…' : `重试失败子项 (${retryableChildren.length})`}
                          </UIButton>
                        ) : null}
                        <span className="case-overview-section-meta">已完成 {succeededChildren}/{roomDagNodes.length}</span>
                      </div>
                    </div>
                    <div className="case-overview-panel is-dag">
                      <CaseDagGraph
                        nodes={roomDagNodes}
                        mode="room"
                        onOpenNode={navigate}
                        onOpenSession={onOpenSession}
                        onRetryNode={canDecide && onRetry ? (id) => void handleRetryNode(id) : undefined}
                        onCancelNode={canDecide && onCancel ? (id) => void handleCancelNode(id) : undefined}
                        busyNodeId={busyNodeId}
                      />
                    </div>
                  </section>
                ) : null}

                {rootWorkers.length > 0 ? (
                  <section className="case-overview-section">
                    <div className="case-overview-section-head">
                      <h3>关联对话</h3>
                    </div>
                    <div className="case-overview-panel is-flush">
                      {rootWorkers.map((worker) => (
                        <div className="case-overview-worker-row" key={worker.id}>
                          <div className="case-overview-worker-main">
                            <SessionActivity status={worker.status} tooltip={false} />
                            <button type="button" className="case-jump" onClick={() => onOpenSession?.(worker.id)}>
                              {worker.caseRole || worker.title}
                              <ExternalLink size={12} aria-hidden="true" />
                            </button>
                          </div>
                          <span className="case-detail-meta-text">
                            {statusNames[worker.status]} · {worker.harnessId}{worker.modelId ? ` / ${worker.modelId}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="case-overview-section">
                  <div className="case-overview-section-head">
                    <h3>进展记录</h3>
                    <SegmentedControl<TimelineFilter>
                      ariaLabel="事件时间线筛选"
                      size="sm"
                      value={timelineFilter}
                      options={[
                        { value: 'all', label: '全部' },
                        { value: 'fact', label: '平台事实' },
                        { value: 'claim', label: '智能体汇报' },
                      ]}
                      onChange={setTimelineFilter}
                    />
                  </div>
                  <div className="case-overview-panel is-flush">
                    {visibleEvents.length > 0 ? (
                      <div className="case-overview-timeline" role="list" aria-label="事项事件时间线">
                        {visibleEvents.map((ev) => (
                          <div
                            key={ev.seq}
                            role="listitem"
                            className={`case-overview-event${ev.category === 'fact' ? ' is-fact' : ev.category === 'claim' ? ' is-claim' : ''}`}
                          >
                            <div className="case-timeline-top">
                              <span className="case-timeline-badges">
                                <span className={`case-event-kind is-${ev.category}`}>
                                  {ev.category === 'fact' ? <ShieldCheck size={11} aria-hidden="true" /> : null}
                                  {ev.category === 'claim' ? <MessageSquareText size={11} aria-hidden="true" /> : null}
                                  {ev.badgeLabel}
                                </span>
                                <strong className="font-medium text-foreground">{ev.title}</strong>
                                <span className="text-muted-foreground">· {ev.actorLabel}</span>
                              </span>
                              <time>{ev.recordedAt ? time(ev.recordedAt) : `第 ${ev.attempt} 轮`}</time>
                            </div>
                            {ev.detailLines.map((line, lineIdx) => (
                              <div key={`${ev.seq}-line-${lineIdx}`} className="case-timeline-summary">{line}</div>
                            ))}
                            {ev.findings && ev.findings.length > 0 ? (
                              <div className="grid gap-1 pt-1 text-xs text-muted-foreground">
                                {ev.findings.map((finding, idx) => (
                                  <div key={`${ev.seq}-finding-${idx}`}>
                                    <span className="mono">{finding.path}{finding.line ? `:${finding.line}` : ''}</span>
                                    {finding.path ? ' · ' : ''}
                                    <span>{finding.message}</span>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="case-overview-empty">
                        <p className="muted-note">
                          {loading ? '正在加载事件账本…' : '当前筛选下暂无事件记录。'}
                        </p>
                      </div>
                    )}
                  </div>
                </section>
              </>
            ) : (
              <p className="muted-note">未找到对应的事项记录。</p>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <Modal title={item?.title || '事项详情'} wide close={onClose} preventClose={Boolean(actionBusy)}>
      <div className="dialog-body case-detail-body">
        {navStack.length > 0 ? (
          <div>
            <UIButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNavStack((prev) => prev.slice(0, -1))}
            >
              <ArrowLeft size={13} />返回上级事项
            </UIButton>
          </div>
        ) : null}

        {loadError ? (
          <Notice tone="error">
            <span>加载事项详情失败：{loadError}</span>
            <UIButton type="button" variant="ghost" size="sm" onClick={triggerReload}>重试</UIButton>
          </Notice>
        ) : null}

        {conflictNotice ? <Notice tone="warning">{conflictNotice}</Notice> : null}

        {takeoverInfo ? (
          <Notice tone="info">
            <span>
              已停止自动执行并转交人工接管
              {takeoverInfo.branch ? `（分支 ${takeoverInfo.branch}）` : ''}
              {takeoverInfo.candidate ? `，候选提交 ${takeoverInfo.candidate.slice(0, 10)}` : ''}。
            </span>
          </Notice>
        ) : null}

        {mergeBackInfo ? (
          <Notice tone="success">
            <span>
              已合回至 {mergeBackInfo.targetBranch || mergeBackInfo.branch || '目标工作区'}
              {shortCommit(mergeBackInfo.headCommit || mergeBackInfo.candidateCommit)
                ? `（${shortCommit(mergeBackInfo.headCommit || mergeBackInfo.candidateCommit)}）`
                : ''}
            </span>
          </Notice>
        ) : null}

        {mergeBackWarning ? (
          <Notice tone="warning">
            <span>
              {mergeBackWarning.message}
              {mergeBackWarning.conflictFiles.length > 0 ? (
                <>
                  {' '}冲突文件：<span className="mono">{mergeBackWarning.conflictFiles.join('、')}</span>
                </>
              ) : null}
            </span>
            {item?.sourceSessionId && onOpenSession ? (
              <UIButton
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onClose()
                  onOpenSession(item.sourceSessionId!)
                }}
              >
                打开来源对话
              </UIButton>
            ) : null}
          </Notice>
        ) : null}

        {loading && !item ? (
          <p className="muted-note" role="status">正在加载事项详情…</p>
        ) : item ? (
          <>
            <div className="case-detail-summary-bar">
              <Badge variant={caseStatusBadgeVariant(item.status)}>{caseStatusLabel(item.status)}</Badge>
              {detail?.integrationBranch ? (
                <Badge variant="outline" title={`集成分支 ${detail.integrationBranch}`}>
                  <GitBranch size={11} aria-hidden="true" />
                  {detail.integrationBranch}
                </Badge>
              ) : null}
              {candidateCommit ? (
                <Badge variant="outline" title={`候选提交 ${candidateCommit}`}>
                  <GitCommitHorizontal size={11} aria-hidden="true" />
                  候选提交 {shortCommit(candidateCommit)}
                </Badge>
              ) : null}
              {mergedBackCommit ? (
                <span
                  className="case-overview-meta-chip is-merged"
                  title={mergedBackBranch ? `已合回至 ${mergedBackBranch}（${mergedBackCommit}）` : `已合回 ${mergedBackCommit}`}
                >
                  <GitMerge size={12} aria-hidden="true" />
                  <span>
                    已合回 <span className="mono">{shortCommit(mergedBackCommit)}</span>
                  </span>
                </span>
              ) : null}
              {canMergeBack ? (
                <UIButton
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={actionsDisabled}
                  onClick={() => void handleMergeBack()}
                >
                  <GitMerge size={13} />{actionBusy === 'merge-back' ? '合回中…' : '合回工作区'}
                </UIButton>
              ) : null}
              <span className="case-detail-meta-text">
                {[
                  item.nodeId ? `当前节点 ${item.nodeId}` : null,
                  item.attempt > 1 ? `第 ${item.attempt} 轮` : null,
                  item.updatedAt ? `更新于 ${time(item.updatedAt)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <UIButton
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新事项详情"
                disabled={loading}
                onClick={triggerReload}
              >
                <RefreshCw size={13} className={loading ? 'animate-spin' : undefined} />
              </UIButton>
            </div>

            <ProtocolSteps item={{ ...item, protocolNodes: detail?.protocolNodes ?? item.protocolNodes ?? index.get(item.id)?.protocolNodes }} />
            {queueText ? (
              <Notice tone={item.status === 'blocked' || item.queueReason === 'merge_conflict' || item.queueReason === 'child_failed' ? 'warning' : 'info'}>
                <span>当前状态说明：{queueText}</span>
              </Notice>
            ) : null}

            {item.sourceSessionId && onOpenSession ? (
              <div className="case-detail-section">
                <h4>关联记录</h4>
                <div className="case-action-buttons">
                  <UIButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onClose()
                      onOpenSession(item.sourceSessionId!)
                    }}
                  >
                    <ExternalLink size={13} />来源对话
                  </UIButton>
                </div>
              </div>
            ) : null}

            {dependsOn.length > 0 && (
              <div className="case-line">
                前置依赖
                {dependsOn.map((id) => (
                  <UIButton key={id} variant="outline" size="sm" onClick={() => navigate(id)}>
                    <GitMerge size={12} />{index.get(id)?.title ?? id}
                  </UIButton>
                ))}
              </div>
            )}
            {roomDagNodes.length > 0 && (
              <section className="case-detail-section">
                <h4>里程碑与依赖</h4>
                <CaseDagGraph nodes={roomDagNodes} mode="room" onOpenNode={navigate} onOpenSession={onOpenSession} />
              </section>
            )}

            <div className="case-detail-section">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4>进展记录</h4>
                <SegmentedControl<TimelineFilter>
                  ariaLabel="事件时间线筛选"
                  size="sm"
                  value={timelineFilter}
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'fact', label: '平台事实' },
                    { value: 'claim', label: '智能体汇报' },
                  ]}
                  onChange={setTimelineFilter}
                />
              </div>
              {visibleEvents.length > 0 ? (
                <div className="case-timeline-list" role="list" aria-label="事项事件时间线">
                  {visibleEvents.map((ev) => (
                    <div
                      key={ev.seq}
                      role="listitem"
                      className={`case-timeline-item${ev.category === 'fact' ? ' is-fact' : ev.category === 'claim' ? ' is-claim' : ''}`}
                    >
                      <div className="case-timeline-top">
                        <span className="case-timeline-badges">
                          <Badge variant={ev.category === 'fact' ? 'pill' : ev.category === 'claim' ? 'secondary' : 'outline'}>
                            {ev.category === 'fact' ? <ShieldCheck size={11} aria-hidden="true" /> : null}
                            {ev.category === 'claim' ? <MessageSquareText size={11} aria-hidden="true" /> : null}
                            {ev.badgeLabel}
                          </Badge>
                          <strong className="font-medium text-foreground">{ev.title}</strong>
                          <span>· {ev.actorLabel}</span>
                        </span>
                        <time>{ev.recordedAt ? time(ev.recordedAt) : `第 ${ev.attempt} 轮`}</time>
                      </div>
                      {ev.detailLines.map((line, lineIdx) => (
                        <div key={`${ev.seq}-line-${lineIdx}`} className="case-timeline-summary">{line}</div>
                      ))}
                      {ev.findings && ev.findings.length > 0 ? (
                        <div className="grid gap-1 pt-1 text-xs text-muted-foreground">
                          {ev.findings.map((finding, idx) => (
                            <div key={`${ev.seq}-finding-${idx}`}>
                              <span className="mono">{finding.path}{finding.line ? `:${finding.line}` : ''}</span>
                              {finding.path ? ' · ' : ''}
                              <span>{finding.message}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted-note">
                  {loading ? '正在加载事件账本…' : '当前筛选下暂无事件记录。'}
                </p>
              )}
            </div>

            {modalActions}
          </>
        ) : (
          <p className="muted-note">未找到对应的事项记录。</p>
        )}
      </div>
    </Modal>
  )
}
