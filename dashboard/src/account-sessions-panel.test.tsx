import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountSessionsPanel } from './account-sessions-panel'
import { PlatformApi } from './api'
import type { BrowserSession } from './types'

const current: BrowserSession = {
  id: 'browser_1', deviceName: 'Chrome · Windows', current: true, rememberMe: true,
  createdAt: '2026-12-01T09:00:00Z', lastActiveAt: '2026-12-02T12:00:00Z', expiresAt: '2027-01-01T12:00:00Z',
}
const other = { ...current, id: 'browser_2', deviceName: 'Safari · iOS', current: false, rememberMe: false }

function response(value: unknown) {
  return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json', 'X-AIBuilder-Actor-Id': 'user1' } })
}

async function signedIn(sessions: unknown = [current, other]) {
  const api = new PlatformApi('https://controller.example')
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/me')) return response({ user: { id: 'user1', name: 'Owner', email: 'user@example.test' }, csrfToken: 'csrf' })
    if (url.endsWith('/auth/sessions') && init?.method === 'GET') return response({ sessions })
    if (url.endsWith('/auth/sessions/browser_2') && init?.method === 'DELETE') return response({ ok: true })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetcher)
  await api.me()
  return { api, fetcher }
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('account browser sessions', () => {
  it('identifies the current login and confirms only the selected remote sign-out', async () => {
    const { api, fetcher } = await signedIn([current, { ...other, ip: 'private-test-ip', token: 'private-test-token' }])
    const { container } = render(<AccountSessionsPanel api={api} />)
    const local = (await screen.findByText('当前设备')).closest('li')!
    expect(within(local).getByText(current.deviceName)).toBeTruthy()
    expect(within(local).getByText('保持登录')).toBeTruthy()
    expect(within(local).queryByRole('button')).toBeNull()
    expect([...local.querySelectorAll('time')].map((item) => item.dateTime)).toEqual([current.createdAt, current.lastActiveAt, current.expiresAt])
    expect(container.innerHTML).not.toMatch(/private-test|browser_[12]/)
    const logout = screen.getByRole('button', { name: /退出 Safari/ })
    fireEvent.click(logout)
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false)
    fireEvent.click(logout)
    fireEvent.click(screen.getByRole('button', { name: '确认退出' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    const deletions = fetcher.mock.calls.filter(([, init]) => init?.method === 'DELETE')
    expect(deletions).toHaveLength(1)
    expect(deletions[0][0]).toBe('https://controller.example/api/v1/auth/sessions/browser_2')
    expect(deletions[0][1]).toMatchObject({ credentials: 'include', headers: { 'X-CSRF-Token': 'csrf', 'X-AIBuilder-Expected-Actor': 'user1' } })
    expect(api.currentUser?.id).toBe('user1')
  })

  it('supports refresh after an outage and keeps the device if revocation fails', async () => {
    const { api, fetcher } = await signedIn()
    vi.spyOn(api, 'browserSessions').mockRejectedValueOnce(new Error('服务暂不可用'))
    render(<AccountSessionsPanel api={api} />)
    expect(await screen.findByText('服务暂不可用')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '刷新登录设备' }))
    fireEvent.click(await screen.findByRole('button', { name: /退出 Safari/ }))
    fetcher.mockResolvedValueOnce(response({ ok: false }))
    fireEvent.click(screen.getByRole('button', { name: '确认退出' }))
    expect(await screen.findByText(/服务未确认该设备退出/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText(other.deviceName)).toBeTruthy()
  })

  it.each([
    [current, { ...other, current: true }], [current, { ...other, id: current.id }],
    [current, { ...other, expiresAt: 'invalid' }], [current, { ...other, id: '..' }],
  ])('rejects ambiguous or malformed device records', async (first, second) => {
    const { api } = await signedIn([first, second])
    await expect(api.browserSessions()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('requires an account and rejects path traversal before sending a request', async () => {
    const { api, fetcher } = await signedIn()
    const legacy = new PlatformApi('https://controller.example', 'local-admin')
    await expect(legacy.browserSessions()).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(legacy.revokeBrowserSession(other.id)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(api.revokeBrowserSession('../logout')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
