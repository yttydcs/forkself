import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquareText } from 'lucide-react'
import type { PlatformApi } from './api'
import type { ReplyReviewNote } from './reply-review-contract'
import { createDirectReplyQuoteCitation, type ReplyReviewCitation } from './review-citation'
import { NoteBody, NoteButtons, NoteDialog, type NoteAction } from './review-notes'
import { ReviewSelection } from './review-selection'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'
import './reply-reviews.css'

export type ReplyReviewActions = {
  onNotesChange: (notes: readonly ReplyReviewNote[]) => void
  onDraft: (entry: ReplyReviewCitation) => void
}

type Props = {
  api: PlatformApi
  sessionId: string
  stage: RefObject<HTMLElement | null>
  actions: ReplyReviewActions
  onJump: (sequence: number) => void
}

type Selection = { sequence: number; quote: string }

export function ReplyReviews({ api, sessionId, stage, actions, onJump }: Props) {
  const [action, setAction] = useState<{ note: ReplyReviewNote; type: NoteAction }>()
  const [panel, setPanel] = useState<Selection | 'list'>()
  const [notes, setNotes] = useState<ReplyReviewNote[]>()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => request.current?.abort(), [])

  function update(next: ReplyReviewNote[]) {
    setNotes(next)
    actions.onNotesChange(next)
  }

  function close() {
    request.current?.abort()
    setAction(undefined)
    setPanel(undefined)
    setDraft('')
    setError('')
    setBusy(false)
  }

  async function load(next: Selection | 'list') {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPanel(next)
    setBusy(true)
    setError('')
    try {
      const result = await api.replyNotes(sessionId, controller.signal)
      if (!controller.signal.aborted) update(result)
    } catch (err) {
      if (!controller.signal.aborted) setError(errorMessage(err))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  function reference(note: ReplyReviewNote, number: number) {
    actions.onDraft({ note, number })
    close()
  }

  const currentNote = action && notes?.find(note => note.id === action.note.id)
  const trimmed = draft.trim()
  const tooLong = trimmed.length > 4000 || Array.from(trimmed).length > 2000
  const canSave = !busy && notes && trimmed && !tooLong

  async function create(cite: boolean) {
    if (!panel || panel === 'list' || !canSave || !notes) return
    setBusy(true)
    setError('')
    const signal = request.current?.signal
    try {
      const note = await api.createReplyNote(sessionId, panel.sequence, { quote: panel.quote, text: trimmed }, signal)
      if (signal?.aborted) return
      update([...notes, note])
      if (cite) reference(note, notes.length + 1)
      else close()
    } catch (err) {
      if (!signal?.aborted) setError(errorMessage(err))
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }

  function replace(note: ReplyReviewNote) {
    if (notes) update(notes.map(old => old.id === note.id ? note : old))
  }

  async function resolve(note: ReplyReviewNote) {
    setBusy(true)
    setError('')
    try {
      replace(await api.resolveReplyNote(sessionId, note.sequence, note.id, !note.resolved))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button variant="quiet" aria-label="回复标注" title="回复标注" onClick={() => {
      setNotes(undefined)
      void load('list')
    }}><MessageSquareText size={15} aria-hidden /><span>回复标注</span></Button>
    {!panel && createPortal(<div className="reply-selection-origin">
      <ReviewSelection replyStage={stage} clearWeb={() => {}}
        quote={(quoteText, sequence) => {
          if (!sequence) return
          actions.onDraft(createDirectReplyQuoteCitation(sequence, quoteText))
          const composerInput = stage.current?.parentElement?.querySelector<HTMLTextAreaElement>('.composer-input')
          if (composerInput && !composerInput.disabled) {
            requestAnimationFrame(() => composerInput.focus({ preventScroll: true }))
          }
        }}
        annotate={(quote, _bounds, sequence) => {
          if (!sequence) return
          setNotes(undefined)
          void load({ quote, sequence })
        }} />
    </div>, document.body)}
    {panel && createPortal(<Modal title={panel === 'list' ? '回复标注' : '标注 AI 回复'}
      close={close} preventClose={busy && !!notes} className="reply-reviews">
      <div className="dialog-body">
        {error && <Notice tone="error">{error}
          {!notes && <Button variant="quiet" onClick={() => void load(panel)}>重试</Button>}
        </Notice>}
        {panel === 'list' ? <>
          {busy && !notes && <span role="status">正在加载标注…</span>}
          {notes?.length === 0 && <div className="review-bar-empty">选中一段 AI 回复，点击「标注」后就能在这里查看。</div>}
          <div className="review-bar-list">
            {notes?.map((note, index) => <article key={note.id} className={'review-bar-note' + (note.resolved ? ' is-resolved' : '')}>
              <button type="button" className="review-bar-note-main" title="定位原回复"
                onClick={() => { close(); onJump(note.sequence) }}>
                <NoteBody note={note} number={index + 1} />
              </button>
              <NoteButtons note={note} disabled={busy} open={type => setAction({ note, type })}
                onReference={() => reference(note, index + 1)}
                onResolve={() => void resolve(note)} />
            </article>)}
          </div>
        </> : <>
          <blockquote className="review-bar-quote">{panel.quote}</blockquote>
          <textarea data-modal-autofocus rows={4} aria-label="标注内容" placeholder="写下想法…" value={draft}
            onChange={event => setDraft(event.target.value)} disabled={busy && !!notes} />
          {tooLong && <Notice tone="error">标注内容最多 2000 字。</Notice>}
          <div className="dialog-actions">
            <Button variant="quiet" disabled={!canSave} onClick={() => void create(false)}>仅保存</Button>
            <Button variant="primary" disabled={!canSave} onClick={() => void create(true)}>保存并引用</Button>
          </div>
        </>}
      </div>
    </Modal>, document.body)}
    {notes && action && <NoteDialog note={currentNote ?? action.note} missing={!currentNote} editing={action.type === 'edit'}
      close={() => setAction(undefined)} refresh={() => void load('list')}
      onEdit={async (text, expected) => replace(await api.editReplyNote(sessionId, action.note.sequence, action.note.id, text, expected))}
      onDelete={async expected => {
        await api.deleteReplyNote(sessionId, action.note.sequence, action.note.id, expected)
        update(notes.filter(item => item.id !== action.note.id))
      }} />}
  </>
}
