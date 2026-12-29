import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageViewer, type ImageReviewOverlay } from './image-viewer'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const tool = (name: string) => screen.getByRole('button', { name })
const percent = () => tool('原始大小').textContent

function preview(imageWidth = 1200, imageHeight = 800, review?: ImageReviewOverlay) {
  let measure!: () => void
  const disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(update: () => void) { measure = update }
    observe() {}
    disconnect = disconnect
  })
  const close = vi.fn()
  const view = render(<ImageViewer src="/one.png" alt="图表" onBackdropClick={close} review={review} />)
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

function minimap(width = 120, height = 80) {
  const map = tool('图片小地图')
  vi.spyOn(map, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, width, height))
  Object.defineProperty(map, 'setPointerCapture', { value: vi.fn() })
  return map
}

function expectMapWindow(left: number, top: number, width: number, height: number) {
  const frame = tool('图片小地图').querySelector<HTMLElement>('.preview-map-window')!
  for (const [property, expected] of Object.entries({ left, top, width, height })) {
    const value = frame.style.getPropertyValue(property)
    expect(value).toMatch(/%$/)
    expect(parseFloat(value)).toBeCloseTo(expected)
  }
}

function overlay() {
  return {
    placing: true,
    onPlace: vi.fn(),
    onSelect: vi.fn(),
    pins: [{ id: 'note', number: 1, x: .25, y: .25, width: .5, height: .25 }],
  }
}

describe('image review', () => {
  it('previews a control rather than its label, and returns only the selected element on click', () => {
    const button = { x: .25, y: .25, width: .5, height: .5, element: { tag: 'button', label: '保存' } }
    const text = { x: .4, y: .4, width: .2, height: .2, element: { tag: 'span' } }
    const review = { ...overlay(), elements: [text, button] }
    const { img, viewport, container, rerender } = preview(1200, 800, review)
    const point = { pointerId: 1, button: 0, clientX: 300, clientY: 200 }
    const highlight = () => container.querySelector<HTMLElement>('.image-review-region.is-hovered')
    fireEvent.pointerMove(img, point)
    expect(highlight()?.style.left).toBe('150px')
    expect(highlight()?.style.height).toBe('200px')
    fireEvent.pointerMove(img, { ...point, altKey: true })
    expect(highlight()).toBeNull()
    fireEvent.pointerMove(img, point)
    fireEvent.pointerLeave(viewport)
    expect(highlight()).toBeNull()
    fireEvent.pointerMove(img, point)
    fireEvent.pointerDown(img, point)
    expect(highlight()).toBeNull()
    expect(review.onPlace).not.toHaveBeenCalled()
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenCalledExactlyOnceWith(button)
    fireEvent.pointerMove(img, point)
    rerender(<ImageViewer src="/one.png" alt="图表" review={{ ...review, elements: [] }} />)
    expect(highlight()).toBeNull()
    fireEvent.pointerDown(img, point)
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenLastCalledWith({ x: .5, y: .5, width: 0, height: 0 })
  })

  it('bypasses element snapping on Alt, on a drag and outside the matched region', () => {
    const box = { x: .25, y: .25, width: .5, height: .5, element: { tag: 'div' } }
    const review = { ...overlay(), elements: [box] }
    const { img, viewport } = preview(1200, 800, review)
    const point = { pointerId: 1, button: 0, clientX: 300, clientY: 200 }
    const edge = { ...point, clientX: 75, clientY: 50 }
    fireEvent.pointerDown(img, { ...point, altKey: true })
    fireEvent.pointerUp(viewport, point)
    fireEvent.pointerDown(img, point)
    fireEvent.pointerMove(viewport, edge)
    fireEvent.pointerUp(viewport, edge)
    fireEvent.pointerDown(img, edge)
    fireEvent.pointerUp(viewport, edge)
    fireEvent.pointerDown(img, point)
    fireEvent.pointerMove(viewport, edge)
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace.mock.calls).toEqual([
      [{ x: .5, y: .5, width: 0, height: 0 }],
      [{ x: .125, y: .125, width: .375, height: .375 }],
      [{ x: .125, y: .125, width: 0, height: 0 }],
      [{ x: .5, y: .5, width: 0, height: 0 }],
    ])
  })

  it('keeps element highlights aligned after zoom and rotation and supports the keyboard crosshair', () => {
    const text = { x: .375, y: .375, width: .125, height: .125, element: { tag: 'span', label: '金额' } }
    const group = { x: .25, y: .25, width: .5, height: .5, element: { tag: 'div' } }
    const review = { ...overlay(), elements: [group, text] }
    const { img, viewport, container } = preview(1200, 800, review)
    fireEvent.click(tool('顺时针旋转'))
    fireEvent.click(tool('原始大小'))
    const point = { pointerId: 1, button: 0, clientX: 350, clientY: 125 }
    fireEvent.pointerMove(img, point)
    const box = container.querySelector<HTMLElement>('.image-review-region.is-hovered')!
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['300px', '50px', '100px', '150px'])
    fireEvent.pointerDown(img, point)
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenCalledExactlyOnceWith(text)
    viewport.focus()
    fireEvent.click(viewport, { detail: 0 })
    expect(review.onPlace).toHaveBeenLastCalledWith(group)
    fireEvent.click(viewport, { detail: 0, altKey: true })
    expect(review.onPlace).toHaveBeenLastCalledWith({ x: .5, y: .5, width: 0, height: 0 })
  })

  it('uses the first canvas click to dismiss an open note without changing zoom', () => {
    const dismissNote = vi.fn()
    const { img, viewport } = preview(1200, 800, { ...overlay(), placing: false, dismissNote })
    const point = { pointerId: 4, button: 0, clientX: 120, clientY: 190 }
    fireEvent.pointerDown(img, point)
    fireEvent.pointerUp(viewport, point)
    fireEvent.click(viewport, { ...point, detail: 1 })
    expect(dismissNote).toHaveBeenCalledOnce()
    expect(percent()).toBe('50%')
  })

  it('turns edge pins inward to keep their labels in the viewport', () => {
    const review = { ...overlay(), placing: false, pins: [{ id: 'edge', number: 1, x: .99, y: .01, width: 0, height: 0 }] }
    preview(1200, 800, review)
    const pin = tool('标注 1')
    expect(pin.dataset.below).toBe('true')
    expect(pin.dataset.left).toBe('true')
    fireEvent.click(tool('顺时针旋转'))
    expect(pin.dataset.below).toBeUndefined()
    expect(pin.dataset.left).toBeUndefined()
  })

  it.each(['map', 'composer'])('shows a selected pin covered by the floating %s', (kind) => {
    const review = { ...overlay(), placing: false, pins: [{ id: 'edge', number: 1, x: .85, y: kind === 'map' ? .12 : .96, width: 0, height: 0 }] }
    const { container, rerender } = preview(1200, 800, review)
    container.classList.add('review-host')
    const panel = kind === 'map' ? container.querySelector('.preview-navigator')! : container.appendChild(document.createElement('div'))
    if (kind === 'composer') panel.className = 'review-dock'
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(kind === 'map' ? new DOMRect(360, 0, 230, 150) : new DOMRect(12, 342, 576, 50))
    rerender(<ImageViewer src="/one.png" alt="图表" review={{ ...review, selectedId: 'edge' }} />)
    const box = tool('标注 1').parentElement!
    expect(box.style.left).toBe('300px')
    expect(box.style.top).toBe('200px')
    expect(percent()).toBe('50%')
  })

  it('brings a newly selected offscreen pin into view without resetting zoom', () => {
    const review = { ...overlay(), placing: false, pins: [{ id: 'edge', number: 1, x: .99, y: .99, width: 0, height: 0 }] }
    const { rerender } = preview(1200, 800, review)
    fireEvent.click(tool('原始大小'))
    const box = tool('标注 1').parentElement!
    expect(parseFloat(box.style.left)).toBeGreaterThan(600)
    rerender(<ImageViewer src="/one.png" alt="图表" review={{ ...review, selectedId: 'edge' }} />)
    expect(parseFloat(box.style.left)).toBeLessThan(600)
    expect(parseFloat(box.style.top)).toBeLessThan(400)
    expect(percent()).toBe('100%')
  })

  it('places a point or reverse-drag rectangle in original image coordinates without zooming on release', () => {
    const review = overlay()
    const { img, viewport, container, rerender } = preview(1200, 800, review)
    const point = { pointerId: 1, button: 0, clientX: 150, clientY: 100 }
    fireEvent.pointerDown(img, point)
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenCalledWith({ x: .25, y: .25, width: 0, height: 0 })
    const opposite = { ...point, clientX: 450, clientY: 300 }
    fireEvent.pointerDown(img, opposite)
    fireEvent.pointerMove(viewport, point)
    const box = container.querySelector<HTMLElement>('.image-review-region.is-draft')
    expect(box?.style.width).toBe('300px')
    expect(box?.style.height).toBe('200px')
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenLastCalledWith({ x: .25, y: .25, width: .5, height: .5 })
    expect(container.querySelector('.image-review-region.is-draft')).toBeNull()
    rerender(<ImageViewer src="/one.png" alt="图表" review={{ ...review, placing: false }} />)
    fireEvent.click(viewport, { detail: 1 })
    expect(percent()).toBe('50%')
    expect(review.onPlace).toHaveBeenCalledTimes(2)
  })

  it('uses the same geometry for rotated, panned and zoomed pins and pointer positions', () => {
    const review = overlay()
    const { img, viewport, rerender } = preview(1200, 800, { ...review, placing: false })
    const pin = tool('标注 1')
    const box = pin.parentElement!
    expect(box.style.left).toBe('150px')
    expect(box.style.top).toBe('100px')
    fireEvent.click(tool('顺时针旋转'))
    fireEvent.click(tool('原始大小'))
    fireEvent.pointerDown(img, { pointerId: 1, button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 200, clientY: 400 })
    fireEvent.pointerUp(viewport, { pointerId: 1 })
    expect(box.style.left).toBe('200px')
    expect(box.style.top).toBe('100px')
    expect(box.style.width).toBe('200px')
    expect(box.style.height).toBe('600px')
    expect(review.onPlace).not.toHaveBeenCalled()
    rerender(<ImageViewer src="/one.png" alt="图表" review={{ ...review, selectedId: 'note' }} />)
    expect(pin.getAttribute('aria-pressed')).toBe('true')
    const point = { button: 0, pointerId: 1, clientX: 400, clientY: 100 }
    fireEvent.pointerDown(img, point)
    fireEvent.pointerUp(viewport, point)
    expect(review.onPlace).toHaveBeenCalledWith({ x: .25, y: .25, width: 0, height: 0 })
  })

  it('rejects blank margins, clips to the image and cancels a mark on pointer loss or pinch', () => {
    const review = overlay()
    const { viewport, img, close } = preview(300, 200, review)
    const center = { button: 0, pointerId: 1, clientX: 300, clientY: 200 }
    const margin = { ...center, clientX: 590, clientY: 390 }
    fireEvent.pointerDown(viewport, margin)
    fireEvent.pointerUp(viewport, margin)
    fireEvent.click(viewport, { detail: 1 })
    expect(close).not.toHaveBeenCalled()
    fireEvent.pointerDown(img, center)
    fireEvent.pointerCancel(viewport, center)
    fireEvent.pointerUp(viewport, margin)
    expect(review.onPlace).not.toHaveBeenCalled()
    fireEvent.pointerDown(img, center)
    fireEvent.pointerUp(viewport, margin)
    expect(review.onPlace).toHaveBeenCalledWith({ x: .5, y: .5, width: .5, height: .5 })
    fireEvent.pointerDown(img, center)
    fireEvent.pointerDown(img, { ...center, pointerId: 2, clientX: 350 })
    fireEvent.pointerMove(viewport, { ...center, pointerId: 2, clientX: 400 })
    fireEvent.pointerUp(viewport, { ...center, pointerId: 2, clientX: 400 })
    fireEvent.pointerUp(viewport, center)
    expect(percent()).toBe('200%')
    expect(review.onPlace).toHaveBeenCalledTimes(1)
  })

  it('keeps pin selection independently focusable and supports keyboard placement', () => {
    const review = overlay()
    const { viewport } = preview(1200, 800, review)
    const pin = tool('标注 1')
    expect(viewport.contains(pin)).toBe(false)
    pin.focus()
    expect(document.activeElement).toBe(pin)
    fireEvent.click(pin)
    expect(review.onSelect).toHaveBeenCalledWith('note')
    expect(review.onPlace).not.toHaveBeenCalled()
    expect(tool('在图片上标注')).toBe(viewport)
    viewport.focus()
    fireEvent.keyDown(viewport, { key: 'ArrowRight' })
    fireEvent.click(viewport, { detail: 0 })
    expect(review.onPlace).toHaveBeenCalledWith({ x: .58, y: .5, width: 0, height: 0 })
  })

  it('brings an offscreen marker into view on focus and lets the wheel zoom over it', () => {
    const { img } = preview(1200, 800, { ...overlay(), placing: false })
    fireEvent.click(tool('原始大小'))
    fireEvent.click(tool('放大'))
    const pin = tool('标注 1')
    expect(parseFloat(pin.parentElement!.style.left)).toBeLessThan(0)
    act(() => pin.focus())
    expect(pin.parentElement!.style.left).toBe('300px')
    expect(pin.parentElement!.style.top).toBe('200px')
    const before = img.style.transform
    expect(fireEvent.wheel(pin, { deltaY: -50, clientX: 300, clientY: 200 })).toBe(false)
    expect(img.style.transform).not.toBe(before)
  })
})

describe('image minimap', () => {
  it('draws the loaded image and tracks zoom and resize even after collapsing the map', () => {
    vi.stubGlobal('fetch', vi.fn())
    vi.stubGlobal('CanvasRenderingContext2D', class {})
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage, translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    const { img, container, resize } = preview()
    const tools = screen.getByRole('group', { name: '图片工具' })
    const navigator = container.querySelector('.image-viewer .preview-navigator')!
    expect(navigator.contains(tools)).toBe(true)
    expect(navigator.contains(tool('图片小地图'))).toBe(true)
    expect(tool('图片小地图').querySelector('canvas')).toBeTruthy()
    expect(drawImage.mock.calls[0][0]).toBe(img)
    expect(container.querySelectorAll('img')).toHaveLength(1)
    expectMapWindow(0, 0, 100, 100)
    fireEvent.click(tool('原始大小'))
    expectMapWindow(25, 25, 50, 50)
    fireEvent.click(tool('收起小地图'))
    expect(screen.queryByRole('button', { name: '图片小地图' })).toBeNull()
    fireEvent.click(tool('放大'))
    expect(percent()).toBe('125%')
    resize(480, 240)
    fireEvent.click(tool('展开小地图'))
    expectMapWindow(34, 38, 32, 24)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps zoom available in a compact preview and supports keyboard panning after expansion', () => {
    const { resize } = preview()
    resize(240, 160)
    expect(screen.queryByRole('button', { name: '图片小地图' })).toBeNull()
    fireEvent.click(tool('原始大小'))
    expect(percent()).toBe('100%')
    fireEvent.click(tool('展开小地图'))
    const map = tool('图片小地图')
    expectMapWindow(40, 40, 20, 20)
    fireEvent.keyDown(map, { key: 'ArrowRight' })
    fireEvent.keyDown(map, { key: 'ArrowUp' })
    expectMapWindow(42.5, 37.5, 20, 20)
    fireEvent.click(map, { detail: 0 })
    expectMapWindow(40, 40, 20, 20)
    expect(percent()).toBe('100%')
  })

  it('centers a click outside the frame without creating a mark in placement mode', () => {
    const review = overlay()
    const { img, close } = preview(1200, 800, review)
    fireEvent.click(tool('原始大小'))
    fireEvent.click(tool('放大'))
    const map = minimap()
    expectMapWindow(30, 30, 40, 40)
    const point = { pointerId: 1, button: 0, clientX: 50, clientY: 100 }
    fireEvent.pointerDown(map, point)
    fireEvent.pointerUp(map, point)
    expectMapWindow(5, 55, 40, 40)
    expect(img.style.transform).toContain('translate(375px, -250px)')
    expect(percent()).toBe('125%')
    expect(review.onPlace).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it('keeps the grab offset inside the frame and stops dragging on cancellation', () => {
    const { img } = preview()
    fireEvent.click(tool('原始大小'))
    const map = minimap()
    const grab = { pointerId: 1, button: 0, clientX: 65, clientY: 90 }
    fireEvent.pointerDown(map, grab)
    expectMapWindow(25, 25, 50, 50)
    fireEvent.pointerMove(map, { ...grab, clientX: 80, clientY: 80 })
    expectMapWindow(37.5, 12.5, 50, 50)
    expect(img.style.transform).toContain('translate(-150px, 100px)')
    fireEvent.pointerCancel(map, grab)
    fireEvent.pointerMove(map, grab)
    expectMapWindow(37.5, 12.5, 50, 50)
  })

  it('pans in rotated image coordinates and resets rotation, position and zoom together', () => {
    const { img } = preview(1000, 800)
    expect(screen.queryByRole('button', { name: '适应窗口' })).toBeNull()
    fireEvent.click(tool('顺时针旋转'))
    fireEvent.click(tool('原始大小'))
    expectMapWindow(12.5, 30, 75, 40)
    const map = minimap(80, 100)
    const point = { pointerId: 1, button: 0, clientX: 60, clientY: 60 }
    fireEvent.pointerDown(map, point)
    fireEvent.pointerUp(map, point)
    expect(img.style.transform).toContain('translate(0px, 300px) rotate(90deg)')
    expectMapWindow(12.5, 0, 75, 40)
    fireEvent.click(tool('重置视图'))
    expect(img.style.transform).toContain('translate(0px, 0px) rotate(0deg)')
    expect(percent()).toBe('50%')
    expect(tool('查看原始大小').getAttribute('aria-pressed')).toBe('false')
    expectMapWindow(0, 0, 100, 100)
  })
})

describe('full image preview', () => {
  it('fits a large image, steps back to the exact fit, and handles rotation and resizing', () => {
    const { img, viewport, resize } = preview()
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
    fireEvent.keyDown(viewport, { key: '0' })
    expect(img.style.transform).toContain('rotate(90deg)')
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
    fireEvent.click(tool('重置视图'))
    expect(img.style.transform).toContain('translate(0px, 0px)')
    expect(fireEvent.keyDown(viewport, { key: 'ArrowRight' })).toBe(true)
    fireEvent.pointerDown(viewport, { pointerId: 2, button: 0 })
    fireEvent.pointerUp(viewport, { pointerId: 2 })
    fireEvent.click(viewport, { detail: 1 })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('pans from the blank upper margin without closing, zooming or placing a mark (placing=%s)', placing => {
    const review = { ...overlay(), placing }
    const { viewport, img, close } = preview(300, 200, review)
    const start = { button: 0, pointerId: 1, clientX: 300, clientY: 45 }
    const end = { ...start, clientX: 330, clientY: 135 }
    fireEvent.pointerDown(viewport, start)
    fireEvent.pointerMove(viewport, end)
    fireEvent.pointerUp(viewport, end)
    fireEvent.click(viewport, { ...end, detail: 1 })
    expect(img.style.transform).toContain('translate(30px, 90px)')
    expect(percent()).toBe('100%')
    expect(close).not.toHaveBeenCalled()
    expect(review.onPlace).not.toHaveBeenCalled()
    expect(tool('标注 1').parentElement!.style.top).toBe('240px')
  })

  it('lets a fitted small image move in both axes, keeping a reachable edge and a way to recenter it', () => {
    const { viewport, img } = preview(180, 100)
    fireEvent.pointerDown(img, { pointerId: 1, button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 380, clientY: 150 })
    expect(img.style.transform).toContain('translate(80px, -50px)')
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 1400, clientY: -800 })
    fireEvent.pointerUp(viewport, { pointerId: 1 })
    expect(img.style.transform).toContain('translate(350px, -210px)')
    expect(viewport.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(img)
    expect(img.style.transform).toContain('translate(0px, 0px)')
    expect(viewport.getAttribute('aria-pressed')).toBe('false')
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
    expect(screen.queryByRole('button', { name: '图片小地图' })).toBeNull()
    expect(fireEvent.wheel(viewport, { deltaY: -100 })).toBe(true)
    expect(tool('查看原始大小').getAttribute('aria-pressed')).toBe('false')
    const image = screen.getByRole('img', { name: '另一张' })
    expect(image.style.transform).toContain('rotate(0deg)')
    fireEvent.error(image)
    expect(screen.getByRole('alert').textContent).toContain('无法预览')
    expect(screen.queryByRole('group', { name: '图片工具' })).toBeNull()
  })
})
