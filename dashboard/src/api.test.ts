import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, ConversationStartError, normalizeOrigin, parseGitDiffResponse, parseInspectResult, parseMachine, parseNodeReleasesResponse, parseResidentAgent, parseSession, parseSystemSettings, PlatformApi, sessionAttachmentUrl } from './api'
import { parseEventSource, parseMessageChannel, parseMessageRoute, parsePlatformEvent } from './message-contract'
import { parseScriptDetail, parseScriptRun, parseScriptSummary } from './script-contract'
import { extractMachineAttributes, extractProtocolAttributes, extractScriptAttributes } from './kernel-contract'
import { parseTableSummary } from './table-contract'
import type { Session } from './types'

afterEach(() => vi.unstubAllGlobals())
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const user = { id: 'user-1', email: 'owner@example.test', name: 'Owner' }
const auth = { user, csrfToken: 'csrf-1' }
const project = { id: 'project-1', name: 'Project', ownerId: user.id, myRole: 'owner', createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }

describe('native history wire metadata', () => {
  it('preserves the Node history timestamp and rejects invalid timestamp types', () => {
    const capabilities = { models: false, skills: false, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: false }
    const nativeSession = { id: 'native-1', title: 'History', cwd: 'C:\\Projects', updatedAt: '2026-11-28T00:00:00Z', messages: [{ role: 'assistant', text: 'Preserved history' }] }
    const result = parseInspectResult({ kind: 'native_session', capabilities, nativeSession })
    expect(result.nativeSession?.updatedAt).toBe(nativeSession.updatedAt)
    expect(() => parseInspectResult({ kind: 'native_session', capabilities, nativeSession: { ...nativeSession, updatedAt: 42 } })).toThrow(ApiError)
  })
})
const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }
const session: Session = { id: 'session-1', machineId: 'machine-1', harnessId: 'codex', cwd: 'C:\\Projects', title: 'Hello', status: 'opening', capabilities, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
const catalogCapabilities = { models: true, skills: true, commands: false, nativeSessions: true, nativeHistory: true, modelSelection: true }
const catalog = { kind: 'catalog', capabilities: catalogCapabilities, models: [{ id: 'model-1', name: 'Model', isDefault: true }], tokens: [{ id: 'skill-1', kind: 'skill', prefix: '$', name: 'explain', insertText: '$explain' }], warnings: ['Commands are not advertised.'] }
const operation = { id: 'op-1', machineId: 'machine-1', harnessId: 'codex', kind: 'catalog', status: 'pending', createdAt: '2026-11-28T00:00:00Z', expiresAt: '2026-11-28T00:01:00Z' }

describe('optional result sequence compatibility', () => {
  it('distinguishes old Controllers from a known zero or current result cursor', () => {
    expect(parseSession(session).lastResultSequence).toBeUndefined()
    expect(parseSession({ ...session, lastResultSequence: 0 }).lastResultSequence).toBe(0)
    expect(parseSession({ ...session, lastResultSequence: 42 }).lastResultSequence).toBe(42)
  })
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '4', null, Infinity])('rejects an invalid summary cursor %s', (lastResultSequence) => {
    expect(() => parseSession({ ...session, lastResultSequence })).toThrow(ApiError)
  })
})

describe('public share message receipts', () => {
  const input = { shareToken: 'share-token', viewToken: 'view-token', visitorId: 'vis_example', text: '同一条消息' }

  it('recognizes the Controller inbox receipt without a command ID and releases the retry key after acceptance', async () => {
    const receipt = { ok: true, delivery: 'queued', envelopeId: 'env_1' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ ...receipt, envelopeId: '' }, 202))
      .mockResolvedValueOnce(response(receipt, 202))
      .mockResolvedValueOnce(response({ ...receipt, envelopeId: 'env_2' }, 202))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'private-token')
    await expect(api.sendPublicShareMessage(input)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.sendPublicShareMessage(input)).resolves.toEqual({ queued: true, envelopeId: 'env_1' })
    await expect(api.sendPublicShareMessage(input)).resolves.toEqual({ queued: true, envelopeId: 'env_2' })
    const [[path, first], [, retry], [, next]] = fetcher.mock.calls
    expect(path).toBe('https://controller.example/api/v1/public-shares/messages')
    expect(first.headers.Authorization).toBeUndefined()
    expect(first.headers['Idempotency-Key']).toBeTruthy()
    expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(next.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key'])
  })

  it.each([
    { queued: true, envelopeId: 'env_1' },
    { commandId: 'cmd_1', queued: false },
    { commandId: 'cmd_2' },
  ])('keeps accepting the existing receipt %j', async (receipt) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(receipt, 202)))
    await expect(new PlatformApi().sendPublicShareMessage(input)).resolves.toEqual(receipt)
  })

  it.each([
    { ok: true, delivery: 'queued' },
    { ok: false, delivery: 'queued', envelopeId: 'env_1' },
    { ok: true, delivery: 'queued', queued: false, envelopeId: 'env_1', commandId: 'cmd_1' },
    { ok: true, delivery: 'unknown', envelopeId: 'env_1' },
    { ok: true, envelopeId: 'env_1' },
    { mode: 'steer' },
  ])('rejects incomplete or contradictory share receipts %j', async (receipt) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(receipt, 202)))
    await expect(new PlatformApi().sendPublicShareMessage(input)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })
})

describe('native question answers', () => {
  it('preserves answer boundaries without adding a formatted reply or permission choice', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({
      outcome: 'won', interaction: { id: 'intr_native', status: 'resolved', createdAt: '2026-12-22T00:00:00Z' },
    }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    const questionAnswers = [['预发布环境'], ['桌面、手机\n保留截图']]
    await expect(api.respondMessageInteraction('intr_native', { questionAnswers })).resolves.toMatchObject({ outcome: 'won' })
    expect(fetcher.mock.calls[0][0]).toBe('https://controller.example/api/v1/messages/interactions/intr_native/respond')
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ questionAnswers, via: 'web' })
  })
})

describe('session attachment metadata', () => {
  const attachment = { assetId: 'asset_1', name: '报告.md', mediaType: 'text/markdown', size: 0, previewable: false }
  it('sends only the reply identity, file name and optional parent and checks returned file names', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ attachment })).mockResolvedValueOnce(response({ attachment }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await expect(api.fetchSessionAttachment('child/1', 'source', attachment.name)).resolves.toEqual(attachment)
    expect(fetcher).toHaveBeenCalledWith('https://controller.example/api/v1/sessions/child%2F1/attachments/fetch',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ sourceEventId: 'source', name: attachment.name }) }))
    await expect(api.fetchSessionAttachment('child/1', 'source', 'image.png', 'asset_report')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ sourceEventId: 'source', name: 'image.png', markdownAssetId: 'asset_report' })
  })

  it('only accepts verified raster data or a scoped attachment for an automatic image preview', async () => {
    const image = { assetId: 'preview_chart', name: 'cover.png', previewable: true, size: 8, mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' }
    const fetcher = vi.fn().mockResolvedValueOnce(response({ image }))
      .mockResolvedValueOnce(response({ image: { ...image, mediaType: 'image/svg+xml' } }))
      .mockResolvedValueOnce(response({ attachment: { ...image, assetId: 'asset_cover' } }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    const load = () => api.previewSessionImage('s', 'reply', image.name, undefined, new AbortController().signal)
    await expect(load()).resolves.toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ sourceEventId: 'reply', name: image.name, inlinePreview: true })
    await expect(load()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(load()).resolves.toBe('https://controller.example/api/v1/sessions/s/attachments/asset_cover?preview=1')
  })

  it('reuses a private preview across a pane split and releases it after the last viewer leaves', async () => {
    const image = { assetId: 'preview_chart', name: 'cover.png', previewable: true, size: 8, mediaType: 'image/png', contentBase64: 'iVBORw0KGgo=' }
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(response({ image })))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    const load = () => api.previewSessionImage('s', 'reply', image.name, undefined, new AbortController().signal)
    const close = api.retainSessionImages('s')
    await load()
    close()
    const closeSplit = api.retainSessionImages('s')
    await load()
    expect(fetcher).toHaveBeenCalledTimes(1)
    closeSplit()
    await Promise.resolve()
    const closeReopened = api.retainSessionImages('s')
    await load()
    expect(fetcher).toHaveBeenCalledTimes(2)
    closeReopened()
  })

  it('restores an attachment by session and asset ID using the inherited share header', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ ok: true, viewToken: 'view-only' }))
      .mockResolvedValueOnce(response({ attachment: { ...attachment, ownerId: 'not-for-display' } }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await api.openSharedSession('parent')
    api.registerChildShareSession('child/1', 'parent')
    await expect(api.getSessionAttachment('child/1', attachment.assetId)).resolves.toEqual(attachment)
    expect(fetcher).toHaveBeenLastCalledWith('https://controller.example/api/v1/sessions/child%2F1/attachments/asset_1?metadata=1', expect.objectContaining({
      method: 'GET', credentials: 'include', cache: 'no-store',
      headers: expect.objectContaining({ 'X-Share-View-Token': 'view-only' }),
    }))
  })

  it('keeps bearer authorization and reports expired access without retrying a public route', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: { code: 'SHARE_REVOKED', message: '撤销' } }, 410))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'test-token')
    await expect(api.getSessionAttachment('session', 'asset?1')).rejects.toMatchObject({ status: 410, code: 'SHARE_REVOKED' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('https://controller.example/api/v1/sessions/session/attachments/asset%3F1?metadata=1', expect.objectContaining({
      credentials: 'omit', headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
    }))
  })

  it.each([null, { ...attachment, assetId: 'another' }, { ...attachment, size: -1 }, { ...attachment, previewable: 'yes' }, { ...attachment, name: '' }])('rejects inconsistent attachment metadata %j', async (invalid) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ attachment: invalid })))
    await expect(new PlatformApi().getSessionAttachment('session', attachment.assetId)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('does not load a preview after the pane has been closed', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const controller = new AbortController()
    controller.abort()
    await expect(new PlatformApi().getSessionAttachment('session', attachment.assetId, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Controller boundary', () => {
  it('archives a closed session normally and requests an idle close only when explicitly selected', async () => {
    const archived = { ...session, status: 'closed', archivedAt: session.updatedAt }
    const fetcher = vi.fn().mockResolvedValueOnce(response(archived)).mockResolvedValueOnce(response(archived))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await api.archiveSession(session.id)
    await api.archiveSession(session.id, undefined, { closeIfIdle: true })
    expect(fetcher.mock.calls.map(([url, init]) => [new URL(url).pathname, JSON.parse(init.body)])).toEqual([
      ['/api/v1/sessions/session-1/archive', {}],
      ['/api/v1/sessions/session-1/archive', { closeIfIdle: true }],
    ])
  })

  it('waits for the archive acknowledgement even if closed arrives first, without sending another command', async () => {
    const closed = { ...session, status: 'closed' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ ...session, status: 'closing' }, 202))
      .mockResolvedValueOnce(response(closed))
      .mockResolvedValueOnce(response({ ...closed, archivedAt: session.updatedAt }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    const result = await api.archiveSession(session.id, undefined, { closeIfIdle: true })
    expect(result.archivedAt).toBe(session.updatedAt)
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET', 'GET'])
  })

  it('keeps an unsuccessful close visible and never falls back to unconditional close', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ error: { code: 'SESSION_ACTIVE', message: 'Busy' } }, 409))
      .mockResolvedValueOnce(response({ ...session, status: 'closing' }, 202))
      .mockResolvedValueOnce(response({ ...session, status: 'error', error: 'Close failed' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    const archive = () => api.archiveSession(session.id, undefined, { closeIfIdle: true })
    await expect(archive()).rejects.toMatchObject({ code: 'SESSION_ACTIVE' })
    await expect(archive()).rejects.toMatchObject({ message: 'Close failed' })
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/close'))).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('distinguishes unavailable attachments from missing sessions and text-only failures', async () => {
    const missing = (message: string) => response({ error: { code: 'NOT_FOUND', message } }, 404)
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(missing('The attachment was not found.'))
      .mockResolvedValueOnce(missing('The session was not found.'))
      .mockResolvedValueOnce(missing('The requested resource does not exist.')))
    const api = new PlatformApi('https://controller.example', 'token')
    const input = { text: '', attachments: [{ assetId: 'asset-missing' }] }
    await expect(api.sendMessage(session.id, input)).rejects.toMatchObject({
      code: 'NOT_FOUND', status: 404, message: '附件已不可用，请移除后重新添加。',
    })
    await expect(api.sendMessage(session.id, input)).rejects.toMatchObject({ message: 'The session was not found.' })
    await expect(api.sendMessage(session.id, { text: 'hello' })).rejects.toMatchObject({ message: 'The requested resource does not exist.' })
  })

  it('distinguishes a suspended account from the automated wake circuit breaker', () => {
    expect(parseSession(session).accountFailureHold).toBeUndefined()
    expect(parseSession({ ...session, accountFailureHold: true, circuitBroken: false })).toMatchObject({ accountFailureHold: true, circuitBroken: false })
    expect(() => parseSession({ ...session, accountFailureHold: 'yes' })).toThrow(ApiError)
  })
  it('only accepts root HTTP origins without embedded credentials', () => {
    expect(normalizeOrigin(' https://agents.example.com/ ')).toBe('https://agents.example.com')
    for (const origin of ['javascript:alert(1)', 'https://user:secret@agents.example.com', 'https://agents.example.com/api', 'https://agents.example.com?token=private', 'invalid']) expect(() => normalizeOrigin(origin)).toThrow()
  })

  it('keeps bearer credentials in headers and retries with the original idempotency key', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(response({ commandId: 'command-1' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'private-token')
    await expect(api.action('session/1', 'messages', { text: '你好' })).rejects.toThrow('无法连接')
    await api.action('session/1', 'messages', { text: '你好' })
    const first = fetcher.mock.calls[0]
    const second = fetcher.mock.calls[1]
    expect(first[0]).toBe('https://controller.example/api/v1/sessions/session%2F1/messages')
    expect(first[0]).not.toContain('private-token')
    expect(first[1].headers.Authorization).toBe('Bearer private-token')
    expect(second[1].headers['Idempotency-Key']).toBe(first[1].headers['Idempotency-Key'])
    expect(first[1].credentials).toBe('omit')
    expect(first[1].redirect).toBe('error')
  })

  it('starts a fresh idempotency key after a confirmed successful action', async () => {
    const fetcher = vi.fn().mockImplementation(async () => response({ commandId: 'command' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await api.action('s', 'messages', { text: 'same text' })
    await api.action('s', 'messages', { text: 'same text' })
    expect(fetcher.mock.calls[0][1].headers['Idempotency-Key']).not.toBe(fetcher.mock.calls[1][1].headers['Idempotency-Key'])
  })

  it('retains idempotency keys after server failures with uncertain commit outcomes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: { code: 'PERSISTENCE_FAILED', message: 'Persistence confirmation failed' } }, 500)).mockResolvedValueOnce(response({ commandId: 'already-committed' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await expect(api.action('s', 'messages', { text: 'once' })).rejects.toMatchObject({ status: 500 })
    await api.action('s', 'messages', { text: 'once' })
    expect(fetcher.mock.calls[1][1].headers['Idempotency-Key']).toBe(fetcher.mock.calls[0][1].headers['Idempotency-Key'])
  })

  it('keeps the key when a successful HTTP response lacks its mutation receipt', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({})).mockResolvedValueOnce(response({ commandId: 'existing-command' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await expect(api.action('s', 'messages', { text: 'once' })).rejects.toThrow('命令 ID')
    await api.action('s', 'messages', { text: 'once' })
    expect(fetcher.mock.calls[1][1].headers['Idempotency-Key']).toBe(fetcher.mock.calls[0][1].headers['Idempotency-Key'])
  })

  it('uses a fresh key after an explicit client rejection', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ error: { code: 'BUSY', message: 'busy' } }, 409)).mockResolvedValueOnce(response({ commandId: 'new-command' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await expect(api.action('s', 'messages', { text: 'retry after idle' })).rejects.toMatchObject({ status: 409 })
    await api.action('s', 'messages', { text: 'retry after idle' })
    expect(fetcher.mock.calls[1][1].headers['Idempotency-Key']).not.toBe(fetcher.mock.calls[0][1].headers['Idempotency-Key'])
  })

  it('reports authoritative server errors without fixture fallback', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ error: { code: 'UNAUTHORIZED', message: '令牌已失效' } }, 401)))
    await expect(new PlatformApi('https://controller.example', 'token').machines()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED', message: '令牌已失效' })
  })

  it('rejects malformed data and foreign-session event pages', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ machines: [{}] })).mockResolvedValueOnce(response({ events: [{ eventId: 'e', sessionId: 'foreign', sequence: 2, type: 'notice', text: 'wrong', createdAt: '2026-11-27T00:00:00Z' }], nextSequence: 2 }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await expect(api.machines()).rejects.toBeInstanceOf(ApiError)
    await expect(api.events('session-1', 0)).rejects.toThrow('所属会话')
  })

  it('rejects backwards event cursors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ events: [], nextSequence: 2 })))
    await expect(new PlatformApi('https://controller.example', 'token').events('s', 3)).rejects.toThrow('游标')
  })

  it('uses same-origin cookies, custom auth headers and memory-only CSRF for account resources', async () => {
    const persist = vi.fn()
    vi.stubGlobal('localStorage', { setItem: persist })
    vi.stubGlobal('sessionStorage', { setItem: persist })
    const fetcher = vi.fn(async (input: string) => response(input.includes('/auth/') ? auth : project))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.login(user.email, 'private-password')
    expect(api.currentUser).toEqual(user)
    expect(api.identityVersion).toBe(1)
    await api.createProject({ name: project.name })
    const actualCalls = fetcher.mock.calls as unknown as [string, RequestInit][]
    const login = actualCalls.find(([input]) => input.endsWith('/auth/login'))!, create = actualCalls.find(([input]) => input.endsWith('/projects'))!
    const loginHeaders = new Headers(login[1].headers), createHeaders = new Headers(create[1].headers)
    expect(login[0]).toBe(`${location.origin}/api/v1/auth/login`)
    expect(JSON.parse(String(login[1].body))).not.toHaveProperty('rememberMe')
    expect(login[1].credentials).toBe('include')
    expect(loginHeaders.get('Authorization')).toBeNull()
    expect(loginHeaders.get('X-AIBuilder-Request')).toBe('1')
    expect(loginHeaders.get('X-CSRF-Token')).toBeNull()
    expect(createHeaders.get('X-CSRF-Token')).toBe(auth.csrfToken)
    expect(createHeaders.get('Idempotency-Key')).toMatch(/^[a-f0-9]{32}$/)
    expect(persist).not.toHaveBeenCalled()
  })

  it.each([true, false])('sends the selected rememberMe setting (%s) for each sign-in mode', async (rememberMe) => {
    const fetcher = vi.fn().mockImplementation(async () => response(auth))
    vi.stubGlobal('fetch', fetcher)
    const input = { name: 'Owner', email: user.email, password: 'synthetic-password', rememberMe }
    await new PlatformApi().login(input.email, input.password, rememberMe)
    await new PlatformApi().bootstrap(input, 'bootstrap-proof')
    await new PlatformApi().register({ ...input, inviteToken: 'synthetic-invite' })
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).rememberMe)).toEqual([rememberMe, rememberMe, rememberMe])
  })

  it('reads grants for the signed-in owner, preserves distinct sources, and sends a scoped PUT with CSRF', async () => {
    const target = { kind: 'resident', id: 'agent1' } as const
    const change = { ...target, capability: 'automation_config', mode: 'revoke' } as const
    const inventory = {
      subjects: [{ ...target, name: '专家', projectId: 'p1' }],
      capabilities: [{ id: change.capability, name: '自动化配置', description: '草案', platform: false }],
      grants: ['resident', 'grant'].map(source => ({ ...change, source, mode: 'always' })),
    }
    const fetcher = vi.fn(async (url: string, init: RequestInit) => response(url.endsWith('/auth/me') ? auth : init.method === 'PUT' ? { ok: true } : inventory))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await expect(api.sessionGrants()).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(api.setSessionGrant(change)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
    await api.me()
    expect(await api.sessionGrants()).toEqual(inventory)
    await api.setSessionGrant(change)
    const calls = fetcher.mock.calls.filter(([url]) => url.endsWith('/api/v1/session-grants'))
    expect(calls.map(([, init]) => init.method)).toEqual(['GET', 'PUT'])
    expect(JSON.parse(String(calls[1][1].body))).toEqual(change)
    expect(new Headers(calls[1][1].headers).get('X-CSRF-Token')).toBe(auth.csrfToken)
    inventory.grants = [{ ...change, source: 'grant', mode: 'hour' }]
    await expect(api.sessionGrants()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', message: '临时授权到期时间无效。' })
  })

  it.each(['run', 'cancel'])('requires a project and a pinned version for scripts.%s', async action => {
    const script = { id: `scripts.${action}:scr_0123456789abcdef0123456789abcdef:1`, projectId: 'p1', name: '脚本权限', description: '项目脚本', platform: false }
    const inventory = { subjects: [], capabilities: [script], grants: [] }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => response(url.endsWith('/auth/me') ? auth : inventory)))
    const api = new PlatformApi()
    await api.me()
    expect(await api.sessionGrants()).toEqual(inventory)
    for (const change of [{ projectId: '' }, { platform: true }, { id: script.id.replace(/:1$/, ':0') }]) {
      inventory.capabilities = [{ ...script, ...change }]
      await expect(api.sessionGrants()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
  })

  it('reads session presets and delegated grants without accepting a mislabelled platform capability', async () => {
    const target = { kind: 'session', id: 'session1' }
    const inventory = {
      subjects: [{ ...target, name: '会话', projectId: '' }],
      capabilities: [
        { id: 'automation_config', name: '自动化配置', description: '草案', platform: false },
        { id: 'platform.admin', name: '全部平台权限', description: '平台管理', platform: true },
      ],
      grants: [
        { ...target, capability: 'automation_config', source: 'session', mode: 'always' },
        { ...target, capability: 'platform.admin', source: 'grant', mode: 'always', delegatedBy: 'agent1' },
      ],
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => response(url.endsWith('/auth/me') ? { ...auth, user: { ...user, isSiteAdmin: true } } : inventory)))
    const api = new PlatformApi()
    await api.me()
    expect(await api.sessionGrants()).toEqual(inventory)
    inventory.capabilities[1].platform = false
    await expect(api.sessionGrants()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', message: '平台权限标记不正确。' })
  })

  it('does not retain password or bootstrap proof in retry state after an uncertain auth outcome', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://workspace.example')
    const password = 'private-password-that-must-not-stay-in-retry-keys'
    await expect(api.bootstrap({ name: 'Owner', email: user.email, password }, 'bootstrap-proof')).rejects.toThrow('无法连接')
    await expect(api.login(user.email, password)).rejects.toThrow('无法连接')
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer bootstrap-proof')
    expect(fetcher.mock.calls[1][1].headers.Authorization).toBeUndefined()
    expect((api as unknown as { pending: Map<string, string> }).pending.size).toBe(0)
    expect(api.currentUser).toBeUndefined()
  })

  it('clears identity and outstanding resource retries on logout and ignores late old-account data', async () => {
    let resolveMachines!: (value: Response) => void
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response(auth))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { resolveMachines = resolve }))
      .mockResolvedValueOnce(response({ ok: true }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const listener = vi.fn()
    const unsubscribe = api.subscribeIdentity(listener)
    const machines = api.machines()
    await api.logout()
    resolveMachines(response({ machines: [] }))
    await expect(machines).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' })
    expect(api.currentUser).toBeUndefined()
    expect(listener).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[2][1].headers['X-CSRF-Token']).toBe(auth.csrfToken)
    unsubscribe()
  })

  it('locks expired cookie credentials until the user accepts clearing the old account scope', async () => {
    const expired = () => response({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }, 401)
    const fetcher = vi.fn().mockResolvedValueOnce(response(auth)).mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired())
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await api.me()
    const before = api.identityVersion
    await expect(api.machines()).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    expect(api.currentUser).toEqual(user)
    expect(api.accountBoundary.status).toBe('signed-out')
    expect(api.identityVersion).toBe(before)
    await expect(api.machines()).rejects.toMatchObject({ code: 'AUTH_RECHECK_REQUIRED' })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fetcher.mock.calls[2][0]).toMatch(/\/auth\/me$/)
    fetcher.mockResolvedValueOnce(response({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }, 401))
    await api.acceptAccountChange()
    expect(api.currentUser).toBeUndefined()
    expect(api.identityVersion).toBeGreaterThan(before)
  })

  it('retains the current identity when logout could not be confirmed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(auth)).mockRejectedValueOnce(new TypeError('offline')))
    const api = new PlatformApi()
    await api.me()
    await expect(api.logout()).rejects.toThrow('无法连接')
    expect(api.currentUser).toEqual(user)
  })

  it('rejects project resources from another project and never moves invitation secrets into URLs', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ project, members: [], locations: [{ id: 'location-1', projectId: 'foreign', machineId: 'm', cwd: 'C:\\Projects', createdAt: project.createdAt }] }))
      .mockResolvedValueOnce(response({ project: { id: project.id, name: project.name }, role: 'viewer', expiresAt: project.createdAt }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await expect(api.project(project.id)).rejects.toThrow('归属')
    await expect(api.previewInvitation('private-invite')).resolves.toMatchObject({ role: 'viewer' })
    expect(fetcher.mock.calls[1][0]).not.toContain('private-invite')
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ inviteToken: 'private-invite' })
  })

  it('polls a real inspect operation and preserves advertised native syntax and unsupported capabilities', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(response({ operation })).mockResolvedValueOnce(response({ operation: { ...operation, status: 'succeeded', result: catalog } }))
      vi.stubGlobal('fetch', fetcher)
      const api = new PlatformApi()
      const result = api.inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })
      await vi.advanceTimersByTimeAsync(350)
      await expect(result).resolves.toMatchObject({ capabilities: { commands: false }, tokens: [{ prefix: '$', insertText: '$explain' }], warnings: ['Commands are not advertised.'] })
      expect(fetcher.mock.calls[1][0]).toBe(`${location.origin}/api/v1/operations/op-1`)
    } finally { vi.useRealTimers() }
  })

  it('rejects foreign or malformed inspect receipts instead of pretending an empty catalog', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ operation: { ...operation, machineId: 'foreign' } }))
      .mockResolvedValueOnce(response({ operation: { ...operation, status: 'succeeded' } }))
      .mockResolvedValueOnce(response({ operation: { ...operation, id: 'foreign' } }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi()
    await expect(api.inspect('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })).rejects.toThrow('不一致')
    await expect(api.operation('op-1')).rejects.toThrow('缺少结果')
    await expect(api.operation('op-1')).rejects.toThrow('返回的查询操作与请求不一致')
  })

  it('waits for explicitly refused inspection capacity without replaying transport failures', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn()
        .mockResolvedValueOnce(response({ error: { code: 'INSPECTION_BUSY', message: 'Pending query' } }, 429))
        .mockResolvedValueOnce(response({ operation }))
        .mockResolvedValueOnce(response({ operation: { ...operation, status: 'succeeded', result: catalog } }))
      vi.stubGlobal('fetch', fetcher)
      const result = new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })
      await vi.advanceTimersByTimeAsync(700)
      await expect(result).resolves.toMatchObject({ kind: 'catalog' })
      expect(fetcher).toHaveBeenCalledTimes(3)
      fetcher.mockReset().mockRejectedValue(new TypeError('offline'))
      await expect(new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })).rejects.toMatchObject({ code: 'CONNECTION_FAILED' })
      expect(fetcher).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('cancels and bounds inspection admission retries', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockImplementation(async () => response({ error: { code: 'INSPECTION_BUSY', message: 'Pending query' } }, 429))
      vi.stubGlobal('fetch', fetcher)
      const controller = new AbortController()
      const pending = new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' }, { signal: controller.signal })
      const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(0)
      controller.abort()
      await cancelled
      await vi.advanceTimersByTimeAsync(1000)
      expect(fetcher).toHaveBeenCalledOnce()
      fetcher.mockClear()
      const bounded = new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })
      const failed = expect(bounded).rejects.toMatchObject({ status: 429, code: 'INSPECTION_BUSY' })
      await vi.advanceTimersByTimeAsync(10_500)
      await failed
      expect(fetcher.mock.calls.length).toBeLessThan(10)
    } finally { vi.useRealTimers() }
  })

  it('stops inspection polling immediately when its selection is cancelled', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(response({ operation }))
      vi.stubGlobal('fetch', fetcher)
      const controller = new AbortController()
      const promise = new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' }, { signal: controller.signal })
      const rejected = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(0)
      controller.abort()
      await rejected
      await vi.advanceTimersByTimeAsync(1000)
      expect(fetcher).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('bounds pending inspection polling even when a server never marks the query finished', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockImplementation(async () => response({ operation }))
      vi.stubGlobal('fetch', fetcher)
      const promise = new PlatformApi().inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: 'C:\\Projects' })
      const failed = expect(promise).rejects.toMatchObject({ code: 'INSPECT_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(65_500)
      await failed
      expect(fetcher.mock.calls.length).toBeLessThan(190)
    } finally { vi.useRealTimers() }
  })

  it('ignores a response body decoded after its caller cancelled the old selection', async () => {
    let resolveBody!: (value: unknown) => void
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: () => new Promise(resolve => { resolveBody = resolve }) }))
    const controller = new AbortController()
    const result = new PlatformApi().projects(controller.signal)
    const failed = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await Promise.resolve()
    controller.abort()
    resolveBody({ projects: [project] })
    await failed
  })

  it('creates one conversation, waits for its native open, and sends the first message once', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response({ ...session, status: 'idle' })).mockResolvedValueOnce(response({ commandId: 'message-1' }))
      vi.stubGlobal('fetch', fetcher)
      const created = vi.fn()
      const api = new PlatformApi()
      const result = api.startConversation({ machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd, projectId: 'project-1', modelId: 'model-1' }, { text: '解释代码\n第二行', skillIds: ['skill-1'] }, { onCreated: created })
      await vi.advanceTimersByTimeAsync(250)
      await expect(result).resolves.toMatchObject({ id: session.id })
      expect(created).toHaveBeenCalledOnce()
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ title: '解释代码', projectId: 'project-1', modelId: 'model-1' })
      expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ text: '解释代码\n第二行', skillIds: ['skill-1'], modelId: 'model-1' })
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/sessions'))).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('preserves the created session when opening fails and never silently opens a replacement', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(response(session)).mockResolvedValueOnce(response({ ...session, status: 'error', error: 'Harness unavailable' }))
      vi.stubGlobal('fetch', fetcher)
      const pending = new PlatformApi().startConversation({ machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd }, 'draft')
      const failed = expect(pending).rejects.toMatchObject({ name: 'ConversationStartError', session: { id: session.id }, message: 'Harness unavailable' })
      await vi.advanceTimersByTimeAsync(250)
      await failed
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(ConversationStartError.prototype).toBeInstanceOf(ApiError)
    } finally { vi.useRealTimers() }
  })

  it('retains the latest validated native identity when opening fails after native creation', async () => {
    vi.useFakeTimers()
    try {
      const latest = { ...session, status: 'error', nativeSessionId: 'native-created-before-error', capabilities: { ...session.capabilities, resume: true }, error: 'Native setup failed' }
      const fetcher = vi.fn().mockResolvedValueOnce(response({ ...session, nativeSessionId: undefined })).mockResolvedValueOnce(response(latest))
      vi.stubGlobal('fetch', fetcher)
      const pending = new PlatformApi().startConversation({ machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd }, 'unsent draft')
      const rejected = expect(pending).rejects.toMatchObject({ name: 'ConversationStartError', session: latest })
      await vi.advanceTimersByTimeAsync(250)
      await rejected
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('waits for a slow native cold start and submits the first message exactly once', async () => {
    vi.useFakeTimers()
    try {
      const openedAt = Date.now()
      const fetcher = vi.fn().mockImplementation(async (url: string, options: RequestInit) => {
        if (options.method === 'POST' && url.endsWith('/sessions')) return response(session)
        if (options.method === 'POST' && url.endsWith('/messages')) return response({ commandId: 'slow-start-message' })
        return response({ ...session, status: Date.now() - openedAt < 70_000 ? 'opening' : 'idle' })
      })
      vi.stubGlobal('fetch', fetcher)
      const pending = new PlatformApi().startConversation({ machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd }, 'first prompt')
      await vi.advanceTimersByTimeAsync(70_500)
      await expect(pending).resolves.toMatchObject({ id: session.id, status: 'idle' })
      expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/sessions'))).toHaveLength(1)
      expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/messages'))).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('still bounds a native start which never completes without sending its first message', async () => {
    vi.useFakeTimers()
    try {
      const fetcher = vi.fn().mockResolvedValueOnce(response(session)).mockImplementation(async () => response(session))
      vi.stubGlobal('fetch', fetcher)
      const pending = new PlatformApi().startConversation({ machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd }, 'preserved prompt')
      const rejected = expect(pending).rejects.toMatchObject({ code: 'SESSION_OPEN_TIMEOUT', session: { id: session.id, status: 'opening' } })
      await vi.advanceTimersByTimeAsync(210_500)
      await rejected
      expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/messages'))).toHaveLength(0)
      expect(fetcher.mock.calls.length).toBeLessThan(850)
    } finally { vi.useRealTimers() }
  })

  it('supports M1 workspace probe, project create/patch, queued messages, inbox cancellation, and session metadata fields', async () => {
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/machines/m-1/workspace-probe')) {
        return response({
          roots: ['/srv'],
          currentCwd: '/srv/ai_builder',
          entries: [
            { name: 'ai_builder', path: '/srv/ai_builder', isGitRepo: true, gitBranch: 'main', gitRemoteFingerprint: 'github.com/org/ai_builder', dirtyCount: 3, hasAgentsMd: true, skillCount: 2 },
          ],
          workspace: {
            isGitRepo: true,
            gitBranch: 'main',
            gitRemoteUrl: 'https://github.com/org/ai_builder.git',
            gitRemoteFingerprint: 'github.com/org/ai_builder',
            dirtyCount: 3,
            subrepos: [{ relPath: 'repo/ai-builder-dashboard', gitBranch: 'main', dirtyCount: 1 }],
            worktrees: [{ path: '/srv/ai_builder-wt', branch: 'feat/m1' }],
            localFiles: { instructionFiles: ['AGENTS.md'], skills: [{ name: 'demo', path: '.agents/skills/demo/SKILL.md' }], mcpFiles: [] },
          },
        })
      }
      if (url.pathname.endsWith('/projects') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        return response({ ...project, name: body.name, description: body.description, repoManifest: body.repoManifest })
      }
      if (url.pathname.endsWith('/projects/project-1') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body))
        return response({ project: { ...project, ...body } })
      }
      if (url.pathname.endsWith('/sessions/s-1/messages') && init?.method === 'POST') {
        return response({ queued: true, envelopeId: 'env_123' }, 202)
      }
      if (url.pathname.endsWith('/sessions/s-1/inbox/env_123') && init?.method === 'DELETE') {
        return response({ ok: true })
      }
      return response({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')

    const parsed = parseSession({ ...session, role: 'superagent', queuedInboxCount: 2, circuitBroken: true })
    expect(parsed.role).toBe('superagent')
    expect(parsed.queuedInboxCount).toBe(2)
    expect(parsed.circuitBroken).toBe(true)

    const probe = await api.probeMachineWorkspace('m-1', { cwd: '/srv/ai_builder' })
    expect(probe.entries[0].gitRemoteFingerprint).toBe('github.com/org/ai_builder')
    expect(probe.workspace?.subrepos?.[0].relPath).toBe('repo/ai-builder-dashboard')
    expect(probe.workspace?.localFiles?.instructionFiles).toEqual(['AGENTS.md'])

    const created = await api.createProject({
      name: 'ai_builder',
      description: '主工作区',
      repoManifest: { primaryRemoteUrl: 'https://github.com/org/ai_builder.git', defaultBranch: 'main' },
      initialLocations: [{ machineId: 'm-1', cwd: '/srv/ai_builder', mode: 'attached', gitRemoteFingerprint: 'github.com/org/ai_builder' }],
    })
    expect(created.description).toBe('主工作区')
    expect(created.repoManifest?.defaultBranch).toBe('main')

    const updated = await api.updateProject('project-1', { defaultMachineId: 'm-1', defaultHarnessId: 'codex', defaultModelId: 'gpt-5-codex' })
    expect(updated.defaultMachineId).toBe('m-1')
    expect(updated.defaultHarnessId).toBe('codex')
    expect(updated.defaultModelId).toBe('gpt-5-codex')

    const queued = await api.sendMessage('s-1', { text: '排队追问', queueIfBusy: true, references: [{ kind: 'memory', id: 'mem_1' }] })
    expect(queued).toEqual({ queued: true, envelopeId: 'env_123' })

    await expect(api.cancelInboxItem('s-1', 'env_123')).resolves.toBeUndefined()
    const deleteCall = fetcher.mock.calls.find(([, init]) => init?.method === 'DELETE')
    expect(deleteCall?.[0]).toBe('https://controller.example/api/v1/sessions/s-1/inbox/env_123')
  })

  it('parses M2 delegation/handoff session fields and forwards handoffFromSessionId in open and startConversation', async () => {
    const parsed = parseSession({
      ...session,
      role: 'delegate',
      parentSessionId: 'session-parent',
      delegationDepth: 1,
      routedCrossMachine: true,
      handoffFromSessionId: 'session-prev',
    })
    expect(parsed.parentSessionId).toBe('session-parent')
    expect(parsed.delegationDepth).toBe(1)
    expect(parsed.routedCrossMachine).toBe(true)
    expect(parsed.handoffFromSessionId).toBe('session-prev')
    expect(() => parseSession({ ...session, delegationDepth: -1 })).toThrow(ApiError)
    expect(() => parseSession({ ...session, routedCrossMachine: 'yes' })).toThrow(ApiError)

    vi.useFakeTimers()
    try {
      const created: Session = { ...session, id: 'session-handoff', status: 'idle', handoffFromSessionId: 'session-source' }
      const fetcher = vi.fn()
        .mockResolvedValueOnce(response(created))
        .mockResolvedValueOnce(response(created))
        .mockResolvedValueOnce(response({ commandId: 'cmd-1' }))
      vi.stubGlobal('fetch', fetcher)
      const api = new PlatformApi('https://controller.example', 'token')

      await api.open({
        machineId: session.machineId,
        harnessId: session.harnessId,
        cwd: session.cwd,
        title: '交接对话',
        handoffFromSessionId: 'session-source',
      })
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ handoffFromSessionId: 'session-source' })

      const started = await api.startConversation(
        { machineId: session.machineId, harnessId: session.harnessId, cwd: session.cwd, handoffFromSessionId: 'session-source' },
        { text: '继续上一会话' },
      )
      expect(started.handoffFromSessionId).toBe('session-source')
      expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ handoffFromSessionId: 'session-source' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('parses M3 worktree/managed-repo fields and calls sync, diff, and worktree cleanup endpoints', async () => {
    const parsedSession = parseSession({ ...session, worktree: true, worktreeBranch: 'aib/session-1' })
    expect(parsedSession.worktree).toBe(true)
    expect(parsedSession.worktreeBranch).toBe('aib/session-1')
    expect(() => parseSession({ ...session, worktree: 'true' })).toThrow(ApiError)

    const diffPayload = {
      cwd: '/srv/worktrees/session-1',
      isGitRepo: true,
      branch: 'aib/session-1',
      worktree: true,
      files: [{ path: 'src/app.tsx', status: 'M', additions: 12, deletions: 4 }],
      diff: 'diff --git a/src/app.tsx b/src/app.tsx\n@@ -1,2 +1,2 @@\n-old\n+new\n',
      truncated: false,
    }
    expect(parseGitDiffResponse(diffPayload)).toEqual(diffPayload)
    expect(() => parseGitDiffResponse({ cwd: '/srv', isGitRepo: 'yes' })).toThrow(ApiError)

    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/projects/project-1') && (!init?.method || init.method === 'GET')) {
        return response({
          project: {
            ...project,
            gitCredentialId: 'cred-1',
            gitCredentialIds: { 'github.com': 'cred-gh', 'gitlab.example.test': 'cred-gl' },
          },
          members: [],
          locations: [{
            id: 'loc-managed',
            projectId: 'project-1',
            machineId: 'machine-1',
            cwd: '/srv/.aib-workspaces/projects/project-1',
            mode: 'managed',
            syncStatus: 'ready',
            lastSyncedAt: '2026-12-01T12:00:00Z',
            createdAt: '2026-12-01T11:00:00Z',
          }],
        })
      }
      if (url.pathname.endsWith('/projects/project-1/locations/loc-managed/sync')) {
        return response({
          ok: true,
          commandId: 'cmd-sync-1',
          location: {
            id: 'loc-managed',
            projectId: 'project-1',
            machineId: 'machine-1',
            cwd: '/srv/.aib-workspaces/projects/project-1',
            mode: 'managed',
            syncStatus: 'syncing',
            createdAt: '2026-12-01T11:00:00Z',
          },
        })
      }
      if (url.pathname.endsWith('/sessions/session-1/diff') || url.pathname.endsWith('/projects/project-1/locations/loc-managed/diff')) {
        return response(diffPayload)
      }
      if (url.pathname.endsWith('/sessions/session-1/worktree/cleanup')) {
        return response({ ok: true, commandId: 'cmd-clean-1' })
      }
      if (url.pathname.endsWith('/sessions') && init?.method === 'POST') {
        return response({ ...session, worktree: true, worktreeBranch: 'aib/session-1' })
      }
      return response({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')

    const detail = await api.project('project-1')
    expect(detail.project.gitCredentialId).toBe('cred-1')
    expect(detail.project.gitCredentialIds).toEqual({
      'github.com': 'cred-gh',
      'gitlab.example.test': 'cred-gl',
    })
    expect(detail.locations[0].syncStatus).toBe('ready')
    expect(detail.locations[0].lastSyncedAt).toBe('2026-12-01T12:00:00Z')

    const syncRes = await api.syncProjectLocation('project-1', 'loc-managed')
    expect(syncRes.commandId).toBe('cmd-sync-1')
    expect(syncRes.location?.syncStatus).toBe('syncing')

    const sessionDiff = await api.getSessionDiff('session-1')
    expect(sessionDiff.files[0].path).toBe('src/app.tsx')

    const locDiff = await api.getProjectLocationDiff('project-1', 'loc-managed')
    expect(locDiff.branch).toBe('aib/session-1')

    const cleanupRes = await api.cleanupSessionWorktree('session-1', true)
    expect(cleanupRes).toEqual({ ok: true, commandId: 'cmd-clean-1' })
    const cleanupCall = fetcher.mock.calls.find(([url]) => String(url).endsWith('/worktree/cleanup'))
    expect(JSON.parse(String(cleanupCall?.[1]?.body))).toEqual({ force: true })

    await api.open({ machineId: 'machine-1', harnessId: 'codex', cwd: '/srv/repo', title: 'WT', worktree: true })
    const openCall = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/sessions') && init?.method === 'POST')
    expect(JSON.parse(String(openCall?.[1]?.body))).toMatchObject({ worktree: true })

    await api.createSession({
      machineId: 'machine-1',
      harnessId: 'codex',
      cwd: '/srv/repo',
      title: '自动化配置助手',
      automationScopes: ['automation_config'],
      autoApprove: true,
    })
    const sessionCalls = fetcher.mock.calls.filter(([url, init]) => String(url).endsWith('/sessions') && init?.method === 'POST')
    expect(JSON.parse(String(sessionCalls.at(-1)?.[1]?.body))).toMatchObject({
      title: '自动化配置助手',
      automationScopes: ['automation_config'],
      autoApprove: true,
    })
  })

  it('handles synchronous cleanupSessionWorktree ok/409/422 responses and devperm action responses without commandId', async () => {
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/sessions/session-clean/worktree/cleanup')) {
        return response({ ok: true })
      }
      if (url.pathname.endsWith('/sessions/session-dirty/worktree/cleanup')) {
        return response({ error: { code: 'WORKTREE_DIRTY', message: 'Worktree contains uncommitted changes.' } }, 409)
      }
      if (url.pathname.endsWith('/sessions/session-422/worktree/cleanup')) {
        return response({ error: { code: 'INVALID_WORKTREE', message: 'Session has no managed worktree.' } }, 422)
      }
      if (url.pathname.endsWith('/sessions/session-devperm/permissions')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        if (body.requestId === 'devperm_1') return response({ ok: true, resolved: true })
        if (body.requestId === 'perm_bad') return response({ ok: false })
        return response({ commandId: 'cmd-perm-1' })
      }
      return response({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')

    await expect(api.cleanupSessionWorktree('session-clean')).resolves.toEqual({ ok: true })
    await expect(api.cleanupSessionWorktree('session-dirty')).rejects.toMatchObject({
      status: 409,
      code: 'WORKTREE_DIRTY',
      message: 'Worktree contains uncommitted changes.',
    })
    await expect(api.cleanupSessionWorktree('session-422')).rejects.toMatchObject({
      status: 422,
      code: 'INVALID_WORKTREE',
      message: 'Session has no managed worktree.',
    })

    // Controller-managed devperm_ resolution returns { ok: true, resolved: true } without commandId
    await expect(api.action('session-devperm', 'permissions', { requestId: 'devperm_1', optionId: 'allow' })).resolves.toBeUndefined()
    // Standard Node-forwarded permission returns { commandId }
    await expect(api.action('session-devperm', 'permissions', { requestId: 'perm_2', optionId: 'allow' })).resolves.toBeUndefined()
    // Rejects unconfirmed response lacking both ok: true and commandId
    await expect(api.action('session-devperm', 'permissions', { requestId: 'perm_bad', optionId: 'allow' })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
  })

  it('parses session autoApprove, project defaultAutoApprove, and calls setSessionAutoApprove endpoint', async () => {
    const baseSession = {
      id: 'session-auto',
      machineId: 'machine-1',
      harnessId: 'codex',
      cwd: '/srv/app',
      title: '自动审批测试',
      status: 'waiting_permission',
      capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
      createdAt: '2026-12-02T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
    }
    const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/sessions/session-auto/auto-approve')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        return response({ session: { ...baseSession, autoApprove: body.autoApprove } })
      }
      if (url.pathname.endsWith('/projects')) {
        return response({
          projects: [
            {
              id: 'proj-auto',
              name: '自动审批项目',
              defaultAutoApprove: true,
              ownerId: 'u-1',
              createdAt: '2026-12-02T00:00:00Z',
              updatedAt: '2026-12-02T00:00:00Z',
              myRole: 'owner',
            },
          ],
        })
      }
      return response({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')

    const updated = await api.setSessionAutoApprove('session-auto', true)
    expect(updated.autoApprove).toBe(true)
    expect(fetcher).toHaveBeenCalledWith(
      'https://controller.example/api/v1/sessions/session-auto/auto-approve',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ autoApprove: true }) }),
    )

    const projectList = await api.projects()
    expect(projectList[0]?.defaultAutoApprove).toBe(true)
  })

  it('calls workspaceFiles contract endpoint, builds sessionAttachmentUrl, and allows attachment-only startConversation', async () => {
    expect(sessionAttachmentUrl('https://controller.example/', 'sess/1', 'res_a', true))
      .toBe('https://controller.example/api/v1/sessions/sess%2F1/attachments/res_a?preview=1')
    expect(sessionAttachmentUrl('https://controller.example', 'sess_1', 'res_a', false))
      .toBe('https://controller.example/api/v1/sessions/sess_1/attachments/res_a')

    const idleSession = { ...session, status: 'idle' as const }
    const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/machines/machine%2F1/workspace-files')) {
        expect(JSON.parse(String(init?.body ?? '{}'))).toEqual({
          cwd: 'D:\\repo',
          projectId: 'proj_1',
          query: 'comp',
          limit: 100,
        })
        return response({
          cwd: 'D:\\repo',
          files: [
            { path: 'src', isDir: true },
            { path: 'src/composer.tsx', isDir: false },
          ],
          truncated: true,
        })
      }
      if (url.pathname.endsWith('/machines/machine-bad/workspace-files')) {
        return response({ cwd: 'D:\\repo', files: [{ path: 'src/a.ts', isDir: 'yes' }] })
      }
      if (url.pathname.endsWith('/sessions')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        expect(body.title).toBe('附件：screenshot.png')
        return response({ ...idleSession, title: body.title })
      }
      if (url.pathname.endsWith('/sessions/session-1/messages')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        expect(body.text).toBe('')
        expect(body.attachments).toEqual([{ assetId: 'res_img', name: 'screenshot.png', mediaType: 'image/png', size: 100, previewable: true }])
        return response({ commandId: 'cmd_att_start' })
      }
      return response({ ok: true })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')

    const filesRes = await api.workspaceFiles('machine/1', { cwd: 'D:\\repo', projectId: 'proj_1', query: 'comp', limit: 100 })
    expect(filesRes).toEqual({
      cwd: 'D:\\repo',
      files: [
        { path: 'src', isDir: true },
        { path: 'src/composer.tsx', isDir: false },
      ],
      truncated: true,
    })

    await expect(api.workspaceFiles('machine-bad', { cwd: 'D:\\repo' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })

    const started = await api.startConversation(
      { machineId: 'machine-1', harnessId: 'codex', cwd: 'D:\\repo' },
      { text: '', attachments: [{ assetId: 'res_img', name: 'screenshot.png', mediaType: 'image/png', size: 100, previewable: true }] },
    )
    expect(started.title).toBe('附件：screenshot.png')
  })

  it('parses Harness.catalogRevision and CatalogStatus activity/errorCode/revision strictly and forwards inspect contract fields', async () => {
    const parsedMachine = parseMachine({
      id: 'cluster-1',
      kind: 'kubernetes_cluster',
      name: 'Demo Cluster',
      os: 'linux',
      arch: 'amd64',
      version: '1.0.0',
      instanceId: 'inst-cluster-1',
      capacity: 4,
      roots: ['/workspace'],
      harnesses: [
        {
          id: 'antigravity',
          name: 'Antigravity CLI',
          protocol: 'acp',
          available: true,
          catalogRevision: 3,
          readinessRevision: 5,
          capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true },
        },
      ],
      lastSeen: '2026-12-07T00:00:00Z',
      online: true,
      revoked: false,
    })
    expect(parsedMachine.harnesses[0].catalogRevision).toBe(3)
    expect(parsedMachine.harnesses[0].readinessRevision).toBe(5)
    expect(() => parseMachine({
      ...parsedMachine,
      harnesses: [{ ...parsedMachine.harnesses[0], catalogRevision: -1 }],
    })).toThrow(ApiError)
    expect(() => parseMachine({
      ...parsedMachine,
      harnesses: [{ ...parsedMachine.harnesses[0], readinessRevision: -1 }],
    })).toThrow(ApiError)

    const parsedCatalog = parseInspectResult({
      kind: 'catalog',
      capabilities: catalogCapabilities,
      catalog: {
        state: 'stale',
        activity: 'awaiting_worker',
        errorCode: 'auth_required',
        revision: 7,
        fetchedAt: '2026-12-07T00:00:00Z',
        lastAttemptAt: '2026-12-07T00:01:00Z',
        error: 'missing token',
      },
      warnings: ['集群当前无在线 Worker。'],
    })
    expect(parsedCatalog.catalog).toEqual({
      state: 'stale',
      activity: 'awaiting_worker',
      errorCode: 'auth_required',
      revision: 7,
      modelId: undefined,
      fetchedAt: '2026-12-07T00:00:00Z',
      lastAttemptAt: '2026-12-07T00:01:00Z',
      error: 'missing token',
    })
    expect(() => parseInspectResult({
      kind: 'catalog',
      capabilities: catalogCapabilities,
      catalog: { state: 'unloaded', activity: 'invalid_activity' },
    })).toThrow(ApiError)
    expect(() => parseInspectResult({
      kind: 'catalog',
      capabilities: catalogCapabilities,
      catalog: { state: 'unloaded', errorCode: 'unknown_code' },
    })).toThrow(ApiError)
    expect(() => parseInspectResult({
      kind: 'catalog',
      capabilities: catalogCapabilities,
      catalog: { state: 'unloaded', revision: -2 },
    })).toThrow(ApiError)

    const fetcher = vi.fn().mockResolvedValueOnce(response({
      operation: { ...operation, status: 'succeeded', result: catalog },
    }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test', 'token-sample')
    await api.inspectAndWait('machine-1', 'codex', {
      kind: 'catalog',
      cwd: '/workspace',
      refreshPolicy: 'force',
      sessionId: 'sess-1',
      warmCluster: true,
    })
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      kind: 'catalog',
      cwd: '/workspace',
      refreshPolicy: 'force',
      sessionId: 'sess-1',
      warmCluster: true,
    })
  })

  it('extends inspectAndWait polling deadline to cover operation.expiresAt + 5s when backend operation outlives 65s', async () => {
    vi.useFakeTimers()
    try {
      const now = Date.parse('2026-12-07T10:00:00Z')
      vi.setSystemTime(now)
      const longOp = {
        ...operation,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 100_000).toISOString(),
      }
      const fetcher = vi.fn().mockImplementation(async (input: string) => {
        const url = new URL(input)
        if (url.pathname.endsWith('/inspect')) return response({ operation: longOp })
        if (Date.now() - now >= 80_000) return response({ operation: { ...longOp, status: 'succeeded', result: catalog } })
        return response({ operation: longOp })
      })
      vi.stubGlobal('fetch', fetcher)
      const api = new PlatformApi('https://controller.example.test', 'token-sample')
      const pending = api.inspectAndWait('machine-1', 'codex', { kind: 'catalog', cwd: '/workspace', refreshPolicy: 'auto' })
      await vi.advanceTimersByTimeAsync(81_000)
      await expect(pending).resolves.toMatchObject({ kind: 'catalog', models: catalog.models })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('resident agents & tiered message flow contracts', () => {
  it('grants and revokes management only on the requested session and validates returned permissions', async () => {
    const target = { ...session, id: 'session/1' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ session: { ...target, residentManagement: true } }))
      .mockResolvedValueOnce(response({ session: target }))
      .mockResolvedValueOnce(response({ session: { ...session, residentManagement: true } }))
      .mockResolvedValueOnce(response({ session: target }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'private-token')
    expect((await api.setResidentManagement(target.id, true)).residentManagement).toBe(true)
    expect((await api.setResidentManagement(target.id, false)).residentManagement).toBeUndefined()
    for (const [i, enabled] of [true, false].entries()) {
      const [url, request] = fetcher.mock.calls[i]
      expect(url).toBe('https://controller.example/api/v1/sessions/session%2F1/resident-management')
      expect(request.method).toBe('POST')
      expect(JSON.parse(request.body)).toEqual({ enabled })
    }
    await expect(api.setResidentManagement(target.id, true)).rejects.toThrow(ApiError)
    await expect(api.setResidentManagement(target.id, true)).rejects.toThrow(ApiError)
    expect(parseSession({ ...session, residentManagementRestricted: true }).residentManagementRestricted).toBe(true)
    expect(() => parseSession({ ...session, residentManagement: 'true' })).toThrow(ApiError)
    expect(() => parseSession({ ...session, residentManagementRestricted: 0 })).toThrow(ApiError)
  })


  const sampleAgent = {
    id: 'agt_router_1',
    scope: 'project',
    projectId: 'project-1',
    ownerId: 'user-1',
    parentAgentId: '',
    name: '项目总 Router',
    description: '负责理解意图并分发',
    roleKind: 'router',
    instructions: '使用 aib event route 分流',
    enabled: true,
    sortOrder: -10,
    machineId: 'machine-1',
    cwd: '/workspace/core',
    harnessId: 'codex',
    modelId: 'gpt-6.2-sol',
    configOptions: { reasoning: 'high' },
    defaultWorktree: true,
    boundDevices: [
      { deviceId: 'res_ssh_1', mode: 'read_only', addedAt: '2026-12-07T12:00:00Z', name: '生产堡垒机', type: 'ssh', endpoint: 'ops@bastion.example.test' },
    ],
    epoch: 2,
    activeSessionId: 'session-1',
    activeSessionStatus: 'idle',
    queuedInboxCount: 1,
    circuitBroken: false,
    createdAt: '2026-12-07T12:00:00Z',
    updatedAt: '2026-12-07T12:05:00Z',
  }

  it('parses ResidentAgent fields including negative sortOrder, boundDevices, and Session resident metadata', () => {
    expect(parseResidentAgent({ ...sampleAgent, automationScopes: [] }).automationScopes).toEqual([])
    expect(parseResidentAgent({ ...sampleAgent, restrictedAutomation: true }).restrictedAutomation).toBe(true)
    expect(() => parseResidentAgent({ ...sampleAgent, restrictedAutomation: 'false' })).toThrow()
    const parsed = parseResidentAgent(sampleAgent)
    expect(parsed.id).toBe('agt_router_1')
    expect(parsed.parentAgentId).toBeUndefined()
    expect(parsed.sortOrder).toBe(-10)
    expect(parsed.boundDevices).toEqual([
      { deviceId: 'res_ssh_1', mode: 'read_only', addedAt: '2026-12-07T12:00:00Z', name: '生产堡垒机', type: 'ssh', endpoint: 'ops@bastion.example.test' },
    ])
    expect(parsed.epoch).toBe(2)

    const parsedSession = parseSession({ ...session, role: 'superagent', residentAgentId: 'agt_router_1', residentEpoch: 2, residentScope: 'system' })
    expect(parsedSession.residentAgentId).toBe('agt_router_1')
    expect(parsedSession.residentEpoch).toBe(2)
    expect(parsedSession.residentScope).toBe('system')
    expect(() => parseSession({ ...session, residentScope: 'invalid' })).toThrow(ApiError)
  })

  it('calls resident agent list/create/update/ensure-session/rollover/delete endpoints with exact methods and payloads', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ agents: [sampleAgent] }))
      .mockResolvedValueOnce(response({ agent: sampleAgent, session }, 201))
      .mockResolvedValueOnce(response({ agent: { ...sampleAgent, enabled: false } }))
      .mockResolvedValueOnce(response({ agent: sampleAgent, session }))
      .mockResolvedValueOnce(response({ agent: { ...sampleAgent, epoch: 3, activeSessionId: 'session-2' }, session: { ...session, id: 'session-2', residentAgentId: 'agt_router_1', residentEpoch: 3 }, previousSessionId: 'session-1' }))
      .mockResolvedValueOnce(response({ ok: true }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test', 'token-sample')

    const listed = await api.listResidentAgents({ scope: 'project', projectId: 'project-1' })
    expect(listed.agents).toHaveLength(1)
    expect(fetcher.mock.calls[0][0]).toBe('https://controller.example.test/api/v1/resident-agents?scope=project&projectId=project-1')

    const created = await api.createResidentAgent({ scope: 'project', projectId: 'project-1', name: '项目总 Router', roleKind: 'router', openSession: true })
    expect(created.agent.id).toBe('agt_router_1')
    expect(created.session?.id).toBe('session-1')
    expect(fetcher.mock.calls[1][1]?.method).toBe('POST')

    const updated = await api.updateResidentAgent('agt_router_1', { enabled: false })
    expect(updated.agent.enabled).toBe(false)
    expect(fetcher.mock.calls[2][0]).toBe('https://controller.example.test/api/v1/resident-agents/agt_router_1')
    expect(fetcher.mock.calls[2][1]?.method).toBe('PATCH')

    const ensured = await api.ensureResidentAgentSession('agt_router_1')
    expect(ensured.session.id).toBe('session-1')
    expect(fetcher.mock.calls[3][0]).toBe('https://controller.example.test/api/v1/resident-agents/agt_router_1/ensure-session')

    const rolled = await api.rolloverResidentAgent('agt_router_1', '交接给新一代', 2)
    expect(rolled.agent.epoch).toBe(3)
    expect(rolled.previousSessionId).toBe('session-1')
    expect(JSON.parse(String(fetcher.mock.calls[4][1]?.body))).toEqual({ note: '交接给新一代', expectedEpoch: 2 })

    const deleted = await api.deleteResidentAgent('agt_router_1', true)
    expect(deleted.ok).toBe(true)
    expect(JSON.parse(String(fetcher.mock.calls[5][1]?.body))).toEqual({ archiveSession: true })
  })

  it('forwards optional scope parameter on listMessageInteractions', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ openCount: 1, interactions: [] }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test', 'token-sample')
    await api.listMessageInteractions({ status: 'open', scope: 'system', limit: 20 })
    expect(fetcher.mock.calls[0][0]).toBe('https://controller.example.test/api/v1/messages/interactions?status=open&scope=system&limit=20')
  })

  it('supports scope=system in script and table contracts and API queries', async () => {
    const sysScript = parseScriptSummary({
      id: 'scr_sys_1',
      scope: 'system',
      ownerId: 'admin_1',
      name: '平台自检脚本',
      description: '检查共享集群健康',
      runtime: 'python',
      executionMode: 'inline',
      concurrencyPolicy: 'queue',
      timeoutSeconds: 120,
      cronEnabled: false,
      version: 1,
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    })
    expect(sysScript.scope).toBe('system')

    const sysRun = parseScriptRun({
      id: 'run_sys_1',
      scriptId: 'scr_sys_1',
      scope: 'system',
      status: 'succeeded',
      trigger: 'event',
      createdAt: '2026-12-07T00:00:00Z',
    })
    expect(sysRun.scope).toBe('system')

    const sysTable = parseTableSummary({
      id: 'tbl_sys_1',
      scope: 'system',
      ownerId: 'admin_1',
      name: '平台告警台账',
      description: '记录系统预警事件',
      primaryColId: 'col_1',
      schemaVersion: 1,
      revision: 1,
      rowEstimate: 0,
      columns: [],
      createdAt: '2026-12-07T00:00:00Z',
      updatedAt: '2026-12-07T00:00:00Z',
    })
    expect(sysTable.scope).toBe('system')

    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ scripts: [sysScript] }))
      .mockResolvedValueOnce(response({ tables: [sysTable] }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example.test', 'token-sample')
    const scriptsRes = await api.scripts({ scope: 'system' })
    const tablesRes = await api.tables({ scope: 'system' })
    expect(scriptsRes.scripts[0].scope).toBe('system')
    expect(tablesRes.tables[0].scope).toBe('system')
    expect(fetcher.mock.calls[0][0]).toBe('https://controller.example.test/api/v1/scripts?scope=system')
    expect(fetcher.mock.calls[1][0]).toBe('https://controller.example.test/api/v1/tables?scope=system')
  })

  it('parses system scope, severities, cooldownSeconds, and resident_agent route bindings in message-contract', () => {
    const route = parseMessageRoute({
      id: 'rt_sys_1',
      scope: 'system',
      ownerId: 'admin_1',
      name: '平台故障自愈路由',
      description: '系统严重故障自动触发自愈专家',
      deliveryClass: 'notification',
      enabled: true,
      policy: { consumeMode: 'any', delayExternalSeconds: 0, cooldownSeconds: 300, onTimeout: 'keep_waiting' },
      version: 1,
      sources: [
        {
          id: 'rsrc_1',
          routeId: 'rt_sys_1',
          sourceKind: 'system_health',
          sourceRef: 'platform',
          emitterMode: 'lifecycle',
          eventTypes: ['system.cluster.error'],
          severities: ['error', 'critical'],
          createdAt: '2026-12-07T12:00:00Z',
        },
        {
          id: 'rsrc_2',
          routeId: 'rt_sys_1',
          sourceKind: 'resident_agent',
          sourceRef: 'agt_router_1',
          emitterMode: 'stream',
          eventTypes: ['agent.route'],
          filter: { fieldPath: 'routeKey', equalsValue: 'ops' },
          createdAt: '2026-12-07T12:00:00Z',
        },
      ],
      targets: [
        {
          id: 'rtgt_1',
          routeId: 'rt_sys_1',
          targetKind: 'resident_agent',
          targetId: 'agt_healer_1',
          targetName: '排障自愈专家',
          enabled: true,
          status: 'active',
          createdAt: '2026-12-07T12:00:00Z',
          updatedAt: '2026-12-07T12:00:00Z',
        },
      ],
      createdAt: '2026-12-07T12:00:00Z',
      updatedAt: '2026-12-07T12:00:00Z',
    })
    expect(route.scope).toBe('system')
    expect(route.policy.cooldownSeconds).toBe(300)
    expect(route.sources[0].sourceKind).toBe('system_health')
    expect(route.sources[0].severities).toEqual(['error', 'critical'])
    expect(route.sources[1].filter).toEqual({ fieldPath: 'routeKey', equalsValue: 'ops' })
    expect(route.targets[0].targetKind).toBe('resident_agent')

    const sysSource = parseEventSource({ id: 'esrc_sys', scope: 'system', name: '全局告警源', kind: 'system' })
    expect(sysSource.scope).toBe('system')
    const sysChannel = parseMessageChannel({ id: 'ch_sys', scope: 'system', name: '管理员飞书', provider: 'feishu', inboundEnabled: true, outboundEnabled: true })
    expect(sysChannel.scope).toBe('system')
    const evt = parsePlatformEvent({ id: 'evt_1', sourceId: 'esrc_sys', summary: 'Cluster reconcile failed', severity: 'critical', payload: {} })
    expect(evt.severity).toBe('critical')
  })

  it('parses Session contextUsage, handoffUpToSequence, handoffMode and forwards branch handoff payload', async () => {
    const parsed = parseSession({
      ...session,
      status: 'idle',
      handoffFromSessionId: 'session-src',
      handoffUpToSequence: 12,
      handoffMode: 'branch',
      nativeBranch: true,
      capabilities: { ...session.capabilities, forkAt: true, fork: true },
      contextUsage: {
        usedTokens: 182400,
        contextWindow: 1000000,
        inputTokens: 140000,
        cachedTokens: 38000,
        outputTokens: 4400,
        totalTokens: 182400,
        updatedAt: '2026-12-08T10:00:00Z',
      },
    })
    expect(parsed.handoffUpToSequence).toBe(12)
    expect(parsed.handoffMode).toBe('branch')
    expect(parsed.nativeBranch).toBe(true)
    expect(parsed.capabilities).toMatchObject({ forkAt: true, fork: true })
    expect(() => parseSession({ ...session, nativeBranch: 'true' })).toThrow(ApiError)
    expect(() => parseSession({ ...session, capabilities: { ...session.capabilities, forkAt: 'true' } })).toThrow(ApiError)
    expect(parsed.contextUsage).toEqual({
      usedTokens: 182400,
      contextWindow: 1000000,
      inputTokens: 140000,
      cachedTokens: 38000,
      outputTokens: 4400,
      totalTokens: 182400,
      updatedAt: '2026-12-08T10:00:00Z',
    })
    expect(() => parseSession({ ...session, handoffMode: 'invalid-mode' })).toThrow(ApiError)
    expect(() => parseSession({ ...session, contextUsage: { usedTokens: -1, updatedAt: '2026-12-08T10:00:00Z' } })).toThrow(ApiError)

    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input)
      if (url.pathname.endsWith('/sessions') && init?.method === 'POST') {
        return response({ ...session, id: 'session-branch-1', status: 'idle', handoffFromSessionId: 'session-src', handoffUpToSequence: 12, handoffMode: 'branch' })
      }
      return response({ commandId: 'cmd-branch-1' })
    })
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    await api.startConversation(
      {
        machineId: 'machine-1',
        harnessId: 'codex',
        cwd: 'C:\\Projects',
        handoffFromSessionId: 'session-src',
        handoffUpToSequence: 12,
        handoffMode: 'branch',
      },
      { text: '探索方案 B' },
    )
    const postCall = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/sessions') && init?.method === 'POST')
    expect(JSON.parse(String(postCall?.[1]?.body))).toMatchObject({
      handoffFromSessionId: 'session-src',
      handoffUpToSequence: 12,
      handoffMode: 'branch',
    })
  })
})

describe('Phase 2 system settings & node OTA API contract', () => {
  const baseMachine = {
    id: 'm-1',
    name: 'Host A',
    os: 'linux',
    arch: 'amd64',
    version: 'dev-21-2b4851b',
    instanceId: 'inst-1',
    capacity: 4,
    roots: ['/work'],
    harnesses: [],
    lastSeen: '2026-12-08T14:00:00Z',
    online: true,
    revoked: false,
  }

  it('only accepts an explicit boolean for per-session MCP support and sends resource IDs only on open', async () => {
    expect(parseMachine(baseMachine).sessionMcp).toBeUndefined()
    expect(parseMachine({ ...baseMachine, sessionMcp: true }).sessionMcp).toBe(true)
    expect(parseMachine({ ...baseMachine, sessionMcp: false }).sessionMcp).toBe(false)
    expect(() => parseMachine({ ...baseMachine, sessionMcp: 'true' })).toThrow(ApiError)
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/sessions') && init?.method === 'POST'
      ? response({ ...session, harnessId: 'opencode', status: 'idle' })
      : response({ commandId: 'cmd-1' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await api.startConversation({ machineId: session.machineId, harnessId: 'opencode', cwd: session.cwd, mcpResourceIds: ['cfg-1'] }, 'hello')
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ mcpResourceIds: ['cfg-1'] })
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({ text: 'hello' })
  })

  it('parses machine OTA version, mode, status and error fields and rejects invalid enums', () => {
    const parsed = parseMachine({
      ...baseMachine,
      nodeChannel: 'dev',
      nodeCommit: '2b4851b999999',
      buildTime: '2026-12-08T12:00:00Z',
      selfUpdateMode: 'binary',
      selfUpdate: true,
      updateStatus: 'downloading',
      updateTargetVersion: 'dev-22-9f0a11c',
      updateError: 'checksum mismatch',
    })
    expect(parsed).toMatchObject({
      nodeChannel: 'dev',
      nodeCommit: '2b4851b999999',
      buildTime: '2026-12-08T12:00:00Z',
      selfUpdateMode: 'binary',
      selfUpdate: true,
      updateStatus: 'downloading',
      updateTargetVersion: 'dev-22-9f0a11c',
      updateError: 'checksum mismatch',
    })
    expect(() => parseMachine({ ...baseMachine, selfUpdateMode: 'ssh' })).toThrow(ApiError)
    expect(() => parseMachine({ ...baseMachine, updateStatus: 'unknown_state' })).toThrow(ApiError)
  })

  it('parses SystemSettings and NodeReleases responses strictly', () => {
    const settings = parseSystemSettings({
      settings: {
        version: 3,
        updatedAt: '2026-12-08T14:00:00Z',
        nodeUpdate: {
          channel: 'dev',
          targetVersion: 'dev-21-2b4851b',
          releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
          rolloutMode: 'auto_when_idle',
          requireIdle: true,
          defaultWorkerImage: 'ghcr.io/example/node:dev',
        },
      },
    })
    expect(settings).toEqual({
      version: 3,
      updatedAt: '2026-12-08T14:00:00Z',
      nodeUpdate: {
        channel: 'dev',
        targetVersion: 'dev-21-2b4851b',
        releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
        rolloutMode: 'auto_when_idle',
        requireIdle: true,
        defaultWorkerImage: 'ghcr.io/example/node:dev',
        autoCheck: false,
        checkIntervalMinutes: 30,
        autoSetTarget: false,
      },
    })
    const withAutoCheck = parseSystemSettings({
      settings: {
        version: 4,
        nodeUpdate: {
          channel: 'stable',
          targetVersion: 'v1.4.0',
          releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
          rolloutMode: 'auto_when_idle',
          requireIdle: true,
          defaultWorkerImage: '',
          autoCheck: true,
          checkIntervalMinutes: 60,
          autoSetTarget: true,
          lastCheckedAt: '2026-12-08T16:00:00Z',
          lastCheckError: 'rate limited',
          latestAvailableVersion: 'v1.5.0',
        },
      },
    })
    expect(withAutoCheck.nodeUpdate).toEqual({
      channel: 'stable',
      targetVersion: 'v1.4.0',
      releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
      rolloutMode: 'auto_when_idle',
      requireIdle: true,
      defaultWorkerImage: '',
      autoCheck: true,
      checkIntervalMinutes: 60,
      autoSetTarget: true,
      lastCheckedAt: '2026-12-08T16:00:00Z',
      lastCheckError: 'rate limited',
      latestAvailableVersion: 'v1.5.0',
    })
    expect(() => parseSystemSettings({
      settings: { version: 1, nodeUpdate: { channel: 'nightly', rolloutMode: 'manual' } },
    })).toThrow(ApiError)
    expect(() => parseSystemSettings({
      settings: { version: 1, nodeUpdate: { checkIntervalMinutes: -5 } },
    })).toThrow(ApiError)
    expect(() => parseSystemSettings({
      settings: { version: 1, nodeUpdate: { autoCheck: 'yes' } },
    })).toThrow(ApiError)

    const releases = parseNodeReleasesResponse({
      targetVersion: 'dev-21-2b4851b',
      releases: [{
        version: 'dev-21-2b4851b',
        channel: 'dev',
        commit: '2b4851b',
        builtAt: '2026-12-08T13:00:00Z',
        source: 'github',
        artifacts: {
          'linux/amd64': { filename: 'ai-builder-node-linux-amd64', size: 12345678, sha256: 'a'.repeat(64) },
        },
      }],
    })
    expect(releases.targetVersion).toBe('dev-21-2b4851b')
    expect(releases.releases[0].artifacts['linux/amd64']).toEqual({
      filename: 'ai-builder-node-linux-amd64',
      size: 12345678,
      sha256: 'a'.repeat(64),
    })
  })

  it('calls systemSettings, saveSystemSettings, nodeReleases, sync, upload, delete and machine OTA routes with proper methods & headers', async () => {
    const sampleSettings = {
      version: 2,
      updatedAt: '2026-12-08T14:00:00Z',
      nodeUpdate: {
        channel: 'dev',
        targetVersion: 'dev-21-2b4851b',
        releaseSourceUrl: 'https://api.github.com/repos/yttydcs/ai-builder-node/releases',
        rolloutMode: 'manual',
        requireIdle: true,
        defaultWorkerImage: '',
        autoCheck: false,
        checkIntervalMinutes: 30,
        autoSetTarget: false,
        lastCheckedAt: '2026-12-08T13:50:00Z',
        latestAvailableVersion: 'dev-22-9f0a11c',
      },
    }
    const sampleRelease = {
      version: 'dev-22-9f0a11c',
      channel: 'dev',
      artifacts: {
        'linux/amd64': { filename: 'node-linux-amd64', size: 1024, sha256: 'b'.repeat(64) },
      },
    }
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = []
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url: String(input), method, headers, body: init?.body })
      if (input.endsWith('/auth/me')) return response({ user: { ...user, isSiteAdmin: true }, csrfToken: 'csrf-admin' })
      if (input.endsWith('/system-settings') && method === 'GET') return response({ settings: sampleSettings })
      if (input.endsWith('/system-settings') && method === 'PUT') return response({ settings: { ...sampleSettings, version: 3 } })
      if (input.endsWith('/node-releases') && method === 'GET') return response({ releases: [sampleRelease], targetVersion: 'dev-21-2b4851b' })
      if (input.endsWith('/node-releases/sync') && method === 'POST') return response({ release: sampleRelease })
      if (input.endsWith('/node-releases/upload') && method === 'POST') return response({ release: sampleRelease })
      if (input.includes('/node-releases/dev-22-9f0a11c') && method === 'DELETE') return response({ ok: true })
      if (input.endsWith('/machines/m-1/update') && method === 'POST') return response({ ok: true, commandId: 'cmd-ota-1', version: 'dev-22-9f0a11c' })
      if (input.endsWith('/machines/update-batch') && method === 'POST') {
        return response({ targetVersion: 'dev-22-9f0a11c', queued: ['m-1', 'm-2'], skipped: [{ machineId: 'm-3', reason: 'up to date' }], failed: [] })
      }
      return response({})
    })
    vi.stubGlobal('fetch', fetcher)

    const api = new PlatformApi('https://controller.example')
    await api.me()

    const loaded = await api.systemSettings()
    expect(loaded.settings.version).toBe(2)

    const saved = await api.saveSystemSettings({
      expectedVersion: 2,
      nodeUpdate: {
        ...loaded.settings.nodeUpdate,
        targetVersion: 'dev-22-9f0a11c',
        autoCheck: true,
        checkIntervalMinutes: 45,
        autoSetTarget: true,
      },
    })
    expect(saved.settings.version).toBe(3)
    const putCall = calls.find(c => c.url.endsWith('/system-settings') && c.method === 'PUT')
    expect(putCall?.headers['X-CSRF-Token']).toBe('csrf-admin')
    expect(putCall?.headers['Idempotency-Key']).toBeTruthy()
    const putBody = JSON.parse(String(putCall?.body)) as { expectedVersion: number; nodeUpdate: Record<string, unknown> }
    expect(putBody.nodeUpdate).toMatchObject({
      targetVersion: 'dev-22-9f0a11c',
      autoCheck: true,
      checkIntervalMinutes: 45,
      autoSetTarget: true,
    })
    expect(putBody.nodeUpdate).not.toHaveProperty('lastCheckedAt')
    expect(putBody.nodeUpdate).not.toHaveProperty('lastCheckError')
    expect(putBody.nodeUpdate).not.toHaveProperty('latestAvailableVersion')

    const list = await api.nodeReleases()
    expect(list.releases).toHaveLength(1)

    const synced = await api.syncNodeRelease({ version: 'dev-22-9f0a11c', channel: 'dev' })
    expect(synced.release.version).toBe('dev-22-9f0a11c')

    const formData = new FormData()
    formData.append('version', 'dev-22-9f0a11c')
    formData.append('os', 'linux')
    formData.append('arch', 'amd64')
    formData.append('file', new Blob(['binary-payload'], { type: 'application/octet-stream' }), 'ai-builder-node')
    const uploaded = await api.uploadNodeRelease(formData)
    expect(uploaded.release.version).toBe('dev-22-9f0a11c')
    const uploadCall = calls.find(c => c.url.endsWith('/node-releases/upload'))
    expect(uploadCall?.method).toBe('POST')
    expect(uploadCall?.headers['X-CSRF-Token']).toBe('csrf-admin')
    expect(uploadCall?.headers['Idempotency-Key']).toBeTruthy()
    expect(uploadCall?.headers['Content-Type']).toBeUndefined()
    expect(uploadCall?.body).toBeInstanceOf(FormData)

    const deleted = await api.deleteNodeRelease('dev-22-9f0a11c')
    expect(deleted.ok).toBe(true)

    const single = await api.updateMachine('m-1', { version: 'dev-22-9f0a11c' })
    expect(single).toMatchObject({ ok: true, commandId: 'cmd-ota-1', version: 'dev-22-9f0a11c' })

    const batch = await api.updateMachinesBatch({ machineIds: ['m-1', 'm-2'], version: 'dev-22-9f0a11c' })
    expect(batch.queued).toEqual(['m-1', 'm-2'])
    expect(batch.skipped).toEqual([{ machineId: 'm-3', reason: 'up to date' }])
  })

  it('accepts protocol node IDs as worker roles and rejects non-string roles', () => {
    expect(parseSession({ ...session, caseId: 'case_1', caseRole: 'verify' }).caseRole).toBe('verify')
    expect(() => parseSession({ ...session, caseRole: 2 })).toThrow(ApiError)
  })

  it('calls Wave 4 kernel case, automation, delegation, inbox, and machine case-labels endpoints', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const sampleCaseCard = {
      id: 'case_1',
      childCount: 2,
      dependsOn: ['before'],
      protocolNodes: [{ id: 'review', kind: 'agent', next: { approved: 'gate' } }],
      title: '修复支付超时',
      scope: { scope: 'project', id: 'proj_1' },
      status: 'waiting_human',
      nodeId: 'review',
      attempt: 2,
      queueReason: '',
      lastSeq: 8,
      updatedAt: '2026-12-10T15:04:00Z',
      sourceSessionId: 's_origin',
    }
    const samplePacket = {
      id: 'case_1:7',
      caseId: 'case_1',
      attempt: 2,
      nodeId: 'review',
      expectedSeq: 7,
      reason: '批准已验收的提交？',
      facts: [{ seq: 6, kind: 'script_exit', label: '测试验证', value: 0 }],
      options: [
        { id: 'approve', label: '批准确认', description: '确认验收结果并完成事项' },
        { id: 'reject', label: '拒绝', description: '终止本次改动' },
      ],
      status: 'pending',
    }

    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      calls.push({ url: String(input), method, body: init?.body })
      if (input.endsWith('/auth/me')) return response({ user, csrfToken: 'csrf-1' })
      if (input.includes('/resident-agents') && method === 'GET') {
        return response({
          agents: [{
            id: 'agt_1',
            scope: 'personal',
            ownerId: 'u-1',
            name: '个人总管',
            roleKind: 'router',
            automationScopes: ['project_delegate', 'automation_config'],
            enabled: true,
            sortOrder: 0,
            epoch: 2,
            createdAt: '2026-12-10T15:00:00Z',
            updatedAt: '2026-12-10T15:04:00Z',
          }],
        })
      }
      if (input.includes('/cases/case_1/events') && method === 'GET') {
        return response({
          items: [{
            caseId: 'case_1',
            seq: 6,
            attempt: 2,
            type: 'case.fact_recorded',
            idempotencyKey: 'k6',
            payloadHash: '0'.repeat(64),
            actor: { kind: 'node', id: 'm-1' },
            payload: { kind: 'script_exit', nodeId: 'verify', values: { exitCode: 0 } },
            recordedAt: '2026-12-10T15:03:00Z',
          }],
          nextAfterSeq: 6,
        })
      }
      if (input.endsWith('/cases/case_1') && method === 'GET') {
        return response({
          case: sampleCaseCard,
          protocolId: 'code-change/v1',
          protocolHash: 'a'.repeat(64),
          configVersion: 3,
          children: [],
          dependsOn: [],
          decisionPacket: samplePacket,
          integrationBranch: 'aib/case-case_1',
          candidateCommit: 'abc123456789',
        })
      }
      if (input.endsWith('/sessions/s_origin/case-proposals/p%2F1/dismiss') && method === 'POST') {
        return response({ ok: true, proposalId: 'p/1', status: 'dismissed' })
      }
      if (input.includes('/cases/handoff') && method === 'POST') {
        return response({ ...sampleCaseCard, id: 'case_handoff_1' }, 201)
      }
      if (input.includes('/cases/case_1/decide') && method === 'POST') {
        return response({ caseId: 'case_1', seq: 9, status: 'succeeded' })
      }
      if (input.includes('/cases/case_1/takeover') && method === 'POST') {
        return response({ caseId: 'case_1', seq: 10, status: 'blocked', workspaceId: 'ws_1', branch: 'aib/case-case_1', candidate: 'abc1234' })
      }
      if (input.includes('/cases?') && method === 'GET') {
        return response({ items: [sampleCaseCard], nextCursor: '' })
      }
      if (input.includes('/automation/discover') && method === 'GET') {
        return response({
          scope: { scope: 'project', id: 'proj_1' },
          configVersion: 3,
          items: [{ id: 'code-change/v1', name: '代码变更协议', version: 1, attributes: {} }],
          nextCursor: '',
          disabledKinds: ['tables'],
        })
      }
      if (input.endsWith('/automation/validate') && method === 'POST') {
        return response({ valid: true, candidateHash: 'b'.repeat(64), issues: [], summary: { changes: ['设置协议 code-change/v1'], triggers: [], effects: [] } })
      }
      if (input.endsWith('/automation/dry-run') && method === 'POST') {
        return response({ candidateHash: 'b'.repeat(64), matched: 2, created: 1, merged: 1, trace: [], stops: [{ caseId: 'sim_1', nodeId: 'verify', kind: 'missing_outcome', provenance: 'simulation', recordedAt: '2026-12-10T15:00:00Z' }], simulated: true })
      }
      if (input.endsWith('/automation/apply') && method === 'POST') {
        return response({ draftId: 'draft_1', baseVersion: 3, candidateHash: 'b'.repeat(64), status: 'pending', summaryCard: { changes: ['设置协议 code-change/v1'], triggers: [], effects: [] } }, 202)
      }
      if (input.endsWith('/automation/drafts/draft_1/decision') && method === 'POST') {
        return response({ version: 4, candidateHash: 'b'.repeat(64) })
      }
      if (input.endsWith('/automation/rollback') && method === 'POST') {
        return response({ version: 5, rollbackOf: 2, candidateHash: 'c'.repeat(64) })
      }
      if (input.includes('/my/projects') && method === 'GET') {
        return response({ items: [{ projectId: 'proj_1', name: '核心平台', writable: true }] })
      }
      if (input.endsWith('/my/case-delegations') && method === 'POST') {
        return response({ caseId: 'case_del_1', projectId: 'proj_1', inboxRef: '/api/v1/my/case-inbox/case_del_1' }, 201)
      }
      if (input.includes('/my/case-inbox/case_1/read') && method === 'POST') {
        return response({ caseId: 'case_1' })
      }
      if (input.includes('/my/case-inbox') && method === 'GET') {
        return response({ items: [{ caseId: 'case_1', lastSeq: 8, readSeq: 5, case: sampleCaseCard }], nextCursor: '' })
      }
      if (input.includes('/machines/m-1/case-labels') && method === 'PATCH') {
        return response({
          machine: {
            id: 'm-1',
            ownerId: 'u-1',
            name: '构建机',
            metadataVersion: 4,
            os: 'linux',
            arch: 'amd64',
            version: '1.0',
            instanceId: 'inst_1',
            capacity: 4,
            roots: ['/srv'],
            harnesses: [],
            lastSeen: '2026-12-10T15:00:00Z',
            online: true,
            revoked: false,
            caseLabels: ['gpu-a100', 'prod'],
          },
        })
      }
      return response({})
    })
    vi.stubGlobal('fetch', fetcher)

    const api = new PlatformApi('https://controller.example')
    await api.me()

    const { agents } = await api.listResidentAgents({ scope: 'personal' })
    expect(agents[0].roleKind).toBe('router')
    expect(agents[0].automationScopes).toEqual(['project_delegate', 'automation_config'])

    const listed = await api.listCases({ scope: 'project', scopeId: 'proj_1', status: 'waiting_human', limit: 50 })
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0].attempt).toBe(2)
    const tree = await api.listCases({ scope: 'project', scopeId: 'proj_1', allLevels: true })
    expect(tree.items[0]).toMatchObject(sampleCaseCard)
    expect(calls.some((call) => call.url.includes('scopeId=proj_1&allLevels=true'))).toBe(true)
    expect(await api.dismissCaseProposal('s_origin', 'p/1')).toEqual({ ok: true, proposalId: 'p/1', status: 'dismissed' })

    const detail = await api.getCase('case_1')
    expect(detail.protocolId).toBe('code-change/v1')
    expect(detail.decisionPacket?.id).toBe('case_1:7')
    expect(detail.integrationBranch).toBe('aib/case-case_1')
    expect(detail.candidateCommit).toBe('abc123456789')

    const evs = await api.listCaseEvents('case_1', { afterSeq: 0, limit: 50 })
    expect(evs.items).toHaveLength(1)
    expect(evs.nextAfterSeq).toBe(6)

    const children = [{ key: 'M1', title: '实现', protocolId: 'build', objective: '完成开发' }]
    const handedOff = await api.handoffCase({
      proposalId: 'p2',
      children,
      scope: { scope: 'project', id: 'proj_1' },
      protocolId: 'code-change/v1',
      title: '后台修复任务',
      objective: '补齐回归测试',
      sessionId: 's_origin',
    })
    expect(handedOff.id).toBe('case_handoff_1')
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/cases/handoff'))?.body))).toMatchObject({ proposalId: 'p2', children })

    const decided = await api.decideCase('case_1', { packetId: 'case_1:7', expectedSeq: 7, optionId: 'approve', comment: '通过' })
    expect(decided.status).toBe('succeeded')

    const takenOver = await api.takeoverCase('case_1')
    expect(takenOver.branch).toBe('aib/case-case_1')
    expect(takenOver.candidate).toBe('abc1234')

    const inv = await api.discoverAutomation({ scope: 'project', scopeId: 'proj_1', kind: 'protocols' })
    expect(inv.configVersion).toBe(3)
    expect(inv.disabledKinds).toEqual(['tables'])

    const val = await api.validateAutomation({ scope: { scope: 'project', id: 'proj_1' }, baseVersion: 3, changes: {} })
    expect(val.valid).toBe(true)

    const sim = await api.dryRunAutomation({ scope: { scope: 'project', id: 'proj_1' }, baseVersion: 3, changes: {}, simulation: { events: [] } })
    expect(sim.stops[0].kind).toBe('missing_outcome')

    const draft = await api.applyAutomation({ scope: { scope: 'project', id: 'proj_1' }, baseVersion: 3, changes: {} })
    expect(draft.draftId).toBe('draft_1')

    const pub = await api.decideAutomationDraft('draft_1', { candidateHash: 'b'.repeat(64), expectedVersion: 3, optionId: 'approve' })
    expect(pub.version).toBe(4)

    const rolled = await api.rollbackAutomation({ scope: { scope: 'project', id: 'proj_1' }, expectedVersion: 4, targetVersion: 2 })
    expect(rolled.rollbackOf).toBe(2)

    const myProj = await api.listMyProjects('核心')
    expect(myProj.items[0].writable).toBe(true)

    const del = await api.delegateCase({ projectId: 'proj_1', protocolId: 'code-change/v1', title: '委派任务', objective: '修复单测' })
    expect(del.caseId).toBe('case_del_1')

    const inbox = await api.listMyCaseInbox()
    expect(inbox.items[0].lastSeq).toBe(8)
    await api.markCaseInboxRead('case_1', 8)

    const updatedMachine = await api.updateMachineCaseLabels('m-1', { expectedVersion: 3, caseLabels: ['gpu-a100', 'prod'] })
    expect(updatedMachine.caseLabels).toEqual(['gpu-a100', 'prod'])
    expect(calls.some((c) => c.url.includes('/cases?scope=project&scopeId=proj_1&status=waiting_human&limit=50'))).toBe(true)
  })

  it('parses script casePurpose/caseMetrics with backward-compatible defaults, extracts discover attributes, and forwards workspaceId on case delegation', async () => {
    const legacy = parseScriptSummary({
      id: 'scr_legacy',
      scope: 'personal',
      name: '旧版脚本',
      runtime: 'python',
      execMode: 'inline',
      concurrencyPolicy: 'queue',
    })
    expect(legacy.casePurpose).toBe('')
    expect(legacy.caseMetrics).toEqual([])

    const enriched = parseScriptDetail({
      id: 'scr_auto',
      scope: 'project',
      projectId: 'proj_1',
      name: '巡检脚本',
      runtime: 'shell',
      execMode: 'inline',
      concurrencyPolicy: 'queue',
      casePurpose: 'read_only',
      caseMetrics: ['latency_ms', 'error_rate', 'latency_ms'],
      code: 'echo "{}"',
      envVars: [],
    })
    expect(enriched.casePurpose).toBe('read_only')
    expect(enriched.caseMetrics).toEqual(['latency_ms', 'error_rate'])

    expect(() =>
      parseScriptSummary({
        id: 'scr_bad',
        scope: 'personal',
        name: '异常用途脚本',
        runtime: 'shell',
        execMode: 'inline',
        concurrencyPolicy: 'queue',
        casePurpose: 'root_write',
      }),
    ).toThrow()

    expect(extractProtocolAttributes({ autonomy: 'L1', requiresWorkspace: true })).toEqual({
      autonomy: 'L1',
      requiresWorkspace: true,
    })
    expect(extractProtocolAttributes({})).toEqual({})
    expect(extractScriptAttributes({ casePurpose: 'read_only', caseMetrics: ['healthy', 'latency_ms'] })).toEqual({
      casePurpose: 'read_only',
      caseMetrics: ['healthy', 'latency_ms'],
    })
    expect(
      extractMachineAttributes({
        online: true,
        os: 'linux',
        caseLabels: ['os:linux', 'gpu'],
        harnesses: ['codex', 'claude'],
      }),
    ).toEqual({
      online: true,
      os: 'linux',
      caseLabels: ['os:linux', 'gpu'],
      harnesses: ['codex', 'claude'],
    })

    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        sentBodies.push({ url: input, body })
        if (input.endsWith('/scripts') && init?.method === 'POST') {
          return response({
            script: {
              id: 'scr_created',
              scope: 'project',
              projectId: 'proj_1',
              ownerId: 'u1',
              name: body.name,
              description: '',
              runtime: body.runtime,
              execMode: body.execMode,
              concurrencyPolicy: body.concurrencyPolicy,
              timeoutSeconds: body.timeoutSeconds,
              cronEnabled: false,
              casePurpose: body.casePurpose,
              caseMetrics: body.caseMetrics,
              version: 1,
              code: body.code,
              envVars: [],
              createdAt: '2026-12-13T00:00:00Z',
              updatedAt: '2026-12-13T00:00:00Z',
            },
          })
        }
        if (input.endsWith('/my/case-delegations') && init?.method === 'POST') {
          return response({
            caseId: 'case_ws_1',
            projectId: body.projectId,
            inboxRef: '/api/v1/my/case-inbox/case_ws_1',
          })
        }
        return response({ error: { message: 'not found' } }, 404)
      }),
    )

    const api = new PlatformApi('https://controller.example.test', 'token-sample')
    const created = await api.createScript({
      scope: 'project',
      projectId: 'proj_1',
      name: '健康巡检',
      runtime: 'python',
      execMode: 'inline',
      concurrencyPolicy: 'queue',
      timeoutSeconds: 60,
      cronEnabled: false,
      casePurpose: 'read_only',
      caseMetrics: ['healthy'],
      code: 'print(\'{"healthy": 1}\')',
    })
    expect(created.script.casePurpose).toBe('read_only')
    expect(created.script.caseMetrics).toEqual(['healthy'])

    const delegated = await api.delegateCase({
      projectId: 'proj_1',
      protocolId: 'code-change/v1',
      title: '修复构建',
      objective: '补齐单测',
      workspaceId: 'ws_main_1',
    })
    expect(delegated.caseId).toBe('case_ws_1')
    expect(sentBodies.find((entry) => entry.url.endsWith('/my/case-delegations'))?.body.workspaceId).toBe('ws_main_1')
  })
})
