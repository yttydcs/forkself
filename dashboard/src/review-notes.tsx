import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { Dispatch, FormEvent, KeyboardEvent, ReactNode, SetStateAction } from 'react'
import {
  ArrowUp, Check, CornerDownLeft, FileText, MessageSquareText, PencilLine, RefreshCw, RotateCcw, X,
} from 'lucide-react'
import type { PlatformApi } from './api'
import type { ReviewData, ReviewNote, ReviewRegion, ReviewTarget } from './attachment-review-contract'
import { deliveredPreview } from './attachment-preview'
import { documentLocation, reviewLocation, type ReviewCitation } from './review-citation'
import { ReviewSelection } from './review-selection'
import type { PreviewSelection } from './web-preview'
import type { PreviewView } from './preview-views'
import { Button, Notice, SegmentedControl } from './ui'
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
  save: (note: ReviewNote) => void
  fail: (error: unknown) => void
  onDraft?: (entries: ReviewCitation[]) => void
  refresh: () => void
  snapshotButton?: ReactNode
}

const filters = [
  { value: 'unresolved', label: '未解决' },
  { value: 'all', label: '全部' },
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

export function ReviewNotes({
  api, target, data, selection, select, view, setView, locate, selectedId, active, webSelection, clearWeb,
  placing, toggleMode, canLocate, save, fail, onDraft, refresh, snapshotButton,
}: Props) {
  const owner = 'sessionId' in target
  const anonymous = !owner && !target.token.startsWith('arptok_')
  const writable = owner || data.permission === 'comment'
  const kind = deliveredPreview(data.file)
  const viewId = active?.id
  const canQuote = active?.quote
  const placeHint = active?.location === 'surface' ? '点击模型表面' : active?.location === 'cell' ? '点击要标注的单元格'
    : active?.location === 'block' ? '点击要标注的段落或表格' : active?.location === 'line' ? '点选要标注的行'
      : canLocate ? '点击或拖动框选' : '标注整份文件'

  const [author, setAuthor] = useState('')
  const [draft, setDraft] = useState<{ anchor: Anchor; text: string }>()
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
        save(await api.resolveReviewNote(target, note.id, !note.resolved))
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
      fail(err)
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
            <strong>标注列表</strong>
            {owner && onDraft && unresolved > 0 &&
              <Button variant="quiet" size="sm" className="review-bar-reference-all" disabled={busy}
                onClick={() => reference(data.notes.flatMap((note, index) =>
                  note.resolved ? [] : [{ file: data.file, note, number: index + 1 }]))}>
                引用未解决标注
              </Button>}
            <Button variant="quiet" size="sm" className="review-bar-icon-btn"
              aria-label="刷新标注" title="刷新标注" onClick={refresh}>
              <RefreshCw size={14} aria-hidden />
            </Button>
          </>}
          {anchor && <>
            <strong title={region && reviewLocation(region)}>
              {region?.document ? documentLocation(region.document)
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
        {listOpen && <SegmentedControl ariaLabel="筛选标注" className="review-bar-filter"
          size="sm" inline={false} options={filters} value={filter} onChange={setFilter} />}
        {error && !anchor && <Notice tone="error" className="review-bar-error">{error}</Notice>}
        {notes && <div className="review-bar-list" ref={list}>
          {!notes.length && <div className="review-bar-empty">
            <strong>{!data.notes.length ? '还没有标注' : filter === 'resolved' ? '还没有已解决的标注' : '没有未解决的标注'}</strong>
            {writable && !data.notes.length && <span>{canLocate ? '开启标注模式后，' + placeHint + '。' : '点击「标注」写下对这份文件的意见。'}</span>}
          </div>}
          {notes.map(({ note, number }) => {
            const body = <>
              <span className="review-bar-byline">
                <b className="review-bar-index">{number}</b>
                <strong className="review-bar-author-name">{note.author}</strong>
                {!note.region && !note.quote && <span>{kind === 'image' ? '整张图' : kind === 'model' ? '整个模型' : '整份文件'}</span>}
                {note.resolved
                  ? <span className="review-bar-resolved-tag">已解决</span>
                  : <time dateTime={note.createdAt} title={formatFullTime(note.createdAt)}>{formatNoteTime(note.createdAt)}</time>}
              </span>
              {note.region?.document && <span className="review-bar-quote">
                {documentLocation(note.region.document)}
                {'excerpt' in note.region.document && note.region.document.excerpt && ' · ' + note.region.document.excerpt}
              </span>}
              {note.quote && <span className="review-bar-quote">{note.quote}</span>}
              <span className="review-bar-message">{note.text}</span>
            </>
            return <article key={note.id} className={'review-bar-note'
              + (selection === note.id ? ' is-selected' : '') + (note.resolved ? ' is-resolved' : '')}>
              {single ? <div className="review-bar-note-main">{body}</div> :
                <button type="button" className="review-bar-note-main" aria-pressed={selection === note.id}
                  onClick={() => select(note.id)}>
                  {body}
                </button>}
              {owner && <div className="review-bar-note-actions">
                {onDraft && <Button size="sm" variant="quiet" disabled={busy}
                  onClick={() => reference([{ file: data.file, note, number }])}>
                  <CornerDownLeft size={14} aria-hidden />引用到会话
                </Button>}
                <Button variant="quiet" size="sm" disabled={busy} onClick={() => void mutate(note)}>
                  {note.resolved ? <><RotateCcw size={14} aria-hidden />重开</> : <><Check size={14} aria-hidden />解决</>}
                </Button>
              </div>}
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
    </div>
  )
}
