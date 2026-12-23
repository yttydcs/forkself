import { afterEach, expect, it, vi } from 'vitest'
import { Box3, Mesh, Sphere } from 'three'
import { maxModelBytes } from './attachment-preview'
import { loadModel } from './model-file'

const glbType = 'model/gltf-binary'
const positions = [0, 0, 0, 4, 0, 0, 0, 2, 0]
const accessor = { bufferView: 0, count: 3, type: 'VEC3', componentType: 5126, min: [0, 0, 0], max: [4, 2, 0] }
const mesh = { primitives: [{ attributes: { POSITION: 0 } }] }

function glb(changes: Record<string, unknown> = {}, image = new Uint8Array(0)) {
  const binary = new Uint8Array(36 + image.length)
  new Float32Array(binary.buffer, 0, 9).set(positions)
  binary.set(image, 36)
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [accessor],
    meshes: [mesh],
    nodes: [{ mesh: 0, translation: [2, -3, 1] }],
    scenes: [{ nodes: [0] }],
    ...changes,
  }))
  const size = Math.ceil(json.length / 4) * 4
  const binSize = Math.ceil(binary.length / 4) * 4
  const result = new Uint8Array(28 + size + binSize)
  const header = new DataView(result.buffer)
  const write = (offset: number, value: number) => header.setUint32(offset, value, true)
  write(0, 0x46546c67)
  write(4, 2)
  write(8, result.length)
  write(12, size)
  write(16, 0x4e4f534a)
  result.fill(32, 20, 20 + size)
  result.set(json, 20)
  write(20 + size, binSize)
  write(24 + size, 0x004e4942)
  result.set(binary, 28 + size)
  return result
}

function texturedGlb(width = 1) {
  const image = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTd8AAAAASUVORK5CYII='), c => c.charCodeAt(0))
  new DataView(image.buffer).setUint32(16, width)
  return glb({
    bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: image.length }],
    images: [{ bufferView: 1, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  }, image)
}

function stl() {
  const result = new Uint8Array(134)
  new DataView(result.buffer).setUint32(80, 1, true)
  new Float32Array(result.buffer, 96, 9).set(positions)
  return result
}

function serve(data: Uint8Array<ArrayBuffer>, mime = glbType) {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(data, { headers: { 'Content-Type': mime } }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

function open(mime = glbType) {
  return loadModel('/files/model', mime, new AbortController().signal)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([[glbType, glb()], ['model/stl', stl()]] as const)('normalizes %s in local annotation space and releases shared resources once', async (mime, data) => {
  const fetcher = serve(data, mime)
  const { root, dispose } = await open(mime)
  const bounds = new Box3().setFromObject(root, true).getBoundingSphere(new Sphere())
  expect(bounds.center.length()).toBeCloseTo(0)
  expect(bounds.radius).toBeCloseTo(1)
  expect(fetcher).toHaveBeenCalledTimes(1)
  const mesh = root.getObjectByProperty('isMesh', true) as Mesh
  const cleanup = vi.spyOn(mesh.geometry, 'dispose')
  dispose()
  dispose()
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(root.children).toHaveLength(0)
})

it('loads an embedded PNG via an ephemeral blob URL and closes its bitmap on dispose', async () => {
  const fetcher = serve(texturedGlb()).mockResolvedValueOnce(new Response())
  const close = vi.fn()
  class Bitmap { close = close }
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(new Bitmap()))
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:embedded'
    static revokeObjectURL = revoke
  })
  const { dispose } = await open()
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(['/files/model', 'blob:embedded'])
  expect(revoke).toHaveBeenCalledWith('blob:embedded')
  dispose()
  expect(close).toHaveBeenCalledOnce()
})

it.each([
  { images: [{ uri: 'https://example.invalid/image.png' }] },
  { buffers: [{ uri: 'data:application/octet-stream;base64,AA==', byteLength: 1 }] },
  { buffers: [{ uri: 'blob:untrusted', byteLength: 36 }] },
])('rejects all file-supplied resource URIs before any secondary load', async changes => {
  const fetcher = serve(glb(changes))
  await expect(open()).rejects.toThrow('外部资源')
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each([
  glb().subarray(0, 50),
  glb({ asset: { version: '1.0' } }),
  glb({ buffers: [{ byteLength: 1_000_000_000 }] }),
  glb({ accessors: [{ ...accessor, count: 2_000_000_000 }] }),
  glb({ nodes: [{ mesh: 0, children: [0] }] }),
  glb({ nodes: [{ mesh: 0, children: [1, 1] }, { mesh: 0 }] }),
  glb({ meshes: [{ ...mesh, primitives: Array(100).fill(mesh.primitives[0]) }], nodes: Array(50).fill({ mesh: 0 }),
    scenes: [{ nodes: Array.from({ length: 50 }, (_, i) => i) }] }),
  texturedGlb(100_000),
].map(data => ({ data })))('rejects malformed, cyclic or oversized GLB data before parsing ($#)', async ({ data }) => {
  serve(data)
  await expect(open()).rejects.toThrow(/GLB|模型/)
})

it('rejects truncated and non-finite binary STL data', async () => {
  serve(stl().slice(0, -1), 'model/stl')
  await expect(open('model/stl')).rejects.toThrow('STL')
  const invalid = stl()
  new DataView(invalid.buffer).setFloat32(96, NaN, true)
  serve(invalid, 'model/stl')
  await expect(open('model/stl')).rejects.toThrow('坐标')
})

it('checks actual triangle indices before drawing GLB primitives', async () => {
  const file = glb({
    bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 3 }],
    accessors: [accessor, { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  }, new Uint8Array([0, 1, 3]))
  serve(file)
  await expect(open()).rejects.toThrow('索引')
  file[file.length - 2] = 2
  serve(file)
  const { dispose } = await open()
  dispose()
})

it('checks cancellation, exact content type and the actual byte limit', async () => {
  const fetcher = serve(stl(), 'model/stl')
  const controller = new AbortController()
  controller.abort()
  await expect(loadModel('/files/model', glbType, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).not.toHaveBeenCalled()
  await expect(open()).rejects.toThrow('类型不匹配')
  serve(new Uint8Array(maxModelBytes + 1))
  await expect(open()).rejects.toThrow('大小限制')
})
