import { act, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceInlineImage } from './device-inline-image'

const name = 'plot.png'
const data = 'data:image/png;base64,iVBORw0KGgo='
const asset = 'https://controller.example/api/v1/sessions/s_1/attachments/file-1?preview=1'

class TestObserver {
  static current: TestObserver
  observe = vi.fn()
  disconnect = vi.fn()
  callback: (entries: { isIntersecting: boolean }[]) => void
  constructor(callback: TestObserver['callback']) {
    this.callback = callback
    TestObserver.current = this
  }
  async intersect(isIntersecting = true) {
    await act(async () => this.callback([{ isIntersecting }]))
  }
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', TestObserver)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('inline device images', () => {
  it('waits for both visibility signals, uses the latest loader and zooms in place without reloading', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const first = vi.fn()
    const current = vi.fn().mockResolvedValue(data)
    const element = (load: typeof first) => <StrictMode><DeviceInlineImage name={name} label="趋势" load={load} /></StrictMode>
    const view = render(element(first))
    expect(screen.getByRole('status').textContent).toContain('趋势')
    expect(screen.queryByRole('img')).toBeNull()
    await TestObserver.current.intersect()
    expect(first).not.toHaveBeenCalled()
    view.rerender(element(current))
    visibility.mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))
    const image = await screen.findByRole('img', { name: '趋势' })
    expect(first).not.toHaveBeenCalled()
    expect(current).toHaveBeenCalledExactlyOnceWith(name, expect.any(AbortSignal))
    expect(current.mock.calls[0][1].aborted).toBe(false)
    expect(image.getAttribute('src')).toBe(data)
    expect(image.className).toBe('markdown-preview-image')
    fireEvent.click(image)
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('dialog')).toBeNull()
    await TestObserver.current.intersect(false)
    await TestObserver.current.intersect()
    view.rerender(element(first))
    expect(current).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(screen.getByRole('img')).toBe(image)
    view.unmount()
    expect(TestObserver.current.disconnect).toHaveBeenCalledOnce()
  })

  it('does not restart pending work on rerender, cancels on exit and ignores late results', async () => {
    let finish!: (url: string) => void
    const first = vi.fn().mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
    const current = vi.fn().mockResolvedValue(asset)
    const view = render(<DeviceInlineImage name={name} load={first} />)
    await TestObserver.current.intersect(false)
    expect(first).not.toHaveBeenCalled()
    await TestObserver.current.intersect()
    view.rerender(<DeviceInlineImage name={name} load={current} />)
    await TestObserver.current.intersect()
    expect(current).not.toHaveBeenCalled()
    const signal = first.mock.calls[0][1] as AbortSignal
    expect(signal.aborted).toBe(false)
    await TestObserver.current.intersect(false)
    expect(signal.aborted).toBe(true)
    await TestObserver.current.intersect()
    await act(async () => finish(data))
    expect(screen.getByRole('img', { name }).getAttribute('src')).toBe(asset)
    expect(current).toHaveBeenCalledOnce()
  })

  it('aborts pending requests when the document is hidden and when unmounted', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    const load = vi.fn().mockReturnValue(new Promise(() => {}))
    const view = render(<DeviceInlineImage name={name} load={load} />)
    await TestObserver.current.intersect()
    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    expect(load.mock.calls[0][1].aborted).toBe(true)
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    view.unmount()
    expect(load.mock.calls[1][1].aborted).toBe(true)
    expect(TestObserver.current.disconnect).toHaveBeenCalledOnce()
  })

  it('offers a local retry for both loader and browser failures without exposing device paths', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('/secret/location')).mockResolvedValue('/api/authorized/plot')
    render(<DeviceInlineImage name={name} load={load} />)
    await TestObserver.current.intersect()
    expect(screen.getByRole('alert').textContent).not.toContain('/secret')
    fireEvent.click(screen.getByRole('button', { name: '重试加载 plot.png' }))
    fireEvent.error(await screen.findByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it.each(['file:///tmp/plot.png', 'https://tracker.invalid/plot.png', '//tracker.invalid/img', 'data:image/svg+xml;base64,AA=='])(
    'never writes %s into an image source', async url => {
      render(<DeviceInlineImage name={name} load={async () => url} />)
      await TestObserver.current.intersect()
      expect(screen.queryByRole('img')).toBeNull()
      expect(screen.getByRole('alert')).toBeTruthy()
    },
  )

  it('uses viewport bounds when observers are unavailable and still loads once in StrictMode', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 240, 80))
    const load = vi.fn().mockResolvedValue(data)
    const view = render(<StrictMode><DeviceInlineImage name={name} load={load} /></StrictMode>)
    expect(await screen.findByRole('img')).toBeTruthy()
    expect(load).toHaveBeenCalledOnce()
    view.unmount()
    bounds.mockClear()
    fireEvent(window, new Event('scroll'))
    expect(bounds).not.toHaveBeenCalled()
  })
})
