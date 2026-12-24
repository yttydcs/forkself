import { act, fireEvent, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToastProvider } from './toast'
import { useDashboardUpdate } from './use-dashboard-update'

const current = { version: 'dev-123', commit: 'abcdef123456' }
const changed = { ...current, commit: 'abcdef123456-hb-1' }
const poll = 5 * 60_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('VITE_APP_VERSION', current.version)
  vi.stubEnv('VITE_APP_COMMIT', current.commit)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function mount(enabled = true) {
  const reload = vi.fn()
  const unsaved = { current: false }
  const fetchVersion = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(changed))
  const view = renderHook((active: boolean) => useDashboardUpdate(active, unsaved, reload), {
    initialProps: enabled, wrapper: ToastProvider, reactStrictMode: true,
  })
  return { ...view, reload, unsaved, fetchVersion }
}

async function advance(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

it('checks the dashboard once and defers the same release until the next change', async () => {
  const { fetchVersion, reload, rerender } = mount()
  await advance()
  expect(fetchVersion).toHaveBeenCalledWith('/version.json', expect.objectContaining({ cache: 'no-store', credentials: 'omit' }))
  expect(screen.getByText('工作台有新版本')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '稍后' }))
  rerender(true)
  fireEvent.focus(window)
  await advance()
  expect(fetchVersion).toHaveBeenCalledTimes(1)
  await advance(poll)
  expect(screen.queryByRole('status')).toBeNull()
  fetchVersion.mockResolvedValueOnce(Response.json({ ...current, version: 'dev-124' }))
  await advance(poll)
  expect(screen.getByText('工作台有新版本')).toBeTruthy()
  expect(reload).not.toHaveBeenCalled()
  fetchVersion.mockResolvedValueOnce(Response.json(current))
  await advance(poll)
  expect(screen.queryByRole('status')).toBeNull()
})

it('checks current drafts and connectivity at click time before a manual refresh', async () => {
  const { reload, unsaved } = mount()
  await advance()
  const refresh = () => fireEvent.click(screen.getByRole('button', { name: '刷新页面' }))
  unsaved.current = true
  refresh()
  expect(screen.getByText(/未保存/)).toBeTruthy()
  unsaved.current = false
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  refresh()
  expect(screen.getByText(/网络已断开/)).toBeTruthy()
  expect(reload).not.toHaveBeenCalled()
  online.mockReturnValue(true)
  refresh()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('only polls in a visible, online workbench and cancels checks on exit', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const { fetchVersion, rerender } = mount(false)
  await advance()
  rerender(true)
  await advance(poll)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expect(fetchVersion).not.toHaveBeenCalled()
  online.mockReturnValue(true)
  fireEvent(window, new Event('online'))
  const signal = fetchVersion.mock.calls[0][1]?.signal
  rerender(false)
  expect(signal?.aborted).toBe(true)
  await advance(poll)
  expect(fetchVersion).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('status')).toBeNull()
})

it('ignores unchanged builds, bad manifests and unavailable hosts, then recovers', async () => {
  const { fetchVersion } = mount()
  fetchVersion
    .mockResolvedValueOnce(Response.json({ ...current, buildTime: 'another build' }))
    .mockResolvedValueOnce(Response.json({ version: 'dev-234', commit: 23 }))
    .mockResolvedValueOnce(new Response('<html/>', { headers: { 'content-type': 'text/html' } }))
    .mockResolvedValueOnce(Response.json(changed, { status: 503 }))
    .mockRejectedValueOnce(new TypeError('Offline'))
  await advance(poll * 4)
  expect(screen.queryByRole('status')).toBeNull()
  await advance(poll)
  expect(screen.getByText('工作台有新版本')).toBeTruthy()
})

it('skips unversioned local builds', async () => {
  vi.stubEnv('VITE_APP_VERSION', 'dev')
  vi.stubEnv('VITE_APP_COMMIT', '')
  const { fetchVersion } = mount()
  await advance(poll)
  expect(fetchVersion).not.toHaveBeenCalled()
})
