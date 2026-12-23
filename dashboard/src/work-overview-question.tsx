import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import type { PlatformApi } from './api'
import type { MessageInteraction, QuestionReply } from './message-contract'
import { QuestionDialog } from './question-dialog'
import { QuestionHistory, QuestionTime, useQuestionClock } from './question-time'
import { isNativeQuestion, isQuestion, parseQuestions, questionReply } from './session-question'
import { useToast } from './toast'
import type { Project } from './types'
import { Button, Modal, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import './work-overview-question.css'

type Props = { api: PlatformApi; active: boolean; projects: readonly Project[] }
type QuestionSummary = { count?: number; total?: number; error?: string; open?: () => void }
type ProjectTrigger = (summary: QuestionSummary) => ReactNode
type QuestionPage = { items: MessageInteraction[]; total: number; human: number; cursor?: string }
type Filter = 'human' | 'all'

function title(item: MessageInteraction) {
  const questions = item.harnessQuestion && parseQuestions(item)
  return questions ? questions[0].question + (questions.length > 1 ? ` 等 ${questions.length} 题` : '') : item.title
}

export function WorkOverviewQuestion({ api, active, projects }: Props) {
  const ownerId = api.currentUser?.id
  if (!active || api.hasLegacyCredential || !ownerId) return null
  return <PendingQuestion key={ownerId} api={api} ownerId={ownerId} projects={projects} />
}

export function ProjectQuestions({ api, project, children }: { api: PlatformApi; project: Project; children: ProjectTrigger }) {
  const ownerId = api.currentUser?.id
  if (api.hasLegacyCredential || !ownerId) return children({})
  return <PendingQuestion key={ownerId + ':' + project.id} api={api} ownerId={ownerId}
    projects={[project]} projectId={project.id} trigger={children} />
}

function PendingQuestion({ api, ownerId, projects, projectId, trigger }: Omit<Props, 'active'> & {
  ownerId: string; projectId?: string; trigger?: ProjectTrigger
}) {
  const [page, setPage] = useState<QuestionPage>()
  const [filter, setFilter] = useState<Filter>()
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<MessageInteraction>()
  const [draft, setDraft] = useState({ id: '', text: '' })
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects])
  const projectScope = JSON.stringify([...projectNames.keys()])
  const first = page?.items.find(item => item.caseStage === 'human') ?? page?.items[0]
  const item = editing ?? first
  const questions = editing?.harnessQuestion ? parseQuestions(editing) : null

  async function load(signal: AbortSignal, humanOnly = false, before?: string): Promise<QuestionPage> {
    const result = await api.listMessageInteractions({
      ...(projectId && { scope: 'project', projectId }), status: 'open', limit: 200, questionsOnly: true,
      ...(humanOnly && { humanOnly }), ...(before && { before }),
    }, signal)
    const items = result.interactions.filter(entry => isQuestion(entry, ownerId) &&
      (entry.scope === 'project' ? entry.projectId && projectNames.has(entry.projectId) && (!projectId || projectId === entry.projectId)
        : entry.scope === 'personal' && !projectId && !entry.projectId))
    return {
      items,
      total: result.openCount ?? items.length,
      human: result.humanCount ?? items.filter(q => q.caseStage === 'human').length,
      cursor: result.interactions.at(-1)?.id,
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let loading = false, queued = false
    async function refresh() {
      if (signal.aborted || busy || document.visibilityState === 'hidden') return
      if (loading) {
        queued = true
        return
      }
      loading = true
      try {
        if (editing) {
          const result = await api.listMessageInteractions({
            sessionId: editing.subjectId, status: 'open', questionsOnly: true, limit: 200,
          }, signal)
          if (signal.aborted) return
          const next = result.interactions.find(entry => entry.id === editing.id)
          if (!next && result.openCount > result.interactions.length) return
          if (!next || !isQuestion(next, ownerId)) {
            toast.warning('问题已在其他地方处理。')
            remove(editing)
            setEditing(undefined)
          } else if (next.version !== editing.version) setEditing(next)
          return
        }
        const next = await load(signal)
        if (signal.aborted) return
        if (!next.items.length) setFilter(undefined)
        setPage(next)
        setLoadError('')
      } catch (error) {
        if (signal.aborted) return
        if (editing) toast.error(errorMessage(error))
        else {
          setFilter(undefined)
          setLoadError(errorMessage(error))
        }
      } finally {
        loading = false
        if (queued && !signal.aborted) {
          queued = false
          void refresh()
        }
      }
    }
    if (!editing) void refresh()
    const timer = window.setInterval(refresh, 20_000)
    window.addEventListener('focus', refresh)
    window.addEventListener('forkself:questions-changed', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('forkself:questions-changed', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api, ownerId, editing, projectId, projectScope, busy, toast])

  useEffect(() => {
    if (!item?.expiresAt || busy) return
    const delay = Date.parse(item.expiresAt) - Date.now()
    if (delay > 2_147_483_647) return
    const timer = window.setTimeout(() => {
      remove(item)
      if (editing) toast.warning('问题已过期，未发送回复。')
      setEditing(undefined)
    }, Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [busy, item, editing, toast])

  function remove(question: MessageInteraction) {
    setPage(prev => prev && ({
      ...prev, items: prev.items.filter(entry => entry.id !== question.id),
      total: Math.max(0, prev.total - 1),
      human: Math.max(0, prev.human - Number(question.caseStage === 'human')),
    }))
  }

  async function reply(question: MessageInteraction, input: QuestionReply) {
    if (busy || editing?.id !== question.id || ('answerText' in input && !input.answerText)) return false
    if (api.currentUser?.id !== ownerId || !isQuestion(question, ownerId)) {
      toast.warning('该问题已不可回复，请查看最新状态。')
      setEditing(undefined)
      return false
    }
    setBusy(true)
    try {
      const result = await api.respondMessageInteraction(question.id, { ...input, via: 'web' })
      if (result.outcome === 'won') {
        toast.success('已回复')
        setDraft({ id: '', text: '' })
      } else if (result.outcome === 'lost_race') {
        toast.warning('问题已在其他地方处理。')
      } else if (result.outcome === 'invalid') {
        throw new Error(result.detail || '请检查回复内容后重试。')
      } else {
        toast.warning(result.detail || '问题已过期或无法回复。')
      }
      remove(question)
      setEditing(undefined)
      window.dispatchEvent(new Event('forkself:questions-changed'))
      return true
    } finally {
      setBusy(false)
    }
  }

  function submitText(event: FormEvent, question: MessageInteraction) {
    event.preventDefault()
    void reply(question, { answerText: draft.text.trim() }).catch(error => toast.error(errorMessage(error)))
  }

  function startReply(question: MessageInteraction) {
    if (isNativeQuestion(question) && !parseQuestions(question)) {
      toast.warning('问题格式无效，请刷新后重试。')
      return
    }
    if (draft.id !== question.id) setDraft({ id: question.id, text: '' })
    setFilter(undefined)
    setEditing(question)
  }

  function context(question: MessageInteraction) {
    return [question.subjectName, question.projectId ? projectNames.get(question.projectId) : '个人会话'].filter(Boolean).join(' · ')
  }

  if (loadError) return trigger ? trigger({ error: loadError }) : <Notice tone="error" className="work-question-error">待回复问题加载失败，{loadError}</Notice>
  const summary = trigger?.({ count: page?.human, total: page?.total, open: first && (() => {
    if (page?.total === 1 && first.caseStage === 'human') startReply(first)
    else setFilter(page?.human ? 'human' : 'all')
  }) })
  if (!item || !page) return <>{summary}</>
  const preview = first ?? item
  const info = <>
    <span className="field-hint">{context(item)}</span>
    <QuestionTime item={item} />
  </>
  return <>
    {trigger ? summary : <section className="work-question" aria-label="待处理问题">
      <MessageCircleQuestion className="work-question-icon" size={18} aria-hidden="true" />
      <div className="work-question-copy">
        <span>{context(preview)}</span>
        <strong>{title(preview)}</strong>
        <QuestionTime item={preview} />
      </div>
      <Button size="sm" variant="quiet" onClick={() => setFilter('all')}>全部待处理 {page.total}</Button>
      {page.human > 0 && preview.caseStage !== 'human' &&
        <Button variant="primary" size="sm" onClick={() => setFilter('human')}>需要我处理 {page.human}</Button>}
      {preview.caseStage === 'human' && <Button variant="primary" size="sm" onClick={() => startReply(preview)}>回复</Button>}
    </section>}
    {filter && <QuestionList key={filter + ':' + page.cursor} filter={filter} onFilter={setFilter} close={() => setFilter(undefined)}
      firstPage={page} context={context} load={load} select={startReply} />}
    {editing && (questions ? <QuestionDialog key={editing.id} questions={questions} context={info}
      onClose={() => setEditing(undefined)} onSubmit={answers => reply(editing, questionReply(editing, questions, answers))} />
      : <Modal title="回复问题" close={() => setEditing(undefined)} preventClose={busy}>
        <form className="form work-question-form" onSubmit={event => submitText(event, editing)}>
          {info}
          <strong>{editing.title}</strong>
          {editing.summary && editing.summary !== editing.title && <p>{editing.summary}</p>}
          <label>你的回复
            <textarea rows={4} maxLength={8000} value={draft.text} disabled={busy} onChange={e => setDraft({ id: editing.id, text: e.target.value })} />
          </label>
          <div className="form-actions">
            <Button variant="quiet" disabled={busy} onClick={() => setEditing(undefined)}>稍后回复</Button>
            <Button type="submit" variant="primary" disabled={busy || !draft.text.trim()}>{busy ? '发送中…' : '发送回复'}</Button>
          </div>
        </form>
      </Modal>)}
  </>
}

function QuestionList({ firstPage, filter, onFilter, close, load, context, select }: {
  firstPage: QuestionPage
  filter: Filter
  onFilter: (filter: Filter) => void
  close: () => void
  load: (signal: AbortSignal, humanOnly: boolean, before?: string) => Promise<QuestionPage>
  context: (question: MessageInteraction) => string
  select: (question: MessageInteraction) => void
}) {
  const human = filter === 'human'
  const [extra, setExtra] = useState<MessageInteraction[]>([])
  const [request, setRequest] = useState<{ before?: string }>()
  const [cursor, setCursor] = useState<string>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const now = useQuestionClock()
  const visible = useMemo(() => {
    const source = [...firstPage.items, ...extra]
    const unique = new Map(source.filter(row => !human || row.caseStage === 'human').map(row => [row.id, row]))
    return [...unique.values()]
  }, [firstPage, extra, human])
  const total = human ? firstPage.human : firstPage.total
  const needFirst = !request && !visible.length && total > 0
  const next = cursor ?? (human ? visible.at(-1)?.id : firstPage.cursor)

  useEffect(() => {
    if (!request && !needFirst) return
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setError('')
    void load(signal, human, request?.before).then(result => {
      if (signal.aborted) return
      setCursor(result.cursor && result.cursor !== request?.before ? result.cursor : '')
      setExtra(previous => [...previous, ...result.items])
    }).catch(reason => {
      if (!signal.aborted) setError(errorMessage(reason))
    }).finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [request, human, needFirst])

  return <Modal title="待处理问题" close={close} dismissOnBackdrop>
    <div className="dialog-body work-question-list">
      <SegmentedControl ariaLabel="筛选问题" value={filter} size="sm" onChange={onFilter}
        options={[
          { value: 'human', label: '需要我处理 ' + firstPage.human },
          { value: 'all', label: '全部待处理 ' + firstPage.total },
        ]} />
      {visible.map(question => <article key={question.id}>
        <Button variant="quiet" onClick={() => select(question)}>
          <span><strong>{title(question)}</strong><small>{context(question)}</small></span>
          {question.caseStage === 'human' ? '回复' : '介入'}
        </Button>
        <QuestionHistory item={question} now={now} />
      </article>)}
      {error && <Notice tone="error">{error}<Button size="sm" onClick={() => setRequest({ ...request })}>重试</Button></Notice>}
      {!visible.length && !loading && !error && <p>暂无需要你处理的问题。</p>}
      {loading ? <p role="status">加载中…</p> : !error && next && visible.length < total &&
        <Button onClick={() => setRequest({ before: next })}>加载更多</Button>}
    </div>
  </Modal>
}
