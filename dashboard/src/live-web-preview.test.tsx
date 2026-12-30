import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionAttachmentPane } from './shell/SessionAttachmentPane'
import { PlatformApi } from './api'
import { DraftSlotContext, previewDraftKey, usePreviewDrafts } from './preview-drafts'
import type { ReviewSnapshotTarget } from './review-snapshot'
import { LiveWebPreview } from './live-web-preview'

const source = 'https://site.example.test/private/report?token=secret#fragment'
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const capture = () => fireEvent.click(button('标注当前画面'))
const draft = () => screen.findByAltText('待保存的静态画面')
const frame = () => screen.getByTitle('网页实时预览') as HTMLIFrameElement
const revoke = vi.fn()
const drawImage = vi.fn()
const stop = vi.fn()
const cropTo = vi.fn()
const fromElement = vi.fn()
const getDisplayMedia = vi.fn()
const stream = (displaySurface?: string) => ({
  getVideoTracks: () => [{ getSettings: () => ({ displaySurface }), cropTo }],
  getTracks: () => [{ stop }],
})

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:local'
    static revokeObjectURL = revoke
  })
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
  vi.stubGlobal('CropTarget', { fromElement })
  fromElement.mockResolvedValue({ region: true })
  getDisplayMedia.mockResolvedValue(stream('browser'))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((receive, type) => receive(new Blob(['pixels'], { type })))
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(780)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(420)
})

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function open(url = source, active = true) {
  const api = new PlatformApi('https://controller.example.test')
  const onReady = vi.fn()
  const upload = vi.spyOn(api, 'uploadAsset').mockImplementation(async input => ({
    id: 'still', name: input.name, mediaType: 'image/png', size: 6, previewable: true,
    sessionId: input.sessionId, projectId: input.projectId,
    createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z', version: 1,
  }))
  const target = { api, sessionId: 's1', projectId: 'p1', onReady }
  const view = render(<LiveWebPreview target={target} url={url} active={active} />)
  return { target, upload, onReady, ...view }
}

it.each([true, false])('samples the HTML preview only around capture, with stable layout=%s', async stable => {
  const file = { assetId: 'html1', name: '订单.html', mediaType: 'text/html', size: 100, previewable: true }
  const api = new PlatformApi('https://controller.example.test')
  const upload = vi.spyOn(api, 'uploadAsset')
  vi.spyOn(api, 'getSessionAttachment').mockResolvedValue(file)
  vi.spyOn(api, 'getAttachmentReview').mockResolvedValue({ file, notes: [], invites: [] })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<button>结算</button>')))
  const port = {
    close: vi.fn(), onmessage: vi.fn(), postMessage: vi.fn(({ type, id }: { type: string; id: number }) => {
      if (type === 'elements') queueMicrotask(() => port.onmessage({ data: {
        type, id, snapshot: { width: 780, height: 420, scrollX: 0, scrollY: stable ? 0 : id * 2, elements: [
          { x: .2, y: .4, width: .1, height: .1, element: { tag: 'button', label: '结算', id: 'buy' } },
        ] },
      } }))
    }),
  }
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {} })
  render(<SessionAttachmentPane api={api} assetId="html1" sessionId="s1" active available review={{ onSnapshot: vi.fn() }} />)
  const html = await screen.findByTitle('HTML 交互预览')
  Object.defineProperties(html, {
    contentWindow: { value: { length: 1, 0: { postMessage: vi.fn() } } },
    clientWidth: { value: 780 }, clientHeight: { value: 420 },
  })
  fireEvent.load(html)
  expect(port.postMessage).not.toHaveBeenCalled()
  capture()
  fireEvent.load(await draft())
  expect(fromElement).toHaveBeenCalledWith(html)
  expect(port.postMessage).toHaveBeenCalledTimes(2)
  expect(screen.getByText(stable ? /单击选中元素/ : /未匹配到稳定元素/)).toBeTruthy()
  expect(upload).not.toHaveBeenCalled()
  fireEvent.click(button('返回网页'))
  expect(screen.getByTitle('HTML 交互预览')).toBe(html)
  fireEvent.click(button('查看静态画面'))
  fireEvent.load(await draft())
  fireEvent.click(button('丢弃'))
  expect(upload).not.toHaveBeenCalled()
  expect(stop).toHaveBeenCalledOnce()
  expect(getDisplayMedia).toHaveBeenCalledOnce()
})

it('opens only explicit external web links and labels the entry host without exposing the query in the toolbar', () => {
  const { rerender, target } = open(source, false)
  expect(document.querySelector('iframe')).toBeNull()
  rerender(<LiveWebPreview target={target} url={source} />)
  const site = frame()
  expect(site.src).toBe(source)
  expect(site.getAttribute('sandbox')).toBe('allow-scripts')
  expect(site.getAttribute('referrerpolicy')).toBe('no-referrer')
  for (const feature of ['camera', 'microphone', 'display-capture']) {
    expect(site.getAttribute('allow')).toContain(feature + " 'none'")
  }
  expect(screen.getByRole('link').getAttribute('rel')).toBe('noopener noreferrer')
  expect(screen.getByRole('heading').textContent).toBe('入口 · site.example.test')
  expect(document.body.textContent).not.toContain('secret')
  fireEvent.click(button('更换网址'))
  fireEvent.click(button('取消'))
  expect(frame()).toBe(site)
  fireEvent.click(button('刷新入口网页'))
  expect(frame()).not.toBe(site)
  expect(getDisplayMedia).not.toHaveBeenCalled()
})

it('restores a blank pane, validates input and refuses credentials, local origins and executable URLs', () => {
  const { rerender, target } = open('')
  for (const url of ['javascript:alert(1)', 'data:text/html,hello', '//site.example.test', 'https://a:b@site.example.test/',
    window.location.origin + '/other', target.api.origin + '/api']) {
    fireEvent.change(screen.getByLabelText('入口网址'), { target: { value: url } })
    fireEvent.click(button('打开网页'))
    expect(screen.getByRole('alert').textContent).toContain('外部')
    expect(document.querySelector('iframe, a')).toBeNull()
  }
  fireEvent.change(screen.getByLabelText('入口网址'), { target: { value: source } })
  fireEvent.click(button('打开网页'))
  expect(frame().src).toBe(source)
  rerender(<LiveWebPreview target={target} url="https://a:b@site.example.test/" />)
  expect(document.querySelector('iframe, a')).toBeNull()
})

it('crops before playback, keeps the web page mounted and saves only reviewed pixels after explicit confirmation', async () => {
  const { upload, onReady } = open()
  const original = frame()
  capture()
  const image = await draft()
  expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
    video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true, monitorTypeSurfaces: 'exclude',
  }))
  expect(fromElement).toHaveBeenCalledWith(original)
  expect(cropTo).toHaveBeenCalledWith({ region: true })
  expect(cropTo).toHaveBeenCalledBefore(vi.mocked(HTMLMediaElement.prototype.play))
  expect(stop).toHaveBeenCalledOnce()
  expect(original.parentElement?.hasAttribute('inert')).toBe(true)
  expect(button('保存并标注').disabled).toBe(true)
  fireEvent.load(image)
  expect(screen.getByText(/项目成员可见/)).toBeTruthy()
  fireEvent.click(button('返回网页'))
  expect(frame()).toBe(original)
  expect(original.parentElement?.hasAttribute('inert')).toBe(false)
  fireEvent.click(button('查看静态画面'))
  fireEvent.load(await draft())
  expect(upload).not.toHaveBeenCalled()
  fireEvent.click(button('保存并标注'))
  await waitFor(() => expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'still' })))
  expect(upload.mock.calls[0][0]).toEqual({
    sessionId: 's1', projectId: 'p1', name: expect.stringMatching(/^截图-\d+\.png$/), contentBase64: btoa('pixels'),
  })
  expect(revoke).toHaveBeenCalledWith('blob:local')
  expect(frame()).toBe(original)
})

it.each(['monitor', 'window', undefined])('refuses %s capture without reading pixels', async surface => {
  getDisplayMedia.mockResolvedValue(stream(surface))
  const { upload } = open()
  capture()
  expect((await screen.findByRole('alert')).textContent).toContain('浏览器标签页')
  expect(stop).toHaveBeenCalledOnce()
  expect(drawImage).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('keeps the first box local until confirmation, then hands it to the image review editor', async () => {
  const { rerender, target, upload, onReady } = open()
  const onCapture = vi.fn()
  rerender(<LiveWebPreview target={target} url={source} onCapture={onCapture} />)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  capture()
  const img = await draft()
  const viewport = img.closest('button')!
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400))
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperties(img, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } })
  fireEvent.load(img)
  expect(screen.getByRole('heading').textContent).toContain('画面已定格')
  const point = { pointerId: 1, button: 0, clientX: 150, clientY: 100 }
  fireEvent.pointerDown(img, point)
  fireEvent.pointerUp(viewport, { ...point, clientX: 450, clientY: 300 })
  expect(screen.getByText(/已选中区域/)).toBeTruthy()
  expect(upload).not.toHaveBeenCalled()
  fireEvent.click(button('保存并标注'))
  await waitFor(() => expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'still' }),
    { x: .25, y: .25, width: .5, height: .5 }))
  expect(onReady).not.toHaveBeenCalled()
})

function DraftWorkspace({ account, active, closed, target }: {
  account: string
  active: boolean
  closed?: boolean
  target: ReviewSnapshotTarget
}) {
  const pane = { id: 'pane-1', type: 'pane', resource: { kind: 'website', sessionId: 's1', pageId: 'web' } } as const
  const drafts = usePreviewDrafts(closed ? [] : [{ id: 't', root: pane, focusedPaneId: pane.id }], account)
  if (closed || !active) return null
  return <DraftSlotContext.Provider key={account} value={{ key: previewDraftKey(pane)!, drafts }}>
    <LiveWebPreview target={target} url={source} onCapture={vi.fn()} />
  </DraftSlotContext.Provider>
}

it.each(['close', 'account', 'discard'])('preserves a still only within its workspace until %s', async end => {
  const { rerender, target, upload } = open()
  const workspace = (active: boolean, account = 'alice', closed = false) =>
    <DraftWorkspace account={account} target={target} active={active} closed={closed} />
  const mayLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  rerender(workspace(true))
  expect(mayLeave()).toBe(true)
  capture()
  fireEvent.load(await draft())
  rerender(workspace(false))
  expect(revoke).not.toHaveBeenCalled()
  expect(mayLeave()).toBe(false)
  rerender(workspace(true))
  fireEvent.load(await draft())
  expect(getDisplayMedia).toHaveBeenCalledOnce()
  if (end === 'discard') fireEvent.click(button('丢弃'))
  else if (end === 'account') rerender(workspace(true, 'bob'))
  else rerender(workspace(false, 'alice', true))
  expect(mayLeave()).toBe(true)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:local')
  expect(screen.queryByAltText('待保存的静态画面')).toBeNull()
  expect(upload).not.toHaveBeenCalled()
})

it('crops locally, invalidates the old selection and uploads only the confirmed crop', async () => {
  const { rerender, target, upload } = open()
  const onCapture = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1200, height: 800, close: vi.fn() }))
  vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:first').mockReturnValue('blob:crop')
  rerender(<LiveWebPreview target={target} url={source} onCapture={onCapture} />)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  capture()
  const img = await draft()
  const viewport = img.closest('button')!
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400))
  Object.defineProperty(viewport, 'setPointerCapture', { value: vi.fn() })
  Object.defineProperties(img, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } })
  fireEvent.load(img)
  const point = { pointerId: 1, button: 0, clientX: 150, clientY: 100 }
  fireEvent.pointerDown(img, point)
  fireEvent.pointerUp(viewport, { ...point, clientX: 450, clientY: 300 })
  vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(receive => receive(new Blob(['crop'], { type: 'image/png' })))
  fireEvent.click(button('裁剪到选区'))
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:first'))
  expect(upload).not.toHaveBeenCalled()
  expect(screen.queryByText(/已选中区域/)).toBeNull()
  expect(button('保存并标注').disabled).toBe(true)
  fireEvent.load(await draft())
  fireEvent.click(button('保存并标注'))
  await waitFor(() => expect(onCapture).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'still' }), undefined))
  expect(upload.mock.calls[0][0].contentBase64).toBe(btoa('crop'))
})

it('does not fall back silently to a full tab if cropping fails', async () => {
  cropTo.mockRejectedValue(new DOMException('wrong tab'))
  const { upload } = open()
  capture()
  expect((await screen.findByRole('alert')).textContent).toContain('工作台标签页')
  expect(stop).toHaveBeenCalledOnce()
  expect(drawImage).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('offers explicit external-tab capture without Region Capture, then discards the still on account change', async () => {
  vi.stubGlobal('CropTarget', undefined)
  const { upload, target, rerender } = open()
  expect(screen.getByText(/请在新标签页打开/)).toBeTruthy()
  capture()
  await draft()
  expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ selfBrowserSurface: 'exclude', preferCurrentTab: false }))
  expect(cropTo).not.toHaveBeenCalled()
  vi.spyOn(target.api, 'identityKey', 'get').mockReturnValue('new-user:2')
  rerender(<LiveWebPreview target={target} url={source} />)
  expect(revoke).toHaveBeenCalledWith('blob:local')
  expect(document.querySelector('iframe, img, a')).toBeNull()
  expect(upload).not.toHaveBeenCalled()
})

it('releases a late capture if the session changes during the picker', async () => {
  let allow!: () => void
  getDisplayMedia.mockImplementation(() => new Promise(resolve => { allow = () => resolve(stream('browser')) }))
  const { upload, target, rerender } = open()
  capture()
  rerender(<LiveWebPreview target={{ ...target, sessionId: 's2' }} url="" />)
  await act(async () => allow())
  expect(stop).toHaveBeenCalledOnce()
  expect(drawImage).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('keeps the previous local draft on cancelled recapture and forgets it on discard', async () => {
  const { upload } = open()
  capture()
  await draft()
  fireEvent.click(button('返回网页'))
  getDisplayMedia.mockRejectedValueOnce(new DOMException('cancelled', 'NotAllowedError'))
  capture()
  await screen.findByRole('alert')
  expect(revoke).not.toHaveBeenCalled()
  fireEvent.click(button('查看静态画面'))
  expect((await draft()).getAttribute('src')).toBe('blob:local')
  fireEvent.click(button('丢弃'))
  expect(revoke).toHaveBeenCalledWith('blob:local')
  expect(upload).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '查看静态画面' })).toBeNull()
})

it('can capture an explicitly chosen external tab when embedding is blocked', async () => {
  const { upload } = open()
  fireEvent.click(button('其他截图方式'))
  fireEvent.click(await screen.findByRole('menuitem', { name: '选择外部标签页' }))
  await draft()
  expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
    selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
  }))
  expect(fromElement).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('requires a visible still even for manual image fallback and sends no browser capture request', async () => {
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 480, height: 220, close: vi.fn() }))
  const { upload } = open()
  capture()
  const file = new File(['original'], 'local.png', { type: 'image/png' })
  fireEvent.paste(screen.getByRole('dialog'), { clipboardData: { files: [file] } })
  const local = await draft()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button('保存并标注').disabled).toBe(true)
  fireEvent.load(local)
  expect(button('保存并标注').disabled).toBe(false)
  fireEvent.click(button('丢弃'))
  expect(getDisplayMedia).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('keeps the website in place when browsing images, including after a retry and iframe focus', async () => {
  const { target, upload } = open()
  const site = frame()
  const file = { id: 'shot', name: '截图-1798599140478.png', mediaType: 'image/png', sessionId: 's1', projectId: 'p1',
    size: 1280, version: 1, previewable: true, createdAt: '2026-12-08T11:00:00Z', updatedAt: '2026-12-08T11:00:00Z' }
  vi.spyOn(target.api, 'assets').mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValue({
    limits: { maxAssetBytes: 1024, maxConfigurationBytes: 1, maxAccountBytes: 1024, maxAssets: 10, maxConfigurations: 1 },
    assets: [{ ...file, id: 'old', name: '原图.png', createdAt: '2026-12-01T00:00:00Z' }, file],
  })
  fireEvent.click(button('本会话图片'))
  await screen.findByRole('alert')
  fireEvent.click(button('重试'))
  await screen.findByText('原图.png')
  const row = screen.getByTitle(file.name)
  expect(row.textContent).toContain('截图 ')
  expect(row.textContent).not.toContain('1798599140478')
  expect(row.textContent).toContain('1.3 KB')
  expect(screen.getByRole('dialog').querySelector('time')?.dateTime).toBe(file.createdAt)
  fireEvent.blur(window)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(frame()).toBe(site)
  expect(getDisplayMedia).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('reopens an authorized session image without a new upload or a new webpage request', async () => {
  const { upload, target, onReady } = open('')
  const image = { id: 'local', name: '静态画面.png', mediaType: 'image/png', sessionId: 's1', projectId: 'p1',
    size: 10, version: 1, previewable: true, createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z' }
  const assets = vi.spyOn(target.api, 'assets').mockResolvedValue({
    limits: { maxAssetBytes: 1024, maxConfigurationBytes: 1, maxAccountBytes: 1024, maxAssets: 10, maxConfigurations: 1 },
    assets: [image, { ...image, name: 'other.png', id: 'other', sessionId: 's2' }],
  })
  expect(assets).not.toHaveBeenCalled()
  const trigger = button('本会话图片')
  fireEvent.click(trigger)
  const picker = await screen.findByRole('dialog', { name: '本会话图片' })
  expect(document.querySelector('dialog')).toBeNull()
  expect(screen.queryByText('返回')).toBeNull()
  expect(screen.queryByText('取消')).toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await screen.findByText('静态画面.png')
  const thumbs = picker.querySelectorAll('img')
  expect(thumbs).toHaveLength(1)
  expect(thumbs[0].src).toBe('https://controller.example.test/api/v1/sessions/s1/attachments/local/review/content?preview=1')
  expect(thumbs[0].getAttribute('loading')).toBe('lazy')
  fireEvent.error(thumbs[0])
  expect(screen.getByLabelText('缩略图加载失败')).toBeTruthy()
  fireEvent.click(screen.getByText('静态画面.png'))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'local' }))
  expect(document.querySelector('iframe')).toBeNull()
  expect(upload).not.toHaveBeenCalled()
})
