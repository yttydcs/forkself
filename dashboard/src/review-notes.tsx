import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import {
  Check,
  CornerDownLeft,
  MapPin,
  MapPinOff,
  MessageSquare,
  Quote,
  RefreshCw,
  RotateCcw,
  ArrowUp,
  X,
} from 'lucide-react'
import type { PlatformApi } from './api'
import type { ReviewData, ReviewNote, ReviewRegion, ReviewTarget } from './attachment-review-contract'
import { deliveredPreview, isOfficeKind } from './attachment-preview'
import { documentLocation, reviewLocation, type ReviewCitation } from './review-citation'
import { Button, Notice } from './ui'
import { errorMessage } from './use-platform'
import { useReviewCallout } from './review-callout'
import './review-bar.css'

export type NoteView = 'single' | 'list' | null

type Props = {
  api: PlatformApi
  target: ReviewTarget
  data: ReviewData
  selection?: string
  select: (id: string) => void
  view: NoteView
  setView: (view: NoteView) => void
  region?: ReviewRegion
  changeRegion: (region?: ReviewRegion) => void
  placing: boolean
  setPlacing: (placing: boolean) => void
  getQuote: () => string
  save: (note: ReviewNote) => void
  fail: (error: unknown) => void
  onDraft?: (entries: ReviewCitation[]) => void
  refresh: () => void
  snapshotButton?: ReactNode
  web: boolean
}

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
  api, target, data, selection, select, region, changeRegion, placing, setPlacing, getQuote, save, fail, onDraft, refresh,
  view, setView, snapshotButton, web,
}: Props) {
  const owner = 'sessionId' in target
  const anonymous = !owner && !target.token.startsWith('arptok_')
  const writable = owner || data.permission === 'comment'
  const kind = deliveredPreview(data.file)
  const spatial = kind === 'image' || kind === 'model'
  const canLocate = spatial || kind === 'pdf' || isOfficeKind(kind)
  const canQuote = !spatial && kind !== 'video' && kind !== 'audio' && kind !== 'pdf'
  const placeHint = kind === 'model' ? '点击模型表面' : kind === 'xlsx' ? '点击要标注的单元格'
    : kind === 'docx' ? '点击要标注的段落或表格' : spatial ? '点击图片或拖动框选' : '点击页面或拖动框选'

  const [author, setAuthor] = useState('')
  const [text, setText] = useState('')
  const [quote, setQuote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const listId = useId()
  const barRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const authorField = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const composingRef = useRef(false)

  const noteCount = data.notes.length
  const listOpen = view !== null
  const single = view === 'single'
  useReviewCallout(popoverRef, listOpen, single && spatial ? selection : undefined)
  const canSubmit = writable && !busy && !placing && Boolean(text.trim()) && (!anonymous || Boolean(author.trim()))

  useEffect(() => {
    if (region) {
      setQuote('')
      field.current?.focus({ preventScroll: true })
    }
  }, [region])

  useEffect(() => {
    if (!listOpen) return
    function dismiss(event: PointerEvent) {
      const host = barRef.current?.closest('.review-host')
      if (event.target instanceof Element && host?.contains(event.target) && event.target.closest('.image-viewer-viewport')) return
      if (event.target instanceof Node && !barRef.current?.contains(event.target)) setView(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [listOpen, setView])

  useEffect(() => {
    if (single || !listOpen || !selection) return
    list.current?.querySelector('.is-selected')?.scrollIntoView?.({ block: 'nearest' })
  }, [listOpen, single, selection, noteCount])

  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = ''
    if (el.scrollHeight > 0) {
      const borderY = el.offsetHeight - el.clientHeight
      el.style.height = `${Math.min(el.scrollHeight + borderY, 96)}px`
    }
  }, [text])

  function isImeEvent(e: KeyboardEvent) {
    return e.nativeEvent.isComposing || composingRef.current || e.key === 'Process' || e.keyCode === 229
  }

  function cite() {
    const value = getQuote()
    if (!value) return setError('请先在预览中选中一段文字。')
    if (Array.from(value).length > 500) return setError('请将选中的原文缩短到 500 字以内。')
    setQuote(value)
    setError('')
    field.current?.focus()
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
    if (busy) return
    if (!note && !canSubmit) return
    setBusy(true)
    setError('')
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
        setText('')
        setQuote('')
        changeRegion()
        select(added.id)
        setView('single')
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

  function handleBarKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Escape' || isImeEvent(e)) return
    if (placing) {
      e.preventDefault()
      e.stopPropagation()
      setPlacing(false)
      return
    }
    if (listOpen) {
      const focusInPopover = popoverRef.current?.contains(document.activeElement) ?? false
      e.preventDefault()
      e.stopPropagation()
      setView(null)
      if (focusInPopover) {
        barRef.current?.querySelector<HTMLButtonElement>('.review-bar-toggle')?.focus({ preventScroll: true })
      }
    }
  }

  const toggleButton = (
    <Button
      variant="quiet"
      size="sm"
      className="review-bar-toggle"
      aria-label={noteCount ? `标注列表（${noteCount} 条）` : '标注列表'}
      title={view === 'list' ? '收起标注列表' : (noteCount ? `查看 ${noteCount} 条标注` : '查看标注列表')}
      aria-expanded={view === 'list'}
      aria-controls={view === 'list' ? listId : undefined}
      onClick={() => setView(view === 'list' ? null : 'list')}
    >
      <MessageSquare size={16} aria-hidden />
      <span className="review-bar-btn-label">标注</span>
      {noteCount > 0 && <span className="review-bar-count">{noteCount}</span>}
    </Button>
  )

  return (
    <div
      ref={barRef}
      className={'review-bar' + (placing ? ' is-placing' : '') + (listOpen ? ' is-open' : '')}
      role="region"
      aria-label="文件标注"
      onKeyDown={handleBarKeyDown}
    >
      {listOpen && (
        <div ref={popoverRef} id={listId} className={'review-bar-popover' + (single ? ' is-single' : '')}
          role="region" aria-label={single ? '当前标注' : '标注列表'}>
          <div className="review-bar-popover-head">
            {!single && <>
              <strong>全部标注</strong>
              {owner && onDraft && data.notes.some(note => !note.resolved) && (
                <Button variant="quiet" size="sm" className="review-bar-reference-all" disabled={busy}
                  onClick={() => reference(data.notes.flatMap((note, index) =>
                    note.resolved ? [] : [{ file: data.file, note, number: index + 1 }]))}>
                  引用未解决标注
                </Button>
              )}
              <Button variant="quiet" size="sm" className="review-bar-icon-btn"
                aria-label="刷新标注" title="刷新标注" onClick={refresh}>
                <RefreshCw size={14} aria-hidden />
              </Button>
            </>}
            <Button variant="quiet" size="sm" className="review-bar-icon-btn"
              aria-label={single ? '收起当前标注' : '收起标注列表'} title="收起" onClick={() => setView(null)}>
              <X size={15} aria-hidden />
            </Button>
          </div>
          <div className="review-bar-list" ref={list}>
            {!noteCount ? (
              <div className="review-bar-empty">
                <strong>还没有标注</strong>
                {writable && (
                  <span>{canLocate ? '点击「定位」后，' + placeHint + '。' : '在下方写下对这份文件的意见。'}</span>
                )}
              </div>
            ) : (
              data.notes.map((note, index) => {
                if (single && note.id !== selection) return null
                const body = <>
                  <span className="review-bar-byline">
                    <b className="review-bar-index">{index + 1}</b>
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
                      onClick={() => { select(note.id); setView('single') }}>
                      {body}
                    </button>}
                  {owner && <div className="review-bar-note-actions">
                    {onDraft && <Button size="sm" variant="quiet" disabled={busy}
                      onClick={() => reference([{ file: data.file, note, number: index + 1 }])}>
                      <CornerDownLeft size={14} aria-hidden />引用到会话
                    </Button>}
                    <Button variant="quiet" size="sm" disabled={busy} onClick={() => void mutate(note)}>
                      {note.resolved ? <><RotateCcw size={14} aria-hidden />重开</> : <><Check size={14} aria-hidden />解决</>}
                    </Button>
                  </div>}
                </article>
              })
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="review-bar-error-row">
          <Notice tone="error" className="review-bar-error">{error}</Notice>
          <Button
            variant="quiet"
            size="sm"
            className="review-bar-icon-btn"
            aria-label="关闭提示"
            title="关闭提示"
            onClick={() => setError('')}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      )}

      {writable && quote && (
        <div className="review-bar-anchor-row">
          <div className="review-bar-anchor-chip">
            <Quote size={12} aria-hidden="true" />
            <span className="review-bar-anchor-text" title={quote}>{quote}</span>
            <button
              type="button"
              className="review-bar-anchor-clear"
              aria-label="移除引用"
              title="移除引用"
              disabled={busy}
              onClick={() => setQuote('')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {writable ? (
        <form
          className={'review-bar-main' + (anonymous ? ' is-anonymous' : '')}
          onSubmit={handleSubmit}
        >
          {toggleButton}
          {snapshotButton}
          {region && !placing ? (
            <Button variant="quiet" size="sm" className="review-bar-compact-btn has-region"
              aria-label="移除定位" title={'移除定位（' + reviewLocation(region) + '）'}
              disabled={busy} onClick={() => changeRegion()}>
              <MapPinOff size={14} aria-hidden="true" />
              <span className="review-bar-btn-label">{region.document ? documentLocation(region.document) : region.width ? '已框选' : '已定位'}</span>
            </Button>
          ) : canLocate ? (
            <Button
              variant="quiet"
              size="sm"
              className="review-bar-compact-btn"
              aria-label={placing ? '取消定位' : '定位'}
              title={placing ? '取消定位（Esc）' : placeHint + '（C）'}
              aria-keyshortcuts="C"
              aria-pressed={placing}
              disabled={busy}
              onClick={() => { setView(null); setPlacing(!placing) }}
            >
              <MapPin size={14} aria-hidden="true" />
              <span className="review-bar-btn-label">{placing ? '取消定位' : '定位'}</span>
            </Button>
          ) : null}
          {canQuote && !region && !placing && (
            <Button
              variant="quiet"
              size="sm"
              className="review-bar-compact-btn"
              aria-label="引用选区"
              title="引用预览中选中的文字"
              disabled={busy}
              onMouseDown={e => e.preventDefault()}
              onClick={cite}
            >
              <Quote size={14} aria-hidden="true" />
              <span className="review-bar-btn-label">{web && snapshotButton ? '引用源码' : '引用选区'}</span>
            </Button>
          )}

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
              placeholder={placing ? placeHint : region ? '描述这处修改…' : '写下意见…'}
              value={text}
              onChange={e => setText(e.target.value)}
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
        </form>
      ) : (
        <div className="review-bar-main is-readonly">
          {noteCount > 0 ? (
            toggleButton
          ) : (
            <span className="review-bar-readonly-status">
              <MessageSquare size={14} aria-hidden="true" />
              <span>还没有标注</span>
            </span>
          )}
          {!listOpen && (
            <Button
              variant="quiet"
              size="sm"
              className="review-bar-icon-btn"
              aria-label="刷新标注"
              title="刷新标注"
              onClick={refresh}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
