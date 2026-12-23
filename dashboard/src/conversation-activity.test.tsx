import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { activityElapsed, ConversationActivity, conversationActivity } from './conversation-activity'
import type { Session, SessionEvent } from './types'

const start = '2026-11-30T00:00:00Z'
const session: Session = { id: 'synthetic', machineId: 'machine', harnessId: 'pi', title: 'Test', cwd: '/work', status: 'running', capabilities: { prompt: true, interrupt: true, permissions: false, resume: false, steer: false }, createdAt: start, updatedAt: start }
const event = (sequence: number, type: string, data?: Record<string, unknown>, text?: string): SessionEvent => ({ eventId: `event-${sequence}`, sequence, type, text, data, createdAt: start, sessionId: session.id })
const begin = [event(1, 'user_message', undefined, 'Synthetic prompt'), event(2, 'status', { status: 'running' })]
const activity = (events: SessionEvent[]) => conversationActivity(session, events, true, null)

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('truthful conversation activity', () => {
  it('shows waiting for plain busy Pi without invented thinking or progress', () => {
    expect(activity(begin)).toMatchObject({ label: '等待回复', phase: 'waiting', startedAt: Date.parse(start) })
    expect(activity([...begin, event(3, 'notice', undefined, 'thinking 85%')])).toMatchObject({ phase: 'waiting' })
    const view = render(<ConversationActivity session={session} events={begin} online eventError={null} />)
    expect(screen.getByRole('status').textContent).toBe('等待回复')
    expect(view.container.querySelector('.conversation-activity-label.text-shimmer')).toBe(screen.getByRole('status'))
    expect(view.container.querySelector('.conversation-activity-icon')).toBeNull()
    expect(screen.queryByText('思考中')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('uses actual reasoning, tool and text events without exposing raw arguments', () => {
    const reasoning = [...begin, event(3, 'tool_call', { id: 'reason', type: 'reasoning', status: 'inProgress' })]
    expect(activity(reasoning)).toMatchObject({ phase: 'reasoning', label: '思考中' })
    expect(activity([...reasoning, event(4, 'tool_result', { id: 'reason', type: 'reasoning', status: 'inProgress' })])).toMatchObject({ phase: 'reasoning' })
    const completed = [...reasoning, event(4, 'tool_result', { id: 'reason', type: 'reasoning', status: 'completed' })]
    expect(activity(completed)).toMatchObject({ phase: 'waiting' })
    const tool = [...completed, event(5, 'tool_call', { toolCallId: 'tool', type: 'tool_execution_start', toolName: 'read_file', args: { secret: 'synthetic-private-input' } })]
    const view = render(<ConversationActivity session={session} events={tool} online eventError={null} />)
    expect(screen.getByRole('status').textContent).toBe('正在执行')
    expect(view.container.querySelector('.conversation-activity-label.text-shimmer')).toBe(screen.getByRole('status'))
    expect(view.container.querySelector('.conversation-activity-icon')).toBeNull()
    expect(view.container.textContent).toContain('read_file')
    expect(view.container.textContent).not.toContain('synthetic-private-input')
    const result = [...tool, event(6, 'tool_result', { toolCallId: 'tool', type: 'tool_execution_end' })]
    expect(activity(result)).toMatchObject({ phase: 'waiting' })
    expect(activity([...result, event(7, 'assistant_delta', undefined, '| first | visible |')])).toMatchObject({ phase: 'output', label: '正在输出' })
    expect(activity([...result, event(7, 'assistant_delta', undefined, 'done'), event(8, 'assistant_message', undefined, 'done')])).toMatchObject({ phase: 'waiting' })
  })

  it('retains another real parallel tool until its own completion', () => {
    const events = [...begin, event(3, 'tool_call', { id: 'a', title: 'A' }), event(4, 'tool_call', { id: 'b', title: 'B' }), event(5, 'tool_result', { id: 'b', status: 'completed' })]
    expect(activity(events)).toMatchObject({ phase: 'tool', detail: 'A' })
  })

  it('does not leave a working animation on error, offline, denied history or terminal state', () => {
    expect(conversationActivity(session, begin, true, 'network unavailable')).toMatchObject({ phase: 'paused', animated: false })
    expect(conversationActivity(session, begin, false, null)).toMatchObject({ label: '机器连接中断', animated: false })
    expect(conversationActivity(session, begin, true, null, false)).toMatchObject({ label: '正在同步消息' })
    expect(activity([...begin, event(3, 'error', undefined, 'Synthetic error')])).toMatchObject({ animated: false, label: '处理遇到问题' })
    for (const status of ['idle', 'closed', 'error', 'interrupted', 'closing'] as const) expect(conversationActivity({ ...session, status }, begin, true, null)).toBeNull()
    expect(conversationActivity({ ...session, status: 'idle' }, [...begin, event(3, 'assistant_delta', undefined, 'final output'), event(4, 'status', { status: 'idle' })], true, null)).toBeNull()
  })

  it('keeps elapsed at the turn origin across phase changes and repeated running heartbeats', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start) + 2000)
    const view = render(<ConversationActivity session={session} events={begin} online eventError={null} />)
    const indicator = view.container.querySelector('.conversation-activity')
    expect(indicator?.textContent).toContain('2秒')
    const live = screen.getByRole('status')
    expect(live.textContent).toBe('等待回复')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(indicator?.textContent).toContain('5秒')
    expect(live.textContent).toBe('等待回复')
    expect(view.container.querySelector('.conversation-activity-elapsed')?.getAttribute('aria-hidden')).toBe('true')
    view.rerender(<ConversationActivity session={{ ...session, updatedAt: new Date(Date.now()).toISOString() }} events={[...begin, event(3, 'status', { status: 'running' }), event(4, 'assistant_delta', undefined, 'First words')]} online eventError={null} />)
    expect(view.container.querySelector('.conversation-activity')).toBe(indicator)
    expect(indicator?.textContent).toContain('5秒')
    expect(screen.getByRole('status').textContent).toBe('正在输出')
    view.rerender(<ConversationActivity session={{ ...session, status: 'interrupted' }} events={begin} online eventError={null} />)
    expect(view.container.querySelector('.conversation-activity')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans timers on loss/session change/unmount and separates the accessible phase from elapsed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start) + 8000)
    const view = render(<ConversationActivity session={session} events={begin} online eventError={null} />)
    expect(vi.getTimerCount()).toBe(1)
    view.rerender(<ConversationActivity session={session} events={begin} online eventError="Disconnected" />)
    expect(view.container.querySelector('.conversation-activity-live')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    const next = { ...session, id: 'next', updatedAt: new Date(Date.now()).toISOString() }
    view.rerender(<ConversationActivity session={next} events={[]} online eventError={null} />)
    expect(view.container.textContent).toContain('0秒')
    expect(screen.getByRole('status').textContent).toBe('等待回复')
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts partial-history synchronization locally instead of timing an old loaded turn', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start) + 86_400_000)
    const view = render(<ConversationActivity session={session} events={begin} online eventError={null} historyReady={false} />)
    expect(screen.getByRole('status').textContent).toBe('正在同步消息')
    expect(view.container.textContent).toContain('0秒')
    act(() => { vi.advanceTimersByTime(3000) })
    expect(view.container.textContent).toContain('3秒')
    const current = { ...event(10, 'user_message'), createdAt: new Date(Date.now()).toISOString() }
    view.rerender(<ConversationActivity session={session} events={[current]} online eventError={null} historyReady />)
    expect(screen.getByRole('status').textContent).toBe('等待回复')
    expect(view.container.textContent).toContain('0秒')
  })

  it('times a reconnect from this opening, ignoring the session age and partially loaded previous turn', () => {
    vi.useFakeTimers()
    const openedAt = Date.parse(start) + (55 * 60 + 40) * 1000
    vi.setSystemTime(openedAt + 2000)
    const resumed: Session = { ...session, status: 'opening', nativeSessionId: 'original', updatedAt: new Date(openedAt).toISOString() }
    const previous = [...begin, event(3, 'status', { status: 'interrupted' })]
    const view = render(<ConversationActivity session={resumed} events={previous} online eventError={null} />)
    const elapsed = () => view.container.querySelector('.conversation-activity-elapsed')?.textContent
    expect(screen.getByRole('status').textContent).toBe('正在准备')
    expect(elapsed()).toBe('2秒')
    act(() => { vi.advanceTimersByTime(3000) })
    const refreshed = { ...resumed, updatedAt: new Date(Date.now()).toISOString() }
    for (const events of [begin, [], previous]) {
      view.rerender(<ConversationActivity session={refreshed} events={events} online eventError={null} />)
      expect(elapsed()).toBe('5秒')
    }
    const current = { ...event(4, 'user_message'), createdAt: refreshed.updatedAt }
    view.rerender(<ConversationActivity session={{ ...refreshed, status: 'running' }} events={[...previous, current]} online eventError={null} />)
    expect(screen.getByRole('status').textContent).toBe('等待回复')
    expect(elapsed()).toBe('0秒')
  })

  it('uses local observation when the opening time is unavailable and separates a running turn with no events', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start) + 86_400_000)
    const view = render(<ConversationActivity session={{ ...session, status: 'opening', updatedAt: '' }} events={begin} online eventError={null} />)
    expect(view.container.querySelector('.conversation-activity-elapsed')?.textContent).toBe('0秒')
    act(() => { vi.advanceTimersByTime(3000) })
    view.rerender(<ConversationActivity session={session} events={[]} online eventError={null} />)
    expect(view.container.querySelector('.conversation-activity-elapsed')?.textContent).toBe('0秒')
  })

  it('holds an observed fallback start across heartbeat timestamps without a reliable turn event', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start))
    const view = render(<ConversationActivity session={session} events={[]} online eventError={null} />)
    act(() => { vi.advanceTimersByTime(5000) })
    view.rerender(<ConversationActivity session={{ ...session, updatedAt: new Date(Date.now()).toISOString() }} events={[]} online eventError={null} />)
    expect(view.container.textContent).toContain('5秒')
    view.rerender(<ConversationActivity session={{ ...session, status: 'idle' }} busy events={begin} online eventError={null} />)
    expect(view.container.textContent).toContain('0秒')
    expect(screen.getByRole('status').textContent).toBe('正在处理')
  })

  it('keeps new running feedback while the event page still belongs to a completed older turn', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(start) + 86_400_000)
    const old = [...begin, event(3, 'assistant_message', undefined, 'Previous answer'), event(4, 'status', { status: 'idle' })]
    const current = { ...session, updatedAt: new Date(Date.now()).toISOString() }
    expect(conversationActivity(current, old, true, null)).toMatchObject({ phase: 'waiting', label: '等待回复', startedAt: undefined })
    const view = render(<ConversationActivity session={current} events={old} online eventError={null} />)
    expect(view.container.textContent).toContain('0秒')
    expect(screen.getByRole('status').textContent).toBe('等待回复')
    act(() => { vi.advanceTimersByTime(2000) })
    view.rerender(<ConversationActivity session={{ ...current, updatedAt: new Date(Date.now()).toISOString() }} events={old} online eventError={null} />)
    expect(view.container.textContent).toContain('2秒')
  })

  it('formats actual waiting duration without percentages or negative future clocks', () => {
    expect(activityElapsed(1000, 0)).toBe('0秒')
    expect(activityElapsed(0, 65000)).toBe('1分05秒')
  })

  it('renders static alert icon without a frozen 0s timer for waiting_permission and paused states', () => {
    const view = render(<ConversationActivity session={{ ...session, status: 'waiting_permission' }} events={begin} online eventError={null} />)
    expect(screen.getByRole('status').textContent).toBe('等待审批')
    expect(view.container.querySelector('.conversation-activity svg.lucide-circle-alert')).toBeTruthy()
    expect(view.container.querySelector('.conversation-activity-label.text-shimmer')).toBeNull()
    expect(view.container.querySelector('.conversation-activity-elapsed')).toBeNull()
    expect(view.container.textContent).not.toContain('0秒')

    view.rerender(<ConversationActivity session={session} events={begin} online eventError="同步中断" />)
    expect(screen.getByRole('status').textContent).toBe('消息同步中断')
    expect(view.container.querySelector('.conversation-activity svg.lucide-circle-alert')).toBeTruthy()
    expect(view.container.querySelector('.conversation-activity-label.text-shimmer')).toBeNull()
    expect(view.container.querySelector('.conversation-activity-elapsed')).toBeNull()
  })
})
