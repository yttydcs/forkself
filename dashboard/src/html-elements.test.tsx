import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { htmlElementChannel, maxPreviewElements, type HtmlElementReader } from './html-elements'
import type { PreviewSurface } from './preview-capture-context'
import { IsolatedHtmlPreview } from './isolated-html-preview'

const button = {
  x: .1, y: .3, width: .5, height: .1,
  element: { tag: 'button', id: 'save', className: 'primary', label: '保存', color: '#0000dd', fontSize: '14px' },
}
const snapshot = { width: 900, height: 600, scrollX: 0, scrollY: 124, elements: [button] }

function setup() {
  const register = vi.fn<(read: HtmlElementReader | null) => void>()
  const props = { source: '<button>保存</button>', registerCapture: (surface: PreviewSurface | null) => register(surface?.readElements ?? null) }
  const view = render(<IsolatedHtmlPreview {...props} />)
  const frame = screen.getByTitle<HTMLIFrameElement>('HTML 交互预览')
  Object.defineProperties(frame, {
    contentWindow: { value: { length: 1, 0: { postMessage: vi.fn() } } },
    clientWidth: { value: 900 }, clientHeight: { value: 600 },
  })
  const port = { onmessage: vi.fn(), postMessage: vi.fn(), close: vi.fn() }
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
  const reader = register.mock.calls.at(-1)![0]!
  const read = (signal = new AbortController().signal) => reader(signal)
  const reply = (value: unknown, id = port.postMessage.mock.lastCall![0].id) =>
    port.onmessage({ data: { type: 'elements', id, snapshot: value } })
  return { view, props, register, frame, port, read, reply }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('on-demand HTML element snapshots', () => {
  it('sends only a request ID through the frame port and matches the requested viewport', async () => {
    const { view, props, frame, port, read, reply } = setup()
    await expect(read()).resolves.toBeNull()
    fireEvent.load(frame)
    view.rerender(<IsolatedHtmlPreview {...props} inactive />)
    expect(port.postMessage).not.toHaveBeenCalled()
    const result = read()
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'elements', id: 1 })
    reply(null, 32)
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'elements', id: 1, snapshot: null } }))
    reply(snapshot)
    await expect(result).resolves.toEqual(snapshot)
  })

  it('rejects untrusted indexes as a whole instead of attaching partial or mismatched geometry', async () => {
    const { frame, read, reply } = setup()
    fireEvent.load(frame)
    for (const invalid of [
      null, [], { ...snapshot, width: 480 }, { ...snapshot, height: 601 }, { ...snapshot, scrollX: -1 },
      { ...snapshot, scrollY: Infinity }, { ...snapshot, elements: Array(maxPreviewElements + 1).fill(button) },
      ...[null, { ...button, x: NaN }, { ...button, y: -.1 }, { ...button, x: .9 }, { ...button, height: 0 },
        { ...button, model: {} }, { ...button, element: { tag: 'input' } }, { ...button, element: { tag: 'button', value: 'private' } },
        { ...button, element: { tag: 'button', label: 'a'.repeat(81) } },
      ].map(entry => ({ ...snapshot, elements: [button, entry] })),
    ]) {
      const result = read()
      reply(invalid)
      await expect(result).resolves.toBeNull()
    }
  })

  it('aborts, times out and ignores delayed replies while allowing another capture', async () => {
    vi.useFakeTimers()
    const { frame, port } = setup()
    const { read, receive } = htmlElementChannel(frame, port)
    const controller = new AbortController()
    const interrupted = read(controller.signal)
    controller.abort()
    await expect(interrupted).resolves.toBeNull()
    await expect(read(controller.signal)).resolves.toBeNull()
    const timeout = read(new AbortController().signal)
    receive({ type: 'elements', snapshot, id: 1 })
    vi.advanceTimersByTime(1000)
    await expect(timeout).resolves.toBeNull()
    const final = read(new AbortController().signal)
    receive({ type: 'elements', snapshot: null, id: 2 })
    receive({ type: 'elements', snapshot, id: 3 })
    await expect(final).resolves.toEqual(snapshot)
    expect(port.postMessage).toHaveBeenCalledTimes(3)
  })

  it('cancels requests and revokes old readers on source change or unmount', async () => {
    const { frame, port, read, register, view, props } = setup()
    fireEvent.load(frame)
    const result = read()
    view.rerender(<IsolatedHtmlPreview {...props} source="<p>第二页</p>" />)
    await expect(result).resolves.toBeNull()
    expect(port.close).toHaveBeenCalledOnce()
    expect(register).toHaveBeenNthCalledWith(2, null)
    fireEvent.load(frame)
    await expect(read()).resolves.toBeNull()
    const next = register.mock.calls.at(-1)![0]!(new AbortController().signal)
    view.unmount()
    await expect(next).resolves.toBeNull()
    expect(register).toHaveBeenLastCalledWith(null)
  })
})
