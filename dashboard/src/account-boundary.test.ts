import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { watchBrowserSession } from './shell/browser-session'
const userA = { id: 'a', email: 'a@example.test', name: 'A' }
const userB = { id: 'b', email: 'b@example.test', name: 'B' }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('quiet foreground account checks', () => {
  it('keeps the session and reports a business 401 when /auth/me still recognizes the user', async () => {
    const fetcher = vi.fn(async (url: string) => url.endsWith('/auth/me')
      ? json({ user: userA, csrfToken: 'valid' })
      : json({ error: { code: 'RESOURCE_UNAUTHORIZED', message: 'expired upstream' } }, 401))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const boundary = api.accountBoundary
    await expect(api.machines()).rejects.toMatchObject({ status: 401, code: 'RESOURCE_UNAUTHORIZED' })
    expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/api/v1/auth/me', '/api/v1/machines', '/api/v1/auth/me'])
    expect(api.accountBoundary).toBe(boundary)
  })

  it('backs off while offline, reconnects on online and never accepts a different user automatically', async () => {
    vi.useFakeTimers()
    let actor: typeof userA | null = userA
    const fetcher = vi.fn(async () => actor ? json({ user: actor, csrfToken: 'valid' }) : json({}, 502))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const dispose = watchBrowserSession(api, true)
    try {
      actor = null
      await api.checkAccountInBackground()
      expect(api.accountBoundary.status).toBe('failed')
      await vi.advanceTimersByTimeAsync(2_999)
      expect(fetcher).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetcher).toHaveBeenCalledTimes(4)
      actor = userA
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
      expect(api.accountVerified).toBe(true)
      actor = null
      await api.checkAccountInBackground()
      actor = userB
      await vi.advanceTimersByTimeAsync(1_000)
      expect(api.accountBoundary.status).toBe('changed')
      expect(api.currentUser).toEqual(userA)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetcher).toHaveBeenCalledTimes(7)
    } finally { dispose() }
  })

  it('sends guarded renewal only on throttled, trusted interaction in a visible private workspace', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return json({ user: userA, csrfToken: 'valid' })
      if (url.endsWith('/auth/activity') && init?.method === 'POST') return json({ ok: true })
      throw new Error('Unexpected request')
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const listeners = vi.spyOn(window, 'addEventListener')
    const renewal = () => fetcher.mock.calls.filter(([url]) => url.endsWith('/auth/activity'))
    for (const allowed of [false, true]) {
      const dispose = watchBrowserSession(api, allowed)
      try {
        const listener = listeners.mock.calls.filter(([name]) => name === 'pointerdown').at(-1)![1] as EventListener
        const interact = () => listener({ isTrusted: true } as Event)
        window.dispatchEvent(new Event('pointerdown'))
        await vi.advanceTimersByTimeAsync(3_600_000)
        visibility.mockReturnValue('hidden')
        interact()
        await vi.advanceTimersByTimeAsync(0)
        expect(renewal()).toHaveLength(0)
        visibility.mockReturnValue('visible')
        interact()
        interact()
        await vi.advanceTimersByTimeAsync(899_999)
        interact()
        expect(renewal()).toHaveLength(allowed ? 1 : 0)
        await vi.advanceTimersByTimeAsync(1)
        interact()
        await vi.advanceTimersByTimeAsync(0)
        expect(renewal()).toHaveLength(allowed ? 2 : 0)
      } finally { dispose() }
    }
    expect(renewal()[0][1]).toMatchObject({ method: 'POST', body: '{}', headers: { 'X-CSRF-Token': 'valid', 'X-AIBuilder-Expected-Actor': userA.id } })
  })

  it('deduplicates a burst, keeps pending private reads and boundary intact, and refreshes same-actor CSRF', async () => {
    const probe = deferred<Response>(), machines = deferred<Response>()
    let actorReads = 0, machineSignal: AbortSignal | undefined
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith('/auth/me')) return ++actorReads === 2 ? probe.promise : json({ user: userA, csrfToken: actorReads === 1 ? 'old' : 'rotated' })
      if (input.endsWith('/machines')) { machineSignal = init?.signal as AbortSignal; return machines.promise }
      return json({ commandId: 'accepted' })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const identity = api.identityKey, boundary = api.accountBoundary, onIdentity = vi.fn()
    api.subscribeIdentity(onIdentity)
    const pending = api.machines()
    const first = api.checkAccountInBackground()
    expect(api.checkAccountInBackground()).toBe(first)
    expect(api.checkAccountInBackground()).toBe(first)
    expect(actorReads).toBe(2)
    expect(api.accountBoundary).toBe(boundary)
    expect(machineSignal?.aborted).toBe(false)
    probe.resolve(json({ user: userA, csrfToken: 'rotated' }))
    await first
    expect(api.accountBoundary).toBe(boundary)
    expect(api.identityKey).toBe(identity)
    expect(machineSignal?.aborted).toBe(false)
    machines.resolve(json({ machines: [] }))
    await expect(pending).resolves.toEqual([])
    await api.action('session', 'interrupt')
    const mutation = fetcher.mock.calls.find(([input]) => input.endsWith('/interrupt'))!
    expect(mutation[1]?.headers).toMatchObject({ 'X-CSRF-Token': 'rotated' })
    expect(onIdentity).not.toHaveBeenCalled()
  })

  it('stages a different cookie actor without replacing the original identity or enabling private calls', async () => {
    let principal = userA
    vi.stubGlobal('fetch', vi.fn(async () => json({ user: principal, csrfToken: principal.id })))
    const api = new PlatformApi()
    await api.me()
    const identity = api.identityKey
    principal = userB
    await api.checkAccountInBackground()
    expect(api.accountBoundary.status).toBe('changed')
    expect(api.currentUser).toEqual(userA)
    expect(api.identityKey).toBe(identity)
    await expect(api.machines()).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    await api.acceptAccountChange()
    expect(api.currentUser).toEqual(userB)
    expect(api.accountVerified).toBe(true)
  })

  it.each(['signed-out', 'server-error', 'malformed', 'network-error'] as const)('locks on a genuine %s result and preserves the committed account', async failure => {
    let first = true
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (first) { first = false; return json({ user: userA, csrfToken: 'a' }) }
      if (failure === 'network-error') throw new TypeError('offline')
      return failure === 'malformed' ? json({ user: userB }) : json({}, failure === 'signed-out' ? 401 : 500)
    }))
    const api = new PlatformApi()
    await api.me()
    const identity = api.identityKey
    await api.checkAccountInBackground()
    expect(api.accountBoundary.status).toBe(failure === 'signed-out' ? 'signed-out' : 'failed')
    expect(api.currentUser).toEqual(userA)
    expect(api.identityKey).toBe(identity)
    expect(api.accountVerified).toBe(false)
  })

  it('ignores an older quiet response after an explicit recheck has fenced it', async () => {
    const older = deferred<Response>()
    let count = 0, oldSignal: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn(async (_input: string, init?: RequestInit) => {
      if (++count === 1) return json({ user: userA, csrfToken: 'a' })
      if (count === 2) { oldSignal = init?.signal as AbortSignal; return older.promise }
      return json({ user: userB, csrfToken: 'b' })
    }))
    const api = new PlatformApi()
    await api.me()
    const pending = api.checkAccountInBackground()
    const recheck = api.recheckAccount()
    expect(api.accountBoundary.status).toBe('checking')
    expect(oldSignal?.aborted).toBe(true)
    await recheck
    const changedBoundary = api.accountBoundary
    older.resolve(json({ user: userA, csrfToken: 'old-a' }))
    await pending
    expect(api.accountBoundary).toBe(changedBoundary)
    expect(api.accountBoundary.status).toBe('changed')
    expect(api.currentUser).toEqual(userA)
  })

  it('locks immediately for login and ignores a quiet completion from the previous account', async () => {
    const older = deferred<Response>(), login = deferred<Response>()
    let count = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.endsWith('/auth/login')) return login.promise
      return ++count === 1 ? json({ user: userA, csrfToken: 'a' }) : older.promise
    }))
    const api = new PlatformApi()
    await api.me()
    const pending = api.checkAccountInBackground()
    const authenticating = api.login(userB.email, 'synthetic-password')
    expect(api.accountBoundary.status).toBe('checking')
    login.resolve(json({ user: userB, csrfToken: 'b' }))
    await authenticating
    const boundary = api.accountBoundary
    older.resolve(json({ user: userA, csrfToken: 'old-a' }))
    await pending
    expect(api.currentUser).toEqual(userB)
    expect(api.accountBoundary).toBe(boundary)
    expect(api.accountVerified).toBe(true)
  })

  it('honors a cross-window auth begin while a quiet check is pending', async () => {
    const older = deferred<Response>()
    let receive: ((event: MessageEvent) => void) | null = null, count = 0
    vi.stubGlobal('BroadcastChannel', class {
      set onmessage(handler: ((event: MessageEvent) => void) | null) { receive = handler }
      postMessage() {}
      close() {}
    })
    vi.stubGlobal('fetch', vi.fn(async () => ++count === 1 ? json({ user: userA, csrfToken: 'a' }) : older.promise))
    const api = new PlatformApi()
    await api.me()
    const stop = api.subscribeAccountBoundary(vi.fn())
    const pending = api.checkAccountInBackground()
    receive!(new MessageEvent('message', { data: { version: 1, origin: api.origin, sender: 'f'.repeat(32), transaction: 'e'.repeat(32), type: 'begin' } }))
    expect(api.accountBoundary.status).toBe('checking')
    const boundary = api.accountBoundary
    older.resolve(json({ user: userA, csrfToken: 'old-a' }))
    await pending
    expect(api.accountBoundary).toBe(boundary)
    expect(api.accountVerified).toBe(false)
    stop()
  })

  it('bounds a stalled probe and requires an explicit retry after failure', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ user: userA, csrfToken: 'a' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    vi.useFakeTimers()
    fetcher.mockImplementationOnce((_input: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')), { once: true })
    }))
    const pending = api.checkAccountInBackground()
    expect(api.accountVerified).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    await pending
    expect(api.accountBoundary.status).toBe('failed')
    await api.checkAccountInBackground()
    expect(fetcher).toHaveBeenCalledTimes(2)
    fetcher.mockResolvedValueOnce(json({ user: userA, csrfToken: 'restored' }))
    await api.recheckAccount()
    expect(api.accountVerified).toBe(true)
  })
})
describe('account-bound response publication', () => {
  it('treats a caller-cancelled actor probe as cancellation without locking the account', async () => {
    let count = 0
    let entered!: () => void
    const enteredProbe = new Promise<void>(resolve => { entered = resolve })
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      if (!input.endsWith('/auth/me')) return json({ machines: [] })
      if (++count !== 2) return json({ user: userA, csrfToken: 'a' })
      entered()
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))
    }))
    const api = new PlatformApi()
    await api.me()
    const controller = new AbortController()
    const pending = api.machines(controller.signal)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await enteredProbe
    controller.abort()
    await rejected
    expect(api.accountVerified).toBe(true)
    expect(api.accountBoundary.status).toBe('ready')
    await expect(api.machines()).resolves.toEqual([])
  })
  it('rejects cookie-B data before publication, preserves committed A, and restores A without an identity reset', async () => {
    let principal = userA
    const order: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string) => { const path = new URL(input).pathname; order.push(path); return path.endsWith('/auth/me') ? json({ user: principal, csrfToken: `csrf-${principal.id}` }) : json({ machines: [] }) }))
    const api = new PlatformApi()
    await api.me()
    const identity = api.identityKey
    principal = userB
    await expect(api.machines()).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    expect(order.slice(-2)).toEqual(['/api/v1/machines', '/api/v1/auth/me'])
    expect(api.currentUser).toEqual(userA)
    expect(api.identityKey).toBe(identity)
    expect(api.accountBoundary.status).toBe('changed')
    principal = userA
    await api.recheckAccount()
    expect(api.accountVerified).toBe(true)
    expect(api.identityKey).toBe(identity)
    await expect(api.machines()).resolves.toEqual([])
  })
  it('never returns another actor blob and commits a new actor only after explicit acceptance', async () => {
    let principal = userA
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new URL(input).pathname.endsWith('/auth/me') ? json({ user: principal, csrfToken: `csrf-${principal.id}` }) : new Response('B private bytes', { headers: { 'Content-Type': 'application/octet-stream' } })))
    const api = new PlatformApi()
    await api.me(); const identity = api.identityVersion
    principal = userB
    await expect(api.assetContent('private-resource')).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    expect(api.currentUser).toEqual(userA)
    expect(api.identityVersion).toBe(identity)
    await api.acceptAccountChange()
    expect(api.currentUser).toEqual(userB)
    expect(api.identityVersion).toBeGreaterThan(identity)
  })
  it('keeps the actor scope through CSRF rotation while using the refreshed token for explicit mutations', async () => {
    let token = 'first'
    const fetcher = vi.fn(async (input: string) => new URL(input).pathname.endsWith('/auth/me') ? json({ user: userA, csrfToken: token }) : json({ commandId: 'accepted' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me(); const identity = api.identityKey
    token = 'rotated'
    await api.recheckAccount()
    expect(api.identityKey).toBe(identity)
    await api.action('session', 'interrupt')
    const mutation = fetcher.mock.calls.find(([input]) => input.endsWith('/interrupt'))
    expect(mutation).toBeTruthy()
    const actual = fetcher.mock.calls as unknown as [string, RequestInit][]
    expect(actual.find(([input]) => input.endsWith('/interrupt'))?.[1].headers).toMatchObject({ 'X-CSRF-Token': 'rotated' })
  })
  it('fences late private responses after verification starts without discarding the committed identity', async () => {
    let resolve!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (input: string) => new URL(input).pathname.endsWith('/auth/me') ? json({ user: userA, csrfToken: 'a' }) : new Promise<Response>(done => { resolve = done })))
    const api = new PlatformApi()
    await api.me()
    const result = api.machines()
    const guarded = expect(result).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    await api.recheckAccount()
    resolve(json({ machines: [] }))
    await guarded
    expect(api.currentUser).toEqual(userA)
  })
  it('skips extra /auth/me probes when server enforces X-AIBuilder-Expected-Actor and returns X-AIBuilder-Actor-Id', async () => {
    let meCalls = 0
    const seenHeaders: Record<string, string>[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const pathname = new URL(input).pathname
      if (pathname.endsWith('/auth/me')) {
        meCalls += 1
        return new Response(JSON.stringify({ user: userA, csrfToken: 'csrf-a' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-AIBuilder-Actor-Id': userA.id },
        })
      }
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
      return new Response(JSON.stringify({ machines: [], commandId: 'cmd_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-AIBuilder-Actor-Id': userA.id },
      })
    }))
    const api = new PlatformApi()
    await api.me()
    expect(meCalls).toBe(1)
    await api.machines()
    await api.action('session', 'interrupt')
    // Neither GET nor POST should issue any extra /auth/me round-trip once server actor header is active.
    expect(meCalls).toBe(1)
    expect(seenHeaders).toHaveLength(2)
    expect(seenHeaders[0]['X-AIBuilder-Expected-Actor']).toBe(userA.id)
    expect(seenHeaders[1]['X-AIBuilder-Expected-Actor']).toBe(userA.id)
  })
  it('suspends account and stages changed boundary on 409 AUTH_ACTOR_MISMATCH without leaking data', async () => {
    let meCount = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const pathname = new URL(input).pathname
      if (pathname.endsWith('/auth/me')) {
        meCount += 1
        const actor = meCount === 1 ? userA : userB
        return new Response(JSON.stringify({ user: actor, csrfToken: meCount === 1 ? 'a' : 'b' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-AIBuilder-Actor-Id': actor.id },
        })
      }
      return new Response(JSON.stringify({ error: { code: 'AUTH_ACTOR_MISMATCH', message: 'Cookie actor mismatch.' } }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
    const api = new PlatformApi()
    await api.me()
    await expect(api.machines()).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    await vi.waitFor(() => expect(api.accountBoundary.status).toBe('changed'))
    expect(api.currentUser).toEqual(userA)
  })
})
