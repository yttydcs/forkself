import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Conversation, groupTranscript, transcript } from './conversation'
import type { Session, SessionEvent } from './types'

const session: Session = { id: 's', machineId: 'm', harnessId: 'codex', cwd: '/work', title: '对话', status: 'running', capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }, createdAt: '', updatedAt: '' }
function event(sequence: number, type: string, data?: Record<string, unknown>, text?: string): SessionEvent { return { eventId: `e${sequence}`, sessionId: session.id, sequence, type, data, text, createdAt: '' } }
function tool(sequence: number, id = `t${sequence}`, data?: Record<string, unknown>) { return event(sequence, 'tool_call', { toolCallId: id, title: id, status: 'inProgress', ...data }) }
function groups(events: SessionEvent[]) { return groupTranscript(transcript(events)).filter((item) => item.role === 'tool-group') }

describe('raw event tool-group boundaries', () => {
  it.each([
    event(3, 'user_message', undefined, '继续'), event(3, 'assistant_delta', undefined, '检查中'), event(3, 'assistant_message', undefined, '检查中'),
    event(3, 'notice', undefined, '目录已确认'), event(3, 'error', undefined, 'Connection refused'),
    event(3, 'turn_started'), event(3, 'turn_start'), event(3, 'status', { status: 'idle' }),
    event(3, 'turn_completed'), event(3, 'turn_failed'),
    event(3, 'native_update', { turnId: 'new-turn' }),
  ])('does not join tools across $type $data', (boundary) => {
    const entries = groups([event(1, 'status', { status: 'running' }), tool(2), boundary, tool(4)])
    expect(entries.map((group) => group.items.map((item) => item.key))).toEqual([['e2'], ['e4']])
  })

  it.each([
    event(3, 'status', { status: 'running' }), event(3, 'status', { status: 'waiting_permission' }),
    event(3, 'permission_request', { requestId: 'p' }), event(3, 'permission_resolved', { requestId: 'p' }),
  ])('keeps tools together across mid-turn $type $data', (transition) => {
    const entries = groups([event(1, 'status', { status: 'running' }), tool(2), transition, tool(4)])
    expect(entries.map((group) => group.items.map((item) => item.key))).toEqual([['e2', 'e4']])
  })

  it.each(['reasoning', 'plan', 'contextCompaction'])('groups interleaved %s with surrounding tools', (type) => {
    const entries = groupTranscript(transcript([tool(1), tool(2, 'activity', { type }), tool(3)]))
    expect(entries).toMatchObject([{ role: 'tool-group', items: [{ key: 'e1' }, { key: 'e2' }, { key: 'e3' }] }])
  })

  it('keeps late results in their original group across permission waits, with reusable IDs scoped to new turns', () => {
    const events = [event(1, 'status', { status: 'running' }), tool(2, 'a'), tool(3, 'b'), event(4, 'permission_request', { requestId: 'p' }), event(5, 'status', { status: 'waiting_permission' }), event(6, 'permission_resolved', { requestId: 'p' }), event(7, 'status', { status: 'running' }), event(8, 'tool_result', { toolCallId: 'a', status: 'completed' }), tool(9, 'c'), event(10, 'user_message', undefined, '下一轮'), tool(11, 'a')]
    const entries = groups(events)
    expect(entries.map((group) => group.items.map((item) => item.key))).toEqual([['e2', 'e3', 'e9'], ['e11']])
    expect(entries[0].items[0].events.map((item) => item.sequence)).toEqual([2, 8])
    expect(entries[1].items[0].events).toHaveLength(1)
  })

  it('does not guess anonymous call/result pairs or concatenate delta text across hidden boundaries', () => {
    const entries = transcript([event(1, 'tool_call', undefined, 'anonymous'), event(2, 'tool_result', undefined, 'anonymous')])
    expect(entries).toHaveLength(2)
    const messages = transcript([event(1, 'assistant_delta', undefined, '前一轮'), event(2, 'turn_started'), event(3, 'assistant_delta', undefined, '后一轮')])
    expect(messages.map((item) => item.text)).toEqual(['前一轮', '后一轮'])
  })

  it('does not split streaming assistant_delta across in-place tool_result updates or background subagent tool calls', () => {
    const subA = 'c70da021-9163-4dfe-8fc7-277fc78700b2:call_1'
    const subB = '38f9fddd-a7b8-4ca3-aedd-a75db62cf7d6:call_2'
    const entries = transcript([
      event(1, 'status', { status: 'running' }),
      tool(2, 'call_main'),
      event(3, 'assistant_delta', undefined, '1. `monkeys-server`（Bento Execute'),
      tool(4, subA),
      event(5, 'tool_result', { toolCallId: subA, status: 'in_progress' }),
      event(6, 'assistant_delta', undefined, '、ViewOntology）\n2. `mon'),
      event(7, 'tool_result', { toolCallId: subA, status: 'completed' }),
      event(8, 'assistant_delta', undefined, 'keys-studio`'),
      tool(9, subB),
      event(10, 'tool_result', { toolCallId: 'call_main', status: 'completed' }),
      event(11, 'assistant_delta', undefined, '，完成汇总。'),
    ])
    const assistantItems = entries.filter((item) => item.role === 'assistant')
    expect(assistantItems).toHaveLength(1)
    expect(assistantItems[0].text).toBe('1. `monkeys-server`（Bento Execute、ViewOntology）\n2. `monkeys-studio`，完成汇总。')
    const grouped = groupTranscript(entries)
    expect(grouped.map((item) => item.role)).toEqual(['tool-group', 'assistant'])
    expect(grouped[0].role === 'tool-group' && grouped[0].items).toHaveLength(3)
  })

  it('keeps the same expanded group and original tool details when another call or result arrives', () => {
    const props = { session, eventError: null, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn() }
    const first = tool(1, 'a')
    const second = tool(2, 'b')
    const view = render(<Conversation {...props} events={[first, second]} />)
    const group = screen.getByRole('region', { name: '工具调用组' })
    const toggle = within(group).getByRole('button')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    const details = within(group).getByRole('region', { name: '工具：a' }).querySelector('details')!
    details.open = true
    view.rerender(<Conversation {...props} events={[first, second, tool(3, 'c'), event(4, 'tool_result', { toolCallId: 'a', status: 'completed', rawOutput: '**raw tool output**' })]} />)
    expect(screen.getByRole('region', { name: '工具调用组' })).toBe(group)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(group).getByRole('region', { name: '工具：a' }).querySelector('details')).toBe(details)
    expect(details.open).toBe(true)
    expect(group.querySelector('.tool-call-section pre')?.textContent).toBe('**raw tool output**')
    expect(group.querySelector('.message-markdown')).toBeNull()
  })

  it('renders Markdown in both human and assistant messages while retaining memory and native-ID actions', () => {
    const onSaveMemory = vi.fn()
    const props = { session: { ...session, nativeSessionId: 'native-id' }, eventError: null, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(), onSaveMemory }
    const view = render(<Conversation {...props} events={[event(1, 'user_message', undefined, '**人类问题**\n保留单换行'), event(2, 'assistant_message', undefined, '## 回复\n\n- 已完成')]} />)
    expect(view.container.querySelector('.message-user strong:last-child')?.textContent).toBe('人类问题')
    expect(view.container.querySelector('.message-user .message-markdown p')?.textContent).toBe('人类问题\n保留单换行')
    expect(within(view.container.querySelector<HTMLElement>('.message-assistant')!).getByRole('heading', { level: 2, name: '回复' })).toBeTruthy()
    expect(view.container.querySelector('.message-assistant li')?.textContent).toBe('已完成')
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    expect(screen.getByRole('button', { name: '复制原生会话 ID' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '存为记忆' }))
    expect(onSaveMemory).toHaveBeenCalledOnce()
  })
})
