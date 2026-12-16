import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, parseInspectResult, parseOperation, PlatformApi } from './api'
import { parseNativeAccount } from './native-account-contract'

const capabilities = { account: true, models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false }
const quota = { id: 'primary', name: 'Public window', usedPercent: 25, windowMinutes: 321, resetsAt: '2026-11-29T12:00:00.123456789+08:00' }
const account = () => ({ status: 'authenticated', authType: 'chatgpt', email: 'developer@example.test', plan: 'team', quotaStatus: 'available', quotas: [{ ...quota }], checkedAt: '2026-11-29T10:00:00Z' })
const ready = () => ({ kind: 'account', capabilities: { ...capabilities }, account: account(), harnessKey: 'codex-app-server:codex' })
const operation = () => ({ id: 'own-op', machineId: 'own-machine', harnessId: 'codex', kind: 'account', status: 'succeeded', createdAt: '', expiresAt: '', result: ready() })
afterEach(() => vi.unstubAllGlobals())

describe('public native account contract', () => {
  it('accepts ready, partial and unsupported Controller fixture shapes, preserving 0 and 100 usage', () => {
    const result = ready()
    result.account.quotas = [{ ...quota, usedPercent: 0 }, { ...quota, id: 'secondary', usedPercent: 100, windowMinutes: 10079 }]
    expect(parseOperation({ ...operation(), result }).result?.account?.quotas.map(value => value.usedPercent)).toEqual([0, 100])
    const partial = { ...ready(), warnings: ['Public quota lookup failed; verified identity is retained.'], account: { ...account(), quotaStatus: 'unavailable', quotas: [] } }
    expect(parseInspectResult(partial).account?.email).toBe('developer@example.test')
    expect(parseInspectResult(partial).account?.quotas).toEqual([])
    expect(parseInspectResult({ kind: 'account', capabilities: { ...capabilities, account: undefined }, warnings: ['Harness has no public account API.'] }).account).toBeUndefined()
    expect(parseInspectResult({ kind: 'catalog', capabilities: { ...capabilities, account: undefined } }).capabilities.account).toBeUndefined()
  })

  it.each(['signed_out', 'not_required', 'unavailable'])('does not invent identity or windows for %s', status => {
    const data = { ...account(), status, email: undefined, plan: undefined, quotaStatus: 'not_applicable', quotas: [] }
    expect(parseInspectResult({ ...ready(), account: data, warnings: ['Public status'] }).account?.status).toBe(status)
    expect(() => parseInspectResult({ ...ready(), account: { ...data, email: 'fake@example.test' } })).toThrow(ApiError)
  })

  it.each([
    { status: 'unknown' }, { quotas: null }, { quotaStatus: 'unknown' }, { checkedAt: 'yesterday' }, { checkedAt: '2026-02-30T00:00:00Z' },
    { checkedAt: '2026-11-29T00:00:00+25:00' }, { checkedAt: null }, { email: null }, { plan: '\nunsafe' },
    { quotaStatus: 'not_applicable' }, { quotas: [] }, { status: 'signed_out' },
  ])('rejects malformed account metadata %j', change => expect(() => parseInspectResult({ ...ready(), account: { ...account(), ...change } })).toThrow(ApiError))

  it.each([NaN, Infinity, -1, 100.1, null, '50'])('rejects invalid quota percentage %s', usedPercent => {
    expect(() => parseInspectResult({ ...ready(), account: { ...account(), quotas: [{ ...quota, usedPercent }] } })).toThrow(ApiError)
  })
  it.each([0, -1, 1.5, 525601, null, '300'])('rejects invalid window length %s', windowMinutes => {
    expect(() => parseInspectResult({ ...ready(), account: { ...account(), quotas: [{ ...quota, windowMinutes }] } })).toThrow(ApiError)
  })
  it('rejects mixed queries, missing warnings, duplicate windows and undeclared secret fields without echoing values', () => {
    for (const value of [
      { ...ready(), kind: 'catalog' }, { ...ready(), capabilities: { ...capabilities, models: true } },
      { ...ready(), models: [{ id: 'model', name: 'model' }] }, { ...ready(), capabilities: { ...capabilities, account: false } },
      { kind: 'account', capabilities: { ...capabilities, account: false } },
      { ...ready(), account: { ...account(), quotaStatus: 'unavailable', quotas: [] } },
      { ...ready(), account: { ...account(), quotas: [{ ...quota }, { ...quota }] } },
      { ...ready(), account: { ...account(), quotas: Array.from({ length: 33 }, (_, id) => ({ ...quota, id: String(id) })) } },
    ]) expect(() => parseInspectResult(value)).toThrow(ApiError)
    try { parseNativeAccount({ ...account(), accessToken: 'synthetic-secret-do-not-echo' }); expect.fail('Expected rejection') }
    catch (error) { expect(String(error)).not.toContain('synthetic-secret-do-not-echo'); expect(String(error)).toContain('未声明') }
  })

  it('uses the existing actor-guarded account API and sends only kind/cwd for this private read', async () => {
    const auth = { user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, csrfToken: 'synthetic-csrf' }
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).endsWith('/auth/me') ? auth : { operation: operation() }), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://synthetic.example')
    await api.me()
    const result = await api.inspect('own-machine', 'codex', { kind: 'account', cwd: '/work' })
    expect(result.result?.account?.plan).toBe('team')
    const submitted = fetcher.mock.calls.find(([url]) => String(url).endsWith('/inspect'))!
    const options = (fetcher.mock.calls as unknown as [string, RequestInit][]).find(([url]) => url.endsWith('/inspect'))![1]
    expect(submitted).toBeTruthy()
    expect(JSON.parse(String(options.body))).toEqual({ kind: 'account', cwd: '/work' })
    expect(options.credentials).toBe('include')
    expect(options.headers).not.toHaveProperty('Authorization')
  })
})
