import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PersonalPluginFrame } from './personal-plugin-frame'

const props = {
  html: '<!doctype html><script>window.onmessage = () => {}</script>',
  bytes: new Uint8Array([0, 3, 255, 2]).subarray(1, 3),
  name: '私有文件.xyz', mime: 'application/x-xyz', title: '个人插件',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function getFrame() {
  return screen.getByTitle<HTMLIFrameElement>(props.title)
}

function connect() {
  const frame = getFrame()
  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: vi.fn() }
  const transfer = {}
  const send = vi.fn()
  vi.stubGlobal('MessageChannel', class {
    port1 = port
    port2 = transfer
  })
  Object.defineProperty(frame, 'contentWindow', { value: { length: 1, 0: { postMessage: send } } })
  fireEvent.load(frame)
  fireEvent.load(frame)
  expect(send).toHaveBeenCalledExactlyOnceWith('forkself.connect', '*', [transfer])
  const proof = frame.srcdoc.match(/'(\d+-\d+-\d+-\d+)'/)![1]
  return { frame, port, proof, receive: (data: unknown) => act(() => { port.onmessage({ data }) }) }
}

describe('personal plugin preview', () => {
  it('keeps arbitrary plugin markup under the wrapper policy without the annotation bridge or file metadata', () => {
    const html = '</iframe><script>window.open("/")</script><iframe src="https://invalid.example"></iframe>'
    render(<PersonalPluginFrame {...props} html={html} />)
    const frame = getFrame()
    const wrapper = new DOMParser().parseFromString(frame.srcdoc, 'text/html')
    expect(wrapper.querySelectorAll('iframe')).toHaveLength(1)
    expect(wrapper.querySelector('script')).toBeNull()
    expect(wrapper.querySelector('base')?.getAttribute('href')).toBe('about:srcdoc')
    const child = wrapper.querySelector('iframe')!
    for (const element of [frame, child]) {
      expect(element.getAttribute('sandbox')).toBe('allow-scripts')
      expect(element.getAttribute('referrerpolicy')).toBe('no-referrer')
    }
    expect(frame.getAttribute('allow')).toContain("camera 'none'")
    for (const directive of ['default-src', 'connect-src', 'frame-src', 'form-action', 'worker-src']) {
      expect(frame.srcdoc).toContain(directive + " 'none'")
    }
    expect(child.srcdoc.endsWith(html)).toBe(true)
    expect(child.srcdoc).toContain('RTCPeerConnection')
    expect(child.srcdoc).not.toContain('reportSelection')
    expect(frame.srcdoc).not.toContain(props.name)
    expect(frame.srcdoc).not.toContain(props.mime)
  })

  it('delivers only the selected byte range once over the verified port and preserves the caller’s bytes', () => {
    vi.useFakeTimers()
    const view = render(<PersonalPluginFrame {...props} />, { wrapper: StrictMode })
    const { frame, port, receive, proof } = connect()
    window.dispatchEvent(new MessageEvent('message', { data: proof }))
    expect(port.postMessage).not.toHaveBeenCalled()
    receive(proof)
    receive(proof)
    receive('delivered')
    act(() => { vi.advanceTimersByTime(15_000) })
    const buffer = port.postMessage.mock.calls[0][0].bytes
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(buffer).not.toBe(props.bytes.buffer)
    expect([...new Uint8Array(buffer)]).toEqual([3, 255])
    expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'forkself.preview', name: props.name, mime: props.mime, bytes: buffer,
    }, [buffer])
    view.rerender(<PersonalPluginFrame {...props} />)
    expect(getFrame()).toBe(frame)
    expect(port.close).not.toHaveBeenCalled()
    view.unmount()
    expect(port.close).toHaveBeenCalledTimes(1)
  })

  it('revokes old channels on any content change and on detach, including late replies', () => {
    let current = props
    const view = render(<PersonalPluginFrame {...current} />)
    for (const change of [{ bytes: new Uint8Array([4]) }, { html: '<b>New</b>' }, { name: 'new' }, { mime: 'text/plain' }]) {
      const { frame, port, receive, proof } = connect()
      current = { ...current, ...change }
      view.rerender(<PersonalPluginFrame {...current} />)
      expect(getFrame()).not.toBe(frame)
      expect(port.close).toHaveBeenCalledTimes(1)
      receive(proof)
      expect(port.postMessage).not.toHaveBeenCalled()
    }
    const { port, receive, proof } = connect()
    view.unmount()
    receive(proof)
    expect(port.postMessage).not.toHaveBeenCalled()
  })

  it('fails closed on a different document, a silent frame, or plugin exceptions', () => {
    vi.useFakeTimers()
    const view = render(<PersonalPluginFrame {...props} />)
    const first = connect()
    first.receive('wrong')
    first.receive(first.proof)
    expect(first.port.postMessage).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeTruthy()
    view.rerender(<PersonalPluginFrame {...props} name="timeout" />)
    act(() => { vi.advanceTimersByTime(15_000) })
    expect(screen.getByRole('alert')).toBeTruthy()
    view.rerender(<PersonalPluginFrame {...props} name="error" />)
    const second = connect()
    second.receive(second.proof)
    second.receive('error')
    expect(second.port.close).toHaveBeenCalledTimes(1)
    expect(screen.queryByTitle(props.title)).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})
