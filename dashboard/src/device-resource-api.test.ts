import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'

const user = { id: 'owner', name: 'Owner', email: 'owner@example.test' }
const metadata = { id: 'credential', name: 'Private', version: 2, createdAt: '2026-11-29T00:00:00Z', updatedAt: '2026-11-29T00:00:00Z' }
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('personal device API transport', () => {
  it('carries CAS and account CSRF, with stable opaque keys for ambiguous secret writes', async () => {
    let writes = 0
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/me')) return json({ user, csrfToken: 'only-memory' })
      if (++writes === 1) throw new TypeError('network')
      return json({ credential: { ...metadata, type: 'ssh_key', hasSecret: true } })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test')
    await api.me()
    const input = { name: 'Private', type: 'ssh_key' as const, notes: '', secret: 'first line\nsecond line\n' }
    await expect(api.saveCredential('credential', input, 1)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' })
    await api.saveCredential('credential', input, 1)
    const calls = (fetcher.mock.calls as unknown as [string, RequestInit][]).filter(([url]) => url.endsWith('/credentials/credential'))
    expect(calls).toHaveLength(2)
    expect(JSON.parse(String(calls[1][1].body))).toMatchObject({ expectedVersion: 1, secret: input.secret })
    expect(calls[0][1].headers).toMatchObject({ 'X-CSRF-Token': 'only-memory', 'X-AIBuilder-Request': '1' })
    expect((calls[0][1].headers as Record<string, string>)['Idempotency-Key']).toBe((calls[1][1].headers as Record<string, string>)['Idempotency-Key'])
    expect(JSON.stringify(api)).not.toContain(input.secret)
  })
  it('fences a late secret response after logout', async () => {
    let resolve!: (response: Response) => void
    const fetcher = vi.fn(async (url: string) => url.endsWith('/auth/me') ? json({ user, csrfToken: 'only-memory' }) : url.endsWith('/auth/logout') ? json({ ok: true }) : new Promise<Response>(done => { resolve = done }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test')
    await api.me()
    const pending = api.revealCredential('credential', 2)
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    await api.logout()
    resolve(json({ secret: 'late-account-a' }))
    await expect(pending).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' })
  })
})
