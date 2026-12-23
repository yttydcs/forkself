import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { ImageReviewOverlay } from './image-viewer'
import type { ReviewModelAnchor } from './attachment-review-contract'
import { loadModel } from './model-file'
import {
  createModelScene, home, modelCamera, modelPoint, orbit, projectPin, viewForPin, zoomBy, type Size, type View,
} from './model-viewer-scene'
import { PreviewNavigator } from './preview-navigator'
import './image-viewer.css'
import './model-viewer.css'

type Props = { src: string; mime: string; alt: string; review?: ImageReviewOverlay }
type ModelScene = ReturnType<typeof createModelScene>
type Position = { x: number; y: number }
type Pin = ImageReviewOverlay['pins'][number]

function useVisiblePins(scene: ModelScene | undefined, camera: ReturnType<typeof modelCamera>, size: Size,
  pins?: readonly Pin[]) {
  const [visible, setVisible] = useState<{ pin: Pin; left: number; top: number }[]>([])
  useLayoutEffect(() => {
    if (!scene || !pins?.length) return
    let index = 0
    let frame = 0
    const next: typeof visible = []
    // Dense meshes make occlusion tests expensive. Yield between batches and
    // drop any remaining work as soon as a newer camera pose supersedes it.
    const project = () => {
      const until = performance.now() + 5
      do {
        const pin = pins[index++]
        if (!pin.model) continue
        const pos = projectPin(scene.root, camera, pin.model.point)
        if (pos) next.push({ pin, left: pos.x * size.width, top: pos.y * size.height })
      } while (index < pins.length && performance.now() < until)
      setVisible(next.slice())
      if (index < pins.length) frame = requestAnimationFrame(project)
    }
    project()
    return () => cancelAnimationFrame(frame)
  }, [scene, camera, size, pins])
  return scene && pins?.length ? visible : []
}

export default function ModelViewer(props: Props) {
  return <ModelCanvas key={props.src} {...props} />
}

function ModelCanvas({ src, mime, alt, review }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [overview, setOverview] = useState<HTMLCanvasElement | null>(null)
  const [scene, setScene] = useState<ModelScene>()
  const [error, setError] = useState('')
  const [view, setView] = useState<View>(home)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const camera = useMemo(() => modelCamera(size, view), [size, view])
  const [missed, setMissed] = useState(false)
  const pointers = useRef(new Map<number, Position>())
  const moved = useRef(false)
  const placing = !!review?.placing
  const selected = review?.pins.find(pin => pin.id === review.selectedId)?.model

  useEffect(() => {
    const node = canvas.current!
    const controller = new AbortController()
    const { signal } = controller
    let asset: Awaited<ReturnType<typeof loadModel>> | undefined
    let stage: ModelScene | undefined

    async function open() {
      const result = await loadModel(src, mime, signal)
      if (signal.aborted) return result.dispose()
      asset = result
      try {
        stage = createModelScene(node, result.root)
      } catch {
        setError('无法启动 3D 预览，请检查浏览器是否支持 WebGL 2 或下载原文件。')
        return
      }
      node.addEventListener('webglcontextlost', () => setError('3D 显示已中断，请重新打开预览。'), { signal })
      setScene(stage)
    }
    open().catch(err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : '模型加载失败，请尝试下载原文件。')
    })
    return () => {
      controller.abort()
      asset?.dispose()
      stage?.dispose()
    }
  }, [src, mime])

  useLayoutEffect(() => {
    const node = canvas.current
    if (!node || !scene) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = node
      if (width && height) setSize({ width, height })
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(node)
    if (overview) resize.observe(overview)
    return () => resize.disconnect()
  }, [scene, overview])

  useLayoutEffect(() => {
    if (!scene || error) return
    try {
      scene.paint(camera, size, overview, view)
    } catch {
      setError('模型绘制失败，请尝试下载原文件。')
    }
  }, [scene, camera, size, overview, view, error])

  function restore(anchor: ReviewModelAnchor) {
    setView(viewForPin(size, anchor))
  }

  useLayoutEffect(() => {
    if (selected) restore(selected)
  }, [review?.selectedId, selected?.yaw, selected?.pitch, selected?.zoom])

  useEffect(() => { if (!placing) setMissed(false) }, [placing])

  const pins = useVisiblePins(scene, camera, size, review?.pins)

  useEffect(() => {
    const surface = canvas.current?.parentElement
    if (!surface || !scene) return
    function wheel(e: WheelEvent) {
      if (!e.deltaY || e.metaKey || e.shiftKey) return
      e.preventDefault()
      const delta = -e.deltaY * (e.deltaMode ? .03 : .0015)
      setView(prev => zoomBy(prev, Math.exp(Math.max(-.5, Math.min(.5, delta)))))
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => surface.removeEventListener('wheel', wheel)
  }, [scene])

  function place(x: number, y: number) {
    if (!scene || !review?.placing) return
    const point = modelPoint(scene.root, camera, x, y)
    setMissed(!point)
    if (point) review.onPlace({ x, y, width: 0, height: 0, model: { point, ...view } })
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    const points = pointers.current
    if (!scene || event.button !== 0 || points.size >= 2) return
    review?.dismissNote?.()
    setMissed(false)
    moved.current = points.size > 0
    points.set(event.pointerId, { x: event.clientX, y: event.clientY })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const points = pointers.current
    const point = points.get(event.pointerId)
    if (!point) return
    const dx = event.clientX - point.x
    const dy = event.clientY - point.y
    if (!moved.current && Math.hypot(dx, dy) < 4) return
    moved.current = true
    const other = Array.from(points.values()).find(p => p !== point)
    if (other) {
      const from = Math.hypot(point.x - other.x, point.y - other.y)
      const to = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (from && to) setView(prev => zoomBy(prev, to / from))
    } else {
      const speed = event.currentTarget === canvas.current?.parentElement ? .01 : .02
      setView(prev => orbit(prev, dx * speed, dy * speed))
    }
    points.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    if (!pointers.current.delete(event.pointerId) || moved.current || event.type !== 'pointerup') return
    if (event.currentTarget !== canvas.current?.parentElement || !placing) return
    const rect = event.currentTarget.getBoundingClientRect()
    place((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height)
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    switch (event.key.toLowerCase()) {
      case '+': case '=': setView(prev => zoomBy(prev, 1.25)); break
      case '-': setView(prev => zoomBy(prev, .8)); break
      case '0': case '1': setView(prev => ({ ...prev, zoom: 1 })); break
      case 'r': setView(prev => orbit(prev, Math.PI / 2, 0)); break
      case 'arrowleft': setView(prev => orbit(prev, -.15, 0)); break
      case 'arrowright': setView(prev => orbit(prev, .15, 0)); break
      case 'arrowup': setView(prev => orbit(prev, 0, -.15)); break
      case 'arrowdown': setView(prev => orbit(prev, 0, .15)); break
      default: return
    }
    event.stopPropagation()
    event.preventDefault()
  }

  if (error) return <div role="alert" className="attachment-preview-state is-error">{error}</div>
  const gestures = { onPointerDown: start, onPointerMove: move, onPointerUp: end, onLostPointerCapture: end, onPointerCancel: end }
  const fit = () => setView(prev => ({ ...prev, zoom: 1 }))
  return <div className="image-viewer model-viewer" onKeyDown={keyDown}>
    <div className="image-viewer-surface">
      {!scene && <span className="attachment-preview-state" role="status">正在加载模型…</span>}
      <button type="button" hidden={!scene} className={'image-viewer-viewport' + (placing ? ' is-placing' : '')}
        aria-label={placing ? '在模型上标注' : '旋转模型 ' + alt}
        aria-description="拖动旋转，滚轮或双指缩放。定位时点击模型表面，或用方向键旋转后按回车标注中心。"
        {...gestures} onClick={e => { if (!e.detail) place(.5, .5) }}>
        <canvas ref={canvas} className="model-stage" />
      </button>
      {scene && review && <div className="image-review-overlay">
        {pins.map(({ pin, top, left }) => (
          <div key={pin.id} style={{ left, top }}
            className={'image-review-region' + (pin.id === review.selectedId ? ' is-selected' : '')}>
            <button type="button" className="image-review-pin" data-note-id={pin.id} aria-label={'标注 ' + pin.number}
              data-resolved={pin.resolved || undefined} data-left={left > size.width - 42 || undefined}
              data-below={top < 30 || undefined} aria-pressed={pin.id === review.selectedId}
              title={pin.label} onClick={() => { if (pin.model) restore(pin.model); review.onSelect(pin.id) }}>
              {pin.number}
            </button>
          </div>
        ))}
        {placing && <div className="image-review-target" style={{ top: '50%', left: '50%' }} />}
        {placing && missed && <span role="status" className="model-miss">请点击模型表面</span>}
      </div>}
    </div>
    {scene && <PreviewNavigator label="模型工具" percent={Math.round(view.zoom * 100) + '%'}
      min={view.zoom <= .25} max={view.zoom >= 8} original={view.zoom === 1}
      compact={size.width < 295 || size.height < 310}
      onOriginal={fit} fit={{ active: view.zoom === 1, apply: fit }}
      onRotate={() => setView(prev => orbit(prev, Math.PI / 2, 0))}
      onReset={() => setView(home)}
      onZoom={direction => setView(prev => zoomBy(prev, direction > 0 ? 1.25 : .8))}
      overview={<button type="button" className="mini-model" aria-label="模型小地图"
        title="拖动小地图旋转模型" {...gestures} onClick={e => { if (!e.detail) setView(home) }}>
        <canvas ref={setOverview} />
        <span className="preview-map-window" />
      </button>} />}
  </div>
}
