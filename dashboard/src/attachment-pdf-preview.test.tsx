import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentPreview } from './conversation-attachments'

const getDocument = vi.hoisted(() => vi.fn())
vi.mock('pdfjs-dist', () => ({ AnnotationMode: { DISABLE: 0 }, GlobalWorkerOptions: {}, getDocument }))

const pdf = { assetId: 'source', name: 'report.pdf', size: 512, mediaType: 'application/pdf' }
const resolveUrl = (id: string, preview: boolean) => '/shared/' + id + (preview ? '?preview=1' : '')

afterEach(() => {
  getDocument.mockReset()
  vi.unstubAllGlobals()
})

describe('PDF attachment preview', () => {
  it('passes only fetched bytes to the local renderer, limits the canvas, and cleans up on page changes and exit', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('%PDF-1.4', { headers: { 'Content-Type': pdf.mediaType } }))
    vi.stubGlobal('fetch', fetcher)
    const cancel = vi.fn()
    const paint = vi.fn(() => ({ promise: Promise.resolve(), cancel }))
    const cleanup = vi.fn()
    const getPage = vi.fn().mockResolvedValue({
      getViewport: ({ scale }: { scale: number }) => ({ width: 10000 * scale, height: 8000 * scale }),
      render: paint, cleanup,
    })
    const destroy = vi.fn()
    getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage }), destroy })
    const view = render(<AttachmentPreview attachment={pdf} resolveUrl={resolveUrl} />)
    const canvas = await screen.findByRole<HTMLCanvasElement>('img', { name: 'PDF 第 1 页' })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/shared/source?preview=1', expect.objectContaining({
      credentials: 'include', redirect: 'error', headers: { Accept: pdf.mediaType },
    }))
    const options = getDocument.mock.calls[0][0]
    expect(options).toMatchObject({ enableXfa: false, useWorkerFetch: false, useWasm: false })
    expect(options.url).toBeUndefined()
    expect(new TextDecoder().decode(options.data)).toBe('%PDF-1.4')
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(4_000_000)
    expect(paint).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canvas, annotationMode: 0 }))
    expect(view.container.querySelector('iframe, object, embed, script')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByRole('img', { name: 'PDF 第 2 页' })).toBeTruthy()
    expect(getPage.mock.calls).toEqual([[1], [2]])
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('refuses mismatched PDF responses and retains the download', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<script>bad()</script>', { headers: { 'Content-Type': 'text/html' } })))
    render(<AttachmentPreview attachment={pdf} resolveUrl={resolveUrl} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(getDocument).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe('/shared/source')
  })
})
