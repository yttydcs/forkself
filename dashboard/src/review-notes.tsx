import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Dispatch, FormEvent, KeyboardEvent, ReactNode, SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUp, Check, CornerDownLeft, FileText, MessageSquareText, PencilLine, RefreshCw, RotateCcw, Trash2, X,
} from 'lucide-react'
import { ApiError, type PlatformApi } from './api'
import type { ReviewData, ReviewNote, ReviewRegion, ReviewTarget } from './attachment-review-contract'
import { deliveredPreview } from './attachment-preview'
import { documentLocation, elementLabel, reviewLocation, type ReviewCitation } from './review-citation'
import { ReviewSelection } from './review-selection'
import type { PreviewSelection } from './web-preview'
import type { PreviewView } from './preview-views'
import { Button, ConfirmDialog, Notice, SegmentedControl } from './ui'
import { errorMessage } from './use-platform'
import { useReviewCallout, type Bounds } from './review-callout'
import './review-bar.css'

type Anchor = { region?: ReviewRegion; quote?: string; bounds?: Bounds }
export type NoteView = 'single' | 'list' | Anchor | null
type Filter = 'unresolved' | 'all' | 'resolved'

type Props = {
  api: PlatformApi
  target: ReviewTarget
  data: ReviewData
  writable: boolean
  selection?: string
  select: (id: string) => void
  view: NoteView
  setView: Dispatch<SetStateAction<NoteView>>
  locate: (region?: ReviewRegion) => void
  selectedId?: string
  active?: PreviewView
  webSelection: PreviewSelection | null
  clearWeb: () => void
  placing: boolean
  toggleMode: () => void
  canLocate: boolean
  save: (note: ReviewNote, previous?: ReviewNote) => void
  remove: (id: string) => void
  fail: (error: unknown) => void
  onDraft?: (entries: ReviewCitation[]) => void
  refresh: () => void
  snapshotButton?: ReactNode
}

const filters = [
  { value: 'all', label: '全部' },
  { value: 'unresolved', label: '未解决' },
  { value: 'resolved', label: '已解决' },
] as const

function formatNoteTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function formatFullTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return date.toLocaleString()
}

export type NoteAction = 'edit' | 'delete'
type NoteButtonsProps = {
  note: Pick<ReviewNote, 'text' | 'author' | 'resolved' | 'canEdit'>
  disabled?: boolean
  onReference?: () => void
  onResolve?: () => void
}
type NoteMutations = {
  onEdit: (text: string, expectedText: string) => Promise<void>
  onDelete: (expectedText: string) => Promise<void>
  refresh: () => void
}

export function NoteBody({ note, number, wholeFile }: { note: ReviewNote; number: number; wholeFile?: string }) {
  const region = note.region
  const doc = region?.document
  const location = region?.element ? elementLabel(region.element)
    : doc ? documentLocation(doc) + ('excerpt' in doc && doc.excerpt ? ' · ' + doc.excerpt : '')
      : !region && !note.quote ? wholeFile : undefined
  return <>
    <span className="review-bar-byline">
      <b className="review-bar-index">{number}</b>
      <strong className="review-bar-author-name" title={note.author}>{note.author}</strong>
      {location && <span className="review-bar-location" title={region?.element ? reviewLocation(region) : location}>
        {location}
      </span>}
      {note.resolved
        ? <span className="review-bar-resolved-tag">已解决</span>
        : <time dateTime={note.createdAt} title={formatFullTime(note.createdAt)}>{formatNoteTime(note.createdAt)}</time>}
    </span>
    <span className="review-bar-message">{note.text}</span>
    {note.quote && <span className="review-bar-quote" title={note.quote}>{note.quote}</span>}
  </>
}

export function NoteButtons({ note, disabled, onReference, onResolve, open }: NoteButtonsProps & { open: (action: NoteAction) => void }) {
  return (
    <div className="review-bar-note-actions">
      {onReference && <Button size="sm" variant="quiet" disabled={disabled} onClick={onReference}
        title="引用到会话" aria-label="引用到会话">
        <CornerDownLeft size={14} aria-hidden />引用
      </Button>}
      {onResolve && <Button variant="quiet" size="sm" disabled={disabled} onClick={onResolve}>
        {note.resolved ? <><RotateCcw size={14} aria-hidden />重开</> : <><Check size={14} aria-hidden />解决</>}
      </Button>}
      <div className="review-bar-manage">
        {note.canEdit === true && <Button variant="quiet" size="sm" aria-label="编辑标注" title="编辑标注"
          aria-haspopup="dialog" disabled={disabled} onClick={() => open('edit')}>
          <PencilLine size={14} aria-hidden />
        </Button>}
        <Button variant="quiet" size="sm" aria-label="删除标注" title="删除标注" className="review-bar-delete"
          aria-haspopup="dialog" disabled={disabled} onClick={() => open('delete')}>
          <Trash2 size={14} aria-hidden />
        </Button>
      </div>
    </div>
  )
}

export function NoteDialog({ note, editing, missing, close, onEdit, onDelete, refresh }: NoteMutations & {
  note: NoteButtonsProps['note']
  editing: boolean
  missing?: boolean
  close: () => void
}) {
  // Pin the original body across polls so a refresh cannot silently rebase a pending edit or deletion.
  const [expectedText, setExpectedText] = useState(note.text)
  const [text, setText] = useState(note.text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const composing = useRef(false)
  const stale = note.text !== expectedText
  const trimmed = text.trim()
  const tooLong = Array.from(trimmed).length > 2000
  const problem = missing ? (editing ? '标注已被删除。你仍可复制下面的草稿。' : '标注已被删除。')
    : stale ? '标注已被修改，请先核对最新内容。' : editing && note.canEdit !== true ? '你已无权编辑这条标注。' : ''
  const blocked = !!problem || (editing && (!trimmed || trimmed === expectedText || tooLong))

  async function submit() {
    if (busy || blocked) return
    setBusy(true)
    setError('')
    try {
      if (editing) await onEdit(trimmed, expectedText)
      else await onDelete(expectedText)
      close()
    } catch (err) {
      setError(errorMessage(err))
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return createPortal(<ConfirmDialog title={editing ? '编辑标注' : '删除这条标注？'} variant={editing ? 'primary' : 'danger'}
    confirmLabel={editing ? '保存修改' : '确认删除'} busyLabel={editing ? '正在保存…' : '正在删除…'}
    busy={busy} disabled={blocked} onCancel={close} onConfirm={submit}
    error={problem || error}>
    {!missing && (!editing || stale) && <div className="review-note-excerpt">
      <strong>{note.author}</strong>
      <p>{note.text}</p>
    </div>}
    {editing ? <>
      {!missing && stale && note.canEdit === true && <Button size="sm" disabled={busy} onClick={() => {
        setExpectedText(note.text)
        setError('')
      }}>已核对，保留草稿继续编辑</Button>}
      <textarea data-modal-autofocus aria-label="标注内容" rows={5} value={text} disabled={busy} readOnly={missing}
        onChange={event => setText(event.target.value)}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing ||
            composing.current || event.keyCode === 229) return
          event.preventDefault()
          void submit()
        }} />
      {tooLong && <Notice tone="error">标注内容最多 2000 字。</Notice>}
    </> : !missing && <p>{stale ? '请取消后重新选择要删除的标注。' : '删除后无法恢复。已发送的消息和已分享的快照将保留原文。'}</p>}
  </ConfirmDialog>, document.body)
}

export function ReviewNotes({
  api, target, data, writable, selection, select, view, setView, locate, selectedId, active, webSelection, clearWeb,
  placing, toggleMode, canLocate, save, remove, fail, onDraft, refresh, snapshotButton,
}: Props) {
  const owner = 'sessionId' in target
  const anonymous = !owner && !target.token.startsWith('arptok_')
  const kind = deliveredPreview(data.file)
  const viewId = active?.id
  const canQuote = active?.quote
  const placeHint = active?.location === 'surface' ? '点击模型表面' : active?.location === 'cell' ? '点击要标注的单元格'
    : active?.location === 'block' ? '点击要标注的段落或表格' : active?.location === 'line' ? '点选要标注的行'
      : canLocate ? '点击或拖动框选' : '标注整份文件'

  const [author, setAuthor] = useState('')
  const [draft, setDraft] = useState<{ anchor: Anchor; text: string }>()
  // Keep the editor alive if a poll removes its row or moves it out of the current filter.
  const [action, setAction] = useState<{ note: ReviewNote; type: NoteAction }>()
  const currentNote = action && data.notes.find(item => item.id === action.note.id)
  const [filter, setFilter] = useState<Filter>('unresolved')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const listId = useId()
  const barRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const authorField = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composingRef = useRef(false)

  const unresolved = data.notes.reduce((count, note) => count + Number(!note.resolved), 0)
  const single = view === 'single'
  const listOpen = view === 'list'
  const anchor = writable && typeof view === 'object' ? view : null
  const open = single || listOpen || !!anchor
  const region = anchor?.region
  const quote = anchor?.quote
  // A suspended comment belongs to its original location, even when the next click starts another note.
  const text = draft?.anchor === anchor ? draft.text : ''
  const canSubmit = !!anchor && !busy && !!text.trim() && (!anonymous || !!author.trim())
  useReviewCallout(popoverRef, open, selectedId, anchor?.bounds)

  useEffect(() => {
    if (!saved) return
    const timeout = window.setTimeout(() => setSaved(false), 1800)
    return () => window.clearTimeout(timeout)
  }, [saved])

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Element && (event.target.closest('dialog') ||
        (barRef.current?.closest('.review-host')?.contains(event.target) && event.target.closest('[data-note-id]')))) return
      if (event.target instanceof Node && !barRef.current?.contains(event.target)) setView(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [open, setView])

  useEffect(() => {
    if (!listOpen || !selection) return
    list.current?.querySelector('.is-selected')?.scrollIntoView?.({ block: 'nearest' })
  }, [listOpen, selection, data.notes.length, filter])

  useLayoutEffect(() => {
    if (anchor && !busy) field.current?.focus({ preventScroll: true })
    if (single) popoverRef.current?.focus({ preventScroll: true })
    composingRef.current = false
  }, [anchor, busy, single, selection])

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = ''
    if (el.scrollHeight > 0) {
      const borderY = el.offsetHeight - el.clientHeight
      el.style.height = `${Math.min(el.scrollHeight + borderY, 96)}px`
    }
  }, [text, anchor])

  function isImeEvent(e: KeyboardEvent) {
    return e.nativeEvent.isComposing || composingRef.current || e.key === 'Process' || e.keyCode === 229
  }

  function dismiss() {
    if (draft?.anchor === anchor) setDraft(undefined)
    setView(null)
    const trigger = listOpen || !writable ? '.review-bar-toggle' : '.review-bar-mark'
    barRef.current?.querySelector<HTMLButtonElement>(trigger)?.focus({ preventScroll: true })
  }

  function reference(entries: ReviewCitation[]) {
    if (!owner || !onDraft) return
    try {
      onDraft(entries)
      setError('')
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  async function mutate(note?: ReviewNote) {
    if (busy || (note ? !owner : !canSubmit)) return
    setBusy(true)
    setError('')
    const editor = field.current
    try {
      if (note && owner) {
        save(await api.resolveReviewNote(target, note.id, !note.resolved), note)
      } else {
        const added = await api.addReviewNote(target, {
          text: text.trim(),
          ...(anonymous && { author: author.trim() }),
          ...(region && { region }),
          ...(quote && { quote }),
        })
        save(added)
        setDraft(prev => prev?.anchor === anchor ? undefined : prev)
        setView(current => current === anchor ? null : current)
        if (editor && editor === field.current) {
          barRef.current?.querySelector<HTMLButtonElement>('.review-bar-mark')?.focus({ preventScroll: true })
          setSaved(true)
        }
      }
    } catch (err) {
      if (note && err instanceof ApiError && err.status === 404) {
        setError('这条标注已不存在。')
        refresh()
      } else fail(err)
    } finally {
      setBusy(false)
    }
  }

  function submit() {
    if (canSubmit) {
      void mutate()
    } else if (anonymous && !author.trim() && text.trim()) {
      authorField.current?.focus()
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!composingRef.current) submit()
  }

  function handleTextareaKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey) return
    if (isImeEvent(e)) return
    e.preventDefault()
    submit()
  }

  function handleAuthorKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    if (isImeEvent(e)) return
    if (!text.trim()) {
      e.preventDefault()
      field.current?.focus()
    }
  }

  const notes = (single || listOpen) && data.notes.flatMap((note, index) => {
    if (single ? note.id !== selection : filter !== 'all' && note.resolved !== (filter === 'resolved')) return []
    return [{ note, number: index + 1 }]
  })
  return (
    <div ref={barRef} className={'review-bar' + (placing ? ' is-placing' : '')} role="region" aria-label="文件标注">
      {writable && <Button variant="quiet" size="sm" className="review-bar-mark"
        aria-label={placing ? '退出标注模式' : '开启标注模式'}
        title={placing ? '退出标注模式（Esc）' : placeHint + '（C）'}
        aria-keyshortcuts="C" aria-pressed={placing}
        onClick={toggleMode}>
        <PencilLine size={15} aria-hidden />
        <span className="review-bar-btn-label">{placing ? '标注中' : '标注'}</span>
      </Button>}
      <Button variant="quiet" size="sm" className="review-bar-toggle"
        aria-label={unresolved ? `标注列表（${unresolved} 条未解决）` : '标注列表'}
        title={listOpen ? '收起标注列表' : '标注列表'}
        aria-expanded={listOpen} aria-controls={listOpen ? listId : undefined}
        onClick={() => {
          setFilter('unresolved')
          setError('')
          clearWeb()
          setView(listOpen ? null : 'list')
        }}>
        <MessageSquareText size={15} aria-hidden />
        <span className="review-bar-btn-label">标注列表</span>
        {unresolved > 0 && <span className="review-bar-count">{unresolved}</span>}
      </Button>
      {writable && canQuote && !(canLocate && placing) && !open &&
        <ReviewSelection key={viewId} web={viewId === 'web' ? webSelection : undefined}
          clearWeb={clearWeb} annotate={(quote, bounds) => setView({ quote, bounds })} />}
      {saved && !open && <span className="review-saved" role="status">已添加标注</span>}
      {open && <div ref={popoverRef} id={listId} tabIndex={single ? -1 : undefined}
        className={'review-dock review-bar-popover' + (single ? ' is-single' : anchor ? ' is-editing' : '')}
        role={anchor ? 'dialog' : 'region'} aria-label={anchor ? '编辑标注' : single ? '当前标注' : '标注列表'}>
        <div className="review-bar-popover-head">
          {listOpen && <>
            <SegmentedControl ariaLabel="筛选标注" className="review-bar-filter"
              size="sm" options={filters} value={filter} onChange={setFilter} />
            <Button variant="quiet" size="sm" className="review-bar-icon-btn"
              aria-label="刷新标注" title="刷新标注" onClick={refresh}>
              <RefreshCw size={14} aria-hidden />
            </Button>
          </>}
          {anchor && <>
            <strong title={region && reviewLocation(region)}>
              {region?.element ? elementLabel(region.element)
                : region?.document ? documentLocation(region.document)
                : region ? region.width ? '框选区域' : '已定位' : quote ? '选中文字' : '整份文件'}
            </strong>
            {(region || quote) && <Button variant="quiet" size="sm" disabled={busy}
              onClick={() => {
                const whole = {}
                if (text) setDraft({ anchor: whole, text })
                setView(whole)
              }}>改为整份文件</Button>}
          </>}
          <Button variant="quiet" size="sm" className="review-bar-icon-btn" disabled={!!anchor && busy}
            aria-label={anchor ? '取消标注' : single ? '收起当前标注' : '收起标注列表'}
            title={anchor ? '取消标注' : '收起'} onClick={dismiss}>
            <X size={15} aria-hidden />
          </Button>
        </div>
        {error && !anchor && <Notice tone="error" className="review-bar-error">{error}</Notice>}
        {notes && <div className="review-bar-list" ref={list}>
          {!notes.length && <div className="review-bar-empty">
            <strong>{!data.notes.length ? '还没有标注' : filter === 'resolved' ? '还没有已解决的标注' : '没有未解决的标注'}</strong>
            {writable && !data.notes.length && <span>{canLocate ? '开启标注模式后，' + placeHint + '。' : '点击「标注」写下对这份文件的意见。'}</span>}
          </div>}
          {notes.map(({ note, number }) => {
            const body = <NoteBody note={note} number={number}
              wholeFile={kind === 'image' ? '整张图' : kind === 'model' ? '整个模型' : '整份文件'} />
            return <article key={note.id} className={'review-bar-note'
              + (selection === note.id ? ' is-selected' : '') + (note.resolved ? ' is-resolved' : '')}>
              {single ? <div className="review-bar-note-main">{body}</div> :
                <button type="button" className="review-bar-note-main" aria-pressed={selection === note.id}
                  onClick={() => select(note.id)}>
                  {body}
                </button>}
              {owner && writable && <NoteButtons note={note} disabled={busy}
                onReference={onDraft && (() => reference([{ file: data.file, note, number }]))}
                onResolve={() => void mutate(note)} open={type => setAction({ note, type })} />}
            </article>
          })}
        </div>}
        {listOpen && writable && <div className="review-bar-tools">
          {draft?.text.trim() && <Button size="sm" variant="quiet"
            onClick={() => { locate(draft.anchor.region); setView(draft.anchor) }}>
            <PencilLine size={14} aria-hidden />继续编辑草稿
          </Button>}
          <Button size="sm" variant="quiet" onClick={() => setView({})}>
            <FileText size={14} aria-hidden />标注整份文件
          </Button>
          {snapshotButton}
          {owner && onDraft && unresolved > 0 && filter !== 'resolved' &&
            <Button variant="quiet" size="sm" className="review-bar-reference-all" disabled={busy}
              onClick={() => reference(data.notes.flatMap((note, index) =>
                note.resolved ? [] : [{ file: data.file, note, number: index + 1 }]))}>
              <CornerDownLeft size={14} aria-hidden />引用未解决标注
            </Button>}
        </div>}
        {anchor && <form className="review-bar-main" onSubmit={handleSubmit}>
          {quote && <div className="review-bar-quote" title={quote}>{quote}</div>}
          <div className="review-bar-composer">
            {anonymous && (
              <input
                ref={authorField}
                className="review-bar-author"
                aria-label="访客昵称"
                required
                placeholder="昵称"
                maxLength={40}
                disabled={busy}
                value={author}
                onChange={e => setAuthor(e.target.value)}
                onCompositionStart={() => { composingRef.current = true }}
                onCompositionEnd={() => { composingRef.current = false }}
                onKeyDown={handleAuthorKeyDown}
              />
            )}

            <textarea
              ref={field}
              className="review-bar-input"
              rows={1}
              maxLength={2000}
              aria-label="标注内容"
              disabled={busy}
              placeholder={region ? '描述这处修改…' : '写下意见…'}
              value={text}
              onChange={e => setDraft({ anchor, text: e.target.value })}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={handleTextareaKeyDown}
            />

            <Button
              type="submit"
              variant="primary"
              size="sm"
              className="review-bar-send"
              aria-label="添加标注"
              title="添加标注（Enter 提交，Shift+Enter 换行）"
              disabled={!canSubmit}
            >
              <ArrowUp size={16} strokeWidth={2.2} aria-hidden />
            </Button>
          </div>
        </form>}
      </div>}
      {owner && writable && action && <NoteDialog note={currentNote ?? action.note} editing={action.type === 'edit'} missing={!currentNote}
        close={() => setAction(undefined)} refresh={refresh}
        onEdit={async (text, expected) => save(await api.editReviewNote(target, action.note.id, text, expected), currentNote)}
        onDelete={async expected => {
          await api.deleteReviewNote(target, action.note.id, expected)
          remove(action.note.id)
        }} />}
    </div>
  )
}
