import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, PencilLine } from 'lucide-react'
import { Button, Modal, Notice } from './ui'
import './question-dialog.css'

export type QuestionItem = { question: string; options: string[]; multiple: boolean }
type Answer = { selected: number[]; text: string }
type Props = {
  questions: QuestionItem[]
  context?: ReactNode
  onClose: () => void
  onSubmit: (answers: string[][]) => Promise<boolean>
}

const recommended = /^\(Recommended\)\s*/i

export function QuestionDialog(props: Props) {
  return <QuestionForm {...props} />
}

export function QuestionForm({ questions, context, onClose, onSubmit, inline = false, collapsed = false }: Props & {
  inline?: boolean
  collapsed?: boolean
}) {
  const group = useId()
  const fields = useRef<HTMLFieldSetElement>(null)
  const focusNext = useRef(false)
  const [step, setStep] = useState(0)
  const [answers, setAnswers] = useState<Answer[]>(() => questions.map(() => ({ selected: [], text: '' })))
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const item = questions[step]
  const answer = answers[step]
  useLayoutEffect(() => {
    // An arriving question must not take focus from a message being composed.
    if (inline && !focusNext.current) return
    focusNext.current = false
    const field = fields.current
    if (!field) return
    const target = field.querySelector<HTMLInputElement>('input:checked') ?? field.querySelector<HTMLElement>('input, textarea')
      ?? field.closest('.question-inline')?.querySelector('textarea')
    target?.focus({ preventScroll: inline })
    if (inline) field.closest('.session-question-entry')?.scrollIntoView?.({ block: 'start' })
  }, [inline, step])
  if (collapsed || !item || !answer) return null
  const last = step === questions.length - 1
  const ready = Boolean(answer.selected.length || answer.text.trim())

  function change(next: Answer) {
    setAnswers(previous => previous.map((entry, index) => index === step ? next : entry))
    setError('')
  }
  function choose(index: number, checked: boolean) {
    if (!item.multiple) {
      change({ selected: [index], text: '' })
      return
    }
    const selected = checked ? [...answer.selected, index] : answer.selected.filter(id => id !== index)
    change({ ...answer, selected })
  }
  function navigate(index: number) {
    focusNext.current = true
    setStep(index)
    setError('')
  }
  async function proceed() {
    if (!ready || submitting) return
    if (!last) {
      navigate(step + 1)
      return
    }
    const result = answers.map(({ selected, text }, index) => {
      const values = questions[index].options.filter((_, id) => selected.includes(id))
      if (text.trim()) values.push(text.trim())
      return values
    })
    setSubmitting(true)
    setError('')
    let sent: boolean
    try {
      sent = await onSubmit(result)
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : '提交失败，请稍后重试。')
      return
    } finally {
      setSubmitting(false)
    }
    if (sent) onClose()
    else setError('提交失败，请确认问题仍然有效后重试。')
  }

  const title = questions.length > 1 ? `问题 ${step + 1} / ${questions.length}` : '请回答'
  const freeText = (
    <textarea key={step} disabled={submitting} rows={item.options.length ? 1 : 3} aria-label="自定义回答" aria-describedby={group} maxLength={2000}
      data-modal-autofocus={!inline && !item.options.length ? true : undefined}
      placeholder={!item.options.length ? '输入回答' : item.multiple ? '补充其他回答…' : '或输入其他回答…'}
      value={answer.text} onChange={event => {
        const text = event.target.value
        change({ selected: !item.multiple && text.trim() ? [] : answer.selected, text })
      }} />
  )
  const actions = (
    <>
      {step > 0 && <Button size="sm" variant="quiet" disabled={submitting} onClick={() => navigate(step - 1)}>
        <ChevronLeft size={14} aria-hidden="true" />上一题
      </Button>}
      <Button size="sm" variant="primary" disabled={!ready || submitting} onClick={() => void proceed()}>
        {submitting ? '提交中…' : last ? '提交回答' : '下一题'}
        {!last && <ChevronRight size={14} aria-hidden="true" />}
      </Button>
    </>
  )
  const controls = (
    <>
      <fieldset key={step} ref={fields} disabled={submitting} aria-labelledby={inline ? group : undefined}>
        {!inline && <legend id={group}>{item.question}</legend>}
        {item.options.length > 0 && <div className="question-options">
          {item.options.map((option, index) => {
            const label = option.replace(recommended, '') || option
            return (
              <label className="question-option" key={index}>
                <input type={item.multiple ? 'checkbox' : 'radio'} name={group}
                  checked={answer.selected.includes(index)} onChange={event => choose(index, event.target.checked)}
                  data-modal-autofocus={!inline && index === 0 ? true : undefined} />
                <span>{label}{label !== option && <span className="question-recommended">推荐</span>}</span>
              </label>
            )
          })}
        </div>}
        {!inline && freeText}
      </fieldset>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="dialog-actions">
        {inline && <div className="question-inline-answer">
          <PencilLine size={15} aria-hidden="true" />
          {freeText}
        </div>}
        {!inline && item.multiple && <span className="field-hint dialog-actions-start">可多选</span>}
        {inline ? <div className="question-inline-actions">{actions}</div> : actions}
      </div>
    </>
  )

  if (inline) {
    return <section className="question-inline" aria-label="回答问题" onKeyDown={event => {
      if (event.key === 'Escape' && !submitting && !event.nativeEvent.isComposing) {
        event.stopPropagation()
        onClose()
      }
    }}>
      <div className="question-inline-header">
        <div className="question-inline-heading">
          <h3 id={group}>{item.question}</h3>
          {questions.length > 1 && <span className="question-progress">{step + 1} / {questions.length}</span>}
          {item.multiple && <span className="question-progress">多选</span>}
        </div>
        {context}
        <Button size="sm" variant="quiet" aria-label="收起问题" disabled={submitting} onClick={onClose}>
          收起
        </Button>
      </div>
      {controls}
    </section>
  }
  return (
    <Modal title={title} className="question-dialog" close={onClose} preventClose={submitting}>
      <div className="dialog-body">{context}{controls}</div>
    </Modal>
  )
}
