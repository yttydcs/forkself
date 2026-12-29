import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ReviewContractError } from './attachment-review-contract'

const origin = 'https://controller.example.test'
const session = 'ses_1'
const input = { quote: '  第一行\n第二行  ', text: '请补充数据来源' }
const note = {
  ...input, id: 'arn_1', sequence: 7, author: '用户', resolved: false, canEdit: true, createdAt: '2026-12-23T07:00:00Z',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'X-ForkSelf-Actor-Id': 'user-1' },
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('assistant reply review API', () => {
  it('uses authenticated owner requests, preserving the selected excerpt and matching the original body on changes', async () => {
    const api = new PlatformApi(origin)
    const edited = { ...note, text: '请注明统计年份' }
    const done = { ...edited, resolved: true }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ user: { id: 'user-1', name: '用户', email: 'user@example.test' }, csrfToken: 'test-csrf' }))
      .mockResolvedValueOnce(json({ notes: [note] }))
      .mockResolvedValueOnce(json({ note }, 201))
      .mockResolvedValueOnce(json({ note: edited }))
      .mockResolvedValueOnce(json({ note: done }))
      .mockResolvedValueOnce(json({ note: edited }))
      .mockResolvedValueOnce(json({ ok: true }))
    vi.stubGlobal('fetch', fetcher)
    await api.me()
    expect(await api.replyNotes(session)).toEqual([note])
    const create = { ...input, author: '自定义作者', text: ' ' + input.text + ' ' }
    expect(await api.createReplyNote(session, 7, create)).toEqual(note)
    expect(await api.editReplyNote(session, 7, note.id, edited.text, input.text)).toEqual(edited)
    expect(await api.resolveReplyNote(session, 7, note.id, true)).toEqual(done)
    expect(await api.resolveReplyNote(session, 7, note.id, false)).toEqual(edited)
    await api.deleteReplyNote(session, 7, note.id, edited.text)
    const url = origin + '/api/v1/sessions/ses_1/reply-reviews'
    const path = url + '/7/notes/arn_1'
    const calls = fetcher.mock.calls.slice(1)
    expect(calls.map(([url]) => url)).toEqual([
      url, url + '/7/notes', path + '/edit', path + '/resolve', path + '/resolve', path + '/delete',
    ])
    expect(calls[0][1]).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' })
    for (const [, init] of calls.slice(1)) {
      expect(init).toMatchObject({ method: 'POST', credentials: 'include', headers: {
        'X-ForkSelf-Expected-Actor': 'user-1', 'X-CSRF-Token': 'test-csrf', 'Idempotency-Key': expect.any(String),
      } })
    }
    expect(calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      input, { text: edited.text, expectedText: input.text }, { resolved: true }, { resolved: false }, { expectedText: edited.text },
    ])
  })

  it('keeps owner notes out of shared views and legacy connections and forwards cancellation', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const request = new AbortController()
    request.abort()
    await expect(api.replyNotes(session, request.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(api.createReplyNote(session, 7, input, request.signal)).rejects.toMatchObject({ name: 'AbortError' })
    vi.spyOn(api, 'getShareViewToken').mockReturnValue('view-token')
    await expect(api.replyNotes(session)).rejects.toMatchObject({ code: 'SHARE_READ_ONLY' })
    await expect(api.deleteReplyNote(session, 7, note.id, note.text)).rejects.toMatchObject({ code: 'SHARE_READ_ONLY' })
    await expect(new PlatformApi(origin, 'legacy').replyNotes(session)).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects invalid paths and input before sending a request', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(api.replyNotes('..')).rejects.toThrow(ReviewContractError)
    for (const sequence of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(api.createReplyNote(session, sequence, input)).rejects.toThrow(ReviewContractError)
    }
    for (const quote of ['', ' \n', 'a\0b', '📌'.repeat(501)]) {
      await expect(api.createReplyNote(session, 7, { ...input, quote })).rejects.toThrow(ReviewContractError)
    }
    await expect(api.editReplyNote(session, 7, '../a', '正文', input.text)).rejects.toThrow(ReviewContractError)
    await expect(api.editReplyNote(session, 7, note.id, '字'.repeat(2001), input.text)).rejects.toThrow(ReviewContractError)
    await expect(api.resolveReplyNote(session, 7, note.id, 1 as unknown as boolean)).rejects.toThrow(ReviewContractError)
    await expect(api.deleteReplyNote(session, 7, note.id, '')).rejects.toThrow(ReviewContractError)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects duplicate, unanchored or mismatched notes and unconfirmed deletion', async () => {
    const api = new PlatformApi(origin)
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const invalid = { code: 'INVALID_RESPONSE' }
    for (const notes of [[note, note], [{ ...note, sequence: 0 }], [{ ...note, quote: ' ' }],
      [{ ...note, region: { x: 0, y: 0, width: 0, height: 0 } }]]) {
      fetcher.mockResolvedValueOnce(json({ notes }))
      await expect(api.replyNotes(session)).rejects.toMatchObject(invalid)
    }
    for (const change of [{ sequence: 8 }, { quote: '另一处原文' }, { text: '意外内容' }]) {
      fetcher.mockResolvedValueOnce(json({ note: { ...note, ...change } }))
      await expect(api.createReplyNote(session, 7, input)).rejects.toMatchObject(invalid)
    }
    fetcher.mockResolvedValueOnce(json({ note: { ...note, id: 'other' } }))
    await expect(api.editReplyNote(session, 7, note.id, input.text, '之前的意见')).rejects.toMatchObject(invalid)
    fetcher.mockResolvedValueOnce(json({ note }))
    await expect(api.resolveReplyNote(session, 7, note.id, true)).rejects.toMatchObject(invalid)
    fetcher.mockResolvedValueOnce(json({ ok: false }))
    await expect(api.deleteReplyNote(session, 7, note.id, input.text)).rejects.toMatchObject(invalid)
  })
})
