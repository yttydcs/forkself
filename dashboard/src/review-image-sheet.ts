import { MAX_ATTACHMENT_BYTES } from './composer-helpers'
import type { ReviewCitation } from './review-citation'

const gap = 20
const labelWidth = 60
const labelHeight = 28
const ink = '#1745cf'
const maxPixels = 32 * 1024 * 1024

type Rect = { x: number; y: number; width: number; height: number }
type Mark = { number: number; region: Rect }

function marks(entries: readonly ReviewCitation[]): Mark[] {
  if (!entries.length || entries.length > 8) throw new Error('每张图片一次可引用 1–8 条位置标注。')
  const used = new Set<number>()
  return entries.map(({ file, note, number }) => {
    if (!file?.assetId || file.assetId !== entries[0].file?.assetId || !Number.isSafeInteger(number) ||
      number < 1 || number > 500 || used.has(number)) throw new Error('请重新选择同一张图片的标注。')
    used.add(number)
    const r = note.region
    if (!r || r.model || ![r.x, r.y, r.width, r.height].every(Number.isFinite) ||
      r.x < 0 || r.y < 0 || r.width < 0 || r.height < 0 || r.x + r.width > 1 || r.y + r.height > 1 ||
      (r.width === 0) !== (r.height === 0)) throw new Error('图片标注位置无效，请重新选择。')
    return { number, region: r }
  })
}

// Shift the crop into the image at the edges instead of clipping the context on both sides.
function cropAxis(start: number, length: number, size: number) {
  const span = Math.min(size, Math.ceil(Math.max(length * 1.36, length + 36, length ? 96 : 156)))
  return { start: Math.max(0, Math.min(size - span, Math.round(start + (length - span) / 2))), span }
}

function label(ctx: CanvasRenderingContext2D, n: number, x: number, y: number) {
  ctx.fillStyle = ink
  ctx.fillRect(x, y, labelWidth, labelHeight)
  ctx.fillStyle = '#fff'
  ctx.fillText('#' + n, x + labelWidth / 2, y + labelHeight / 2)
}

function outline(ctx: CanvasRenderingContext2D, rect: Rect) {
  ctx.beginPath()
  if (rect.width) ctx.rect(rect.x - 3, rect.y - 3, rect.width + 6, rect.height + 6)
  else ctx.arc(rect.x, rect.y, 10, 0, 2 * Math.PI)
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 6
  ctx.stroke()
  ctx.strokeStyle = ink
  ctx.lineWidth = 3
  ctx.stroke()
}

function draw(canvas: HTMLCanvasElement, image: ImageBitmap, items: Mark[]) {
  const { width, height } = image
  if (!width || !height || width * height > maxPixels) throw new Error('图片分辨率无效或过高，请裁剪后再试。')
  const scale = Math.min(1, 1440 / width, 1080 / height)
  const columns = items.length === 1 ? 1 : 2
  const top = gap + labelHeight
  const detailTop = top + height * scale + gap
  const detailHeight = items.length > 4 ? 300 : 400
  const rowHeight = detailHeight + labelHeight + 2 * gap
  canvas.width = Math.max(columns === 1 ? 640 : 1024, Math.ceil(width * scale) + 2 * gap)
  canvas.height = Math.ceil(detailTop + Math.ceil(items.length / columns) * rowHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器无法生成标注图，请更换浏览器后重试。')
  ctx.imageSmoothingQuality = 'high'
  ctx.font = 'bold 20px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#f1f4f9'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const left = (canvas.width - width * scale) / 2
  ctx.drawImage(image, left, top, width * scale, height * scale)
  const cellWidth = (canvas.width - (columns + 1) * gap) / columns
  const labels: { x: number; y: number }[] = []
  items.forEach(({ number, region }, index) => {
    const x = region.x * width, y = region.y * height
    const w = region.width * width, h = region.height * height
    const box = { x: left + x * scale, y: top + y * scale, width: w * scale, height: h * scale }
    outline(ctx, box)
    // Keep the number outside the selection, including points on the first row of pixels.
    const labelY = box.y - labelHeight - (w ? 6 : 14)
    const preferred = box.x - (w ? 0 : labelWidth / 2)
    const nearby = labels.filter(pos => Math.abs(pos.y - labelY) < labelHeight)
    const labelX = [Math.max(0, Math.min(preferred, canvas.width - labelWidth)),
      ...nearby.flatMap(pos => [pos.x - labelWidth - 2, pos.x + labelWidth + 2])]
      .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))
      .find(x => x >= 0 && x <= canvas.width - labelWidth && nearby.every(pos => Math.abs(x - pos.x) >= labelWidth))
    if (labelX === undefined) throw new Error('标注编号过于密集，请分批引用。')
    labels.push({ x: labelX, y: labelY })
    label(ctx, number, labelX, labelY)

    const cx = cropAxis(x, w, width), cy = cropAxis(y, h, height)
    const zoom = Math.min(4, cellWidth / cx.span, detailHeight / cy.span)
    const center = gap + (index % columns + .5) * cellWidth
    const row = detailTop + Math.floor(index / columns) * rowHeight
    const dx = center - cx.span * zoom / 2
    const dy = row + labelHeight + gap + (detailHeight - cy.span * zoom) / 2
    label(ctx, number, center - labelWidth / 2, row)
    ctx.drawImage(image, cx.start, cy.start, cx.span, cy.span, dx, dy, cx.span * zoom, cy.span * zoom)
    outline(ctx, { x: dx + (x - cx.start) * zoom, y: dy + (y - cy.start) * zoom, width: w * zoom, height: h * zoom })
  })
}

async function encode(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg') {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, .93))
  if (!blob?.size || blob.type !== type) throw new Error('无法生成标注图，请重新尝试。')
  return blob
}

export async function renderReviewSheet(source: Blob, entries: readonly ReviewCitation[]): Promise<Blob> {
  const items = marks(entries)
  if (!/^image\/(png|jpeg|gif|webp)$/.test(source.type) || !source.size) throw new Error('无法读取标注原图，请重新选择。')
  if (source.size > MAX_ATTACHMENT_BYTES) throw new Error('标注原图超过 10 MB，请裁剪后再试。')
  const canvas = document.createElement('canvas')
  try {
    const image = await createImageBitmap(source).catch(() => { throw new Error('无法解码标注原图，请重新选择。') })
    try {
      draw(canvas, image, items)
    } finally {
      image.close()
    }
    const png = await encode(canvas, 'image/png')
    if (png.size <= MAX_ATTACHMENT_BYTES) return png
    const jpg = await encode(canvas, 'image/jpeg')
    if (jpg.size > MAX_ATTACHMENT_BYTES) throw new Error('标注图超过 10 MB，请减少标注后重试。')
    return jpg
  } finally {
    canvas.width = canvas.height = 0
  }
}
