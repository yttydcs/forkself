import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ToolTranscriptItem } from './conversation-tools'
import { ToolCallGroup } from './tool-call-group'
import type { SessionEvent, SessionStatus } from './types'

function event(id: string, type: string, data: Record<string, unknown>): SessionEvent {
  return { eventId: id, sessionId: 'session', sequence: 1, type, data, createdAt: '2026-11-29T00:00:00Z' }
}

function item(id: string, status: string, extra: Record<string, unknown> = {}, groupKey = 'turn-1:tools-1'): ToolTranscriptItem {
  const entry = event(`${id}-start`, 'tool_call', { toolCallId: id, toolName: id, status, ...extra })
  return { key: entry.eventId, role: 'detail', text: '', event: entry, events: [entry], groupKey }
}

function updated(entry: ToolTranscriptItem, data: Record<string, unknown>): ToolTranscriptItem {
  const result = event(`${entry.key}-result`, 'tool_result', { toolCallId: entry.events[0].data?.toolCallId, ...data })
  return { ...entry, event: result, events: [...entry.events, result] }
}

describe('grouped native tools', () => {
  it('starts compact and reveals each original input, output and raw event on demand', () => {
    const first = updated(item('bash', 'in_progress', { args: { command: 'npm test' } }), { status: 'completed', result: { content: [{ type: 'text', text: '测试通过' }] } })
    const second = updated(item('read', 'in_progress', { rawInput: { path: 'README.md' } }), { status: 'completed', rawOutput: '<script>literal output</script>', opaque: 'native-field' })
    const view = render(<ToolCallGroup items={[first, second]} sessionStatus="idle" />)
    const toggle = screen.getByRole('button', { name: /工具调用 · 2 项/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('bash')
    expect(toggle.textContent).toContain('read')
    expect(view.container.querySelectorAll('.tool-call-card')).toHaveLength(0)
    expect(screen.getByText('已完成')).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const firstCard = screen.getByRole('region', { name: '工具：bash' })
    const secondCard = screen.getByRole('region', { name: '工具：read' })
    expect(firstCard.querySelector('.tool-call-section pre')?.textContent).toContain('npm test')
    expect(firstCard.textContent).toContain('测试通过')
    expect(secondCard.textContent).toContain('<script>literal output</script>')
    expect(secondCard.querySelector('.tool-call-raw pre')?.textContent).toContain('native-field')
    expect(view.container.querySelector('script')).toBeNull()
    expect(firstCard.querySelector('summary.tool-call-heading')).toBeTruthy()
    expect(within(firstCard).queryByText('查看详情')).toBeNull()
  })

  it('keeps a live group active while retaining a failure in its collapsed summary', () => {
    const running = item('bash', 'in_progress')
    const failed = updated(item('read', 'in_progress'), { status: 'completed', isError: true, result: 'access denied' })
    const view = render(<ToolCallGroup items={[running, failed]} sessionStatus="running" />)
    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.getByText('有失败')).toBeTruthy()
    expect(screen.queryByText('已完成')).toBeNull()

    view.rerender(<ToolCallGroup items={[updated(running, { status: 'completed' }), failed]} sessionStatus="idle" />)
    expect(screen.getByText('有调用失败')).toBeTruthy()
    expect(screen.queryByText('执行中')).toBeNull()
    expect(view.container.querySelector('.tool-call-group-failed')).toBeTruthy()
  })

  it('renders a single tool call directly without wrapping it in a collapsible group', () => {
    const single = item('bash', 'in_progress', { args: { command: 'npm test' } })
    render(<ToolCallGroup items={[single]} sessionStatus="running" />)
    expect(screen.queryByRole('region', { name: '工具调用组' })).toBeNull()
    expect(screen.getByRole('region', { name: '工具：bash' })).toBeTruthy()
    expect(screen.getByText('执行中')).toBeTruthy()
  })

  it('preserves expanded tool details when a different tool is inserted or a native update arrives', () => {
    const first = item('bash', 'in_progress', { args: { command: 'npm test' } })
    const second = item('grep', 'completed')
    const view = render(<ToolCallGroup items={[first, second]} sessionStatus="running" />)
    fireEvent.click(screen.getByRole('button', { name: /工具调用/ }))
    const firstCard = screen.getByRole('region', { name: '工具：bash' })
    const details = firstCard.querySelector<HTMLDetailsElement>('.tool-call-details')!
    const raw = firstCard.querySelector<HTMLDetailsElement>('.tool-call-raw')!
    details.open = true
    raw.open = true

    const completed = updated(first, { status: 'completed', result: 'done' })
    view.rerender(<ToolCallGroup items={[item('earlier', 'completed'), completed, second]} sessionStatus="running" />)
    expect(screen.getByRole('button', { name: /工具调用 · 3 项/ }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('region', { name: '工具：bash' })).toBe(firstCard)
    expect(firstCard.querySelector('.tool-call-details')).toBe(details)
    expect(details.open).toBe(true)
    expect(raw.open).toBe(true)
    expect(firstCard.textContent).toContain('done')
    expect(view.container.querySelectorAll('.tool-call-card')).toHaveLength(3)
  })

  it.each([
    { status: 'running', toolStatus: 'pending', label: '等待执行' },
    { status: 'idle', toolStatus: 'in_progress', label: '状态未确认' },
    { status: 'interrupted', toolStatus: 'pending', label: '状态未确认' },
    { status: 'idle', toolStatus: 'cancelled', label: '有调用取消' },
    { status: 'idle', toolStatus: 'completed', label: '已完成' },
  ] satisfies { status: SessionStatus; toolStatus: string; label: string }[])('reports $label without treating session termination as tool success ($status/$toolStatus)', ({ status, toolStatus, label }) => {
    render(<ToolCallGroup items={[item('first', 'completed'), item('second', toolStatus)]} sessionStatus={status} />)
    expect(screen.getByText(label)).toBeTruthy()
    if (label !== '已完成') expect(screen.queryByText('已完成')).toBeNull()
  })

  it('prioritizes failed over unknown/plain calls and keeps plain tool_call groups calm as 已调用', () => {
    const plainOne: ToolTranscriptItem = {
      key: 'p1',
      role: 'detail',
      text: 'bash',
      event: event('p1', 'tool_call', { toolCallId: 'p1', toolName: 'bash' }),
      events: [event('p1', 'tool_call', { toolCallId: 'p1', toolName: 'bash' })],
      groupKey: 'turn-1',
    }
    const plainTwo: ToolTranscriptItem = {
      key: 'p2',
      role: 'detail',
      text: 'read',
      event: event('p2', 'tool_call', { toolCallId: 'p2', toolName: 'read' }),
      events: [event('p2', 'tool_call', { toolCallId: 'p2', toolName: 'read' })],
      groupKey: 'turn-1',
    }
    const view = render(<ToolCallGroup items={[plainOne, plainTwo]} sessionStatus="idle" />)
    expect(screen.getByText('已调用')).toBeTruthy()
    expect(screen.queryByText('状态未确认')).toBeNull()

    const failed = updated(item('write', 'in_progress', {}, 'turn-1'), { status: 'completed', isError: true })
    view.rerender(<ToolCallGroup items={[plainOne, failed]} sessionStatus="idle" />)
    expect(screen.getByText('有调用失败')).toBeTruthy()
    expect(screen.queryByText('状态未确认')).toBeNull()
  })

  it('does not convert an incomplete ACP update into group completion', () => {
    const partial = updated(item('ACP', 'in_progress', { sessionUpdate: 'tool_call' }), { sessionUpdate: 'tool_call_update', content: [{ type: 'text', text: 'partial' }] })
    const second = item('other', 'completed')
    render(<ToolCallGroup items={[partial, second]} sessionStatus="running" />)
    expect(screen.getByText('执行中')).toBeTruthy()
    expect(screen.queryByText('已完成')).toBeNull()
  })

  it('reveals tools and reasoning in chronological order from one group', () => {
    render(<ToolCallGroup items={[item('bash', 'completed'), item('thought', 'completed', { type: 'reasoning' }), item('read', 'completed')]} sessionStatus="idle" />)
    const group = within(screen.getByRole('region', { name: '工具调用组' }))
    const toggle = group.getByRole('button', { name: /工具调用 · 2 项.*bash、read · 含思考/ })
    fireEvent.click(toggle)
    expect(group.getAllByRole('region').map(card => card.getAttribute('aria-label'))).toEqual(['工具：bash', '活动：thought', '工具：read'])
  })

  it('shows 思考中 while trailing reasoning continues after tools complete', () => {
    render(<ToolCallGroup items={[item('bash', 'completed'), item('read', 'completed'), item('thought', 'in_progress', { type: 'reasoning' })]} sessionStatus="running" />)
    const group = screen.getByRole('region', { name: '工具调用组' })
    expect(group.querySelector('.tool-call-group-state')?.textContent).toBe('思考中')
  })

  it('groups reasoning and plan as a thinking process', () => {
    render(<ToolCallGroup items={[item('thought', 'completed', { type: 'reasoning' }), item('plan', 'completed', { type: 'plan' })]} sessionStatus="idle" />)
    const group = within(screen.getByRole('region', { name: '思考过程组' }))
    expect(group.getByRole('button', { name: /思考过程 · 2 项/ })).toBeTruthy()
  })

  it('does not combine explicitly different timeline segments', () => {
    render(<ToolCallGroup items={[item('before', 'completed'), item('after', 'completed', {}, 'turn-2:tools-1')]} sessionStatus="idle" />)
    expect(screen.queryByRole('region', { name: '工具调用组' })).toBeNull()
    expect(screen.getByRole('region', { name: '工具：before' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '工具：after' })).toBeTruthy()
  })
})
