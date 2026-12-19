import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import type { PlatformApi } from './api'
import type { MessageInteraction } from './message-contract'
import { useToast } from './toast'
import type { Project } from './types'
import { Button, Modal, Notice, time } from './ui'
import { errorMessage } from './use-platform'
import './work-overview-question.css'

type Props = { api: PlatformApi; active: boolean; projects: readonly Project[] }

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

function PendingQuestion({ api, ownerId, projects }: Omit<Props, 'active'> & { ownerId: string }) {
  const [items, setItems] = useState<MessageInteraction[]>([])
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ id: '', text: '' })
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects])
  const item = items.find(entry => entry.projectId && projectNames.has(entry.projectId))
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
        const result = await api.listMessageInteractions({ scope: 'project', status: 'open', limit: 200 }, signal)
        if (signal.aborted) return
        setItems(result.interactions.filter(entry => isQuestion(entry, ownerId)))
        setLoadError('')
      } catch (error) {
        if (!signal.aborted) setLoadError(errorMessage(error))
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
  }, [api, ownerId, open])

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

  if (loadError) return <Notice tone="error" className="work-question-error">待回复问题加载失败，{loadError}</Notice>
  if (!item?.projectId) return null
  const context = [item.subjectName, projectNames.get(item.projectId), item.createdAt && time(item.createdAt)].filter(Boolean).join(' · ')
  return <section className="work-question" aria-label="待你回复">
    <MessageCircleQuestion className="work-question-icon" size={18} aria-hidden="true" />
    <div className="work-question-copy">
      <span>{context}</span>
      <strong>{item.title}</strong>
    </div>
    <Button variant="primary" size="sm" onClick={() => {
      if (draft.id !== item.id) setDraft({ id: item.id, text: '' })
      setEditing(true)
    }}>回复</Button>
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
  </section>
}
