import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Conversation } from './conversation'
import type { Session, SessionEvent } from './types'

const session: Session = { id: 's', machineId: 'm', harnessId: 'pi', cwd: '/work', title: 'Conversation', status: 'idle', capabilities: { prompt: true, interrupt: true, permissions: false, resume: true, steer: false }, createdAt: '', updatedAt: '' }
const event = (sequence: number): SessionEvent => ({ eventId: String(sequence), sessionId: session.id, sequence, type: 'assistant_message', text: 'A completed reply ' + sequence, createdAt: '' })

describe('rendered result visibility', () => {
  it('positions and acknowledges the first visible transcript even when the final history page was empty', () => {
    const onReadThrough = vi.fn()
    const props = { session, events: [event(100)], eventError: null, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(), onReadThrough }
    const view = render(<Conversation {...props} historyReady={false} />)
    const scroll = view.container.querySelector('.conversation-scroll')!
    Object.defineProperties(scroll, { scrollHeight: { value: 1200 }, clientHeight: { value: 500 } })
    scroll.getClientRects = () => [{ height: 500 }] as unknown as DOMRectList
    expect(scroll.textContent).not.toContain('A completed reply 100')
    expect(scroll.textContent).toContain('正在同步消息')
    expect(onReadThrough).not.toHaveBeenCalled()
    view.rerender(<Conversation {...props} historyReady />)
    expect(scroll.textContent).toContain('A completed reply 100')
    expect(scroll.scrollTop).toBe(1200)
    expect(onReadThrough).toHaveBeenCalledWith(100)
  })

  it('keeps partial history readable on sync failure without acknowledging it', () => {
    const onReadThrough = vi.fn()
    const props = { session, events: [event(100)], historyReady: false, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(), onReadThrough }
    const view = render(<Conversation {...props} eventError={null} />)
    view.rerender(<Conversation {...props} eventError="offline" />)
    expect(view.container.querySelector('.transcript')?.textContent).toContain('A completed reply 100')
    expect(onReadThrough).not.toHaveBeenCalled()
  })

  it('does not acknowledge new results while the user is reading older history', () => {
    const onReadThrough = vi.fn()
    const props = { session, eventError: null, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(), onReadThrough }
    const view = render(<Conversation {...props} events={[event(5)]} onReadThrough={undefined} />)
    const scroll = view.container.querySelector('.conversation-scroll')!
    Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 500 }, scrollTop: { configurable: true, writable: true, value: 0 } })
    scroll.getClientRects = () => [{ height: 500 }] as unknown as DOMRectList
    view.rerender(<Conversation {...props} events={[event(5)]} />)
    expect(onReadThrough).toHaveBeenLastCalledWith(5)
    scroll.scrollTop = 0
    fireEvent.scroll(scroll)
    onReadThrough.mockClear()
    view.rerender(<Conversation {...props} events={[event(5), event(9)]} />)
    expect(onReadThrough).not.toHaveBeenCalled()
    scroll.scrollTop = 800
    fireEvent.scroll(scroll)
    expect(onReadThrough).toHaveBeenLastCalledWith(9)
  })

  it('does not acknowledge a failed event sync or a pane with no active receipt callback', () => {
    const onReadThrough = vi.fn()
    const props = { session, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn() }
    const view = render(<Conversation {...props} events={[event(8)]} eventError="offline" onReadThrough={onReadThrough} />)
    expect(onReadThrough).not.toHaveBeenCalled()
    view.rerender(<Conversation {...props} events={[event(8)]} eventError={null} />)
    expect(onReadThrough).not.toHaveBeenCalled()
  })

  it('keeps collapsed tools separate from the original result cursor and does not read an unseen final message', () => {
    const onReadThrough = vi.fn()
    const props = { session, eventError: null, busy: false, onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(), onReadThrough }
    const tools: SessionEvent[] = [
      { ...event(1), type: 'tool_call', text: undefined, data: { toolCallId: 'a' } },
      { ...event(2), type: 'tool_call', text: undefined, data: { toolCallId: 'b' } },
      { ...event(7), type: 'tool_result', text: undefined, data: { toolCallId: 'a', status: 'completed' } },
      { ...event(8), type: 'tool_result', text: undefined, data: { toolCallId: 'b', status: 'completed' } },
    ]
    const view = render(<Conversation {...props} events={tools} onReadThrough={undefined} />)
    const scroll = view.container.querySelector('.conversation-scroll')!
    Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 500 }, scrollTop: { configurable: true, writable: true, value: 0 } })
    scroll.getClientRects = () => [{ height: 500 }] as unknown as DOMRectList
    view.rerender(<Conversation {...props} events={tools} />)
    expect(onReadThrough).toHaveBeenLastCalledWith(8)
    expect(view.container.querySelector('.tool-call-group-summary')?.getAttribute('aria-expanded')).toBe('false')
    scroll.scrollTop = 0
    fireEvent.scroll(scroll)
    onReadThrough.mockClear()
    view.rerender(<Conversation {...props} events={[...tools, event(11)]} />)
    expect(onReadThrough).not.toHaveBeenCalled()
    scroll.scrollTop = 800
    fireEvent.scroll(scroll)
    expect(onReadThrough).toHaveBeenLastCalledWith(11)
  })
})
