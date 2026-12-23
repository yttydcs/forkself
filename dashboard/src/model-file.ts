import {
  Box3, DoubleSide, Group, LoadingManager, Mesh, MeshStandardMaterial, Sphere, Texture,
  type BufferGeometry, type Material,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import { maxModelBytes, readPreviewBytes } from './attachment-preview'
import { validateGlb } from './model-file-glb'

function parseStl(data: ArrayBuffer) {
  const view = new DataView(data)
  const count = data.byteLength >= 84 ? view.getUint32(80, true) : 0
  // STL's 80-byte header is free text, including in binary files. Each facet is exactly 50 bytes.
  if (!count || 84 + 50 * count !== data.byteLength) throw new Error('STL 格式无效，请使用完整的二进制 STL 文件。')
  for (let face = 84; face < data.byteLength; face += 50) {
    for (let i = 0; i < 48; i += 4) {
      if (!Number.isFinite(view.getFloat32(face + i, true))) throw new Error('STL 网格坐标或法线无效。')
    }
  }
  const geometry = new STLLoader().parse(data)
  geometry.computeVertexNormals()
  return new Mesh(geometry, new MeshStandardMaterial({
    color: 0xffffff, side: DoubleSide, roughness: 0.7, vertexColors: geometry.hasAttribute('color'),
  }))
}

function release(scenes: Group[]) {
  const geometries = new Set<BufferGeometry>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  for (const scene of scenes) {
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return
      geometries.add(object.geometry)
      for (const material of [object.material].flat()) materials.add(material)
    })
    scene.clear()
  }
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value)
    material.dispose()
  }
  const images = new Set<ImageBitmap>()
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) images.add(texture.image)
    texture.dispose()
  }
  for (const image of images) image.close()
}

async function parseGlb(data: ArrayBuffer, signal: AbortSignal) {
  validateGlb(data)
  const manager = new LoadingManager()
  let failed = false
  // Only GLTFLoader's temporary URLs for already validated BIN images are allowed.
  const urls = new Set<string>()
  manager.setURLModifier(url => {
    if (!url.startsWith('blob:')) {
      failed = true
      throw new Error('禁止加载外部模型资源。')
    }
    urls.add(url)
    return url
  })
  manager.onError = () => { failed = true }
  const cancel = () => manager.abort()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await new GLTFLoader(manager).parseAsync(data, '')
    if (failed || signal.aborted) {
      release(result.scenes)
      throw new Error('无法解码 GLB 内嵌贴图，请检查图片。')
    }
    return result
  } catch (cause) {
    for (const url of urls) URL.revokeObjectURL(url)
    signal.throwIfAborted()
    throw new Error(failed ? '无法加载 GLB 内嵌贴图，请检查图片。' : 'GLB 模型解析失败，请检查文件。', { cause })
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function normalize(root: Group, content: Group) {
  content.traverse(object => {
    if (!(object instanceof Mesh)) return
    const geometry: BufferGeometry = object.geometry
    const count = geometry.getAttribute('position').count
    const index = geometry.index
    if (index) {
      for (let i = 0; i < index.count; i++) {
        if (index.getX(i) >= count) throw new Error('模型三角网格索引超出顶点范围。')
      }
    }
  })
  const bounds = new Box3().setFromObject(content, true).getBoundingSphere(new Sphere())
  if (!Number.isFinite(bounds.radius) || bounds.radius <= 0) throw new Error('模型为空或网格坐标无效。')
  // Keep the returned group's local space identical to the annotation coordinate system.
  content.scale.setScalar(1 / bounds.radius)
  content.position.copy(bounds.center).multiplyScalar(-1 / bounds.radius)
  root.add(content)
  root.updateMatrixWorld(true)
}

export async function loadModel(url: string, mime: string, signal: AbortSignal) {
  signal.throwIfAborted()
  if (mime !== 'model/gltf-binary' && mime !== 'model/stl') throw new Error('仅支持 GLB 和二进制 STL 模型。')
  const bytes = await readPreviewBytes(url, signal, maxModelBytes, mime)
  signal.throwIfAborted()
  const data = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer
  const root = new Group()
  const content = new Group()
  const scenes = [content]
  const dispose = () => {
    root.clear()
    release(scenes)
  }
  try {
    if (mime === 'model/stl') {
      content.add(parseStl(data))
    } else {
      const model = await parseGlb(data, signal)
      scenes.push(...model.scenes)
      content.add(model.scene)
    }
    signal.throwIfAborted()
    normalize(root, content)
    return { root, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
