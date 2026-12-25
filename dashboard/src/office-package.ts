import { unzipSync } from 'fflate'
import { maxOfficeBytes, type OfficeKind } from './attachment-preview'

export interface OfficePackage {
  has(path: string): boolean
  xml(path: string): XMLDocument
  relationships(sourcePart: string): Map<string, string>
  image(path: string): string | undefined
}

const mainParts = {
  xlsx: ['xl/workbook.xml', 'spreadsheetml.sheet'],
  docx: ['word/document.xml', 'wordprocessingml.document'],
  pptx: ['ppt/presentation.xml', 'presentationml.presentation'],
} as const

const imagePath = /^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i
const documentPart = /^(?:\[Content_Types\]\.xml|xl\/(?:workbook|styles|sharedStrings|worksheets\/[^/]+)\.xml|word\/document\.xml|ppt\/(?:presentation|slides\/[^/]+)\.xml|(?:xl|word|ppt|ppt\/slides)\/_rels\/[^/]+\.xml\.rels)$/
const invalidFile = '文件内容与格式不符，或文档已损坏、加密。'
const tooLarge = '文档内容过大，无法在线预览。'
const MiB = 1 << 20

// Resolve package-local relationships only. An Office document must never
// turn an embedded reference into a network request or a device file read.
function resolvePart(source: string, target: string) {
  if (!target || /[:?#\\]/.test(target) || target.startsWith('//')) return
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1)
  for (const part of target.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

function extractParts(bytes: Uint8Array, kind: OfficeKind) {
  if (!bytes.length || bytes.length > maxOfficeBytes) throw new Error(invalidFile)
  const selected = new Map<string, number>()
  let count = 0
  let total = 0
  const root = mainParts[kind][0].split('/')[0] + '/'
  try {
    const files = unzipSync(bytes, { filter({ name, originalSize, size, compression }) {
      if (++count > 4096) throw new Error(tooLarge)
      if (name !== '[Content_Types].xml' && !name.startsWith(root)) return false
      if (!documentPart.test(name) && !imagePath.test(name)) return false
      if (selected.has(name) || !Number.isSafeInteger(originalSize) || originalSize < 0 ||
        (compression === 0 && size !== originalSize)) throw new Error(invalidFile)
      total += originalSize
      if (originalSize > 8 * MiB || total > 32 * MiB) throw new Error(tooLarge)
      selected.set(name, originalSize)
      return true
    } })
    for (const [name, size] of selected) {
      if (files[name]?.byteLength !== size) throw new Error(invalidFile)
    }
    return files
  } catch (cause) {
    throw new Error(cause instanceof Error && cause.message === tooLarge ? tooLarge : invalidFile, { cause })
  }
}

export function openOfficePackage(bytes: Uint8Array, kind: OfficeKind): OfficePackage {
  const files = extractParts(bytes, kind)
  const images = new Map<string, string>()
  const pkg: OfficePackage = {
    has: path => Object.hasOwn(files, path),
    xml(path) {
      if (!pkg.has(path) || !documentPart.test(path)) throw new Error(invalidFile)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(files[path])
      if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error(invalidFile)
      const doc = new DOMParser().parseFromString(text, 'application/xml')
      if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error(invalidFile)
      return doc
    },
    relationships(source) {
      const result = new Map<string, string>()
      const path = source.replace(/([^/]+)$/, '_rels/$1.rels')
      if (!pkg.has(path)) return result
      for (const rel of pkg.xml(path).getElementsByTagNameNS('*', 'Relationship')) {
        const id = rel.getAttribute('Id')
        if (!id || rel.getAttribute('TargetMode')?.toLowerCase() === 'external') continue
        const target = resolvePart(source, rel.getAttribute('Target') ?? '')
        if (target && pkg.has(target)) result.set(id, target)
      }
      return result
    },
    image(path) {
      if (!imagePath.test(path) || !pkg.has(path)) return
      if (images.has(path)) return images.get(path)
      const data = files[path]
      const png = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => data[i] === v)
      if (!png && !(data[0] === 255 && data[1] === 216 && data[2] === 255)) return
      let binary = ''
      for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
      const url = `data:image/${png ? 'png' : 'jpeg'};base64,${btoa(binary)}`
      images.set(path, url)
      return url
    },
  }
  const [main, type] = mainParts[kind]
  const overrides = pkg.xml('[Content_Types].xml').getElementsByTagNameNS('*', 'Override')
  if (!pkg.has(main) || !Array.from(overrides).some(entry =>
    entry.getAttribute('PartName') === '/' + main &&
    entry.getAttribute('ContentType') === `application/vnd.openxmlformats-officedocument.${type}.main+xml`)) {
    throw new Error(invalidFile)
  }
  return pkg
}
