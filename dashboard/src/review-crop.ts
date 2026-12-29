import type { ReviewRegion } from './attachment-review-contract'
import { MAX_ATTACHMENT_BYTES } from './composer-helpers'

const sizeLimit = `${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB`

export async function cropReviewImage(source: Blob, region: ReviewRegion, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted()
  const { x, y, width, height } = region
  if (region.model || region.document || ![x, y, width, height].every(Number.isFinite) ||
    x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1) {
    throw new Error('裁剪区域无效，请在截图内重新框选。')
  }
  if (!source.size || !/^image\/(png|jpeg|webp)$/.test(source.type)) throw new Error('请使用 PNG、JPEG 或 WebP 截图。')
  if (source.size > MAX_ATTACHMENT_BYTES) throw new Error(`截图超过 ${sizeLimit}，请重新截图。`)

  const canvas = document.createElement('canvas')
  async function render() {
    let image: ImageBitmap
    try {
      image = await createImageBitmap(source)
    } catch (cause) {
      throw new Error('无法读取截图，请重新截图。', { cause })
    }
    try {
      signal.throwIfAborted()
      if (!image.width || !image.height || image.width * image.height > 32 * 1024 * 1024) {
        throw new Error('截图分辨率无效或过高，请重新截图。')
      }
      // Round inward so no pixel straddling the selection boundary is shared.
      const left = Math.ceil(x * image.width), top = Math.ceil(y * image.height)
      const w = Math.floor((x + width) * image.width) - left
      const h = Math.floor((y + height) * image.height) - top
      if (w < 2 || h < 2) throw new Error('裁剪区域太小，请框选更大的区域。')
      canvas.width = w
      canvas.height = h
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器无法裁剪截图，请更换浏览器后重试。')
      context.drawImage(image, left, top, w, h, 0, 0, w, h)
    } finally {
      image.close()
    }
    return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  }

  // Neither browser operation takes a signal. A late decode still closes its bitmap above.
  let cancel!: () => void
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    const png = await Promise.race([render(), aborted])
    signal.throwIfAborted()
    if (!png?.size || png.type !== 'image/png') throw new Error('无法生成裁剪后的截图，请重试。')
    if (png.size > MAX_ATTACHMENT_BYTES) throw new Error(`裁剪后的截图超过 ${sizeLimit}，请缩小选区。`)
    return png
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof DOMException) throw new Error('浏览器无法裁剪这张截图，请重新截图。', { cause })
    throw cause
  } finally {
    signal.removeEventListener('abort', cancel)
    canvas.width = canvas.height = 0
  }
}
