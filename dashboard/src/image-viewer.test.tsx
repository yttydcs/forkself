import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageViewer } from './image-viewer'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const tool = (name: string) => screen.getByRole('button', { name })
const percent = () => tool('原始大小').textContent

function preview(imageWidth = 1200, imageHeight = 800) {
  let measure!: () => void
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(update: () => void) { measure = update }
    observe() {}
    disconnect = disconnect
  })
  const close = vi.fn()
  const view = render(<ImageViewer src="/one.png" alt="图表" onBackdropClick={close} />)
  const img = screen.getByRole('img', { name: '图表' })
  const viewport = tool('查看原始大小')
  const resize = (width: number, height: number) => {
    Object.defineProperties(viewport, {
      clientWidth: { value: width, configurable: true },
      clientHeight: { value: height, configurable: true },
    })
    act(measure)
  }
  resize(600, 400)
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400))
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperties(img, { naturalWidth: { value: imageWidth }, naturalHeight: { value: imageHeight } })
  fireEvent.load(img)
  return { ...view, img, viewport, resize, disconnect, close }
}

describe('full image preview', () => {
  it('fits a large image, steps back to the exact fit, and handles rotation and resizing', () => {
    const { img, resize } = preview()
    resize(480, 400)
    expect(percent()).toBe('40%')
    fireEvent.click(tool('放大'))
    expect(percent()).toBe('50%')
    fireEvent.click(tool('缩小'))
    expect(percent()).toBe('40%')
    fireEvent.click(tool('顺时针旋转'))
    expect(img.style.transform).toContain('rotate(90deg)')
    expect(percent()).toBe('33%')
    fireEvent.click(tool('原始大小'))
    resize(600, 720)
    expect(percent()).toBe('100%')
    fireEvent.click(tool('适应窗口'))
    expect(percent()).toBe('60%')
  })

  it('keeps a small image at its original resolution until requested and bounds keyboard zoom', () => {
    const { viewport, img } = preview(180, 100)
    expect(percent()).toBe('100%')
    fireEvent.click(img)
    expect(percent()).toBe('200%')
    for (let n = 0; n < 24; n++) fireEvent.keyDown(viewport, { key: '+' })
    expect((tool('放大') as HTMLButtonElement).disabled).toBe(true)
    for (let n = 0; n < 24; n++) fireEvent.keyDown(viewport, { key: '-' })
    expect((tool('缩小') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(viewport, { key: '0' })
    expect(percent()).toBe('100%')
  })

  it('anchors wheel zoom, bounds dragging, and avoids resetting or closing after a drag', () => {
    const { viewport, img, close } = preview()
    fireEvent.click(tool('原始大小'))
    const allowed = fireEvent.wheel(viewport, { deltaY: -100, clientX: 400, clientY: 200 })
    expect(allowed).toBe(false)
    expect(percent()).toBe('122%')
    expect(img.style.transform).toContain('translate(-22.')
    fireEvent.click(tool('原始大小'))
    fireEvent.pointerDown(img, { pointerId: 1, button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 900, clientY: 600 })
    fireEvent.pointerUp(viewport, { pointerId: 1 })
    fireEvent.click(viewport, { detail: 1 })
    expect(close).not.toHaveBeenCalled()
    expect(percent()).toBe('100%')
    expect(img.style.transform).toContain('translate(700px, 500px)')
    expect(fireEvent.keyDown(viewport, { key: 'ArrowRight' })).toBe(false)
    expect(img.style.transform).toContain('translate(652px, 500px)')
    fireEvent.click(tool('适应窗口'))
    expect(img.style.transform).toContain('translate(0px, 0px)')
    expect(fireEvent.keyDown(viewport, { key: 'ArrowRight' })).toBe(true)
    fireEvent.pointerDown(viewport, { pointerId: 2, button: 0 })
    fireEvent.pointerUp(viewport, { pointerId: 2 })
    fireEvent.click(viewport, { detail: 1 })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('lets a fitted small image move in both axes, keeping a reachable edge and a way to recenter it', () => {
    const { viewport, img } = preview(180, 100)
    fireEvent.pointerDown(img, { pointerId: 1, button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 380, clientY: 150 })
    expect(img.style.transform).toContain('translate(80px, -50px)')
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 1400, clientY: -800 })
    fireEvent.pointerUp(viewport, { pointerId: 1 })
    expect(img.style.transform).toContain('translate(350px, -210px)')
    expect(tool('适应窗口').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(tool('适应窗口'))
    expect(img.style.transform).toContain('translate(0px, 0px)')
  })

  it('zooms with two pointers and releases cancelled contacts', () => {
    const { viewport, img } = preview()
    fireEvent.pointerDown(img, { pointerId: 1, button: 0, clientX: 250, clientY: 200 })
    fireEvent.pointerDown(img, { pointerId: 2, button: 0, clientX: 350, clientY: 200 })
    fireEvent.pointerMove(viewport, { pointerId: 2, clientX: 450, clientY: 200 })
    expect(percent()).toBe('100%')
    expect(img.style.transform).toContain('translate(50px, 0px)')
    fireEvent.pointerCancel(viewport, { pointerId: 2 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 210, clientY: 200 })
    expect(percent()).toBe('100%')
    expect(img.style.transform).toContain('translate(10px, 0px)')
  })

  it('resets transformations and drops listeners on file changes or errors', () => {
    const { viewport, rerender, disconnect } = preview()
    fireEvent.keyDown(viewport, { key: '1' })
    fireEvent.keyDown(viewport, { key: 'r' })
    rerender(<ImageViewer src="/two.png" alt="另一张" />)
    expect(disconnect).toHaveBeenCalledOnce()
    expect(fireEvent.wheel(viewport, { deltaY: -100 })).toBe(true)
    expect(tool('适应窗口').getAttribute('aria-pressed')).toBe('true')
    const image = screen.getByRole('img', { name: '另一张' })
    expect(image.style.transform).toContain('rotate(0deg)')
    fireEvent.error(image)
    expect(screen.getByRole('alert').textContent).toContain('无法预览')
    expect(screen.queryByRole('group', { name: '图片工具' })).toBeNull()
  })
})
