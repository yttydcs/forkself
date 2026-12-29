import { afterEach, describe, expect, it, vi } from 'vitest'
import { newReviewGuest, PlatformApi } from './api'
import { ReviewContractError, type ReviewInviteInput } from './attachment-review-contract'
import { reviewLocation } from './review-citation'

const origin = 'https://controller.example'
const owner = { sessionId: 'session-1', assetId: 'asset-1' }
const guest = newReviewGuest('arvtok_' + 'a'.repeat(32))
const member = newReviewGuest('arptok_' + 'b'.repeat(32))
const file = { assetId: owner.assetId, name: 'chart.png', mediaType: 'image/png', size: 3, previewable: true }
const region = { x: 0.2, y: 0.3, width: 0.5, height: 0.6 }
const note = { id: 'arn_1', author: '用户', createdAt: '2026-12-23T07:00:00Z', text: '移到右侧', resolved: false, region }
const policy = { scope: 'public', permission: 'comment', contentMode: 'live' } as const
const invite = { id: 'ari_1', ...policy, audience: 'all', memberIds: [], viewCount: 0, expiresAt: '2026-12-24T07:00:00Z' }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const content = () => new Response('png', { headers: { 'Content-Type': file.mediaType } })

afterEach(() => vi.unstubAllGlobals())

describe('attachment review API', () => {
  it('round-trips webpage and source anchors, keeping technical details in the citation', async () => {
    const api = new PlatformApi(origin)
    const viewport = { width: 1280, height: 720, scrollX: 2, scrollY: 1800 }
    const web = { ...region, document: { kind: 'web' as const, viewport } }
    const source = { ...region, width: 0, height: 0, document: { kind: 'source' as const, line: 9, excerpt: '<p>版本</p>' } }
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    for (const position of [web, source]) {
      fetcher.mockResolvedValueOnce(json({ note: { ...note, region: position } }, 201))
      const input = { text: note.text, region: position }
      const result = await api.addReviewNote(owner, input)
      expect(result.region).toEqual(position)
      expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual(input)
    }
    expect(reviewLocation(web)).toContain('1280 × 720，滚动偏移 (2, 1800)')
    expect(reviewLocation(source)).toContain('第 9 行「<p>版本</p>」')
    for (const invalid of [
      { ...source, width: .1, height: .2 },
      { ...source, document: { ...source.document, line: 0 } },
      { ...source, document: { ...source.document, line: 2.5 } },
      { ...web, document: { ...web.document, viewport: { ...viewport, width: 16385 } } },
      { ...web, document: { ...web.document, viewport: { ...viewport, scrollY: -1 } } },
    ]) {
      await expect(api.addReviewNote(owner, { text: '备注', region: invalid })).rejects.toThrow(ReviewContractError)
    }
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('keeps the model surface point and camera together for guests and owners', async () => {
    const api = new PlatformApi(origin)
    const model = { point: [.4, -.1, .3] as [number, number, number], yaw: 2.1, pitch: -.2, zoom: 1.25 }
    const region = { x: .2, y: .5, width: 0, height: 0, model }
    const remote = { ...note, region }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ note: remote }, 201))
      .mockResolvedValueOnce(json({ file: { ...file, mediaType: 'model/stl', name: 'case.stl', previewable: false }, notes: [remote], invites: [] }))
    vi.stubGlobal('fetch', fetcher)
    const input = { text: note.text, author: '访客', region }
    expect(await api.addReviewNote(guest, input)).toEqual(remote)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual(input)
    expect((await api.getAttachmentReview(owner)).notes).toEqual([remote])
    for (const invalid of [
      { ...region, width: .1, height: .1 }, ...[
        { point: [.4, 0] }, { point: [0, 0, -2] }, { pitch: 2 }, { zoom: 9 }, { yaw: NaN }, { yaw: 4 },
      ].map(change => ({ ...region, model: { ...model, ...change } })),
    ]) {
      await expect(api.addReviewNote(guest, { ...input, region: invalid as typeof region })).rejects.toThrow(ReviewContractError)
    }
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('uses the owner review routes for snapshots, notes and invitations without sending an author override', async () => {
    const api = new PlatformApi(origin)
    const view = { file, notes: [], invites: [invite] }
    const resolved = { ...note, resolved: true }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(view))
      .mockResolvedValueOnce(content())
      .mockResolvedValueOnce(json({ note }, 201))
      .mockResolvedValueOnce(json({ note: resolved }))
      .mockResolvedValueOnce(json({ invite, token: guest.token }, 201))
      .mockResolvedValueOnce(json({ revoked: true }))
    vi.stubGlobal('fetch', fetcher)

    expect(await api.getAttachmentReview(owner)).toEqual(view)
    expect(await api.reviewContent(owner)).toMatchObject({ type: file.mediaType, size: file.size })
    expect(await api.addReviewNote(owner, { text: note.text, region, author: '覆盖作者' })).toEqual(note)
    expect(await api.resolveReviewNote(owner, note.id, true)).toEqual(resolved)
    expect(await api.createReviewInvite(owner, { ...policy, expiresInHours: 24 })).toEqual({ invite, token: guest.token })
    await api.revokeReviewInvite(owner, invite.id)

    const url = origin + '/api/v1/sessions/session-1/attachments/asset-1/review'
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      url, url + '/content?preview=1', url + '/notes', url + '/notes/arn_1/resolve',
      url + '/invites', url + '/invites/ari_1/revoke',
    ])
    expect(fetcher.mock.calls.map(([, init]) => init?.credentials)).toEqual(Array(6).fill('include'))
    expect(fetcher.mock.calls.slice(2).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { text: note.text, region }, { resolved: true }, { ...policy, audience: 'all', memberIds: [], expiresInHours: 24 }, {},
    ])
  })

  it('sends only text and the prior body to owner edit and delete routes', async () => {
    const api = new PlatformApi(origin)
    const edited = { ...note, text: '改为右侧对齐', canEdit: true }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ file, notes: [{ ...note, canEdit: false }, { ...edited, id: 'other' }], invites: [] }))
      .mockResolvedValueOnce(json({ note: edited }))
      .mockResolvedValueOnce(json({ ok: true }))
    vi.stubGlobal('fetch', fetcher)
    expect((await api.getAttachmentReview(owner)).notes.map(item => item.canEdit)).toEqual([false, true])
    expect(await api.editReviewNote(owner, note.id, ' ' + edited.text + ' ', note.text)).toEqual(edited)
    await api.deleteReviewNote(owner, note.id, edited.text)
    const url = origin + '/api/v1/sessions/session-1/attachments/asset-1/review/notes/arn_1'
    const calls = fetcher.mock.calls.slice(1)
    expect(calls.map(([path]) => path)).toEqual([url + '/edit', url + '/delete'])
    for (const [, init] of calls) expect(init).toMatchObject({ method: 'POST', credentials: 'include' })
    expect(calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { text: edited.text, expectedText: note.text }, { expectedText: edited.text },
    ])
  })

  it('rejects invalid note changes, malformed permissions, mismatched edits and unconfirmed deletions', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    for (const input of [' ', 'a\0b', '📌'.repeat(2001)]) {
      await expect(api.editReviewNote(owner, note.id, input, note.text)).rejects.toThrow(ReviewContractError)
      await expect(api.editReviewNote(owner, note.id, '新内容', input)).rejects.toThrow(ReviewContractError)
      await expect(api.deleteReviewNote(owner, note.id, input)).rejects.toThrow(ReviewContractError)
    }
    await expect(api.editReviewNote(owner, '../', '新内容', note.text)).rejects.toThrow(ReviewContractError)
    await expect(api.deleteReviewNote(owner, '..', note.text)).rejects.toThrow(ReviewContractError)
    expect(fetcher).not.toHaveBeenCalled()
    const invalid = { code: 'INVALID_RESPONSE' }
    fetcher.mockResolvedValueOnce(json({ file, notes: [{ ...note, canEdit: 'true' }], invites: [] }))
    await expect(api.getAttachmentReview(owner)).rejects.toMatchObject(invalid)
    for (const changed of [{ ...note, id: 'other', text: '新内容' }, note]) {
      fetcher.mockResolvedValueOnce(json({ note: changed }))
      await expect(api.editReviewNote(owner, note.id, '新内容', note.text)).rejects.toMatchObject(invalid)
    }
    fetcher.mockResolvedValueOnce(json({ ok: false }))
    await expect(api.deleteReviewNote(owner, note.id, note.text)).rejects.toMatchObject(invalid)
  })

  it.each(['cookie', 'bearer'])('isolates guest requests from %s authentication and sends the invite only as a header', async mode => {
    const api = new PlatformApi(origin, mode === 'bearer' ? 'private-user-credential' : undefined)
    if (mode === 'cookie') {
      const user = { id: 'user-1', email: 'owner@example.test', name: 'Owner' }
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ user, csrfToken: 'private-csrf' })))
      await api.me()
    }
    const pin = { x: 1, y: 0, width: 0, height: 0 }
    const guestNote = { ...note, region: pin, author: '访客 · 甲' }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ file, notes: [note], permission: 'comment' }))
      .mockResolvedValueOnce(content())
      .mockResolvedValueOnce(json({ note: guestNote }, 201))
    vi.stubGlobal('fetch', fetcher)

    expect(await api.getAttachmentReview(guest)).toEqual({ file, notes: [note], permission: 'comment', invites: [] })
    expect(await api.reviewContent(guest)).toMatchObject({ type: file.mediaType, size: file.size })
    const input = { text: note.text, author: '甲', region: pin }
    expect(await api.addReviewNote(guest, input)).toEqual(guestNote)

    const url = origin + '/api/v1/attachment-reviews'
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([url + '/view', url + '/content?preview=1', url + '/notes'])
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' })
      const headers = new Headers(init?.headers)
      expect(headers.get('X-Share-View-Token')).toBe(guest.token)
      expect(headers.get('X-ForkSelf-Client')).toBe(guest.clientId)
      expect(headers.has('Authorization')).toBe(false)
      expect(headers.has('X-CSRF-Token')).toBe(false)
      expect(headers.has('X-ForkSelf-Expected-Actor')).toBe(false)
    }
    const post = fetcher.mock.calls[2][1]
    expect(post?.headers).toMatchObject({
      'Content-Type': 'application/json', 'X-ForkSelf-Request': '1', 'Idempotency-Key': expect.stringMatching(/^[a-f0-9]{32}$/),
    })
    expect(JSON.parse(String(post?.body))).toEqual(input)
  })

  it('reuses the page ID on polls, files and notes, with a fresh ID on another page', async () => {
    const api = new PlatformApi(origin)
    const next = newReviewGuest(guest.token)
    expect(next.clientId).toMatch(/^[0-9a-f]{32}$/)
    expect(next.clientId).not.toBe(guest.clientId)
    const view = { file, notes: [], permission: 'comment' }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json(view))
      .mockResolvedValueOnce(json(view))
      .mockResolvedValueOnce(content())
      .mockResolvedValueOnce(json({ note }, 201))
      .mockResolvedValueOnce(json(view))
    vi.stubGlobal('fetch', fetcher)
    await api.getAttachmentReview(guest)
    await api.getAttachmentReview(guest)
    await api.reviewContent(guest)
    await api.addReviewNote(guest, { text: note.text, author: '甲' })
    await api.getAttachmentReview(next)
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-ForkSelf-Client')))
      .toEqual([guest.clientId, guest.clientId, guest.clientId, guest.clientId, next.clientId])
  })

  it('requires a signed-in account for project views and authenticates writes without a supplied author', async () => {
    const api = new PlatformApi(origin)
    const user = { id: 'user-1', email: 'member@example.test', name: '项目成员' }
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    await expect(api.getAttachmentReview(member)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    await expect(new PlatformApi(origin, 'legacy').reviewContent(member)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
    const view = { file, notes: [], permission: 'comment' }
    for (const response of [
      json({ user, csrfToken: 'private-csrf' }), json(view), content(), json({ note: { ...note, author: user.name } }, 201),
    ]) {
      response.headers.set('X-ForkSelf-Actor-Id', user.id)
      fetcher.mockResolvedValueOnce(response)
    }
    await api.me()
    await api.getAttachmentReview(member)
    await api.reviewContent(member)
    expect(await api.addReviewNote(member, { text: note.text, author: '覆盖作者' })).toMatchObject({ author: user.name })
    for (const [url, init] of fetcher.mock.calls.slice(1)) {
      expect(url).not.toContain(member.token)
      expect(init).toMatchObject({ credentials: 'include', headers: {
        'X-Share-View-Token': member.token, 'X-ForkSelf-Client': member.clientId, 'X-ForkSelf-Expected-Actor': user.id,
      } })
    }
    const post = fetcher.mock.calls[3][1]
    expect(post?.headers).toMatchObject({ 'X-CSRF-Token': 'private-csrf', 'X-ForkSelf-Request': '1' })
    expect(JSON.parse(String(post?.body))).toEqual({ text: note.text })
  })

  it('creates permanent project snapshots for selected members and checks the returned access policy', async () => {
    const api = new PlatformApi(origin)
    const settings = {
      scope: 'project', permission: 'view', contentMode: 'snapshot', audience: 'members', maxViews: 1,
    } as const
    const input: ReviewInviteInput = { ...settings, memberIds: ['b', 'a'], expiresInHours: 0 }
    const projectInvite = { ...settings, memberIds: ['a', 'b'], id: 'ari_2', viewCount: 0 }
    const result = { invite: projectInvite, token: member.token }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(result, 201))
    vi.stubGlobal('fetch', fetcher)
    expect(await api.createReviewInvite(owner, input)).toEqual(result)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual(input)
    for (const altered of [
      { ...result, token: guest.token },
      ...[{ memberIds: ['a', 'c'] }, { maxViews: 2 }, { contentMode: 'live' }, { viewCount: 2 }, { expiresAt: invite.expiresAt }]
        .map(change => ({ ...result, invite: { ...projectInvite, ...change } })),
    ]) {
      fetcher.mockResolvedValueOnce(json(altered, 201))
      await expect(api.createReviewInvite(owner, input)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
  })

  it('requests the ZIP index for either viewer and rejects raw ZIP bytes in place of the index', async () => {
    const api = new PlatformApi(origin)
    const indexType = 'application/vnd.forkself.zip-index+json'
    const index = () => new Response('{"entries":[]}', { headers: { 'Content-Type': indexType } })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(index())
      .mockResolvedValueOnce(index())
      .mockResolvedValueOnce(new Response('raw', { headers: { 'Content-Type': 'application/zip' } }))
    vi.stubGlobal('fetch', fetcher)
    expect(await api.reviewContent(owner, undefined, 'archive')).toMatchObject({ type: indexType })
    expect(await api.reviewContent(guest, undefined, 'archive')).toMatchObject({ type: indexType })
    expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: 'include', headers: { Accept: indexType } })
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      credentials: 'omit', headers: { Accept: indexType, 'X-Share-View-Token': guest.token },
    })
    await expect(api.reviewContent(guest, undefined, 'archive')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('reads Office bytes using only the scoped review credential', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('PK', { headers: { 'Content-Type': 'application/zip' } }))
    vi.stubGlobal('fetch', fetcher)
    expect((await api.reviewContent(guest, undefined, 'office')).type).toBe('application/zip')
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(origin + '/api/v1/attachment-reviews/content', expect.objectContaining({
      credentials: 'omit', headers: expect.objectContaining({ 'X-Share-View-Token': guest.token }),
    }))
  })

  it('reports a revoked link as an API error instead of treating the error body as a file', async () => {
    const api = new PlatformApi(origin)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: { code: 'SHARE_EXPIRED', message: '邀请已撤销' } }, 410)))
    await expect(api.reviewContent(guest)).rejects.toMatchObject({ status: 410, code: 'SHARE_EXPIRED', message: '邀请已撤销' })
  })

  it('blocks malformed paths, invitations, names, text, or anchors before issuing a request', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(api.getAttachmentReview({ ...owner, assetId: '..' })).rejects.toThrow(ReviewContractError)
    await expect(api.getAttachmentReview(newReviewGuest('arvtok_invalid'))).rejects.toThrow(ReviewContractError)
    await expect(api.getAttachmentReview({ ...guest, clientId: 'bad' })).rejects.toThrow(ReviewContractError)
    const restricted = { scope: 'project', audience: 'members' } as const
    const invalid: Partial<ReviewInviteInput>[] = [
      { expiresInHours: 8 as 24 }, { maxViews: 0 }, { maxViews: 1_000_001 }, { maxViews: 1.5 },
      { contentMode: 'snapshot' }, { memberIds: ['u'] }, { audience: 'members', memberIds: ['u'] },
      restricted, { ...restricted, memberIds: ['a', 'a'] },
      { ...restricted, memberIds: Array.from({ length: 257 }, (_, i) => 'u' + i) },
    ]
    for (const settings of invalid) {
      await expect(api.createReviewInvite(owner, { ...policy, expiresInHours: 24, ...settings })).rejects.toThrow(ReviewContractError)
    }
    for (const author of [undefined, '  ', '甲\n乙', '访'.repeat(41)]) {
      await expect(api.addReviewNote(guest, { text: '意见', author })).rejects.toThrow(ReviewContractError)
    }
    for (const input of [
      { text: '  ' }, { text: '👍'.repeat(2001) }, { quote: '文'.repeat(501) }, { region: { ...region, x: NaN } },
      { region: { ...region, x: -0.1 } }, { region: { ...region, y: 0.8 } }, { region: { ...region, height: 0 } },
      { region, quote: '原文' },
    ]) await expect(api.addReviewNote(owner, { text: '意见', ...input })).rejects.toThrow(ReviewContractError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects malformed or mismatched owner and guest responses', async () => {
    const api = new PlatformApi(origin)
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json({ file: { ...file, assetId: 'other' }, notes: [], invites: [] }))
      .mockResolvedValueOnce(json({ file, notes: [note, note], permission: 'view' }))
      .mockResolvedValueOnce(json({ file, notes: [], permission: 'admin' }))
      .mockResolvedValueOnce(json({ note: { ...note, createdAt: 'not a date' } }))
      .mockResolvedValueOnce(json({ note }))
      .mockResolvedValueOnce(json({ invite, token: guest.token }))
      .mockResolvedValueOnce(json({ revoked: false })))
    const error = { code: 'INVALID_RESPONSE' }
    await expect(api.getAttachmentReview(owner)).rejects.toMatchObject(error)
    await expect(api.getAttachmentReview(guest)).rejects.toMatchObject(error)
    await expect(api.getAttachmentReview(guest)).rejects.toMatchObject(error)
    await expect(api.addReviewNote(owner, { text: '意见' })).rejects.toMatchObject(error)
    await expect(api.resolveReviewNote(owner, note.id, true)).rejects.toMatchObject(error)
    await expect(api.createReviewInvite(owner, { ...policy, permission: 'view', expiresInHours: 24 })).rejects.toMatchObject(error)
    await expect(api.revokeReviewInvite(owner, invite.id)).rejects.toMatchObject(error)
  })
})
