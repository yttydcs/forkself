import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import type { PlatformApi } from './api'
import type { MessageInteraction } from './message-contract'
import { useToast } from './toast'
import type { Project } from './types'
import { Button, Modal, Notice, time } from './ui'
import { errorMessage } from './use-platform'
import './work-overview-question.css'

type Props = { api: PlatformApi; active: boolean; projects: readonly Project[] }
type QuestionSummary = { count?: number; limited?: boolean; error?: string; open?: () => void }
type ProjectTrigger = (summary: QuestionSummary) => ReactNode

function isQuestion(item: MessageInteraction, ownerId: string) {
  // Case questions use agentmsg_ references. Permission requests can also belong to a Case.
  return item.scope === 'project' && item.projectId && item.workCaseId && item.subjectKind === 'session' &&
    item.requestRef?.startsWith('agentmsg_') && item.caseStage === 'human' && item.ownerId === ownerId &&
    item.canRespond && item.status === 'open' && !item.resolution && item.options.length === 0 &&
    (!item.expiresAt || Date.parse(item.expiresAt) > Date.now())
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
  const [items, setItems] = useState<MessageInteraction[]>([])
  const [loaded, setLoaded] = useState(false)
  const [limited, setLimited] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ id: '', text: '' })
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects])
  const item = items.find(entry => entry.projectId && projectNames.has(entry.projectId) && (!editing || entry.id === draft.id))
  const open = editing && item?.id === draft.id

  useEffect(() => {
    if (open) return
    const controller = new AbortController()
    const { signal } = controller
    let loading = false
    async function refresh() {
      if (loading || document.visibilityState === 'hidden') return
      loading = true
      try {
        const result = await api.listMessageInteractions({ scope: 'project', ...(projectId && { projectId }), status: 'open', limit: 200 }, signal)
        if (signal.aborted) return
        const questions = result.interactions.filter(entry => (!projectId || entry.projectId === projectId) && isQuestion(entry, ownerId))
        if (!questions.length) setChoosing(false)
        setItems(questions)
        setLimited(result.openCount > result.interactions.length)
        setLoaded(true)
        setLoadError('')
      } catch (error) {
        if (!signal.aborted) {
          setChoosing(false)
          setLoadError(errorMessage(error))
        }
      } finally {
        loading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 20_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api, ownerId, open, projectId])

  useEffect(() => {
    if (!item?.expiresAt || busy) return
    const delay = Date.parse(item.expiresAt) - Date.now()
    if (delay > 2_147_483_647) return
    const timer = window.setTimeout(() => {
      setItems(prev => prev.filter(entry => entry.id !== item.id))
      if (open) toast.warning('问题已过期，未发送回复。')
      setEditing(false)
    }, Math.max(0, delay))
    return () => window.clearTimeout(timer)
  }, [busy, item, open, toast])

  async function reply(event: FormEvent, question: MessageInteraction) {
    event.preventDefault()
    const answerText = draft.text.trim()
    if (busy || !open || !answerText || question.id !== draft.id) return
    if (api.currentUser?.id !== ownerId || !isQuestion(question, ownerId)) {
      toast.warning('该问题已不可回复，请查看最新状态。')
      setEditing(false)
      return
    }
    setBusy(true)
    try {
      const result = await api.respondMessageInteraction(question.id, { answerText, via: 'web' })
      if (result.outcome === 'won') {
        toast.success('已回复')
        setDraft({ id: '', text: '' })
      } else if (result.outcome === 'lost_race') {
        toast.warning('问题已在其他地方处理。')
      } else {
        toast.warning(result.detail || '问题已过期或无法回复。')
      }
      setItems(prev => prev.filter(entry => entry.id !== question.id))
      setEditing(false)
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  function startReply(question: MessageInteraction) {
    if (draft.id !== question.id) setDraft({ id: question.id, text: '' })
    setChoosing(false)
    setEditing(true)
  }

  if (loadError) return trigger ? trigger({ error: loadError }) : <Notice tone="error" className="work-question-error">待回复问题加载失败，{loadError}</Notice>
  const summary = trigger?.({ count: loaded ? items.length : undefined, limited,
    open: item && (() => items.length > 1 ? setChoosing(true) : startReply(item)) })
  if (!item?.projectId) return <>{summary}</>
  const context = [item.subjectName, projectNames.get(item.projectId), item.createdAt && time(item.createdAt)].filter(Boolean).join(' · ')
  return <>
    {trigger ? summary : <section className="work-question" aria-label="待你回复">
      <MessageCircleQuestion className="work-question-icon" size={18} aria-hidden="true" />
      <div className="work-question-copy">
        <span>{context}</span>
        <strong>{item.title}</strong>
      </div>
      <Button variant="primary" size="sm" onClick={() => startReply(item)}>回复</Button>
    </section>}
    {choosing && <Modal title="等你确认" close={() => setChoosing(false)} dismissOnBackdrop>
      <div className="dialog-body work-question-list">
        {items.map(question => <button type="button" key={question.id} onClick={() => startReply(question)}>
          <strong>{question.title}</strong>
          <span>{[question.subjectName, question.createdAt && time(question.createdAt)].filter(Boolean).join(' · ')}</span>
        </button>)}
      </div>
    </Modal>}
    {open && <Modal title="回复问题" close={() => setEditing(false)} preventClose={busy}>
      <form className="form work-question-form" onSubmit={event => void reply(event, item)}>
        <p className="form-description">{context}</p>
        <strong>{item.title}</strong>
        {item.summary && item.summary !== item.title && <p>{item.summary}</p>}
        {item.escalationReason && <p className="form-description">上报原因 · {item.escalationReason}</p>}
        <label>你的回复
          <textarea rows={4} value={draft.text} disabled={busy} onChange={e => setDraft({ id: item.id, text: e.target.value })} />
        </label>
        <div className="form-actions">
          <Button variant="quiet" disabled={busy} onClick={() => setEditing(false)}>稍后回复</Button>
          <Button type="submit" variant="primary" disabled={busy || !draft.text.trim()}>{busy ? '发送中…' : '发送回复'}</Button>
        </div>
      </form>
    </Modal>}
  </>
}
