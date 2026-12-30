import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { MAX_ATTACHMENT_BYTES } from './composer-helpers'
import { Conversation } from './conversation'
import { ReviewSnapshotButton } from './review-snapshot'
import type { Session } from './types'

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const capture = '截取窗口或标签页'
const confirm = '上传并标注'
const pixels = { width: 640, height: 480, close: vi.fn() }
const drawImage = vi.fn()
const encode = vi.fn()
const revoke = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:local'
    static revokeObjectURL = revoke
  })
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(pixels))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((receive, type) => {
    encode(type)
    receive(new Blob(['pixels'], { type }))
  })
})

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function mockUpload(api: PlatformApi) {
  return vi.spyOn(api, 'uploadAsset').mockImplementation(async input => ({
    id: 'asset_snapshot', name: input.name, mediaType: 'image/png', size: 6, previewable: true,
    sessionId: input.sessionId, projectId: input.projectId,
    createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z', version: 1,
  }))
}

function open(sourceUrl?: string) {
  const api = new PlatformApi('https://controller.example')
  const upload = mockUpload(api)
  const onReady = vi.fn()
  const props = { api, sessionId: 's1', projectId: 'p1', sourceUrl, onReady }
  const view = render(<StrictMode><p><ReviewSnapshotButton {...props} inline /></p></StrictMode>)
  fireEvent.click(button('截图标注'))
  return { upload, onReady, props, ...view }
}

it('reopens an existing upload on demand without copying a resource from a different project or session', async () => {
  const { props, onReady, upload } = open()
  const original = { name: '已标注.png', id: 'pic', size: 100, previewable: true, mediaType: 'image/png',
    sessionId: 's1', projectId: 'p1', version: 1, createdAt: '2026-12-23T00:00:00Z', updatedAt: '2026-12-23T00:00:00Z' }
  const assets = vi.spyOn(props.api, 'assets').mockResolvedValue({
    limits: { maxAssetBytes: 10000, maxConfigurationBytes: 1, maxAccountBytes: 10000, maxAssets: 100, maxConfigurations: 1 },
    assets: [original, { ...original, id: 'other', sessionId: 's2', name: '另一会话.png' },
      { ...original, id: 'personal', projectId: undefined, name: '个人.png' }],
  })
  expect(assets).not.toHaveBeenCalled()
  fireEvent.click(button('本会话图片'))
  fireEvent.click(await screen.findByText('已标注.png'))
  expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'pic' }))
  expect(upload).not.toHaveBeenCalled()
})

function paste(type = 'image/png') {
  const file = new File(['private metadata'], 'secret.png', { type })
  fireEvent.paste(screen.getByRole('dialog'), { clipboardData: { files: [file] } })
}

describe('ReviewSnapshotButton', () => {
  it('offers a way back from session pictures and never loads or captures a linked page automatically', async () => {
    const getDisplayMedia = vi.fn()
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    vi.stubGlobal('fetch', vi.fn())
    const { props, upload } = open('https://example.org/app')
    vi.spyOn(props.api, 'assets').mockRejectedValue(new Error('图片列表加载失败'))
    expect(screen.getByText(/仅截取当前画面/)).toBeTruthy()
    expect(document.activeElement).toBe(button(capture))
    fireEvent.click(button('本会话图片'))
    expect((await screen.findByRole('alert')).textContent).toContain('图片列表加载失败')
    expect(screen.queryByRole('button', { name: '返回' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('dialog', { name: '本会话图片' }), { key: 'Escape' })
    expect(document.activeElement).toBe(button('本会话图片'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button(capture)).toBeTruthy()
    expect(fetch).not.toHaveBeenCalled()
    expect(getDisplayMedia).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('guides HTML reviewers without screen capture and drops the previous upload on replacement', async () => {
    const { props, rerender, upload } = open()
    rerender(<StrictMode><p><ReviewSnapshotButton {...props} web sourceName="原型.html" /></p></StrictMode>)
    expect(screen.getByText('原型.html')).toBeTruthy()
    expect(screen.getByText(/先打开网页/)).toBeTruthy()
    expect(document.activeElement).toBe(button('选择图片'))
    expect(screen.queryByRole('link')).toBeNull()
    paste()
    await screen.findByAltText('待上传的截图')
    expect(screen.queryByText(/先打开网页/)).toBeNull()
    upload.mockRejectedValueOnce(new Error('上传失败'))
    fireEvent.click(button(confirm))
    await screen.findByRole('alert')
    fireEvent.click(button('更换截图'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button(confirm).disabled).toBe(true)
    expect(revoke).toHaveBeenCalledWith('blob:local')
    paste('image/webp')
    await screen.findByAltText('待上传的截图')
    fireEvent.click(button(confirm))
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2))
    expect(upload.mock.calls[1][0].name).toMatch(/\.webp$/)
  })

  it('identifies who can see the uploaded screenshot before confirmation', () => {
    const { props, rerender } = open()
    expect(screen.getByText(/项目资源，项目成员可见/)).toBeTruthy()
    rerender(<StrictMode><p><ReviewSnapshotButton {...props} projectId={undefined} inline /></p></StrictMode>)
    expect(screen.queryByText(/项目成员可见/)).toBeNull()
    expect(screen.getByText(/个人资源/)).toBeTruthy()
  })

  it('enforces the composer limit on both the selected file and the encoded frame', async () => {
    const { upload } = open()
    const file = new File(['img'], 'report.png', { type: 'image/png' })
    Object.defineProperty(file, 'size', { value: MAX_ATTACHMENT_BYTES + 1 })
    fireEvent.change(screen.getByLabelText('选择截图文件'), { target: { files: [file] } })
    expect((await screen.findByRole('alert')).textContent).toContain('图片超过 10 MB')
    expect(createImageBitmap).not.toHaveBeenCalled()
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce(receive => {
      const encoded = new Blob(['pixels'], { type: 'image/png' })
      Object.defineProperty(encoded, 'size', { value: MAX_ATTACHMENT_BYTES + 1 })
      receive(encoded)
    })
    paste()
    expect((await screen.findByRole('alert')).textContent).toContain('截图超过 10 MB')
    expect(button(confirm).disabled).toBe(true)
    expect(upload).not.toHaveBeenCalled()
  })

  it('keeps the owner-only link action in sync with split pane access and opens the new asset there', async () => {
    const api = new PlatformApi('https://controller.example')
    const upload = mockUpload(api)
    const owner = { id: 'owner', email: 'owner@example.org', name: 'Owner' }
    const time = '2026-12-08T00:00:00Z'
    const session: Session = {
      id: 's1', ownerId: owner.id, projectId: 'p1', machineId: 'machine', harnessId: 'codex', title: '测试',
      cwd: '/dev', status: 'idle', createdAt: time, updatedAt: time,
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
    }
    const events = [{
      eventId: 'event-1', sessionId: session.id, sequence: 1, type: 'assistant_message', createdAt: time,
      text: '[原型](https://example.org/app) [邮件](mailto:user@example.org) [文件](./demo.txt) [受限](https://user:pw@example.org/)',
    }]
    const props = { api, session, events, busy: false, currentUser: owner, onAction: vi.fn(), onMachine: vi.fn(),
      onResume: vi.fn(), eventError: null, onOpenAttachment: vi.fn(), onOpenWebsite: vi.fn() }
    const snapshot = () => screen.queryByRole('button', { name: '截图标注' })
    const website = () => screen.queryByRole('button', { name: '在工作台预览并标注网页' })
    const view = render(<Conversation {...props} onOpenAttachment={undefined} />)
    expect(snapshot()).toBeNull()
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} currentUser={{ ...owner, id: 'other' }} />)
    expect(snapshot()).toBeNull()
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} attachmentUrl={vi.fn()} />)
    expect(snapshot()).toBeNull()
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} readOnly />)
    expect(snapshot()).toBeNull()
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} session={{ ...session, archivedAt: time }} />)
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} session={{ ...session, residentScope: 'system' }} />)
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} events={[{ ...events[0], text: '[内部](' + api.origin + '/private)' }]} />)
    expect(website()).toBeNull()
    view.rerender(<Conversation {...props} />)
    const action = button('截图标注')
    const link = screen.getByRole('link', { name: '原型' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.nextElementSibling).toBe(website())
    expect(website()?.nextElementSibling).toBe(action)
    expect(props.onOpenWebsite).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).toBeNull()
    fireEvent.click(website()!)
    expect(props.onOpenWebsite).toHaveBeenCalledExactlyOnceWith('https://example.org/app')
    fireEvent.click(button('输入网址预览并标注网页'))
    expect(props.onOpenWebsite).toHaveBeenLastCalledWith('')
    expect(props.onOpenAttachment).not.toHaveBeenCalled()
    fireEvent.click(action)
    const onOpenAttachment = vi.fn()
    view.rerender(<Conversation {...props} onOpenAttachment={onOpenAttachment} />)
    expect(snapshot()).toBe(action)
    paste()
    await screen.findByAltText('待上传的截图')
    fireEvent.click(button(confirm))
    await waitFor(() => expect(onOpenAttachment).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'asset_snapshot' })))
    expect(props.onOpenAttachment).not.toHaveBeenCalled()
    expect(upload.mock.calls[0][0]).toMatchObject({ projectId: 'p1', sessionId: 's1' })
  })

  it('previews one local frame and uploads only the confirmed pixels to the current session', async () => {
    const { upload, onReady } = open('https://example.org/private?token=secret#fragment')
    expect(screen.queryByRole('link')).toBeNull()
    expect(document.body.textContent).not.toContain('secret')
    expect(button(confirm).disabled).toBe(true)
    paste()
    expect((await screen.findByRole('img')).getAttribute('src')).toBe('blob:local')
    expect(upload).not.toHaveBeenCalled()
    expect(drawImage).toHaveBeenCalledWith(pixels, 0, 0)
    expect(pixels.close).toHaveBeenCalledOnce()
    fireEvent.click(button(confirm))
    await waitFor(() => expect(onReady).toHaveBeenCalledOnce())
    expect(upload.mock.calls[0][0]).toEqual({
      name: expect.stringMatching(/^截图-\d+\.png$/), sessionId: 's1', projectId: 'p1', contentBase64: btoa('pixels'),
    })
    expect(onReady).toHaveBeenCalledWith({
      assetId: 'asset_snapshot', name: upload.mock.calls[0][0].name, size: 6, previewable: true, mediaType: 'image/png',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(revoke).toHaveBeenCalledWith('blob:local')
  })

  it('rejects unsupported types, accepts a file picker image and preserves the preview on a failed upload', async () => {
    const { upload } = open('https://example.org/report')
    expect(screen.getByRole('link').getAttribute('rel')).toContain('noreferrer')
    expect(screen.queryByRole('button', { name: capture })).toBeNull()
    paste('image/svg+xml')
    expect((await screen.findByRole('alert')).textContent).toContain('PNG')
    expect(createImageBitmap).not.toHaveBeenCalled()
    const file = new File(['img'], 'secret.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByLabelText('选择截图文件'), { target: { files: [file] } })
    await screen.findByRole('img')
    upload.mockRejectedValueOnce(new Error('连接失败'))
    fireEvent.click(button(confirm))
    expect((await screen.findByRole('alert')).textContent).toBe('连接失败')
    expect(upload.mock.calls[0][0].name).toMatch(/^截图-\d+\.jpg$/)
    fireEvent.click(button(confirm))
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2))
    expect(upload.mock.calls[1][0]).toBe(upload.mock.calls[0][0])
  })

  it('drops the local preview when changing the destination and never links to unsafe schemes', async () => {
    const { props, rerender, upload } = open('javascript:alert(1)')
    expect(screen.queryByRole('link')).toBeNull()
    paste('image/webp')
    await screen.findByRole('img')
    rerender(<StrictMode><p><ReviewSnapshotButton {...props} sessionId="s2" inline /></p></StrictMode>)
    expect(revoke).toHaveBeenCalledWith('blob:local')
    expect(button(confirm).disabled).toBe(true)
    expect(upload).not.toHaveBeenCalled()
  })

  it('only requests capture on click and stops all tracks before encoding a single frame', async () => {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
    const getDisplayMedia = vi.fn().mockResolvedValue({ getTracks: () => tracks })
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1200)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(600)
    const { upload } = open()
    expect(getDisplayMedia).not.toHaveBeenCalled()
    fireEvent.click(button(capture))
    await screen.findByRole('img')
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false })
    for (const track of tracks) {
      expect(track.stop).toHaveBeenCalledOnce()
      expect(track.stop).toHaveBeenCalledBefore(encode)
    }
    expect(encode).toHaveBeenCalledWith('image/png')
    fireEvent.click(button('取消'))
    expect(upload).not.toHaveBeenCalled()
  })

  it('stops capture even when permission arrives after cancellation', async () => {
    const stop = vi.fn()
    let allow!: () => void
    const getDisplayMedia = () => new Promise(resolve => { allow = () => resolve({ getTracks: () => [{ stop }] }) })
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    const { upload } = open()
    fireEvent.click(button(capture))
    fireEvent.click(button('取消'))
    await act(async () => allow())
    expect(stop).toHaveBeenCalledOnce()
    expect(drawImage).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('releases the stream on playback errors and still allows a pasted screenshot', async () => {
    const stop = vi.fn()
    const getDisplayMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] })
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
    const { upload } = open()
    fireEvent.click(button(capture))
    expect((await screen.findByRole('alert')).textContent).toContain('粘贴')
    expect(stop).toHaveBeenCalledOnce()
    expect(button(confirm).disabled).toBe(true)
    paste()
    await screen.findByRole('img')
    expect(button(confirm).disabled).toBe(false)
    expect(upload).not.toHaveBeenCalled()
  })

  it('refuses to send a local screenshot to a switched account', async () => {
    const { props, upload } = open()
    paste()
    await screen.findByRole('img')
    vi.spyOn(props.api, 'identityKey', 'get').mockReturnValue('other:2')
    fireEvent.click(button(confirm))
    expect((await screen.findByRole('alert')).textContent).toContain('账号已变化')
    expect(upload).not.toHaveBeenCalled()
  })
})
