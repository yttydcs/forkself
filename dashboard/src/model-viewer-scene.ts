import {
  DirectionalLight, HemisphereLight, OrthographicCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
  type Group,
} from 'three'
import type { ReviewModelAnchor } from './attachment-review-contract'

export type View = Omit<ReviewModelAnchor, 'point'>
export type Size = { width: number; height: number }
export const home: View = { yaw: .45, pitch: .28, zoom: 1 }

export function orbit(view: View, dx: number, dy: number) {
  const yaw = view.yaw - dx
  const pitch = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, view.pitch + dy))
  return { ...view, yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)), pitch }
}

export function zoomBy(view: View, factor: number) {
  return { ...view, zoom: Math.min(8, Math.max(.25, view.zoom * factor)) }
}

// Both cameras frame the same unit sphere. Only the main one magnifies it.
export function modelCamera({ width, height }: Size, { yaw, pitch, zoom }: View) {
  const scale = 1.06 / Math.min(width, height) / zoom
  const camera = new OrthographicCamera(-width * scale, width * scale, height * scale, -height * scale, .01, 8)
  camera.rotation.set(-pitch, yaw, 0, 'YXZ')
  camera.position.set(0, 0, 4).applyQuaternion(camera.quaternion)
  camera.updateMatrixWorld()
  return camera
}

// A pin from a wide desktop pane can otherwise fall outside a phone's narrower frustum.
export function viewForPin(size: Size, { point, yaw, pitch, zoom }: ReviewModelAnchor): View {
  const projection = new Vector3(...point).project(modelCamera(size, { yaw, pitch, zoom }))
  const extent = Math.max(Math.abs(projection.x), Math.abs(projection.y))
  return { yaw, pitch, zoom: extent > 1 ? Math.max(.25, zoom * .9 / extent) : zoom }
}

function firstSurface(root: Group, camera: OrthographicCamera, pos: Vector2) {
  const ray = new Raycaster()
  ray.setFromCamera(pos, camera)
  return ray.intersectObject(root, true)[0]?.point
}

export function modelPoint(root: Group, camera: OrthographicCamera, x: number, y: number) {
  if (x < 0 || x > 1 || y < 0 || y > 1) return
  const hit = firstSurface(root, camera, new Vector2(x * 2 - 1, 1 - y * 2))
  return hit?.toArray()
}

export function projectPin(root: Group, camera: OrthographicCamera, point: ReviewModelAnchor['point']) {
  const target = new Vector3(...point)
  const pos = target.clone().project(camera)
  if (Math.abs(pos.x) > 1 || Math.abs(pos.y) > 1) return
  const hit = firstSurface(root, camera, new Vector2(pos.x, pos.y))
  if (!hit || hit.distanceToSquared(target) > 1e-6) return
  return { x: (pos.x + 1) / 2, y: (1 - pos.y) / 2 }
}

export function createModelScene(canvas: HTMLCanvasElement, root: Group) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
  const scene = new Scene()
  const key = new DirectionalLight(0xfff9f0, 1.9)
  key.position.set(5, 5, 2)
  const rim = new DirectionalLight(0xe5efff, 1.0)
  rim.position.set(-3, 2, -4)
  scene.add(root, key, rim, new HemisphereLight(0xf1f6ff, 0xd4d9e6, 1.2))
  root.updateMatrixWorld(true)

  function paint(camera: OrthographicCamera, size: Size, overview: HTMLCanvasElement | null, view: View) {
    const dpr = Math.min(2, window.devicePixelRatio || 1, 4096 / Math.max(size.width, size.height),
      Math.sqrt(4_000_000 / (size.width * size.height)))
    const width = Math.max(1, Math.round(size.width * dpr))
    const height = Math.max(1, Math.round(size.height * dpr))
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false)

    // Copy the overview from the same WebGL context before drawing the full-size view.
    if (overview && overview.clientWidth && overview.clientHeight) {
      const w = Math.min(width, Math.round(overview.clientWidth * 2))
      const h = Math.min(height, Math.round(overview.clientHeight * 2))
      if (overview.width !== w) overview.width = w
      if (overview.height !== h) overview.height = h
      const mini = modelCamera({ width: w, height: h }, { ...view, zoom: 1 })
      renderer.setViewport(0, 0, w, h)
      renderer.render(scene, mini)
      overview.getContext('2d')?.drawImage(canvas, 0, height - h, w, h, 0, 0, w, h)
      const frameWidth = Math.min(1, camera.right / mini.right)
      const frameHeight = Math.min(1, camera.top / mini.top)
      overview.parentElement?.style.setProperty('--window-x', (1 - frameWidth) * 50 + '%')
      overview.parentElement?.style.setProperty('--window-y', (1 - frameHeight) * 50 + '%')
    }
    renderer.setViewport(0, 0, width, height)
    renderer.render(scene, camera)
  }

  return { root, paint, dispose() { renderer.dispose(); renderer.forceContextLoss() } }
}
