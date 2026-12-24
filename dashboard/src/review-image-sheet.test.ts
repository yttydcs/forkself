import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from './composer-helpers'
import type { ReviewCitation } from './review-citation'
import { renderReviewSheet } from './review-image-sheet'

const source = new Blob(['image'], { type: 'image/png' })
const point = (x: number, y: number) => ({ x, y, width: 0, height: 0 })

function citation(number: number, region = point(.5, .5)): ReviewCitation {
  return {
    number, file: { assetId: 'one', name: 'private.png', mediaType: 'image/png', previewable: true },
    note: { id: 'n' + number, author: 'Private', text: 'Untrusted feedback', resolved: false, createdAt: '', region },
  }
}

function setup(width = 1024, height = 768) {
  const bitmap = { width, height, close: vi.fn() }
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
  const ctx = {
    drawImage: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), beginPath: vi.fn(),
    arc: vi.fn(), rect: vi.fn(), stroke: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const size = { width: 0, height: 0 }
  const encoder = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) {
    size.width = this.width
    size.height = this.height
    done(new Blob(['encoded'], { type }))
  })
  return { bitmap, ctx, size, encoder }
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('image review sheets', () => {
  it('uses original pixels for both the overview and numbered crop without drawing feedback or filenames', async () => {
    const { bitmap, ctx } = setup()
    const region = { x: .019, y: .534, width: .198, height: .178 }
    const result = await renderReviewSheet(source, [citation(13, region)])
    expect(result.type).toBe('image/png')
    expect(ctx.drawImage).toHaveBeenCalledTimes(2)
    const [, left, top, width, height] = ctx.drawImage.mock.calls[0]
    expect([width, height]).toEqual([1024, 768])
    const [x, y, w, h] = ctx.rect.mock.calls[0]
    expect(x + 3 - left).toBeCloseTo(region.x * width)
    expect(y + 3 - top).toBeCloseTo(region.y * height)
    expect(w - 6).toBeCloseTo(region.width * width)
    expect(h - 6).toBeCloseTo(region.height * height)
    const [, sx, sy, sw, sh, , dy, dw, dh] = ctx.drawImage.mock.calls[1]
    expect(sx).toBeLessThan(19)
    expect(sy).toBeLessThan(410)
    expect(sx + sw).toBeGreaterThan(222)
    expect(sy + sh).toBeGreaterThan(547)
    expect(dw / sw).toBeCloseTo(dh / sh)
    expect(dw).toBeGreaterThan(sw)
    expect(dy).toBeGreaterThan(top + height)
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(['#13', '#13'])
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('keeps edge crops inside the source and maps the marks to the same edge of each detail', async () => {
    const { ctx, size } = setup(4096, 2048)
    const entries = [citation(1, point(0, 0)), citation(23, point(1, 1)),
      citation(500, { x: .9999, y: .9999, width: .0001, height: .0001 })]
    await renderReviewSheet(source, entries)
    expect(ctx.drawImage).toHaveBeenCalledTimes(4)
    for (const [, x, y, w, h, dx, dy, dw, dh] of ctx.drawImage.mock.calls.slice(1)) {
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0)
      expect(Math.min(w, h)).toBeGreaterThanOrEqual(96)
      expect(x + w).toBeLessThanOrEqual(4096)
      expect(y + h).toBeLessThanOrEqual(2048)
      expect(dx + dw).toBeLessThan(size.width)
      expect(dy + dh).toBeLessThan(size.height)
    }
    const [, , , , , x, y] = ctx.drawImage.mock.calls[1]
    const [, , , , , left, top, w, h] = ctx.drawImage.mock.calls[2]
    expect(ctx.arc.mock.calls[1].slice(0, 2)).toEqual([x, y])
    expect(ctx.arc.mock.calls[3].slice(0, 2)).toEqual([left + w, top + h])
  })

  it('places eight distinct labels even when all points are on the same corner of a tiny original', async () => {
    const { ctx, size } = setup(16, 15)
    await renderReviewSheet(source, Array.from({ length: 8 }, (_, i) => citation(i + 1, point(1, 0))))
    const overview = ctx.fillText.mock.calls.filter((_, i) => i % 2 === 0)
    expect(new Set(overview.map(([, x]) => x)).size).toBe(8)
    for (const [, x, y] of overview) {
      expect(x).toBeGreaterThan(0)
      expect(x).toBeLessThan(size.width)
      expect(y).toBeGreaterThan(0)
    }
    for (const call of ctx.drawImage.mock.calls.slice(1)) expect(call.slice(1, 5)).toEqual([0, 0, 16, 15])
  })

  it('rejects unsupported, mixed and invalid input before decoding', async () => {
    setup()
    const other = { ...citation(2), file: { assetId: 'two' } }
    const model = citation(1)
    model.note.region = { ...point(.2, .5), model: { point: [0, 0, 0], yaw: 0, pitch: 0, zoom: 1 } }
    for (const list of [[], Array.from({ length: 9 }, (_, i) => citation(i + 1)),
      [citation(1), other], [citation(1), citation(1)], [model], [citation(1, point(NaN, 0))],
      [citation(1, { x: .9, y: .1, width: .4, height: .1 })]]) {
      await expect(renderReviewSheet(source, list)).rejects.toThrow()
    }
    await expect(renderReviewSheet(new Blob(['unsafe'], { type: 'image/svg+xml' }), [citation(1)])).rejects.toThrow()
    expect(createImageBitmap).not.toHaveBeenCalled()
  })

  it('closes oversized decoded sources and never allocates their full-size canvas', async () => {
    const { bitmap, encoder } = setup(8192, 8192)
    await expect(renderReviewSheet(source, [citation(1)])).rejects.toThrow(/分辨率/)
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(encoder).not.toHaveBeenCalled()
  })

  it('re-encodes oversized PNG once and rejects images still beyond the attachment limit', async () => {
    const { encoder } = setup()
    const oversized = (done: BlobCallback, type?: string) => done(Object.defineProperty(
      new Blob(['pixels'], { type }), 'size', { value: MAX_ATTACHMENT_BYTES + 1 },
    ))
    encoder.mockImplementationOnce(oversized)
    expect((await renderReviewSheet(source, [citation(1)])).type).toBe('image/jpeg')
    encoder.mockImplementation(oversized)
    await expect(renderReviewSheet(source, [citation(1)])).rejects.toThrow(/超过/)
  })
})
