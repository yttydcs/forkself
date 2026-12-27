import { useEffect, useState } from 'react'
import { maxSvgBytes } from './attachment-preview'
import { ImageViewer, type ImageReviewOverlay } from './image-viewer'

const svgNamespace = 'http://www.w3.org/2000/svg'
const maxElements = 6000
const maxDepth = 64
const staticElements = new Set([
  'svg', 'g', 'defs', 'title', 'desc', 'style', 'symbol', 'use',
  'path', 'line', 'rect', 'circle', 'ellipse', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'clipPath', 'mask', 'pattern', 'marker',
  'linearGradient', 'radialGradient', 'stop', 'filter', 'feBlend', 'feColorMatrix',
  'feComposite', 'feDropShadow', 'feFlood', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feOffset',
])
const unsupported = '图形含有动态内容、外部资源或不支持的 SVG 元素，请切换到源码查看。'
const invalid = 'SVG 格式有误，请切换到源码查看。'
const tooLarge = 'SVG 过大或过于复杂，无法预览图形。'

// Keep local paint servers and clipping paths. Reject escaped CSS, imports,
// animations and other resource functions, including inside presentation attributes.
function staticStyle(value: string) {
  const rest = value.replace(/url\(\s*(["']?)#[\w.:-]+\1\s*\)/gi, '')
  return !/[@\\]|\/\*|(?:url|image(?:-set)?|src|paint|expression)\s*\(|(?:animation|transition)(?:-[\w-]+)?\s*:/i.test(rest)
}

function checkElement(element: Element, namespace: string | null, depth: number): string | undefined {
  if (depth > maxDepth) return tooLarge
  if (element.localName === 'parsererror') return invalid
  if (element.namespaceURI !== namespace || !staticElements.has(element.localName)) return unsupported
  if (element.localName === 'style' && !staticStyle(element.textContent ?? '')) return unsupported
  for (const attr of element.attributes) {
    const name = attr.localName.toLowerCase()
    if (name.startsWith('on') || name === 'base' || name === 'src') return unsupported
    if (name === 'href' && !/^#[\w.:-]+$/.test(attr.value)) return unsupported
    if (!staticStyle(attr.value)) return unsupported
  }
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) {
    const error = checkElement(child, namespace, depth + 1)
    if (error) return error
  }
}

function checkedImage(source: string): Blob | string {
  if (source.length > maxSvgBytes || new TextEncoder().encode(source).length > maxSvgBytes) return tooLarge
  if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(source)) return unsupported
  // Bound the number of possible element starts before constructing the XML tree.
  if ((source.match(/<(?![!?/])/g)?.length ?? 0) > maxElements) return tooLarge
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement
  if (root.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== svgNamespace)) return invalid
  const error = checkElement(root, root.namespaceURI, 1)
  if (error) return error
  // Serialize only the verified XML root. Never insert attachment nodes into
  // the dashboard, or give ImageViewer the original authenticated asset URL.
  const xml = root.namespaceURI ? root.outerHTML : root.outerHTML.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"')
  const image = new Blob([xml], { type: 'image/svg+xml' })
  return image.size > maxSvgBytes ? tooLarge : image
}

export function SvgPreview({ source, alt, review }: { source: string; alt: string; review?: ImageReviewOverlay }) {
  const [image, setImage] = useState<{ source: string; url?: string; error?: string }>()
  useEffect(() => {
    const result = checkedImage(source)
    if (typeof result === 'string') {
      setImage({ source, error: result })
      return
    }
    const url = URL.createObjectURL(result)
    setImage({ source, url })
    return () => URL.revokeObjectURL(url)
  }, [source])
  if (image?.source !== source) return null
  if (!image.url) return <div className="attachment-preview-state is-error" role="alert">{image.error}</div>
  return <ImageViewer key={image.url} src={image.url} alt={alt}
    review={review && { ...review, pins: review.pins.filter(pin => !pin.document) }} />
}
