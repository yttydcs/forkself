import { act, fireEvent, render, screen } from '@testing-library/react'
import { BoxGeometry, Group, Mesh } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadModel } from './model-file'
import { home, modelCamera, modelPoint, orbit, projectPin, viewForPin, zoomBy } from './model-viewer-scene'
import ModelViewer from './model-viewer'

vi.mock('./model-file', () => ({ loadModel: vi.fn() }))
const mocks = vi.hoisted(() => ({ paint: vi.fn(), dispose: vi.fn() }))
vi.mock('./model-viewer-scene', async importOriginal => ({
  ...await importOriginal<typeof import('./model-viewer-scene')>(),
  createModelScene: (rootCanvas: HTMLCanvasElement, root: Group) => {
    expect(rootCanvas.tagName).toBe('CANVAS')
    return { ...mocks, root }
  },
}))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const tool = (name: string) => screen.getByRole('button', { name })
const props = { src: '/example.glb', mime: 'model/gltf-binary', alt: '方块' }

function cube() {
  const group = new Group()
  group.add(new Mesh(new BoxGeometry(1, 1, 1)))
  group.updateMatrixWorld()
  return group
}

describe('model surface projection', () => {
  it('keeps a pick on the mesh and hides it behind the opposite face', () => {
    const root = cube()
    const size = { width: 600, height: 400 }
    const pose = { yaw: 0, pitch: 0, zoom: 1 }
    const camera = modelCamera(size, pose)
    const point = modelPoint(root, camera, .54, .5)!
    expect(point[2]).toBeCloseTo(.5)
    expect(projectPin(root, camera, point)?.x).toBeCloseTo(.54)
    const opposite = modelCamera(size, orbit(pose, Math.PI, 0))
    expect(projectPin(root, opposite, point)).toBeUndefined()
    const magnified = modelCamera(size, zoomBy(pose, 2))
    expect(projectPin(root, magnified, point)?.x).toBeCloseTo(.58)
    expect(modelPoint(root, camera, .01, .01)).toBeUndefined()
    expect(modelPoint(root, camera, -.02, .5)).toBeUndefined()
  })

  it('keeps camera values within the annotation contract even after long gestures', () => {
    const spun = orbit(home, 300, -50)
    expect(Math.abs(spun.yaw)).toBeLessThanOrEqual(Math.PI)
    expect(spun.pitch).toBe(-Math.PI / 2)
    expect(zoomBy(spun, 1e6).zoom).toBe(8)
    expect(zoomBy(spun, .01).zoom).toBe(.25)
  })

  it('keeps the original angle but fits an offscreen pin on a narrower device', () => {
    const wide = { width: 1000, height: 400 }
    const narrow = { width: 360, height: 600 }
    const pose = { yaw: 0, pitch: 0, zoom: 4 }
    const point = modelPoint(cube(), modelCamera(wide, pose), .83, .5)!
    expect(viewForPin(wide, { ...pose, point })).toEqual(pose)
    expect(projectPin(cube(), modelCamera(narrow, pose), point)).toBeUndefined()
    const restored = viewForPin(narrow, { ...pose, point })
    expect(restored).toMatchObject({ yaw: 0, pitch: 0 })
    expect(projectPin(cube(), modelCamera(narrow, restored), point)?.x).toBeCloseTo(.95)
  })
})

async function openModel() {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  const dispose = vi.fn()
  vi.mocked(loadModel).mockResolvedValueOnce({ root: cube(), dispose })
  const review = { placing: true, pins: [], onSelect: vi.fn(), onPlace: vi.fn() }
  const view = render(<ModelViewer {...props} review={review} />)
  const node = view.container.querySelector('canvas.model-stage')!
  Object.defineProperties(node, { clientWidth: { value: 600 }, clientHeight: { value: 400 } })
  const button = await screen.findByRole('button', { name: '在模型上标注' })
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 600, 400))
  Object.defineProperty(button, 'setPointerCapture', { value: vi.fn() })
  return { ...view, button, review, dispose }
}

describe('model preview', () => {
  it('only places a point on the surface and restores its view when selected', async () => {
    const { button, review, rerender, dispose, unmount } = await openModel()
    const click = (clientX: number) => {
      const point = { pointerId: 1, clientX, clientY: 220, button: 0 }
      fireEvent.pointerDown(button, point)
      fireEvent.pointerUp(button, point)
    }
    click(15)
    expect(review.onPlace).not.toHaveBeenCalled()
    expect(screen.getByText('请点击模型表面')).toBeTruthy()
    fireEvent.click(tool('放大'))
    click(310)
    const region = review.onPlace.mock.calls[0][0]
    expect(region).toMatchObject({ x: .5, y: .5, width: 0, height: 0, model: { ...home, zoom: 1.25 } })
    expect(region.model.point[2]).toBeCloseTo(.5)
    fireEvent.click(tool('重置视图'))
    fireEvent.click(tool('顺时针旋转'))
    fireEvent.click(tool('顺时针旋转'))
    const marked = { ...review, placing: false, pins: [{ ...region, id: 'n1', number: 1 }] }
    rerender(<ModelViewer {...props} review={marked} />)
    expect(screen.queryByRole('button', { name: '标注 1' })).toBeNull()
    rerender(<ModelViewer {...props} review={{ ...marked, selectedId: 'n1' }} />)
    expect(tool('原始大小').textContent).toBe('125%')
    fireEvent.click(tool('标注 1'))
    expect(review.onSelect).toHaveBeenCalledWith('n1')
    unmount()
    expect(dispose).toHaveBeenCalledOnce()
    expect(mocks.dispose).toHaveBeenCalledOnce()
  })

  it('rotates from either canvas and pinches without placing a point', async () => {
    const { button, review } = await openModel()
    expect(screen.queryByRole('button', { name: '适应窗口' })).toBeNull()
    const mini = tool('模型小地图')
    Object.defineProperty(mini, 'setPointerCapture', { value: vi.fn() })
    const start = { pointerId: 1, clientX: 200, clientY: 150, button: 0 }
    const next = { ...start, clientX: 250 }
    for (const target of [button, mini]) {
      const before = mocks.paint.mock.calls.at(-1)![3]
      fireEvent.pointerDown(target, start)
      fireEvent.pointerMove(target, next)
      fireEvent.pointerUp(target, next)
      expect(mocks.paint.mock.calls.at(-1)![3].yaw).not.toBe(before.yaw)
    }
    fireEvent.pointerDown(button, start)
    fireEvent.pointerDown(button, { ...next, pointerId: 2 })
    fireEvent.pointerMove(button, { ...start, clientX: 150 })
    fireEvent.pointerUp(button, start)
    fireEvent.pointerUp(button, { ...next, pointerId: 2 })
    expect(tool('原始大小').textContent).toBe('200%')
    expect(review.onPlace).not.toHaveBeenCalled()
    fireEvent.click(tool('收起小地图'))
    expect(screen.queryByRole('button', { name: '模型小地图' })).toBeNull()
  })

  it('aborts the request and releases a late result after leaving the pane', async () => {
    const asset = { root: cube(), dispose: vi.fn() }
    vi.mocked(loadModel).mockResolvedValueOnce(asset)
    const { unmount } = render(<ModelViewer {...props} />)
    unmount()
    await act(async () => {})
    expect(vi.mocked(loadModel).mock.calls[0][2].aborted).toBe(true)
    expect(asset.dispose).toHaveBeenCalledOnce()
    expect(mocks.paint).not.toHaveBeenCalled()
  })
})
