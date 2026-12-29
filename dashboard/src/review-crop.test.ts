import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENT_BYTES } from './composer-helpers'
import { cropReviewImage } from './review-crop'

const source = new Blob(['draft'], { type: 'image/webp' })
const region = { x: .125, y: .25, width: .875, height: .75 }
const oversized = Object.defineProperty(new Blob(['pixels'], { type: 'image/png' }), 'size', { value: MAX_ATTACHMENT_BYTES + 1 })

function setup(width = 800, height = 400) {
  const bitmap = { width, height, close: vi.fn() }
  const decode = vi.fn().mockResolvedValue(bitmap)
  vi.stubGlobal('createImageBitmap', decode)
  const drawImage = vi.fn()
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => {
    done(new Blob(['crop'], { type }))
  })
  const controller = new AbortController()
  return { bitmap, decode, drawImage, context, encode, controller, signal: controller.signal }
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('local review crop', () => {
  it('encodes only full pixels inside fractional bounds at native resolution', async () => {
    const { bitmap, drawImage, encode, signal } = setup()
    const png = new Blob(['crop'], { type: 'image/png' })
    encode.mockImplementationOnce(function (this: HTMLCanvasElement, done, type) {
      expect([this.width, this.height, type]).toEqual([399, 99, 'image/png'])
      expect(bitmap.close).toHaveBeenCalledOnce()
      done(png)
    })
    const box = { x: .1255, y: .251, width: .5, height: .25 }
    await expect(cropReviewImage(source, box, signal)).resolves.toBe(png)
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 101, 101, 399, 99, 0, 0, 399, 99)
    expect(encode.mock.instances[0]).toMatchObject({ width: 0, height: 0 })
  })

  it('keeps exact right and bottom edges, including at the resolution limit', async () => {
    const { bitmap, drawImage, signal } = setup(8192, 4096)
    await cropReviewImage(source, region, signal)
    expect(drawImage).toHaveBeenCalledWith(bitmap, 1024, 1024, 7168, 3072, 0, 0, 7168, 3072)
  })

  it('rejects invalid rectangles, points and unsupported inputs before decoding', async () => {
    const { decode, signal } = setup()
    for (const invalid of [{ x: NaN }, { y: -1 }, { width: 0, height: 0 }, { height: 0 }, { width: -1 },
      { width: Infinity }, { x: .2 }, { height: .8 }]) {
      await expect(cropReviewImage(source, { ...region, ...invalid }, signal)).rejects.toThrow(/重新框选/)
    }
    for (const file of [new Blob([], { type: 'image/png' }), new Blob(['image'], { type: 'image/svg+xml' }), oversized]) {
      await expect(cropReviewImage(file, region, signal)).rejects.toThrow()
    }
    expect(decode).not.toHaveBeenCalled()
  })

  it.each([[0, 400], [8192, 4097], [2, 400], [800, 2]])('closes unusable %i × %i images before drawing', async (w, h) => {
    const { bitmap, context, signal } = setup(w, h)
    await expect(cropReviewImage(source, region, signal)).rejects.toThrow(/分辨率|区域太小/)
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(context).not.toHaveBeenCalled()
  })

  it('reports read and rendering failures without returning the source', async () => {
    const { bitmap, context, decode, encode, signal } = setup()
    decode.mockRejectedValueOnce(new Error('decode'))
    await expect(cropReviewImage(source, region, signal)).rejects.toThrow(/无法读取/)
    context.mockReturnValueOnce(null)
    await expect(cropReviewImage(source, region, signal)).rejects.toThrow(/无法裁剪/)
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(encode).not.toHaveBeenCalled()
    for (const value of [null, source, new Blob([], { type: 'image/png' }), oversized]) {
      encode.mockImplementationOnce(done => done(value))
      await expect(cropReviewImage(source, region, signal)).rejects.toThrow(/无法生成|超过/)
      expect(encode.mock.instances.at(-1)).toMatchObject({ width: 0, height: 0 })
    }
  })

  it('cleans up when the browser cannot draw the bitmap', async () => {
    const { bitmap, drawImage, context, encode, signal } = setup()
    const error = new DOMException('Invalid canvas', 'InvalidStateError')
    drawImage.mockImplementationOnce(() => { throw error })
    await expect(cropReviewImage(source, region, signal)).rejects.toMatchObject({ cause: error, message: expect.stringContaining('无法裁剪') })
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(context.mock.instances[0]).toMatchObject({ width: 0, height: 0 })
    expect(encode).not.toHaveBeenCalled()
  })

  it('stops before decoding when cancelled and closes any bitmap arriving after cancellation', async () => {
    const { bitmap, decode, context, controller, signal } = setup()
    let finish!: (image: typeof bitmap) => void
    decode.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = cropReviewImage(source, region, signal)
    controller.abort()
    await expect(pending).rejects.toBe(signal.reason)
    finish(bitmap)
    await expect(cropReviewImage(source, region, signal)).rejects.toBe(signal.reason)
    expect(decode).toHaveBeenCalledOnce()
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(context).not.toHaveBeenCalled()
  })

  it('releases the canvas without waiting for an outstanding PNG encoder on abort', async () => {
    const { bitmap, encode, controller, signal } = setup()
    encode.mockImplementationOnce(() => { controller.abort() })
    await expect(cropReviewImage(source, region, signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(encode.mock.instances[0]).toMatchObject({ width: 0, height: 0 })
  })
})
