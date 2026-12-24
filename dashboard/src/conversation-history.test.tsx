import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Conversation } from './conversation'
import type { Session, SessionEvent } from './types'
import type { EarlierHistory } from './use-earlier-history'

const session: Session = {
  id: 's', machineId: 'm', harnessId: 'pi', cwd: '/work', title: 'Conversation', status: 'idle',
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
  createdAt: '', updatedAt: '',
}
const event = (sequence: number, type = 'user_message', data?: Record<string, unknown>): SessionEvent => ({
  eventId: String(sequence), sessionId: session.id, sequence, type, text: '消息 ' + sequence, data, createdAt: '',
})
const props = {
  session, events: [event(20), event(21)], eventError: null, busy: false,
  onAction: vi.fn(), onMachine: vi.fn(), onResume: vi.fn(),
}

function earlier(): EarlierHistory {
  return { before: 20, partialTurn: false, loading: false, load: vi.fn() }
}

function scrollTo(element: HTMLElement, top: number) {
  element.scrollTop = top
  fireEvent.scroll(element)
}

function frame() {
  act(() => { vi.advanceTimersToNextFrame() })
}

function viewport(scroll: HTMLElement, height = 500, content = 500) {
  const size = { height, content }
  let top = 0
  Object.defineProperties(scroll, {
    clientHeight: { get: () => size.height },
    scrollHeight: { get: () => Math.max(size.height, size.content) },
    scrollTop: {
      get: () => top,
      set: (value: number) => { top = Math.max(0, Math.min(value, size.content - size.height)) },
    },
  })
  return size
}

describe('diagnostics across history pages', () => {
  const raw = JSON.stringify({ additionalDetails: null, codexErrorInfo: 'other', message: 'workspace routing discovery failed', misalignment: null })
  const error = 'Codex: ' + raw

  it('shows a previous Codex failure only at its original position once the older page loads', () => {
    const active = { ...session, status: 'running' as const, error }
    const recent = [event(20, 'status', { status: 'running' }), event(21), event(22, 'assistant_delta')]
    const view = render(<Conversation {...props} session={active} events={recent} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-card')).toBeNull()

    const previous = [
      { ...event(1, 'error'), text: raw },
      event(2, 'status', { status: 'idle', turnFailed: true }),
      { ...event(3, 'error'), text: error },
    ]
    view.rerender(<Conversation {...props} session={active} events={[...previous, ...recent]} />)
    const [card, message] = view.container.querySelectorAll('.diagnostic-card, .message-user')
    expect(view.container.querySelectorAll('.diagnostic-card')).toHaveLength(1)
    expect(card.querySelector('pre')?.textContent).toContain('事件 1')
    expect(card.querySelector('pre')?.textContent).toContain('事件 3')
    expect(message.textContent).toContain('消息 21')
  })

  it.each(['waiting_permission', 'idle', 'closed'] as const)('does not append a stale snapshot to a %s session', status => {
    const view = render(<Conversation {...props} session={{ ...session, status, error }} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-card')).toBeNull()
  })

  it('keeps current failures even when the error event is unavailable', () => {
    const view = render(<Conversation {...props} session={{ ...session, status: 'error', error }} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-details pre')?.textContent).toContain('workspace routing discovery failed')
    const failed = [event(20), event(21, 'status', { status: 'idle', turnFailed: true })]
    view.rerender(<Conversation {...props} session={{ ...session, error }} events={failed} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-details pre')?.textContent).toContain('workspace routing discovery failed')
    view.rerender(<Conversation {...props} session={{ ...session, error }} events={[...failed, event(22)]} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-card')).toBeNull()
  })

  it('waits for complete empty history before using an idle session-only failure', () => {
    const view = render(<Conversation {...props} session={{ ...session, error }} events={[]} historyReady={false} />)
    expect(view.container.querySelector('.diagnostic-card')).toBeNull()
    view.rerender(<Conversation {...props} session={{ ...session, error }} events={[]} earlierHistory={earlier()} />)
    expect(view.container.querySelector('.diagnostic-card')).toBeNull()
    view.rerender(<Conversation {...props} session={{ ...session, error }} events={[]} />)
    expect(view.container.querySelectorAll('.diagnostic-card')).toHaveLength(1)
  })
})

describe('earlier messages', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it.each([0.8, 1, 2, 10, 40])('keeps a reader %s pixels above the latest message through streaming and resizes', distance => {
    let resize!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(element: Element) { if (element.matches('.conversation-scroll')) resize = this.notify }
      disconnect() {}
    })
    const read = vi.fn()
    const renderEvents = (events: SessionEvent[]) => <Conversation {...props} events={events} onReadThrough={read} />
    const view = render(renderEvents([]))
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    const size = viewport(scroll, 500, 1200)
    scroll.getClientRects = () => [new DOMRect(0, 0, 400, 500)] as unknown as DOMRectList
    const first = [event(1), event(2, 'assistant_message')]
    view.rerender(renderEvents(first))
    scrollTo(scroll, 700)
    read.mockClear()
    scrollTo(scroll, 700 - distance)
    view.rerender(renderEvents([...first, event(3, 'assistant_delta')]))
    expect(scroll.scrollTop).toBe(700 - distance)
    size.content += 80
    act(resize)
    view.rerender(renderEvents([...first, event(4, 'assistant_message')]))
    expect(scroll.scrollTop).toBe(700 - distance)
    expect(read).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '回到最新' })).toBeTruthy()
    scrollTo(scroll, 779.75)
    expect(read).toHaveBeenLastCalledWith(4)
    expect(screen.queryByRole('button', { name: '回到最新' })).toBeNull()
    size.content += 150
    act(resize)
    expect(scroll.scrollTop).toBe(930)
  })

  it('follows the latest through browser scroll anchoring when delayed row layout shortens the transcript', () => {
    const view = render(<Conversation {...props} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    const size = viewport(scroll, 590, 5433)
    scrollTo(scroll, 4843)
    size.content = 5147
    scrollTo(scroll, 4553)
    expect(scroll.scrollTop).toBe(4557)
    expect(screen.queryByRole('button', { name: '回到最新' })).toBeNull()
    size.content += 82
    view.rerender(<Conversation {...props} events={[...props.events, event(22, 'assistant_delta')]} />)
    expect(scroll.scrollTop).toBe(4639)
  })

  it('respects native scroll motion even when a message is rendered before the scroll event', () => {
    const view = render(<Conversation {...props} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    viewport(scroll, 500, 1500)
    scrollTo(scroll, 1000)
    scroll.scrollTop -= 8
    view.rerender(<Conversation {...props} events={[...props.events, event(22, 'assistant_delta')]} />)
    expect(scroll.scrollTop).toBe(992)
    fireEvent.click(screen.getByRole('button', { name: '回到最新' }))
    expect(scroll.scrollTop).toBe(1000)
  })

  it('fills a short first page without a click, following the newest message until there is a scroll buffer', () => {
    vi.useFakeTimers()
    const history = earlier()
    const view = render(<Conversation {...props} earlierHistory={history} historyReady={false} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    const size = viewport(scroll)
    frame()
    expect(history.load).not.toHaveBeenCalled()
    view.rerender(<Conversation {...props} earlierHistory={history} />)
    frame()
    expect(history.load).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('加载更早的消息')).toBeNull()
    view.rerender(<Conversation {...props} earlierHistory={{ ...history, loading: true }} />)
    frame()
    expect(history.load).toHaveBeenCalledTimes(1)
    size.content = 750
    const more = [event(14), ...props.events]
    view.rerender(<Conversation {...props} events={more} earlierHistory={{ ...history, before: 14 }} />)
    frame()
    expect(history.load).toHaveBeenCalledTimes(2)
    expect(scroll.scrollTop).toBe(250)
    size.content = 1250
    view.rerender(<Conversation {...props} events={[event(9), ...more]} earlierHistory={{ ...history, before: 9 }} />)
    frame()
    expect(scroll.scrollTop).toBe(750)
    expect(history.load).toHaveBeenCalledTimes(2)
  })

  it('waits for a visible viewport, and rechecks if the split becomes taller', () => {
    vi.useFakeTimers()
    let resize!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(element: Element) { if (element.matches('.conversation-scroll')) resize = this.notify }
      disconnect() {}
    })
    const history = earlier()
    const view = render(<Conversation {...props} earlierHistory={history} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    const size = viewport(scroll, 0, 1200)
    frame()
    act(resize)
    size.height = 400
    act(resize)
    expect(history.load).not.toHaveBeenCalled()
    size.height = 800
    act(resize)
    act(resize)
    expect(scroll.scrollTop).toBe(400)
    expect(history.load).toHaveBeenCalledTimes(1)
  })

  it('starts before reaching the top, chains a small prepend and stays anchored while reading', () => {
    vi.useFakeTimers()
    const history = earlier()
    const view = render(<Conversation {...props} historyReady={false} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    const size = viewport(scroll, 500, 1500)
    view.rerender(<Conversation {...props} earlierHistory={history} />)
    frame()
    expect(history.load).not.toHaveBeenCalled()
    scrollTo(scroll, 220)
    expect(history.load).toHaveBeenCalledTimes(1)
    scrollTo(scroll, 150)
    size.content += 100
    const more = [event(16), ...props.events]
    view.rerender(<Conversation {...props} events={more} earlierHistory={{ ...history, before: 16 }} />)
    expect(scroll.scrollTop).toBe(250)
    frame()
    expect(history.load).toHaveBeenCalledTimes(2)
    size.content += 500
    view.rerender(<Conversation {...props} events={[event(10), ...more]} earlierHistory={{ ...history, before: 10 }} />)
    frame()
    expect(scroll.scrollTop).toBe(750)
    expect(history.load).toHaveBeenCalledTimes(2)
  })

  it('bounds automatic reads for invisible event batches and accepts a wheel or key even without a scrollbar', () => {
    vi.useFakeTimers()
    const history = earlier()
    const view = render(<Conversation {...props} earlierHistory={history} />)
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    viewport(scroll)
    frame()
    for (let i = 1; i <= 6; i++) {
      view.rerender(<Conversation {...props} earlierHistory={{ ...history, before: 20 - i }} />)
      frame()
    }
    expect(history.load).toHaveBeenCalledTimes(6)
    fireEvent.wheel(scroll, { deltaY: 100 })
    expect(history.load).toHaveBeenCalledTimes(6)
    fireEvent.wheel(scroll, { deltaY: -100 })
    fireEvent.wheel(scroll, { deltaY: -100 })
    expect(history.load).toHaveBeenCalledTimes(7)
    view.rerender(<Conversation {...props} earlierHistory={{ ...history, before: 12 }} />)
    fireEvent.keyDown(scroll, { key: 'PageUp' })
    expect(history.load).toHaveBeenCalledTimes(8)
  })

  it('offers manual retry only after an error and never hides the existing messages', () => {
    vi.useFakeTimers()
    const history = { ...earlier(), partialTurn: true }
    const view = render(<Conversation {...props} earlierHistory={history} historyReady={false} />)
    expect(screen.queryByText('加载更早的消息')).toBeNull()
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    Object.defineProperties(scroll, { clientHeight: { value: 500 }, scrollHeight: { value: 500 } })
    view.rerender(<Conversation {...props} earlierHistory={history} />)
    expect(screen.queryByText('本轮还有更早的内容')).toBeNull()
    frame()
    scrollTo(scroll, 0)
    expect(screen.queryByText('加载更早的消息')).toBeNull()
    expect(history.load).toHaveBeenCalledTimes(1)
    view.rerender(<Conversation {...props} earlierHistory={{ ...history, loading: true }} />)
    expect(screen.getByText('正在加载更早的消息…').closest('button')).toBeNull()
    view.rerender(<Conversation {...props} earlierHistory={{ ...history, error: '连接断开' }} />)
    frame()
    fireEvent.wheel(scroll, { deltaY: -100 })
    expect(screen.getByText(/连接断开/)).toBeTruthy()
    expect(scroll.textContent).toContain('消息 20')
    scrollTo(scroll, 100)
    scrollTo(scroll, 0)
    expect(history.load).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByText('重试加载更早的消息'))
    view.rerender(<Conversation {...props} />)
    frame()
    scrollTo(scroll, 0)
    expect(history.load).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('本轮还有更早的内容')).toBeNull()
  })

  it('preserves the visible row in each pane despite a live append and an in-flight scroll', () => {
    const resize = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(element: Element) { resize.set(element, this.notify) }
      disconnect() {}
    })
    const history = earlier()
    const panes = (events: SessionEvent[], earlierHistory?: EarlierHistory) => (
      <>{['left', 'right'].map(id => <Conversation key={id} {...props} events={events} earlierHistory={earlierHistory} />)}</>
    )
    const view = render(panes(props.events, history))
    const [left, right] = view.container.querySelectorAll<HTMLElement>('.conversation-scroll')
    let inserted = 0
    for (const scroll of [left, right]) {
      Object.defineProperties(scroll, {
        clientHeight: { value: 500 },
        scrollHeight: { get: () => 1200 + inserted + (inserted ? 150 : 0) },
      })
      scroll.getBoundingClientRect = () => new DOMRect(0, 10, 400, 500)
      const row = scroll.querySelector<HTMLElement>('[data-focus-seq="20"]')!
      row.getBoundingClientRect = () => new DOMRect(0, 70 + inserted - scroll.scrollTop, 400, 400)
      scrollTo(scroll, 200)
    }
    scrollTo(left, 20)
    scrollTo(left, 0)
    expect(history.load).toHaveBeenCalledTimes(1)
    view.rerender(panes(props.events, { ...history, loading: true }))
    scrollTo(right, 140)
    inserted = 360
    view.rerender(panes([event(1), ...props.events, event(22)]))
    expect(left.scrollTop).toBe(360)
    expect(right.scrollTop).toBe(500)
    inserted = 285 // The browser replaces estimated heights after content-visibility layout.
    for (const scroll of [left, right]) resize.get(scroll.querySelector('.transcript')!)!()
    expect(left.scrollTop).toBe(285)
    expect(right.scrollTop).toBe(425)
    scrollTo(right, 240)
    inserted = 270
    for (const scroll of [left, right]) resize.get(scroll.querySelector('.transcript')!)!()
    expect(left.scrollTop).toBe(270)
    expect(right.scrollTop).toBe(240)
    expect(history.load).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('加载更早的消息')).toBeNull()
  })

  it('honors an explicit jump to an unloaded sequence without highlighting the first visible row instead', () => {
    const history = earlier()
    const register = vi.fn()
    const shared = { ...props, onRegisterPresenceActions: register }
    const view = render(<Conversation {...shared} earlierHistory={history} />)
    const actions = register.mock.lastCall![0]
    expect(actions.describeFocus(8)).toBe('正在看更早的消息')
    act(() => actions.jumpToSequence(8))
    expect(history.load).toHaveBeenCalledTimes(1)
    expect(view.container.querySelector('.is-presence-jump-highlight')).toBeNull()
    view.rerender(<Conversation {...shared} events={[event(12), ...props.events]} earlierHistory={{ ...history, before: 12 }} />)
    expect(history.load).toHaveBeenCalledTimes(2)
    view.rerender(<Conversation {...shared} events={[event(8), event(12), ...props.events]} earlierHistory={{ ...history, before: 8 }} />)
    expect(view.container.querySelector('.is-presence-jump-highlight')?.getAttribute('data-focus-seq')).toBe('8')
    expect(history.load).toHaveBeenCalledTimes(2)
  })

  it('keeps historical approvals inactive and updates the scope of the artifact list', () => {
    const history = earlier()
    const events = [event(20, 'file_delivery', { attachments: [{ assetId: 'a1', name: '结果.md', size: 90, mediaType: 'text/plain' }] })]
    const view = render(<Conversation {...props} events={events} earlierHistory={history} />)
    fireEvent.click(screen.getByRole('button', { name: '产出物 (1)' }))
    expect(screen.getByText('已加载消息中的产出物')).toBeTruthy()
    const request = event(4, 'permission_request', { requestId: 'first', title: '旧审批', options: [{ id: 'ok', name: '同意' }] })
    view.rerender(<Conversation {...props} events={[request, ...events]} />)
    expect(screen.queryByText('旧审批')).toBeNull()
    expect(screen.getByText('本会话产出物')).toBeTruthy()
    view.rerender(<Conversation {...props} session={{ ...session, status: 'waiting_permission' }} earlierHistory={history} />)
    fireEvent.click(screen.getByText('查看更早的请求'))
    expect(history.load).toHaveBeenCalledTimes(1)
    view.rerender(<Conversation {...props} session={{ ...session, status: 'waiting_permission' }} events={[request, ...events]} />)
    expect(screen.getByText('旧审批')).toBeTruthy()
  })
})
