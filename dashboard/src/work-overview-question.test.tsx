import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { parseMessageInteraction } from './message-contract'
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
    expect(list).toHaveBeenCalledWith({ scope: 'project', projectId: 'p1', status: 'open', limit: 200 }, expect.any(AbortSignal))
    fireEvent.click(screen.getByText(selected.title))
    expect(screen.queryByText(item.title)).toBeNull()
    fireEvent.change(screen.getByLabelText('你的回复'), { target: { value: '先发 v1' } })
    list.mockResolvedValue({ interactions: [item], openCount: 1 })
    fireEvent.click(screen.getByRole('button', { name: '发送回复' }))
    await screen.findByRole('button', { name: '待确认 1' })
    expect(respond).toHaveBeenCalledExactlyOnceWith('second', { via: 'web', answerText: '先发 v1' })
  })

  it('does not offer tool approval, non-text, expired, foreign, or un-escalated requests', async () => {
    const { list, view } = fixture([
      { ...item, requestRef: 'devperm_1' }, { ...item, requestRef: undefined }, { ...item, scope: 'personal' },
      { ...item, options: [{ id: 'allow', name: '允许', externalAllowed: false }] }, { ...item, caseStage: 'case_owner' },
      { ...item, caseStage: 'project_coordinator' }, { ...item, caseStage: undefined }, { ...item, projectId: 'missing' },
      { ...item, workCaseId: undefined }, { ...item, ownerId: 'other' }, { ...item, canRespond: false },
      { ...item, status: 'resolved' }, { ...item, expiresAt: '2020-01-01T00:00:00Z' }, { ...item, expiresAt: 'bad' },
    ])
    const { rerender } = render(view(false))
    expect(list).not.toHaveBeenCalled()
    await act(async () => rerender(view()))
    expect(list).toHaveBeenCalledWith({ scope: 'project', status: 'open', limit: 200 }, expect.any(AbortSignal))
    expect(screen.queryByRole('button', { name: '回复' })).toBeNull()
  })

  it.each(['won', 'lost_race', 'expired'])('reconciles a text-only reply with the inbox on %s', async outcome => {
    const { list, reply, view } = fixture()
    reply.mockResolvedValue({ outcome, interaction: { ...item, status: 'resolved' } })
    render(view())
    fireEvent.click(await screen.findByRole('button', { name: '回复' }))
    expect(screen.getByText(/需要业务确认/)).toBeTruthy()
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
})
