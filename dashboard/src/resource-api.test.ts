import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
const user = { id: 'owner', name: 'Owner', email: 'owner@example.test' }
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
const asset = { id: 'asset', name: 'result.txt', size: 6, version: 1, mediaType: 'text/plain', previewable: false, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
describe('private resource API transport', () => {
  it('keeps slow attachment transfers alive without ignoring cancellation', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith('/auth/me')) return json({ user, csrfToken: 'csrf' })
        return new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
          setTimeout(() => resolve(url.endsWith('/assets') ? json({ asset }) : new Response('result')), 45_000)
        })
      })
      vi.stubGlobal('fetch', fetcher)
      const api = new PlatformApi('https://controller.example')
      await api.me()
      const input = { name: 'result.txt', contentBase64: 'cmVzdWx0' }
      const transfer = Promise.all([api.createAsset(input), api.assetContent('asset')])
      const checked = expect(transfer).resolves.toMatchObject([{ id: 'asset' }, { size: 6 }])
      await vi.advanceTimersByTimeAsync(46_000)
      await checked
      const abort = new AbortController()
      const pending = api.createAsset(input, abort.signal)
      const cancelled = expect(pending).rejects.toBeDefined()
      await vi.advanceTimersByTimeAsync(10)
      abort.abort()
      await cancelled
    } finally {
      vi.useRealTimers()
    }
  })
  it('keeps an ambiguous upload retry idempotent and carries account CSRF boundaries', async () => {
    let attempts = 0
    const fetcher = vi.fn(async (url: string) => { if (url.endsWith('/auth/me')) return json({ user, csrfToken: 'csrf-only-memory' }); if (++attempts === 1) throw new TypeError('network'); return json({ asset }) })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await api.me()
    const input = { name: 'result.txt', contentBase64: 'cmVzdWx0' }
    await expect(api.createAsset(input)).rejects.toMatchObject({ code: 'CONNECTION_FAILED' })
    expect(attempts).toBe(1)
    await api.createAsset(input)
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][]
    const uploads = calls.filter(([url]) => String(url).endsWith('/assets'))
    const first = uploads[0][1], retry = uploads[1][1]
    expect(first.credentials).toBe('include')
    expect(first.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-only-memory', 'X-ForkSelf-Request': '1' })
    expect((retry.headers as Record<string, string>)['Idempotency-Key']).toBe((first.headers as Record<string, string>)['Idempotency-Key'])
    expect(JSON.parse(String(first.body))).toEqual(input)
  })
  it('rejects binary resources after an identity transition and does not fetch before account login', async () => {
    let resolve!: (value: Response) => void
    const fetcher = vi.fn(async (url: string) => url.endsWith('/auth/me') ? json({ user, csrfToken: 'csrf' }) : url.endsWith('/auth/logout') ? json({ ok: true }) : new Promise<Response>(done => { resolve = done }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await expect(api.assetContent('asset')).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
    await api.me()
    const pending = api.assetContent('asset')
    await api.logout()
    resolve(new Response('old-account-content', { headers: { 'Content-Type': 'text/plain' } }))
    await expect(pending).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' })
  })
  it('reports malformed metadata as an invalid response rather than network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ asset: { ...asset, version: 0 } })))
    await expect(new PlatformApi('https://controller.example').createAsset({ name: 'result.txt', contentBase64: 'cmVzdWx0' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
  it('reads and saves a versioned configuration policy through authenticated requests', async () => {
    const policy = { resourceId: 'config', version: 2, autoSync: true, scope: 'harnesses', machineIds: [], harnesses: [{ machineId: 'mine', harnessId: 'codex' }] }
    const fetcher = vi.fn(async (url: string) => url.endsWith('/auth/me') ? json({ user, csrfToken: 'csrf-only-memory' }) : json({ policy, deployments: [] }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await api.me()
    expect((await api.configurationSyncPolicy('config')).policy).toEqual(policy)
    const input = { expectedVersion: 1, autoSync: true, scope: 'harnesses' as const, machineIds: [], harnesses: [{ machineId: 'mine', harnessId: 'codex' }] }
    await api.saveConfigurationSyncPolicy('config', input)
    const calls = fetcher.mock.calls as unknown as [string, RequestInit][]
    const writes = calls.filter(([url, init]) => url.endsWith('/configurations/config/sync-policy') && init.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0][1].body))).toEqual(input)
    expect(writes[0][1].headers).toMatchObject({ 'X-CSRF-Token': 'csrf-only-memory' })
    await expect(api.configurationSyncPolicy('other')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
  it('supports personal and project asset queries/uploads and /account/tokens endpoints', async () => {
    const token = { id: 'memtok_1', name: 'CLI', prefix: 'amem_1234', mode: 'write', scopes: ['memory', 'files'], allowDelete: false, allScopes: true, includeGlobal: true, projectIds: [], createdAt: asset.createdAt }
    const limits = { maxAssetBytes: 1024, maxConfigurationBytes: 1024, maxAccountBytes: 10240, maxAssets: 10, maxConfigurations: 10 }
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return json({ user, csrfToken: 'csrf-only-memory' })
      if (url.includes('/assets') && (!init?.method || init.method === 'GET')) return json({ assets: [{ ...asset, projectId: 'proj_1', ownerId: 'owner' }], limits })
      if (url.endsWith('/assets') && init?.method === 'POST') return json({ asset: { ...asset, projectId: 'proj_1', ownerId: 'owner' } })
      if (url.endsWith('/account/tokens') && (!init?.method || init.method === 'GET')) return json({ tokens: [token], limits: { maxTokensPerUser: 10 } })
      if (url.endsWith('/account/tokens') && init?.method === 'POST') return json({ token, secret: 'amem_secret_xyz' })
      if (url.endsWith('/account/tokens/memtok_1/revoke')) return json({ token: { ...token, revokedAt: asset.updatedAt } })
      return json({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await api.me()

    await api.assets()
    await api.assets('proj_1')
    const uploaded = await api.uploadAsset({ name: 'result.txt', contentBase64: 'cmVzdWx0', projectId: 'proj_1' })
    expect(uploaded).toMatchObject({ projectId: 'proj_1', ownerId: 'owner' })

    const listedTokens = await api.accountTokens()
    expect(listedTokens.limits.maxTokensPerUser).toBe(10)
    const created = await api.createAccountToken({ name: 'CLI', mode: 'write', scopes: ['memory', 'files'], allowDelete: false, allScopes: true, includeGlobal: true, projectIds: [] })
    expect(created.secret).toBe('amem_secret_xyz')
    const revoked = await api.revokeAccountToken('memtok_1')
    expect(revoked.token.revokedAt).toBe(asset.updatedAt)

    const urls = (fetcher.mock.calls as unknown as [string, RequestInit][]).map(([url]) => url)
    expect(urls).toContain('https://controller.example/api/v1/assets')
    expect(urls).toContain('https://controller.example/api/v1/assets?projectId=proj_1')
    expect(urls).toContain('https://controller.example/api/v1/account/tokens')
    expect(urls).toContain('https://controller.example/api/v1/account/tokens/memtok_1/revoke')
  })
})
