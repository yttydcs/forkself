import { parseReviewElement, ReviewContractError, type ReviewRegion } from './attachment-review-contract'

export type HtmlElementSnapshot = {
  width: number
  height: number
  scrollX: number
  scrollY: number
  elements: ReviewRegion[]
}

export type HtmlElementReader = (signal: AbortSignal) => Promise<HtmlElementSnapshot | null>
export const maxPreviewElements = 192
export const previewElementTags = 'button,a,summary,h1,h2,h3,h4,h5,h6,p,span,div,strong,b,em,small,li,td,th,dt,dd,label,time,code,pre'
const tags = new Set(previewElementTags.split(','))

function coordinate(n: unknown): n is number {
  return typeof n === 'number' && n >= 0 && n <= 1
}

function offset(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 100_000_000
}

// Even the private port is controlled by an untrusted document. A malformed
// or stale snapshot must never be partially matched to the captured image.
function parseSnapshot(frame: HTMLIFrameElement, value: unknown): HtmlElementSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { width, height, scrollX, scrollY, elements } = value as Record<string, unknown>
  if (!width || !height || width !== frame.clientWidth || height !== frame.clientHeight ||
    width > 16384 || height > 16384 || !offset(scrollX) || !offset(scrollY) ||
    !Array.isArray(elements) || elements.length > maxPreviewElements) return null

  const parsed: ReviewRegion[] = []
  for (const entry of elements) {
    if (!entry || typeof entry !== 'object') return null
    const { x, y, width: w, height: h, element } = entry as Record<string, unknown>
    if (!coordinate(x) || !coordinate(y) || !coordinate(w) || !coordinate(h) ||
      !w || !h || x + w > 1 || y + h > 1 || 'model' in entry || 'document' in entry) return null
    try {
      const info = parseReviewElement(element)
      if (!tags.has(info.tag)) return null
      parsed.push({ x, y, width: w, height: h, element: info })
    } catch (error) {
      if (error instanceof ReviewContractError) return null
      throw error
    }
  }
  return { width, height, scrollX, scrollY, elements: parsed }
}

export function htmlElementChannel(frame: HTMLIFrameElement, port: Pick<MessagePort, 'postMessage'>) {
  let pending: { id: number; finish: (result: HtmlElementSnapshot | null) => void } | undefined
  let sequence = 0
  const read: HtmlElementReader = signal => {
    if (signal.aborted || pending || !frame.isConnected) return Promise.resolve(null)
    const id = ++sequence
    return new Promise(resolve => {
      const abort = () => finish(null)
      const timer = window.setTimeout(abort, 500)
      function finish(result: HtmlElementSnapshot | null) {
        pending = undefined
        window.clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        resolve(result)
      }
      pending = { id, finish }
      signal.addEventListener('abort', abort, { once: true })
      port.postMessage({ type: 'elements', id })
    })
  }

  return {
    read,
    cancel: () => pending?.finish(null),
    receive(data: object) {
      if (!pending || !('id' in data) || data.id !== pending.id) return
      pending.finish(frame.isConnected && 'snapshot' in data ? parseSnapshot(frame, data.snapshot) : null)
    },
  }
}
