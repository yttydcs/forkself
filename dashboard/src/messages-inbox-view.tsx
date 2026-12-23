import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Inbox,
  Menu,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react'
import type { PlatformApi } from './api'
import type { InteractionOption, MessageInteraction, MessageScope } from './message-contract'
import { interactionStatusLabels, interactionViaLabels, isConfigurationRequest } from './message-contract'
import { formatScopeBadge } from './messages-icons'
import { QuestionDialog } from './question-dialog'
import { QuestionTime } from './question-time'
import { configurationOptions, formatQuestionReply, isQuestion, parseQuestions, questionResponder } from './session-question'
import { useToast } from './toast'
import type { Project } from './types'
import { Notice, Tooltip, time } from './ui'
import {
  Badge,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  UIButton,
} from '@/components/ui'
import { errorMessage } from './use-platform'

type Props = {
  api: PlatformApi
  active: boolean
  projects: readonly Project[]
  onOpenDrawer?: () => void
  onOpenSession?: (sessionId: string) => void
  /** Receives ONLY global unfiltered openCount so sidebar & overview badges are never overwritten by local filters */
  onOpenCountChanged?: (globalOpenCount: number) => void
}

const ALL_SCOPES_VALUE = '__all__'

const caseStageLabels = {
  parent_session: '待父会话处理',
  case_owner: '待 Case 负责人处理',
  project_coordinator: '待项目总控处理',
  human: '待发起人本人处理',
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `web-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function optionVariant(option: InteractionOption): 'default' | 'destructive' | 'outline' {
  const kind = (option.kind ?? option.id).toLowerCase()
  if (kind.includes('reject') || kind.includes('deny')) return 'destructive'
  if (kind.includes('allow_once') || kind.includes('approve')) return 'default'
  return 'outline'
}

function describeResolution(item: MessageInteraction): string {
  const res = item.resolution
  if (!res) return '已处理'
  const actor = res.actorName || res.actorUserId || '系统'
  const via = interactionViaLabels[res.via] ?? res.via
  if (res.answerText) {
    if (item.caseStage && res.via === 'case_owner') return `已由 ${questionResponder(item)} 回复「${res.answerText}」`
    return `已由 ${actor} 通过 ${via} 回复「${res.answerText}」`
  }
  const chosen = item.options.find((o) => o.id === res.optionId)?.name || res.optionId || '已处理'
  return `已由 ${actor} 通过 ${via} 选择「${chosen}」`
}

export function MessagesInboxView({
  api,
  active,
  projects,
  onOpenDrawer,
  onOpenSession,
  onOpenCountChanged,
}: Props) {
  const toast = useToast()
  const isSiteAdmin = Boolean(api.currentUser?.isSiteAdmin)
  const [statusFilter, setStatusFilter] = useState<'open' | 'resolved' | 'all'>('open')
  const [scopeFilter, setScopeFilter] = useState<string>('')
  const [interactions, setInteractions] = useState<MessageInteraction[]>([])
  const [globalOpenCount, setGlobalOpenCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [raceNoticeById, setRaceNoticeById] = useState<Record<string, string>>({})
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({})
  const [questionId, setQuestionId] = useState<string>()
  const editing = interactions.find(item => item.id === questionId && item.harnessQuestion && isQuestion(item, api.currentUser?.id ?? ''))
  const questions = editing && parseQuestions(editing.details)
  const requestSeqRef = useRef(0)

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const scopeFilterOptions = useMemo(
    () => [
      { value: ALL_SCOPES_VALUE, label: '全部空间' },
      ...(isSiteAdmin ? [{ value: 'scope:system', label: '系统全局' }] : []),
      { value: 'scope:personal', label: '个人空间' },
      ...projects.map((p) => ({ value: p.id, label: `项目 · ${p.name}` })),
    ],
    [isSiteAdmin, projects],
  )

  const reload = useCallback(
    async (options: { signal?: AbortSignal; silent?: boolean } = {}) => {
      if (api.hasLegacyCredential) return
      const seq = ++requestSeqRef.current
      if (!options.silent) setLoading(true)
      setLoadError(null)
      const isGlobalOpenQuery = statusFilter === 'open' && !scopeFilter
      const queryScope: MessageScope | undefined =
        scopeFilter === 'scope:system'
          ? 'system'
          : scopeFilter === 'scope:personal'
            ? 'personal'
            : scopeFilter
              ? 'project'
              : undefined
      const queryProjectId =
        scopeFilter && !scopeFilter.startsWith('scope:') ? scopeFilter : undefined
      try {
        const listPromise = api.listMessageInteractions(
          {
            status: statusFilter,
            ...(queryScope ? { scope: queryScope } : {}),
            ...(queryProjectId ? { projectId: queryProjectId } : {}),
            limit: 50,
          },
          options.signal,
        )
        const globalPromise = isGlobalOpenQuery
          ? null
          : api.listMessageInteractions({ status: 'open', limit: 1 }, options.signal).catch(() => null)

        const [listRes, globalRes] = await Promise.all([listPromise, globalPromise])
        if (options.signal?.aborted || seq !== requestSeqRef.current) return

        setInteractions(listRes.interactions)
        if (isGlobalOpenQuery) {
          setGlobalOpenCount(listRes.openCount)
          onOpenCountChanged?.(listRes.openCount)
        } else if (globalRes) {
          setGlobalOpenCount(globalRes.openCount)
          onOpenCountChanged?.(globalRes.openCount)
        }
      } catch (caught) {
        if (!options.signal?.aborted && seq === requestSeqRef.current) {
          setLoadError(errorMessage(caught))
        }
      } finally {
        if (!options.signal?.aborted && seq === requestSeqRef.current && !options.silent) {
          setLoading(false)
        }
      }
    },
    [api, statusFilter, scopeFilter, onOpenCountChanged],
  )

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void reload({ signal: controller.signal })
    return () => controller.abort()
  }, [active, reload])

  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const refreshIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void reload({ silent: true })
    }
    const timer = window.setInterval(refreshIfVisible, 15_000)
    window.addEventListener('focus', refreshIfVisible)
    window.addEventListener('forkself:questions-changed', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshIfVisible)
      window.removeEventListener('forkself:questions-changed', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [active, api.hasLegacyCredential, reload])

  async function submitResponse(
    interaction: MessageInteraction,
    payload: { optionId?: string; answerText?: string },
    label: string,
    key: string,
  ) {
    if (busyKey) return false
    if (isConfigurationRequest(interaction) &&
      (api.hasLegacyCredential || payload.answerText !== undefined ||
        !configurationOptions(interaction, api.currentUser?.id ?? '')?.some(option => option.id === payload.optionId))) {
      toast.warning('当前无法确认此授权申请。')
      return false
    }
    setBusyKey(key)
    setRaceNoticeById((prev) => {
      if (!prev[interaction.id]) return prev
      const next = { ...prev }
      delete next[interaction.id]
      return next
    })
    try {
      const res = await api.respondMessageInteraction(interaction.id, {
        ...payload,
        idempotencyKey: createIdempotencyKey(),
        via: 'web',
      })
      const updated = res.interaction
      setInteractions((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))

      if (res.outcome === 'won') {
        if (payload.answerText !== undefined) {
          setAnswerDrafts((prev) => {
            const next = { ...prev }
            delete next[interaction.id]
            return next
          })
        }
        toast.success(`已提交「${label}」`)
      } else if (res.outcome === 'lost_race') {
        const msg = `该请求${describeResolution(updated)}，状态已自动同步。`
        setRaceNoticeById((prev) => ({ ...prev, [interaction.id]: msg }))
        toast.warning(msg)
      } else {
        const msg = res.detail || '该待处理请求已过期或无法执行，状态已同步。'
        setRaceNoticeById((prev) => ({ ...prev, [interaction.id]: msg }))
        toast.warning(msg)
      }
      if (interaction.caseStage) window.dispatchEvent(new Event('forkself:questions-changed'))
      else void reload({ silent: true })
      return res.outcome !== 'invalid'
    } catch (caught) {
      toast.error(errorMessage(caught))
      return false
    } finally {
      setBusyKey(null)
    }
  }

  function handleOptionRespond(interaction: MessageInteraction, option: InteractionOption) {
    void submitResponse(interaction, { optionId: option.id }, option.name, `${interaction.id}:${option.id}`)
  }

  function handleFreeTextSubmit(event: FormEvent, interaction: MessageInteraction) {
    event.preventDefault()
    const text = (answerDrafts[interaction.id] ?? '').trim()
    if (!text) return
    void submitResponse(interaction, { answerText: text }, '回复', `${interaction.id}:text`)
  }

  return (
    <>
      {active && editing && questions && <QuestionDialog key={editing.id} questions={questions}
        context={<QuestionTime item={editing} />} onClose={() => setQuestionId(undefined)}
        onSubmit={answers => submitResponse(editing, { answerText: formatQuestionReply(questions, answers) }, '回复', editing.id + ':text')} />}
      <header className="messages-toolbar">
        <div className="messages-toolbar-left">
          {onOpenDrawer ? (
            <UIButton
              variant="ghost"
              size="icon-sm"
              className="module-context-toggle"
              aria-label="打开信息导航"
              onClick={onOpenDrawer}
            >
              <Menu size={16} />
            </UIButton>
          ) : null}
          <h1>待处理</h1>
          {globalOpenCount > 0 ? <Badge variant="warning">{globalOpenCount} 项待办</Badge> : null}
        </div>

        <div className="messages-toolbar-actions">
          <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as 'open' | 'resolved' | 'all')}>
            <TabsList size="sm" aria-label="待处理状态筛选">
              <TabsTrigger value="open">待处理</TabsTrigger>
              <TabsTrigger value="resolved">已处理</TabsTrigger>
              <TabsTrigger value="all">全部</TabsTrigger>
            </TabsList>
          </Tabs>

          {isSiteAdmin || projects.length > 0 ? (
            <Select
              value={scopeFilter || ALL_SCOPES_VALUE}
              onValueChange={(v) => setScopeFilter(v === ALL_SCOPES_VALUE ? '' : v)}
            >
              <SelectTrigger size="sm" aria-label="按空间筛选" className="min-w-[116px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {scopeFilterOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <Tooltip content="刷新待处理">
            <UIButton
              variant="ghost"
              size="icon-sm"
              aria-label="刷新待处理"
              disabled={loading}
              onClick={() => void reload()}
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
            </UIButton>
          </Tooltip>
        </div>
      </header>

      <div className="messages-scroll">
        <div className="messages-detail-inner is-narrow">

        {loadError ? (
          <Notice tone="error">
            <span>无法加载待处理列表：{loadError}</span>
            <UIButton variant="ghost" size="sm" onClick={() => void reload()}>重试</UIButton>
          </Notice>
        ) : null}

        {loading && interactions.length === 0 ? (
          <div className="messages-panel p-4 flex flex-col gap-3" role="status" aria-label="正在加载待处理请求">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : !loadError && interactions.length === 0 ? (
          <div className="messages-panel messages-empty-panel">
            <span className="memory-empty-icon"><Inbox size={22} strokeWidth={1.5} aria-hidden="true" /></span>
            <h2>{statusFilter === 'open' ? '当前没有待处理事项' : '还没有相关记录'}</h2>
            <p>当智能体需要你确认操作或主动提问时，会同步到这里；任意一端处理后，其他端会自动更新。</p>
          </div>
        ) : (
          <div className="msg-inbox-list" role="list" aria-label="待处理列表">
            {interactions.map((item) => {
              const configuration = isConfigurationRequest(item)
              if (configuration && (api.hasLegacyCredential || item.ownerId !== api.currentUser?.id)) return null
              const options = configuration ? configurationOptions(item, api.currentUser?.id ?? '') : item.options
              const detailEntries = item.harnessQuestion || configuration ? [] :
                Object.entries(item.details ?? {}).filter(([key]) => !item.caseStage || key !== 'handoffs').slice(0, 4)
              const hasWebOnlyOption = item.options.some((o) => !o.externalAllowed)
              const raceNotice = raceNoticeById[item.id]
              const isItemBusy = Boolean(busyKey?.startsWith(`${item.id}:`))
              const draftText = answerDrafts[item.id] ?? ''

              return (
                <article key={item.id} className={`messages-card msg-inbox-card${item.status === 'open' ? ' is-open' : ' is-settled'}`} role="listitem">
                  <div className="messages-card-head">
                    <div className="section-title-group">
                      <h2 className="messages-card-title">{item.title}</h2>
                      <Badge variant={item.status === 'open' ? 'warning' : item.status === 'resolved' ? 'success' : 'secondary'}>
                        {interactionStatusLabels[item.status]}
                      </Badge>
                      <Badge variant="secondary">
                        {formatScopeBadge(item.scope, item.projectId, projectNames)}
                      </Badge>
                      {item.status === 'open' && item.caseStage ? (
                        <Badge variant="outline">
                          {item.caseStage === 'human' && item.ownerId === api.currentUser?.id ? '待你处理' : caseStageLabels[item.caseStage]}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="messages-toolbar-actions">
                      {item.subjectKind === 'session' && item.subjectId && onOpenSession ? (
                        <UIButton
                          variant="ghost"
                          size="sm"
                          onClick={() => onOpenSession(item.subjectId)}
                        >
                          <ExternalLink size={13} />
                          <span>{item.subjectName || '打开会话'}</span>
                        </UIButton>
                      ) : item.subjectName ? (
                        <Badge variant="outline">{item.subjectName}</Badge>
                      ) : null}
                      {item.createdAt ? <span className="text-xs text-muted-foreground">{time(item.createdAt)}</span> : null}
                    </div>
                  </div>

                  {item.summary ? <p className="msg-inbox-summary">{item.summary}</p> : null}
                  {configuration && typeof item.details.reason === 'string' && item.details.reason.trim() && (
                    <p className="text-xs text-muted-foreground break-words">会话说明 · <bdi>{item.details.reason}</bdi></p>
                  )}
                  {item.escalationReason ? (
                    <p className="text-xs text-muted-foreground break-words">上报原因 · {item.escalationReason}</p>
                  ) : null}

                  {detailEntries.length > 0 ? (
                    <dl className="msg-inbox-details">
                      {detailEntries.map(([k, v]) => (
                        <div key={k} className="msg-inbox-detail-row">
                          <dt>{k}</dt>
                          <dd className="font-mono">{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}

                  {raceNotice ? <Notice tone="warning">{raceNotice}</Notice> : null}

                  {item.status === 'open' ? (
                    !options ? (
                      <span className="text-xs text-muted-foreground">当前无法确认此授权申请。</span>
                    ) : options.length > 0 ? (
                      <div className="msg-inbox-actions-bar">
                        <div className="msg-inbox-option-buttons">
                          {options.map((opt) => (
                            <UIButton
                              key={opt.id}
                              variant={configuration ? opt.id === 'allow' ? 'default' : 'outline' : optionVariant(opt)}
                              size="sm"
                              disabled={!item.canRespond || isItemBusy}
                              onClick={() => handleOptionRespond(item, opt)}
                            >
                              {!opt.externalAllowed ? <ShieldAlert size={13} aria-hidden="true" /> : null}
                              <span>{busyKey === `${item.id}:${opt.id}` ? '提交中…' : opt.name}</span>
                            </UIButton>
                          ))}
                        </div>
                        <div className="msg-inbox-hints">
                          {hasWebOnlyOption ? (
                            <span className="msg-web-only-hint">
                              <ShieldAlert size={12} aria-hidden="true" />
                              {configuration ? '仅本人可在工作台确认' : '含高危选项（仅限网页端确认）'}
                            </span>
                          ) : null}
                          {item.expiresAt ? (
                            <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                              <Clock size={12} aria-hidden="true" /> 截止 {time(item.expiresAt)}
                            </span>
                          ) : null}
                          {!item.canRespond ? (
                            <span className="text-xs text-muted-foreground">仅会话所有者或有写权限成员可操作</span>
                          ) : null}
                        </div>
                      </div>
                    ) : item.harnessQuestion ? (
                      <div className="msg-inbox-actions-bar">
                        <QuestionTime item={item} />
                        <UIButton size="sm" onClick={() => setQuestionId(item.id)}
                          disabled={Boolean(busyKey) || !isQuestion(item, api.currentUser?.id ?? '') || !parseQuestions(item.details)}>
                          {item.caseStage === 'human' ? '回答问题' : '我来回答'}
                        </UIButton>
                      </div>
                    ) : (
                      <form className="msg-inbox-freetext-form" onSubmit={(event) => handleFreeTextSubmit(event, item)}>
                        <Textarea
                          aria-label={`回复 ${item.title}`}
                          rows={2}
                          placeholder="输入你的回复内容…"
                          value={draftText}
                          disabled={!item.canRespond || isItemBusy}
                          onChange={(event) =>
                            setAnswerDrafts((prev) => ({ ...prev, [item.id]: event.target.value }))
                          }
                        />
                        <div className="msg-inbox-actions-bar">
                          <div className="msg-inbox-hints">
                            {item.expiresAt ? (
                              <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                                <Clock size={12} aria-hidden="true" /> 截止 {time(item.expiresAt)}
                              </span>
                            ) : null}
                            {!item.canRespond ? (
                              <span className="text-xs text-muted-foreground">
                                {item.caseStage ? '当前不可回复' : '仅会话所有者或有写权限成员可回复'}
                              </span>
                            ) : null}
                          </div>
                          <UIButton
                            type="submit"
                            variant="default"
                            size="sm"
                            disabled={!item.canRespond || isItemBusy || !draftText.trim()}
                          >
                            <Send size={13} />
                            {busyKey === `${item.id}:text` ? '提交中…' : '提交回复'}
                          </UIButton>
                        </div>
                      </form>
                    )
                  ) : item.resolution ? (
                    <div className="msg-inbox-resolution">
                      <CheckCircle2 size={14} aria-hidden="true" />
                      <span>
                        {describeResolution(item)}
                        {item.resolution.resolvedAt ? ` · ${time(item.resolution.resolvedAt)}` : ''}
                      </span>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
        </div>
      </div>
    </>
  )
}
