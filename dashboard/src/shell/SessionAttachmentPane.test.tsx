import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from '@/api'
import type { MessageAttachment } from '@/types'
import { SessionAttachmentPane } from './SessionAttachmentPane'

const origin = 'https://controller.example'
const image = { assetId: 'asset_chart', name: '图表.png', mediaType: 'image/png', size: 128, previewable: true }
const report = { ...image, name: '报告.md', mediaType: 'text/markdown', previewable: false }
const url = `${origin}/api/v1/sessions/session_1/attachments/asset_chart`

function setup() {
  const api = new PlatformApi(origin)
  const metadata = vi.spyOn(api, 'getSessionAttachment')
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  return { metadata, fetcher, props: { api, sessionId: 'session_1', assetId: image.assetId, active: true, available: true } }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SessionAttachmentPane', () => {
  it('shows delivered images and automatically previews remaining local images only for the owner', async () => {
    const { props, metadata, fetcher } = setup()
    const file = { ...report, assetId: 'asset_md', markdown: { sourceEventId: 'e1', images: [image] } }
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.stubGlobal('IntersectionObserver', class {
      callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) { this.callback = callback }
      observe() { this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
      disconnect() {}
    })
    metadata.mockResolvedValue(file)
    const retrieve = vi.spyOn(props.api, 'previewSessionImage').mockResolvedValue('data:image/png;base64,iVBORw0KGgo=')
    fetcher.mockResolvedValueOnce(new Response('![已交付](./图表.png)\n\n![待取](images/more.png)\n\n![外链](https://tracker.invalid/private.png)'))
    const view = render(<SessionAttachmentPane {...props} assetId={file.assetId} />)
    expect((await screen.findByAltText('已交付')).getAttribute('src')).toBe(url + '?preview=1')
    expect(view.container.innerHTML).not.toContain('tracker.invalid')
    expect((await screen.findByAltText('待取')).getAttribute('src')).toContain('data:image/png;base64,')
    expect(retrieve).toHaveBeenCalledExactlyOnceWith('session_1', 'e1', 'more.png', file.assetId, expect.any(AbortSignal))
    expect(fetcher).toHaveBeenCalledTimes(1)
    view.unmount()
    fetcher.mockResolvedValueOnce(new Response('![可见](./图表.png)\n\n![不可获取](./private.png)'))
    render(<SessionAttachmentPane {...props} assetId={file.assetId} viewToken="read-share" />)
    expect((await screen.findByAltText('可见')).getAttribute('src')).toBe(url + '?preview=1&viewToken=read-share')
    expect(screen.queryByRole('button', { name: /从设备获取/ })).toBeNull()
    expect(retrieve).toHaveBeenCalledTimes(1)
  })

  it('does not fetch metadata or content for hidden or inaccessible panes', () => {
    const { props, metadata, fetcher } = setup()
    const view = render(<SessionAttachmentPane {...props} active={false} />)
    expect(view.container.childElementCount).toBe(0)
    view.rerender(<SessionAttachmentPane {...props} available={false} actions={<button>关闭面板</button>} />)
    expect(screen.getByText('请先打开有权访问此附件的会话。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '关闭面板' })).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    expect(metadata).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(['closed', 'revoked', 'hidden'])('aborts pending metadata when %s and ignores a late report', async state => {
    const { props, metadata, fetcher } = setup()
    const pending = deferred<MessageAttachment>()
    metadata.mockReturnValueOnce(pending.promise)
    const view = render(<SessionAttachmentPane {...props} />)
    expect(screen.getByRole('status')).toBeTruthy()
    expect(metadata).toHaveBeenCalledExactlyOnceWith(props.sessionId, props.assetId, expect.any(AbortSignal))
    const signal = metadata.mock.calls[0][2]!
    expect(signal.aborted).toBe(false)
    if (state === 'closed') view.unmount()
    else view.rerender(<SessionAttachmentPane {...props} available={state !== 'revoked'} active={state !== 'hidden'} />)
    expect(signal.aborted).toBe(true)
    await act(async () => { pending.resolve(report) })
    expect(fetcher).not.toHaveBeenCalled()
    expect(screen.queryByText(report.name)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('discards visible metadata and cancels a shared preview when access is withdrawn', async () => {
    const { props, metadata, fetcher } = setup()
    const request = deferred<Response>()
    metadata.mockResolvedValueOnce(report).mockResolvedValueOnce(image)
    fetcher.mockReturnValueOnce(request.promise)
    const view = render(<SessionAttachmentPane {...props} viewToken="first" />)
    await screen.findByRole('heading', { name: report.name })
    await waitFor(() => expect(fetcher).toHaveBeenCalledExactlyOnceWith(url + '?preview=1&viewToken=first',
      expect.objectContaining({ credentials: 'include', redirect: 'error' })))
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal
    view.rerender(<SessionAttachmentPane {...props} available={false} />)
    expect(signal.aborted).toBe(true)
    expect(screen.queryByText(report.name)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    view.rerender(<SessionAttachmentPane {...props} viewToken="second" />)
    const preview = await screen.findByRole('img', { name: image.name })
    await act(async () => { request.resolve(new Response('previously private')) })
    expect(metadata).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('previously private')).toBeNull()
    expect(preview.getAttribute('src')).toBe(url + '?preview=1&viewToken=second')
    expect(screen.getByRole('link', { name: '下载原图' }).getAttribute('href')).toBe(url + '?viewToken=second')
  })

  it('retries a failed lookup and opens the authorized image in the pane with workspace controls', async () => {
    const { props, metadata } = setup()
    const retry = deferred<MessageAttachment>()
    metadata.mockRejectedValueOnce(new Error('暂时无法访问附件')).mockReturnValueOnce(retry.promise)
    render(<SessionAttachmentPane {...props} actions={<button>关闭面板</button>} leadingAction={<button>移动面板</button>} />)
    await screen.findByText('暂时无法访问附件')
    expect(screen.queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.queryByText('暂时无法访问附件')).toBeNull()
    expect(metadata).toHaveBeenCalledTimes(2)
    expect(metadata.mock.calls[0][2]?.aborted).toBe(true)
    await act(async () => { retry.resolve(image) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('region', { name: image.name })).toBeTruthy()
    expect(screen.getByRole('button', { name: '关闭面板' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '移动面板' })).toBeTruthy()
    expect(screen.getByRole('img', { name: image.name }).getAttribute('src')).toBe(url + '?preview=1')
    expect(screen.getByRole('link', { name: '下载原图' }).getAttribute('href')).toBe(url)
  })

  it('restores the pane view and forwards changes and comparisons without reloading an authorized file', async () => {
    const { props, metadata, fetcher } = setup()
    const onViewChange = vi.fn()
    const onOpenView = vi.fn()
    const shared = { ...props, viewToken: 'read-only', onViewChange, onOpenView }
    metadata.mockResolvedValueOnce(report)
    fetcher.mockResolvedValueOnce(new Response('# 分享的文档'))
    const view = render(<SessionAttachmentPane {...shared} viewId="source" />)
    expect(await screen.findByText('# 分享的文档')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /预览视图.*源码/ }))
    fireEvent.click(await screen.findByRole('button', { name: '在新分屏中查看文档' }))
    expect(onOpenView).toHaveBeenCalledExactlyOnceWith('markdown')
    expect(onViewChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /预览视图.*源码/ }))
    fireEvent.click(await screen.findByRole('option', { name: '文档' }))
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('markdown')
    view.rerender(<SessionAttachmentPane {...shared} viewId="markdown" />)
    expect(await screen.findByRole('heading', { name: '分享的文档' })).toBeTruthy()
    expect(metadata).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(url + '?preview=1&viewToken=read-only', expect.anything())
  })

  it('keeps unsupported formats download-only under the current share scope', async () => {
    const { props, metadata, fetcher } = setup()
    metadata.mockResolvedValueOnce({ ...image, name: '图表.bmp', mediaType: 'image/bmp' })
    render(<SessionAttachmentPane {...props} viewToken="read-only" />)
    const download = await screen.findByRole('link', { name: '下载文件' })
    expect(download.getAttribute('download')).toBe('图表.bmp')
    expect(download.getAttribute('href')).toBe(url + '?viewToken=read-only')
    expect(screen.queryByRole('img')).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
