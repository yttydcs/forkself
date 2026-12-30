import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { ComposerReviewChips } from './composer-review-chips'
import { Conversation } from './conversation'
import { formatReviewMessage, reconcileReviewDrafts, type ReplyReviewCitation, type ReviewCitation } from './review-citation'
import { withReviewImages } from './review-message'
import type { Session, SessionEvent } from './types'

const createdAt = '2026-12-29T08:00:00Z'
const owner = { id: 'owner', email: 'owner@example.test', name: '用户' }
const session: Session = {
  id: 'session', ownerId: owner.id, machineId: 'machine', harnessId: 'codex', cwd: '/project', title: '对话', status: 'idle',
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }, createdAt, updatedAt: createdAt,
}
const note = {
  id: 'note', sequence: 5, text: '请注明统计年份', quote: '年度数据', author: owner.name, createdAt, resolved: false, canEdit: true,
}

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

function setup() {
  const api = new PlatformApi()
  const load = vi.spyOn(api, 'replyNotes').mockResolvedValue([note])
  const create = vi.spyOn(api, 'createReplyNote').mockResolvedValue(note)
  const actions = { onDraft: vi.fn(), onNotesChange: vi.fn() }
  const send = vi.fn()
  const events: SessionEvent[] = [
    ['user_message', '我的问题'], ['assistant_message', '上一条回答'], ['user_message', '继续'],
    ['assistant_delta', '请看 **年度'], ['assistant_delta', '数据**。'],
  ].map(([type, text], i) => ({ eventId: 'e' + i, sequence: i + 1, sessionId: session.id, type, text, createdAt }))
  render(<Conversation api={api} currentUser={owner} session={session} events={events} busy={false}
    onMachine={vi.fn()} eventError={null} onAction={send} replyReview={actions} />)
  return { api, load, create, actions, send }
}

function select(start: HTMLElement, end?: HTMLElement) {
  const range = document.createRange()
  Object.defineProperty(range, 'getBoundingClientRect', { value: () => new DOMRect() })
  range.selectNodeContents(start)
  if (end) range.setEndAfter(end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
}

function button(name: string) { return screen.getByRole('button', { name }) }

describe('AI reply annotations', () => {
  it('accepts one rendered reply only and saves at the final delta without citing or sending', async () => {
    const { load, create, actions, send } = setup()
    load.mockResolvedValueOnce([])
    const quote = screen.getByText(note.quote)
    select(screen.getByText('我的问题'))
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()
    select(screen.getByText('上一条回答'), quote)
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()
    expect(load).not.toHaveBeenCalled()
    select(quote)
    fireEvent.click(button('标注'))
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: ' ' + note.text + ' ' } })
    await waitFor(() => expect(button('仅保存').hasAttribute('disabled')).toBe(false))
    fireEvent.click(button('仅保存'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(create).toHaveBeenCalledExactlyOnceWith(session.id, 5, { quote: note.quote, text: note.text }, expect.any(AbortSignal))
    expect(actions.onNotesChange).toHaveBeenLastCalledWith([note])
    expect(actions.onDraft).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(button('回复标注'))
    fireEvent.click(await screen.findByText(note.text))
    expect(load).toHaveBeenCalledTimes(2)
    expect(quote.closest('article')?.classList.contains('is-presence-jump-highlight')).toBe(true)
  })

  it('cites only on request, edits the body, and confirms deletion against the updated text', async () => {
    const { api, load, actions, send } = setup()
    load.mockResolvedValueOnce([])
    const edited = { ...note, text: '请注明来源' }
    const edit = vi.spyOn(api, 'editReplyNote').mockResolvedValue(edited)
    const remove = vi.spyOn(api, 'deleteReplyNote').mockResolvedValue()
    select(screen.getByText(note.quote))
    fireEvent.click(button('标注'))
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: note.text } })
    await waitFor(() => expect(button('保存并引用').hasAttribute('disabled')).toBe(false))
    fireEvent.click(button('保存并引用'))
    await waitFor(() => expect(actions.onDraft).toHaveBeenCalledExactlyOnceWith({ note, number: 1 }))
    fireEvent.click(button('回复标注'))
    fireEvent.click(await screen.findByRole('button', { name: '编辑标注' }))
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: edited.text } })
    fireEvent.click(button('保存修改'))
    await screen.findByText(edited.text)
    expect(edit).toHaveBeenCalledExactlyOnceWith(session.id, note.sequence, note.id, edited.text, note.text)
    expect(actions.onNotesChange).toHaveBeenLastCalledWith([edited])
    fireEvent.click(button('引用到会话'))
    expect(actions.onDraft).toHaveBeenLastCalledWith({ note: edited, number: 1 })
    load.mockResolvedValue([edited])
    fireEvent.click(button('回复标注'))
    fireEvent.click(await screen.findByRole('button', { name: '删除标注' }))
    expect(remove).not.toHaveBeenCalled()
    fireEvent.click(button('确认删除'))
    await waitFor(() => expect(actions.onNotesChange).toHaveBeenLastCalledWith([]))
    expect(remove).toHaveBeenCalledExactlyOnceWith(session.id, note.sequence, note.id, edited.text)
    expect(actions.onDraft).toHaveBeenCalledTimes(2)
    expect(send).not.toHaveBeenCalled()
  })

  it('preserves local edits when another pane deletes the reply annotation', async () => {
    const { api, load, actions } = setup()
    vi.spyOn(api, 'editReplyNote').mockRejectedValue(new ApiError('标注已删除', 404))
    fireEvent.click(button('回复标注'))
    fireEvent.click(await screen.findByRole('button', { name: '编辑标注' }))
    load.mockResolvedValue([])
    fireEvent.change(screen.getByLabelText('标注内容'), { target: { value: '未保存的修改' } })
    fireEvent.click(button('保存修改'))
    await waitFor(() => expect(actions.onNotesChange).toHaveBeenLastCalledWith([]))
    expect(screen.queryByDisplayValue('未保存的修改')).toBeTruthy()
  })

  it('reconciles only this session’s reply citations and jumps back without preparing any images', async () => {
    const file: ReviewCitation = { file: { assetId: 'image' }, number: 1, note: { ...note, id: 'other' }, includeOriginal: true }
    const entries = [{ note, number: 2 }, file]
    const updated = { ...note, text: '新意见' }
    const drafts = reconcileReviewDrafts({ session: entries, other: entries }, session.id, null, [updated])
    expect(drafts.other).toBe(entries)
    expect(drafts.session).toEqual([{ note: updated, number: 1 }, file])
    expect(reconcileReviewDrafts(drafts, session.id, null, [])).toEqual({ session: [file], other: entries })
    const citations = [drafts.session[0]]
    const jump = vi.fn()
    render(<ComposerReviewChips entries={citations} disabled={false} onRemove={vi.fn()} onOpen={vi.fn()} onOpenReply={jump} />)
    fireEvent.click(button('查看标注 #1，AI 回复'))
    const detail = within(screen.getByRole('dialog'))
    expect(detail.getByText(note.quote)).toBeTruthy()
    expect(detail.queryByRole('button', { name: '打开原文件' })).toBeNull()
    fireEvent.click(button('定位原回复'))
    expect(jump).toHaveBeenCalledExactlyOnceWith(note.sequence)
    const api = new PlatformApi()
    const read = vi.spyOn(api, 'reviewContent')
    const upload = vi.spyOn(api, 'uploadAsset')
    const message = { text: formatReviewMessage('继续完善', citations) }
    expect(message.text).toContain('选中原文「年度数据」\n> 新意见')
    expect(await withReviewImages(api, session.id, undefined, message, citations)).toBe(message)
    expect(read).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('waits until pointer drag finishes before showing the bubble and supports one-click direct quoting', () => {
    const { load, create, actions } = setup()
    const quoteEl = screen.getByText(note.quote)
    fireEvent.pointerDown(quoteEl, { button: 0 })
    select(quoteEl)
    expect(screen.queryByRole('button', { name: '引用' })).toBeNull()
    expect(screen.queryByRole('button', { name: '标注' })).toBeNull()

    fireEvent.pointerUp(window)
    expect(screen.getByRole('button', { name: '引用' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '标注' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '引用' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(load).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(actions.onDraft).toHaveBeenCalledTimes(1)
    const citation = actions.onDraft.mock.calls[0][0] as ReplyReviewCitation
    expect(citation.directQuote).toBe(true)
    expect(citation.note.sequence).toBe(5)
    expect(citation.note.quote).toBe(note.quote)

    const preserved = reconcileReviewDrafts({ session: [citation] }, session.id, null, [])
    expect(preserved.session).toEqual([citation])
    expect(formatReviewMessage('帮我解释一下', [citation])).toBe('帮我解释一下\n\n引用 AI 回复原文：\n> 年度数据')
  })
})
