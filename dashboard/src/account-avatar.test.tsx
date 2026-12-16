import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountProfileHeader, AvatarEditorModal } from './account-avatar'
import { PlatformApi } from './api'
import { ToastProvider } from './toast'
import type { User } from './types'
import { UserAvatar, isSafeAvatarUrl } from './user-avatar'

const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const baseUser: User = { id: 'u1', email: 'owner@example.test', name: 'Owner' }

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('account avatar rendering, upload crop modal and API contract', () => {
  it('accepts only png/jpeg/webp base64 data URLs and falls back to icon on unsafe or empty avatars', () => {
    expect(isSafeAvatarUrl(samplePng)).toBe(true)
    expect(isSafeAvatarUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isSafeAvatarUrl('https://evil.example/a.png')).toBe(false)

    const view = render(<UserAvatar user={{ name: 'Owner', avatar: 'data:image/svg+xml;base64,PHN2Zz4=' }} size={24} />)
    expect(view.container.querySelector('img')).toBeNull()
    expect(view.container.querySelector('svg')).toBeTruthy()

    view.rerender(<UserAvatar user={{ name: 'Owner', avatar: samplePng }} size={24} />)
    const img = view.container.querySelector('img') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.getAttribute('src')).toBe(samplePng)
  })

  it('shows interactive avatar button for local accounts and static icon for legacy connections', () => {
    const onEdit = vi.fn()
    const view = render(<AccountProfileHeader user={baseUser} fallbackHost="127.0.0.1:24000" canEditAvatar onEditAvatar={onEdit} />)
    fireEvent.click(screen.getAllByRole('button', { name: '更换头像' })[0])
    expect(onEdit).toHaveBeenCalledOnce()

    view.rerender(<AccountProfileHeader fallbackHost="127.0.0.1:24000" canEditAvatar={false} />)
    expect(screen.queryByRole('button', { name: '更换头像' })).toBeNull()
    expect(screen.getByText('管理令牌直连')).toBeTruthy()
  })

  it('validates file type, crops onto canvas, saves new avatar, and supports removing an existing avatar', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:avatar-preview')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    class MockImage {
      naturalWidth = 400
      naturalHeight = 300
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', MockImage)

    const drawImage = vi.fn()
    const clearRect = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      clearRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(samplePng)

    const onSave = vi.fn().mockResolvedValue(undefined)
    const close = vi.fn()
    const view = render(
      <ToastProvider>
        <AvatarEditorModal user={baseUser} onSave={onSave} close={close} />
      </ToastProvider>,
    )

    const input = screen.getByLabelText('选择头像图片') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' })] } })
    expect(screen.getByRole('alert').textContent).toContain('PNG、JPG 或 WebP')

    fireEvent.change(input, { target: { files: [new File(['pngdata'], 'photo.png', { type: 'image/png' })] } })
    await screen.findByLabelText('缩放')
    fireEvent.click(screen.getByRole('button', { name: '保存头像' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(samplePng))
    expect(drawImage).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()

    onSave.mockClear()
    close.mockClear()
    view.rerender(
      <ToastProvider>
        <AvatarEditorModal user={{ ...baseUser, avatar: samplePng }} onSave={onSave} close={close} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '移除头像' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(''))
    expect(close).toHaveBeenCalledOnce()
  })

  it('updates currentUser and csrfToken via POST /api/v1/auth/avatar without resetting identity revision', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) {
        return new Response(JSON.stringify({ user: baseUser, csrfToken: 'csrf-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/auth/avatar') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as { avatar: string }
        return new Response(JSON.stringify({ user: { ...baseUser, avatar: parsed.avatar }, csrfToken: 'csrf-2' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'not found' } }), { status: 404 })
    })
    vi.stubGlobal('fetch', fetcher)

    const api = new PlatformApi('https://controller.example')
    await api.me()
    const versionBefore = api.identityVersion
    const updated = await api.updateAvatar(samplePng)
    expect(updated.avatar).toBe(samplePng)
    expect(api.currentUser?.avatar).toBe(samplePng)
    expect(api.identityVersion).toBe(versionBefore)
  })
})
