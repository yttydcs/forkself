import { useEffect, useState } from 'react'
import type { PlatformApi } from './api'
import type { InteractionOption, MessageInteraction } from './message-contract'
import { QuestionForm, type QuestionItem } from './question-dialog'
import { QuestionTime } from './question-time'
import { configurationOptions, formatQuestionReply, isQuestion, parseQuestions } from './session-question'
import { useToast } from './toast'
import { Button, Notice } from './ui'
import { errorMessage } from './use-platform'
import './session-question-card.css'

type Prompt = { item: MessageInteraction } & (
  { kind: 'configuration'; options: InteractionOption[] } | { kind: 'question'; questions: QuestionItem[] }
)

function promptFor(item: MessageInteraction, owner: string): Prompt | undefined {
  const options = configurationOptions(item, owner)
  if (options) return { item, kind: 'configuration', options }
  if (!isQuestion(item, owner)) return
  const questions = item.harnessQuestion ? parseQuestions(item.details) :
    [{ question: item.summary || item.title, options: [], multiple: false }]
  if (questions) return { item, kind: 'question', questions }
}

function ConfigurationDecision({ item, options, collapsed, onClose, onSubmit }: {
  item: MessageInteraction
  options: InteractionOption[]
  collapsed: boolean
  onClose: () => void
  onSubmit: (optionId: string) => Promise<boolean>
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  if (collapsed) return null
  const reason = item.details.reason
  async function decide(optionId: string) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      if (await onSubmit(optionId)) onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }
  return <section className="question-inline" aria-label="配置授权" onKeyDown={event => {
    if (event.key === 'Escape' && !pending && !event.nativeEvent.isComposing) {
      event.stopPropagation()
      onClose()
    }
  }}>
    <div className="question-inline-header">
      <div className="question-inline-heading"><h3>{item.title}</h3></div>
      <QuestionTime item={item} />
      <Button size="sm" variant="quiet" aria-label="收起授权申请" disabled={pending} onClick={onClose}>收起</Button>
    </div>
    <div className="session-configuration-details">
      <p>{item.summary}</p>
      {typeof reason === 'string' && reason.trim() && <p>会话说明 · <bdi>{reason}</bdi></p>}
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    <div className="dialog-actions">
      {options.map(option => <Button key={option.id} variant={option.id === 'allow' ? 'primary' : 'default'}
        disabled={pending} onClick={() => void decide(option.id)}>{option.name}</Button>)}
    </div>
  </section>
}

type Props = { api: PlatformApi; sessionId: string; focused: boolean }

export function SessionQuestionCard({ api, sessionId, focused }: Props) {
  const toast = useToast()
  const owner = api.currentUser?.id
  const [items, setItems] = useState<Prompt[]>([])
  const [editing, setEditing] = useState<string>()
  const [dismissed, setDismissed] = useState<string[]>([])
  useEffect(() => {
    if (!owner || api.hasLegacyCredential) return
    let request: AbortController | undefined
    async function refresh() {
      if (document.hidden || !owner) return
      request?.abort()
      const current = request = new AbortController()
      try {
        const result = await api.listMessageInteractions({ status: 'open', questionsOnly: true, sessionId, limit: 200 }, current.signal)
        if (current.signal.aborted) return
        const pending: Prompt[] = []
        for (const item of result.interactions) {
          if (item.subjectId !== sessionId) continue
          const prompt = promptFor(item, owner)
          if (prompt) pending.push(prompt)
        }
        setItems(pending)
        setEditing(id => pending.some(({ item }) => item.id === id) ? id : undefined)
        setDismissed(ids => ids.filter(id => pending.some(({ item }) => item.id === id)))
      } catch (error) {
        if (!current.signal.aborted) toast.warning('提问加载失败。' + errorMessage(error), { id: 'question-' + sessionId })
      }
    }
    void refresh()
    window.addEventListener('forkself:questions-changed', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      request?.abort()
      window.removeEventListener('forkself:questions-changed', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api, sessionId, owner, toast])

  const next = items.find(({ item }) => item.caseStage === 'human' && !dismissed.includes(item.id))?.item
  useEffect(() => {
    if (!focused || editing || !next || document.hidden) return
    setEditing(next.id)
  }, [focused, editing, next])

  async function submit(current: MessageInteraction, input: { answerText: string } | { optionId: string }) {
    if (!owner || owner !== api.currentUser?.id || api.hasLegacyCredential || current.subjectId !== sessionId) return false
    let success = '已回复'
    if ('optionId' in input) {
      const option = configurationOptions(current, owner)?.find(entry => entry.id === input.optionId)
      if (!option) throw new Error('授权申请已失效，请刷新后查看。')
      success = '已提交「' + option.name + '」'
    } else if (!isQuestion(current, owner)) return false
    const result = await api.respondMessageInteraction(current.id, { ...input, via: 'web' })
    if (result.outcome === 'invalid') throw new Error(result.detail || '请检查提交内容。')
    if (result.outcome === 'won') toast.success(success)
    else if (result.outcome === 'lost_race') toast.warning('请求已在其他地方处理。')
    else toast.warning(result.detail || '请求已过期或无法处理。')
    setItems(previous => previous.filter(({ item }) => item.id !== current.id))
    window.dispatchEvent(new Event('forkself:questions-changed'))
    return true
  }

  if (!items.length || !owner || api.hasLegacyCredential) return null
  return <div className="session-questions">
    {items.map(prompt => {
      const { item } = prompt
      if (item.ownerId !== owner || item.subjectId !== sessionId) return null
      const collapsed = editing !== item.id
      function close() {
        setDismissed(ids => ids.includes(item.id) ? ids : [...ids, item.id])
        setEditing(id => id === item.id ? undefined : id)
      }
      return <div className="session-question-entry" key={item.id}>
        {collapsed && <div className="session-question">
          <strong>{prompt.kind === 'configuration' ? item.title : prompt.questions[0].question}</strong>
          <QuestionTime item={item} />
          <Button size="sm" variant="quiet" onClick={() => setEditing(item.id)}>
            {prompt.kind === 'configuration' ? '查看申请' : item.caseStage === 'human' ? '回答问题' : '我来回答'}
          </Button>
        </div>}
        {prompt.kind === 'configuration'
          ? <ConfigurationDecision item={item} options={prompt.options} collapsed={collapsed} onClose={close}
            onSubmit={optionId => submit(item, { optionId })} />
          : <QuestionForm inline collapsed={collapsed} questions={prompt.questions} context={<QuestionTime item={item} />}
            onClose={close} onSubmit={answers => submit(item, {
              answerText: item.harnessQuestion ? formatQuestionReply(prompt.questions, answers) : answers[0][0].trim(),
            })} />}
      </div>
    })}
  </div>
}
