import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IsolatedHtmlPreview } from './isolated-html-preview'

afterEach(() => vi.unstubAllGlobals())

function getFrame() {
  return screen.getByTitle<HTMLIFrameElement>('HTML 交互预览')
}

function connect(frame: HTMLIFrameElement) {
  const port = { onmessage: vi.fn(), postMessage: vi.fn(), close: vi.fn() }
  const transfer = {}
  const postMessage = vi.fn()
  vi.stubGlobal('MessageChannel', class {
    port1 = port
    port2 = transfer
  })
  Object.defineProperty(frame, 'contentWindow', { value: { length: 1, 0: { postMessage } } })
  fireEvent.load(frame)
  expect(postMessage).toHaveBeenCalledExactlyOnceWith('preview', '*', [transfer])
  return port
}

describe('isolated HTML preview', () => {
  it('keeps arbitrary markup inside a second sandbox under the wrapper policy', () => {
    const source = '<!doctype html><html lang="zh"><body>&quot;"></iframe><script>window.open("/")</script></body></html>'
    const { container } = render(<IsolatedHtmlPreview source={source} />)
    const frame = getFrame()
    const wrapper = new DOMParser().parseFromString(frame.srcdoc, 'text/html')
    const child = wrapper.querySelector('iframe')!
    expect(container.querySelector('script')).toBeNull()
    expect(wrapper.querySelector('script')).toBeNull()
    expect(wrapper.querySelectorAll('iframe')).toHaveLength(1)
    expect(wrapper.querySelector('base')?.getAttribute('href')).toBe('about:srcdoc')
    for (const element of [frame, child]) {
      expect(element.getAttribute('sandbox')).toBe('allow-scripts')
      expect(element.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(element.hasAttribute('src')).toBe(false)
    }
    const policy = wrapper.head.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')!.split('; ')
    for (const directive of ['default-src', 'connect-src', 'frame-src', 'form-action', 'base-uri', 'worker-src', 'object-src']) {
      expect(policy).toContain(directive + " 'none'")
    }
    expect(policy).toContain("script-src 'unsafe-inline'")
    expect(policy).toContain("webrtc 'block'")
    for (const feature of ['camera', 'microphone', 'geolocation', 'clipboard-read', 'usb']) {
      expect(frame.getAttribute('allow')).toContain(feature + " 'none'")
    }
    expect(child.srcdoc.endsWith(source)).toBe(true)
    expect(child.srcdoc.slice(0, -source.length)).toContain('RTCPeerConnection')
  })

  it('keeps the same frame and channel during annotation and restores scroll even on repeated jumps', () => {
    const onScrollPosition = vi.fn()
    const onTextSelection = vi.fn()
    const props = { source: '<button>+1</button>', onScrollPosition, onTextSelection, scrollToPosition: { x: 0, y: 300 } }
    const view = render(<IsolatedHtmlPreview {...props} />)
    const frame = getFrame()
    const port = connect(frame)
    const srcDoc = frame.srcdoc
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 300 })
    frame.focus()
    view.rerender(<IsolatedHtmlPreview {...props} inactive />)
    expect(getFrame()).toBe(frame)
    expect(frame.srcdoc).toBe(srcDoc)
    expect(frame.hasAttribute('inert')).toBe(true)
    expect(frame.tabIndex).toBe(-1)
    expect(frame.style.pointerEvents).toBe('none')
    expect(document.activeElement).toBe(frame.parentElement)
    fireEvent.wheel(frame.parentElement!, { deltaY: 3, deltaMode: 1 })
    expect(port.postMessage).toHaveBeenLastCalledWith({ x: 0, y: 48, relative: true })
    fireEvent.wheel(frame.parentElement!, { deltaY: 40, ctrlKey: true })
    fireEvent.wheel(frame.parentElement!, { deltaY: 40, buttons: 1 })
    port.onmessage({ data: { type: 'scroll', x: -0.2, y: 299.9 } })
    port.onmessage({ data: { type: 'selection', x: 2, y: 8, text: 'hidden' } })
    expect(onScrollPosition).toHaveBeenCalledExactlyOnceWith(0, 300)
    expect(onTextSelection).not.toHaveBeenCalled()
    view.rerender(<IsolatedHtmlPreview {...props} scrollToPosition={{ x: 0, y: 300 }} />)
    expect(frame.hasAttribute('inert')).toBe(false)
    expect(port.postMessage).toHaveBeenCalledTimes(3)
    expect(port.close).not.toHaveBeenCalled()
    view.unmount()
    expect(port.close).toHaveBeenCalledTimes(1)
  })

  it('ignores global messages and malformed or oversized input, and restricts selection coordinates to the viewport', () => {
    const onScrollPosition = vi.fn()
    const onTextSelection = vi.fn()
    const props = { source: '<p>文档</p>', onScrollPosition, onTextSelection }
    const view = render(<IsolatedHtmlPreview {...props} />)
    const frame = getFrame()
    Object.defineProperty(frame, 'clientWidth', { value: 300 })
    Object.defineProperty(frame, 'clientHeight', { value: 120 })
    const port = connect(frame)
    const selection = { type: 'selection', x: -1, y: 999, text: '📖'.repeat(501) }
    window.dispatchEvent(new MessageEvent('message', { data: selection }))
    for (const data of [null, 7, {}, { type: 'scroll', x: 0, y: '30' }, { type: 'scroll', x: 1e9, y: 3 },
      { ...selection, x: NaN }, { ...selection, y: Infinity }, { ...selection, text: '\0' },
      { ...selection, text: 'a'.repeat(502) }, { ...selection, text: {} }]) {
      port.onmessage({ data })
    }
    expect(onScrollPosition).not.toHaveBeenCalled()
    expect(onTextSelection).not.toHaveBeenCalled()
    port.onmessage({ data: selection })
    expect(onTextSelection).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 120, text: selection.text })
    port.onmessage({ data: { type: 'clear' } })
    expect(onTextSelection).toHaveBeenLastCalledWith(null)
    view.rerender(<IsolatedHtmlPreview {...props} source="<b>新页面</b>" />)
    expect(port.close).toHaveBeenCalledTimes(1)
    port.onmessage({ data: selection })
    expect(onTextSelection).toHaveBeenLastCalledWith(null)
  })
})
