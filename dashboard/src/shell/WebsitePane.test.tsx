import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from '@/api'
import type { ReviewCitation } from '@/review-citation'
import { createWebsiteResource, type Pane } from '@/workspace-state'
import { WorkspacePaneContent, type WorkspacePaneContextProps } from './WorkspacePaneContent'

const url = 'https://site.example.test/report?token=private#part'
const session = { id: 'session_1', ownerId: 'owner', projectId: 'project_1' }
const file = { assetId: 'asset_1', name: '截图.png', previewable: true, mediaType: 'image/png', size: 128 }
const note = { id: 'note_1', text: '移到左侧', author: 'Owner', createdAt: '2026-12-08T00:00:00Z', resolved: false }

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})
afterEach(() => vi.restoreAllMocks())

function setup() {
  const api = new PlatformApi('https://controller.example.test')
  const resource = createWebsiteResource(session.id, api.identityKey, url)
  const pane: Pane = { type: 'pane', id: 'pane', resource }
  const setReviewDrafts = vi.fn()
  const ctx = {
    api, identityKey: api.identityKey, section: 'workspace', activeUser: { id: session.ownerId },
    allSessions: [session], projects: [{ id: session.projectId, myRole: 'editor' }],
    sessionViewSharedProps: { setReviewDrafts }, toast: { success: vi.fn() },
  } as unknown as WorkspacePaneContextProps
  const props = { ctx, pane, tabActive: true, actions: <button>关闭面板</button>, dragHandle: <button>移动面板</button> }
  return { api, setReviewDrafts, props }
}

it('does not load inactive or restored pages and rejects lost session or project access', () => {
  const { api, props } = setup()
  const view = render(<WorkspacePaneContent {...props} tabActive={false} />)
  expect(document.querySelector('iframe')).toBeNull()
  view.rerender(<WorkspacePaneContent {...props} pane={structuredClone(props.pane)} />)
  expect(screen.getByLabelText('入口网址')).toBeTruthy()
  expect(document.querySelector('iframe')).toBeNull()
  for (const changes of [
    { activeUser: { id: 'other' } }, { allSessions: [] }, { projects: [] },
    { projects: [{ id: session.projectId, myRole: 'viewer' }] },
    { allSessions: [{ ...session, sharedAccess: { permission: 'write' } }] },
    { allSessions: [{ ...session, residentScope: 'system' }] },
    { allSessions: [{ ...session, archivedAt: note.createdAt }] },
  ]) {
    view.rerender(<WorkspacePaneContent {...props} ctx={{ ...props.ctx, ...changes } as WorkspacePaneContextProps} />)
    expect(screen.getByText('关闭面板')).toBeTruthy()
    expect(document.querySelector('iframe, input')).toBeNull()
  }
  view.rerender(<WorkspacePaneContent {...props} />)
  expect(screen.getByTitle('网页实时预览').getAttribute('src')).toBe(url)
  vi.spyOn(api, 'identityKey', 'get').mockReturnValue('other:2')
  view.rerender(<WorkspacePaneContent {...props} ctx={{ ...props.ctx, identityKey: api.identityKey }} />)
  expect(screen.getByLabelText('入口网址')).toBeTruthy()
  expect(document.querySelector('iframe')).toBeNull()
})

it('reviews a private still in place, cites it in the original session and returns to the same iframe', async () => {
  const { api, props, setReviewDrafts } = setup()
  vi.spyOn(api, 'assets').mockResolvedValue({
    limits: { maxAssetBytes: 10000, maxConfigurationBytes: 1, maxAccountBytes: 10000, maxAssets: 100, maxConfigurations: 1 },
    assets: [{ ...file, id: file.assetId, sessionId: session.id, projectId: session.projectId,
      createdAt: note.createdAt, updatedAt: note.createdAt, version: 1 }],
  })
  vi.spyOn(api, 'getSessionAttachment').mockRejectedValue(new ApiError('未在会话中发送', 404))
  const get = vi.spyOn(api, 'getAttachmentReview').mockResolvedValue({ file, notes: [note], invites: [], permission: 'view' })
  render(<WorkspacePaneContent {...props} />)
  const frame = screen.getByTitle('网页实时预览')
  expect(screen.getByText('移动面板')).toBeTruthy()
  expect(get).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '本会话图片' }))
  fireEvent.click(await screen.findByText(file.name))
  expect((await screen.findByAltText(file.name)).getAttribute('src')).toContain('/review/content?preview=1')
  expect(get).toHaveBeenCalledWith({ sessionId: session.id, assetId: file.assetId }, expect.any(AbortSignal))
  expect(frame.closest('.website-pane-live')?.hasAttribute('inert')).toBe(true)
  expect(screen.getByText('关闭面板')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /标注列表/ }))
  fireEvent.click(screen.getByRole('button', { name: '引用到会话' }))
  const update = setReviewDrafts.mock.lastCall![0] as (state: Record<string, ReviewCitation[]>) => Record<string, ReviewCitation[]>
  expect(update({})).toEqual({ [session.id]: [{ file, note, number: 1, includeOriginal: true }] })
  fireEvent.click(screen.getByRole('button', { name: '返回网页' }))
  expect(screen.getByTitle('网页实时预览')).toBe(frame)
  expect(frame.closest('.website-pane-live')?.hasAttribute('inert')).toBe(false)
  expect(screen.queryByAltText(file.name)).toBeNull()
})
