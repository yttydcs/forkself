import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { parseMessageInteraction } from './message-contract'
import { QuestionTime } from './question-time'
import { ToastProvider } from './toast'
import type { Project } from './types'
import { ProjectQuestions, WorkOverviewQuestion } from './work-overview-question'

const now = '2026-12-16T00:00:00Z'
const projects: Project[] = [{ id: 'p1', name: '研发', myRole: 'owner', ownerId: 'me', createdAt: now, updatedAt: now }]
const item = parseMessageInteraction({
  id: 'intr_1', subjectKind: 'session', subjectId: 'ses_1', subjectName: '青禾', requestRef: 'agentmsg_1',
  scope: 'project', projectId: 'p1', ownerId: 'me', workCaseId: 'case_1', caseStage: 'human', status: 'open',
  title: '交付范围如何确定？', escalationReason: '需要业务确认', options: [], canRespond: true, createdAt: now,
})

function fixture(interactions = [item]) {
  const list = vi.fn().mockResolvedValue({ interactions })
  const reply = vi.fn()
  const api = { currentUser: { id: 'me' }, listMessageInteractions: list, respondMessageInteraction: reply } as unknown as PlatformApi
  const view = (active = true) => <ToastProvider><WorkOverviewQuestion api={api} active={active} projects={projects} /></ToastProvider>
  return { list, reply, view }
}

describe('work overview questions', () => {
  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
      Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    }
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('counts only this project’s human questions and replies to the selected message', async () => {
    const selected = { ...item, id: 'second', title: '先发布哪个版本？' }
    const list = vi.fn().mockResolvedValue({ interactions: [
      item, selected, { ...item, id: 'foreign', projectId: 'p2' }, { ...item, id: 'permission', requestRef: 'devperm_1' },
      { ...item, id: 'owner', caseStage: 'case_owner' },
    ], openCount: 5 })
    const respond = vi.fn().mockResolvedValue({ outcome: 'won' })
    const api = { currentUser: { id: 'me' }, listMessageInteractions: list, respondMessageInteraction: respond } as unknown as PlatformApi
    render(<ProjectQuestions api={api} project={projects[0]}>{({ count, open }) =>
      <button type="button" onClick={open}>待确认 {count}</button>}
    </ProjectQuestions>)
    fireEvent.click(await screen.findByRole('button', { name: '待确认 2' }))
    expect(list).toHaveBeenCalledWith({ scope: 'project', projectId: 'p1', status: 'open', limit: 200, questionsOnly: true }, expect.any(AbortSignal))
    fireEvent.click(screen.getByText(selected.title))
    expect(screen.queryByText(item.title)).toBeNull()
    fireEvent.change(screen.getByLabelText('你的回复'), { target: { value: '先发 v1' } })
    list.mockResolvedValue({ interactions: [item], openCount: 1 })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await screen.findByRole('button', { name: '待确认 1' })
    expect(respond).toHaveBeenCalledExactlyOnceWith('second', { via: 'web', answerText: '先发 v1' })
  })

  it('does not offer tool approval, non-text, expired, foreign, or unrecognized requests', async () => {
    const { list, view } = fixture([
      { ...item, requestRef: 'devperm_1' }, { ...item, requestRef: undefined }, { ...item, scope: 'personal' },
      { ...item, options: [{ id: 'allow', name: '允许', externalAllowed: false }] }, { ...item, requestRef: 'ask_missing_marker' },
      { ...item, caseStage: undefined }, { ...item, projectId: 'missing' },
      { ...item, workCaseId: undefined }, { ...item, ownerId: 'other' }, { ...item, canRespond: false },
      { ...item, status: 'resolved' }, { ...item, expiresAt: '2020-01-01T00:00:00Z' }, { ...item, expiresAt: 'bad' },
    ])
    const { rerender } = render(view(false))
    expect(list).not.toHaveBeenCalled()
    await act(async () => rerender(view()))
    expect(list).toHaveBeenCalledWith({ status: 'open', limit: 200, questionsOnly: true }, expect.any(AbortSignal))
    expect(screen.queryByRole('region', { name: '待处理问题' })).toBeNull()
  })

  it.each(['won', 'lost_race', 'expired'])('reconciles a text-only reply with the inbox on %s', async outcome => {
    const { list, reply, view } = fixture()
    reply.mockResolvedValue({ outcome, interaction: { ...item, status: 'resolved' } })
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '回复' }))
    expect(within(screen.getByRole('dialog')).getByText(/需要业务确认/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '发送回复' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('你的回复'), { target: { value: '  先交付第一版  ' } })
    fireEvent.click(screen.getByRole('button', { name: '稍后回复' }))
    fireEvent.click(screen.getByRole('button', { name: '回复' }))
    expect((screen.getByLabelText('你的回复') as HTMLTextAreaElement).value).toBe('  先交付第一版  ')
    list.mockResolvedValue({ interactions: [] })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '回复' })).toBeNull())
    expect(reply).toHaveBeenCalledExactlyOnceWith(item.id, { via: 'web', answerText: '先交付第一版' })
    expect(list).toHaveBeenCalledTimes(3)
    expect(screen.getByText(outcome === 'won' ? '已回复' : outcome === 'lost_race' ? '问题已在其他地方处理。' : '问题已过期或无法回复。')).toBeTruthy()
  })

  it('keeps the target stable across a late refresh and prevents double submission', async () => {
    const { list, reply, view } = fixture()
    let refresh!: (result: { interactions: typeof item[] }) => void
    let finish!: (result: { outcome: string; interaction: typeof item }) => void
    list.mockImplementationOnce(async () => ({ interactions: [item] }))
      .mockImplementationOnce(() => new Promise(resolve => { refresh = resolve }))
      .mockResolvedValue({ interactions: [] })
    reply.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    render(view())
    const button = await screen.findByRole('button', { name: '回复' })
    fireEvent(window, new Event('focus'))
    fireEvent.click(button)
    expect(list.mock.calls[1][1].aborted).toBe(true)
    await act(async () => refresh({ interactions: [{ ...item, id: 'intr_2', title: '另一个问题' }] }))
    expect(screen.queryByText('另一个问题')).toBeNull()
    fireEvent.change(screen.getByLabelText('你的回复'), { target: { value: '限定第一阶段' } })
    const submit = screen.getByRole('button', { name: '发送回复' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(reply).toHaveBeenCalledExactlyOnceWith(item.id, { via: 'web', answerText: '限定第一阶段' })
    await act(async () => finish({ outcome: 'won', interaction: { ...item, status: 'resolved' } }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('pauses polling when hidden and clears an expired open form without sending', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const { list, reply, view } = fixture([{ ...item, expiresAt: new Date(Date.now() + 42_000).toISOString() }])
    render(view())
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(list).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    fireEvent.click(screen.getByRole('button', { name: '回复' }))
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: '回复' })).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it.each([
    { kind: 'legacy', nativeRequestId: undefined, expected: { answerText: '1. 发布到哪？\n[1] 本机' } },
    { kind: 'native', nativeRequestId: 'req_1', expected: { questionAnswers: [['本机']] } },
  ])('filters pending questions, takes over a $kind personal question and refreshes other views', async ({ nativeRequestId, expected }) => {
    const question = parseMessageInteraction({
      ...item, id: 'ask1', scope: 'personal', projectId: undefined, workCaseId: undefined,
      requestRef: 'ask_1', caseStage: 'parent_session', harnessQuestion: true, title: '选择区域',
      details: { nativeRequestId, questions: [{ question: '发布到哪？', multiple: false, options: ['本机', '远程'] }] },
    })
    const { list, reply, view } = fixture([question, item])
    const refresh = vi.fn()
    window.addEventListener('forkself:questions-changed', refresh)
    try {
      reply.mockResolvedValue({ outcome: 'won' })
      render(view())
      fireEvent.click(await screen.findByRole('button', { name: '全部待处理 2' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.getByText(/父会话处理中/)).toBeTruthy()
      fireEvent.click(dialog.getByRole('button', { name: '需要我处理 1' }))
      expect(screen.queryByText('发布到哪？')).toBeNull()
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '全部待处理 2' }))
      fireEvent.click(screen.getByText('发布到哪？'))
      fireEvent.click(screen.getByRole('radio', { name: '本机' }))
      list.mockResolvedValue({ interactions: [item], openCount: 1, humanCount: 1 })
      fireEvent.click(screen.getByRole('button', { name: '提交回答' }))
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
      expect(reply).toHaveBeenCalledExactlyOnceWith(question.id, { via: 'web', ...expected })
    } finally {
      window.removeEventListener('forkself:questions-changed', refresh)
    }
  })

  it('does not fall back to a text answer for a malformed native question', async () => {
    const { reply, view } = fixture([{
      ...item, requestRef: 'ask_1', harnessQuestion: true, details: { nativeRequestId: 'req_1', questions: [] },
    }])
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '回复' }))
    expect(screen.getByText('问题格式无效，请刷新后重试。')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it('uses server counts and follows the cursor for older owner questions', async () => {
    const { list, view } = fixture()
    const first = { ...item, caseStage: 'case_owner', id: 'q1' }
    const next = { ...item, id: 'q2', title: '下一页问题' }
    list.mockResolvedValueOnce({ interactions: [first], openCount: 201, humanCount: 1 })
      .mockResolvedValue({ interactions: [next], openCount: 201, humanCount: 1 })
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '全部待处理 201' }))
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))
    expect(await screen.findByText(next.title)).toBeTruthy()
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ before: 'q1', questionsOnly: true }), expect.any(AbortSignal))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '需要我处理 1' }))
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ humanOnly: true }), expect.any(AbortSignal)))
    expect(await screen.findByText(next.title)).toBeTruthy()
  })

  it('preserves replies on live handoff and closes after a concurrent answer', async () => {
    const { list, reply, view } = fixture()
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '回复' }))
    fireEvent.change(screen.getByLabelText('你的回复'), { target: { value: '仍在编辑' } })
    list.mockResolvedValue({ interactions: [{ ...item, version: 2 }], openCount: 1 })
    await act(async () => { window.dispatchEvent(new Event('forkself:questions-changed')) })
    expect(screen.getByDisplayValue('仍在编辑')).toBeTruthy()
    list.mockResolvedValue({ interactions: [], openCount: 0 })
    await act(async () => { window.dispatchEvent(new Event('forkself:questions-changed')) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it('shows handoff duration and freezes a resolved question at the time it was answered', () => {
    const resolved = parseMessageInteraction({
      ...item, status: 'resolved', resolution: { answerText: '确认', resolvedAt: '2026-12-16T00:05:00Z' },
      details: { handoffs: [{ stage: 'case_owner', at: now }, { stage: 'human', at: '2026-12-16T00:04:00Z', reason: '需要判断' }] },
    })
    render(<QuestionTime item={resolved} />)
    expect(screen.getByText(/已回答 · 累计 5m/)).toBeTruthy()
    expect(screen.getByText(/本级已用 1m/)).toBeTruthy()
    expect(screen.getByText(/Case 负责人 · 4m/)).toBeTruthy()
    expect(screen.getByText('需要判断')).toBeTruthy()
  })
})
