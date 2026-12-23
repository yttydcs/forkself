type Entry = Record<string, unknown>

const invalid = 'GLB 文件结构无效，请重新导出 glTF 2.0 二进制文件。'
const complex = '模型过于复杂，请减少网格、节点或贴图后重试。'
const unsupported = '仅支持自包含、未压缩的静态 GLB 网格，请导出普通三角网格。'

function check(value: unknown, message = invalid): asserts value {
  if (!value) throw new Error(message)
}

function entry(value: unknown): asserts value is Entry {
  check(value && typeof value === 'object' && !Array.isArray(value))
}

function entries(value: unknown, max = 4096): Entry[] {
  check(Array.isArray(value))
  check(value.length <= max, complex)
  value.forEach(entry)
  return value
}

function integer(value: unknown, min = 0): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min)
  return value
}

// Reject unsupported resource paths and compression before the loader can resolve anything.
function checkMetadata(value: unknown, depth = 0) {
  if (typeof value === 'number') check(Number.isFinite(value))
  if (!value || typeof value !== 'object') return
  check(depth <= 48, complex)
  if (Array.isArray(value)) {
    check(value.length <= 8192, complex)
    for (const item of value) checkMetadata(item, depth + 1)
    return
  }
  for (const [key, child] of Object.entries(value)) {
    check(key !== 'uri', '模型引用了外部资源，请将缓冲区和贴图嵌入 GLB 文件。')
    check(!['__proto__', 'prototype', 'constructor', 'length'].includes(key))
    if (key === 'extensions') {
      entry(child)
      check(Object.keys(child).every(k => k.startsWith('KHR_materials_') ||
        k === 'KHR_mesh_quantization' || k === 'KHR_texture_transform'), unsupported)
    }
    checkMetadata(child, depth + 1)
  }
}

function readGlb(data: ArrayBuffer) {
  const view = new DataView(data)
  const word = (offset: number) => view.getUint32(offset, true)
  check(view.byteLength >= 32 && word(0) === 0x46546c67 && word(4) === 2 && word(8) === view.byteLength)
  const size = word(12)
  const bin = 20 + size
  check(size <= 2 << 20, complex)
  check(size % 4 === 0 && bin + 8 <= view.byteLength && word(16) === 0x4e4f534a)
  check(word(bin + 4) === 0x004e4942 && word(bin) % 4 === 0 && bin + 8 + word(bin) === view.byteLength)
  let doc: unknown
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(data, 20, size)))
  } catch {
    throw new Error(invalid)
  }
  entry(doc)
  checkMetadata(doc)
  entry(doc.asset)
  check(doc.asset.version === '2.0')
  const buffers = entries(doc.buffers)
  check(buffers.length === 1, unsupported)
  const bytes = integer(buffers[0].byteLength, 1)
  check(bytes <= word(bin) && word(bin) - bytes < 4)
  return { doc, start: bin + 8, bytes }
}

// Bound decoded texture size, not just the number of compressed bytes in the GLB.
function imagePixels(image: DataView, type: unknown) {
  function pixels(w: number, h: number) {
    check(w && h && w <= 4096 && h <= 4096, '模型贴图过大或尺寸无效，请使用不超过 4096 像素的贴图。')
    return w * h
  }
  if (type === 'image/png' && image.byteLength >= 33 && image.getUint32(0) === 0x89504e47 &&
    image.getUint32(4) === 0x0d0a1a0a && image.getUint32(8) === 13 && image.getUint32(12) === 0x49484452) {
    return pixels(image.getUint32(16), image.getUint32(20))
  }
  if (type === 'image/jpeg' && image.byteLength >= 4 && image.getUint16(0) === 0xffd8) {
    let offset = 2
    while (offset + 9 <= image.byteLength && image.getUint8(offset) === 0xff) {
      const marker = image.getUint8(offset + 1)
      if (marker === 0xff) { offset++; continue }
      const length = image.getUint16(offset + 2)
      check(length >= 2 && offset + 2 + length <= image.byteLength)
      if (marker >= 0xc0 && marker <= 0xc2 && length >= 8) return pixels(image.getUint16(offset + 7), image.getUint16(offset + 5))
      if (marker === 0xda || marker === 0xd9) break
      offset += length + 2
    }
  }
  throw new Error('GLB 贴图无效，请使用内嵌的 PNG 或 JPEG 图片。')
}

function checkBuffers(doc: Entry, data: ArrayBuffer, start: number, bytes: number) {
  let copied = 0
  const views = entries(doc.bufferViews).map(view => {
    const offset = integer(view.byteOffset ?? 0)
    const length = integer(view.byteLength, 1)
    const stride = integer(view.byteStride ?? 0)
    check(view.buffer === 0 && offset + length <= bytes && stride <= 252 && stride % 4 === 0)
    copied += length
    check(copied <= 32 << 20, complex)
    return { offset, length, stride }
  })
  let pixels = 0
  const images = entries(doc.images ?? [], 32).map(image => {
    const view = views[integer(image.bufferView)]
    check(view)
    const count = imagePixels(new DataView(data, start + view.offset, view.length), image.mimeType)
    pixels += count
    check(pixels <= 24_000_000, complex)
    return count
  })
  let texels = 0
  for (const texture of entries(doc.textures ?? [], 64)) {
    const count = images[integer(texture.source)]
    check(count)
    texels += count
    check(texels <= 32_000_000, complex)
  }
  const items = new Map([['SCALAR', 1], ['VEC2', 2], ['VEC3', 3], ['VEC4', 4], ['MAT4', 16]])
  const sizes = new Map([[5120, 1], [5121, 1], [5122, 2], [5123, 2], [5125, 4], [5126, 4]])
  let uploads = 0
  return entries(doc.accessors).map(accessor => {
    check(accessor.bufferView !== undefined && accessor.sparse === undefined, unsupported)
    const view = views[integer(accessor.bufferView)]
    const count = integer(accessor.count, 1)
    const offset = integer(accessor.byteOffset ?? 0)
    const componentType = integer(accessor.componentType)
    const size = sizes.get(componentType)
    const components = typeof accessor.type === 'string' && items.get(accessor.type)
    check(view && components && size && offset % size === 0)
    const itemSize = size * components
    const stride = view.stride || itemSize
    check(count <= 3_000_000 && stride >= itemSize && offset + (count - 1) * stride + itemSize <= view.length, complex)
    // Distinct attributes may reference the same bytes but allocate separate GPU buffers.
    uploads += count * stride
    check(uploads <= 128 << 20, complex)
    return { count, components, componentType, indexable: !view.stride && !accessor.normalized }
  })
}

export function validateGlb(data: ArrayBuffer) {
  const { doc, start, bytes } = readGlb(data)
  const accessors = checkBuffers(doc, data, start, bytes)
  check(!entries(doc.skins ?? []).length && !entries(doc.animations ?? []).length, unsupported)
  const meshes = entries(doc.meshes, 1024).map(mesh => {
    const primitives = entries(mesh.primitives, 1024)
    check(!mesh.isSkinnedMesh, unsupported)
    // GLTFLoader clones mesh metadata for each instance and primitive.
    if (mesh.extras) check(JSON.stringify(mesh.extras).length <= 8192, complex)
    let vertices = 0
    let elements = 0
    for (const part of primitives) {
      check((part.mode ?? 4) === 4 && !part.targets, unsupported)
      entry(part.attributes)
      const position = accessors[integer(part.attributes.POSITION)]
      check(position?.components === 3)
      const attrs = Object.values(part.attributes)
      check(attrs.length <= 16 && attrs.every(id => accessors[integer(id)]?.count === position.count))
      const indices = part.indices === undefined ? undefined : accessors[integer(part.indices)]
      if (part.indices !== undefined) check(indices?.indexable && indices.components === 1 && [5121, 5123, 5125].includes(indices.componentType))
      const count = indices?.count ?? position.count
      check(count % 3 === 0)
      vertices += position.count
      elements += count
    }
    return { vertices, elements, draws: primitives.length }
  })

  // Nodes can reuse meshes. Charge for every draw, and disallow repeated or cyclic children.
  const nodes = entries(doc.nodes)
  const seen = new Set<number>()
  let vertices = 0
  let elements = 0
  let draws = 0
  function visit(id: number, depth: number) {
    check(depth <= 64, complex)
    check(!seen.has(id), 'GLB 节点存在循环或重复引用，请检查模型层级。')
    seen.add(id)
    const node = nodes[id]
    check(node)
    if (node.mesh !== undefined) {
      const mesh = meshes[integer(node.mesh)]
      check(mesh)
      vertices += mesh.vertices
      elements += mesh.elements
      draws += mesh.draws
      check(vertices <= 1_200_000 && elements <= 3_000_000 && draws <= 2048, complex)
    }
    if (node.children !== undefined) {
      check(Array.isArray(node.children))
      for (const child of node.children) visit(integer(child), depth + 1)
    }
  }
  const scenes = entries(doc.scenes, 32)
  check(scenes[integer(doc.scene ?? 0)])
  for (const scene of scenes) {
    check(Array.isArray(scene.nodes))
    for (const node of scene.nodes) visit(integer(node), 0)
  }
  check(draws > 0, 'GLB 中没有可预览的三角网格。')
}
