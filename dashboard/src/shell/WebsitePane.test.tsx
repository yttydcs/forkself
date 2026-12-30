import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from '@/api'
import { DraftSlotContext, previewDraftKey } from '@/preview-drafts'
import type { PreviewSession } from '@/preview-session-contract'
import type { ReviewCitation } from '@/review-citation'
import { createPreviewSessionResource, createWebsiteResource, createWorkspaceState, panesOf, type Pane, type WorkspaceState } from '@/workspace-state'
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

it('renders URL Preview Sessions immediately without an Agent Session, keeps the iframe alive across sibling session switches, and cites to the active sibling session', async () => {
  const api = new PlatformApi('https://controller.example.test')
  const urlSession: PreviewSession = {
    id: 'psess_0123456789abcdef0123456789abcdef',
    scope: 'project',
    ownerId: session.ownerId,
    projectId: session.projectId,
    sourceKind: 'url',
    title: 'SIT 控制台',
    url: 'https://sit.example.test/dashboard',
    createdAt: note.createdAt,
    updatedAt: note.createdAt,
  }
  const savedResource = createPreviewSessionResource(urlSession.id)
  const previewPane: Pane = { type: 'pane', id: '0123456789abcdef0123456789abcdef', resource: savedResource }
  let workspace: WorkspaceState = {
    ...createWorkspaceState(),
    tabs: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', root: previewPane, focusedPaneId: previewPane.id }],
    activeTabId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  }
  const setWorkspace = vi.fn((updater: WorkspaceState | ((prev: WorkspaceState) => WorkspaceState)) => {
    workspace = typeof updater === 'function' ? updater(workspace) : updater
  })
  const setReviewDrafts = vi.fn()
  const sessionA = { ...session, id: 'session_a', title: '第一轮迭代', updatedAt: '2026-12-29T10:00:00Z' }
  const sessionB = { ...session, id: 'session_b', title: '第二轮迭代', updatedAt: '2026-12-30T10:00:00Z' }
  const sessionC = { ...session, id: 'session_c', title: '跨屏第三轮对话', updatedAt: '2026-12-30T11:00:00Z' }
  const drafts = new Map()
  const renderWithDraftSlot = (paneArg: Pane, tabPanesArg: Pane[], ctxArg: WorkspacePaneContextProps) => {
    const key = previewDraftKey(paneArg)!
    return (
      <DraftSlotContext.Provider key={key} value={{ key, drafts }}>
        <WorkspacePaneContent ctx={ctxArg} pane={paneArg} tabPanes={tabPanesArg} tabActive />
      </DraftSlotContext.Provider>
    )
  }
  const baseCtx = {
    api,
    identityKey: api.identityKey,
    section: 'workspace',
    activeUser: { id: session.ownerId },
    allSessions: [],
    previewSessions: [urlSession],
    previewSessionsLoaded: true,
    projects: [{ id: session.projectId, myRole: 'editor' }],
    setWorkspace,
    sessionViewSharedProps: { setReviewDrafts },
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  } as unknown as WorkspacePaneContextProps

  // 1. Standalone open with 0 sessions: webpage iframe renders right away + shows split-chat action.
  const view = render(renderWithDraftSlot(previewPane, [previewPane], baseCtx))
  const liveFrame = screen.getByTitle('网页实时预览')
  expect(liveFrame.getAttribute('src')).toBe(urlSession.url)
  expect(screen.getByRole('heading').textContent).toBe('SIT 控制台')
  fireEvent.click(screen.getByRole('button', { name: '分屏对话' }))
  expect(setWorkspace).toHaveBeenCalledTimes(1)
  expect(panesOf(workspace.tabs[0].root).map(p => p.resource.kind)).toEqual(['new', 'preview-session'])

  // 2. Sibling session A in the same split tab automatically binds without reloading the iframe.
  const paneA: Pane = { type: 'pane', id: '11111111111111111111111111111111', resource: { kind: 'session', sessionId: sessionA.id } }
  view.rerender(
    renderWithDraftSlot(
      previewPane,
      [paneA, previewPane],
      { ...baseCtx, allSessions: [sessionA, sessionB, sessionC] } as unknown as WorkspacePaneContextProps,
    ),
  )
  expect(screen.getByTitle('网页实时预览')).toBe(liveFrame)
  expect(screen.queryByRole('button', { name: '分屏对话' })).toBeNull()
  expect(screen.getByText('第一轮迭代')).toBeTruthy()

  // 3. Switching sibling session to B keeps the exact same iframe and cites annotations into session B.
  vi.spyOn(api, 'assets').mockResolvedValue({
    limits: { maxAssetBytes: 10000, maxConfigurationBytes: 1, maxAccountBytes: 10000, maxAssets: 100, maxConfigurations: 1 },
    assets: [{ ...file, id: file.assetId, sessionId: sessionB.id, projectId: session.projectId, createdAt: note.createdAt, updatedAt: note.createdAt, version: 1 }],
  })
  vi.spyOn(api, 'getSessionAttachment').mockRejectedValue(new ApiError('未发送', 404))
  vi.spyOn(api, 'getAttachmentReview').mockResolvedValue({ file, notes: [note], invites: [], permission: 'view' })

  const paneB: Pane = { type: 'pane', id: '22222222222222222222222222222222', resource: { kind: 'session', sessionId: sessionB.id } }
  view.rerender(
    renderWithDraftSlot(
      previewPane,
      [paneB, previewPane],
      { ...baseCtx, allSessions: [sessionA, sessionB, sessionC] } as unknown as WorkspacePaneContextProps,
    ),
  )
  expect(screen.getByTitle('网页实时预览')).toBe(liveFrame)
  expect(screen.getByText('第二轮迭代')).toBeTruthy()

  // 3b. In a 3-pane split (A | B | Preview), Preview automatically binds the immediately adjacent sibling B rather than A.
  view.rerender(
    renderWithDraftSlot(
      previewPane,
      [paneA, paneB, previewPane],
      { ...baseCtx, allSessions: [sessionA, sessionB, sessionC] } as unknown as WorkspacePaneContextProps,
    ),
  )
  expect(screen.getByTitle('网页实时预览')).toBe(liveFrame)
  expect(screen.getByText('第二轮迭代')).toBeTruthy()

  // 3c. Explicitly choosing non-sibling sessionC via target menu keeps the exact same iframe (even under DraftSlotContext.Provider!) and binds sessionC.
  const pinnedPaneC: Pane = {
    ...previewPane,
    resource: { ...savedResource, sessionId: sessionC.id },
  }
  view.rerender(
    renderWithDraftSlot(
      pinnedPaneC,
      [paneB, pinnedPaneC],
      { ...baseCtx, allSessions: [sessionA, sessionB, sessionC] } as unknown as WorkspacePaneContextProps,
    ),
  )
  expect(screen.getByTitle('网页实时预览')).toBe(liveFrame)
  expect(screen.getByText('跨屏第三轮对话')).toBeTruthy()

  // Switch back to unpinned previewPane beside paneB to verify annotation citation to sessionB
  view.rerender(
    renderWithDraftSlot(
      previewPane,
      [paneB, previewPane],
      { ...baseCtx, allSessions: [sessionA, sessionB, sessionC] } as unknown as WorkspacePaneContextProps,
    ),
  )

  fireEvent.click(screen.getByRole('button', { name: '本会话图片' }))
  fireEvent.click(await screen.findByText(file.name))
  fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
  fireEvent.click(screen.getByRole('button', { name: '引用到会话' }))
  const update = setReviewDrafts.mock.lastCall![0] as (state: Record<string, ReviewCitation[]>) => Record<string, ReviewCitation[]>
  expect(update({})).toEqual({ [sessionB.id]: [{ file, note, number: 1, includeOriginal: true }] })
})

it('renders Image and Workspace-File Preview Sessions standalone and upgrades to full annotation citation when split beside an Agent Session', async () => {
  const api = new PlatformApi('https://controller.example.test')
  const imgSession: PreviewSession = {
    id: 'psess_fedcba9876543210fedcba9876543210',
    scope: 'project',
    ownerId: session.ownerId,
    projectId: session.projectId,
    sourceKind: 'asset',
    title: '首页视觉稿.png',
    assetId: file.assetId,
    assetName: file.name,
    assetMediaType: file.mediaType,
    assetSize: file.size,
    assetPreviewable: true,
    createdAt: note.createdAt,
    updatedAt: note.createdAt,
  }
  const imgResource = createPreviewSessionResource(imgSession.id)
  const imgPane: Pane = { type: 'pane', id: '33333333333333333333333333333333', resource: imgResource }
  const setReviewDrafts = vi.fn()
  const sessionA = { ...session, id: 'session_img_a', title: '视觉走查对话', updatedAt: '2026-12-30T11:00:00Z' }

  const baseCtx = {
    api,
    identityKey: api.identityKey,
    section: 'workspace',
    activeUser: { id: session.ownerId },
    allSessions: [],
    previewSessions: [imgSession],
    previewSessionsLoaded: true,
    projects: [{ id: session.projectId, myRole: 'editor' }],
    setWorkspace: vi.fn(),
    sessionViewSharedProps: { setReviewDrafts },
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  } as unknown as WorkspacePaneContextProps

  // 1. Standalone Image Session renders immediately via /api/v1/preview-sessions/{id}/content?preview=1
  const view = render(<WorkspacePaneContent ctx={baseCtx} pane={imgPane} tabPanes={[imgPane]} tabActive />)
  const standaloneImg = await screen.findByAltText(file.name)
  expect(standaloneImg.getAttribute('src')).toBe(`https://controller.example.test/api/v1/preview-sessions/${imgSession.id}/content?preview=1&v=${file.assetId}`)
  expect(screen.getByRole('button', { name: '分屏对话' })).toBeTruthy()

  // 2. When placed in split screen beside sessionA, upgrades to ReviewableAttachment with includeOriginal citation!
  vi.spyOn(api, 'getSessionAttachment').mockRejectedValue(new ApiError('未在会话中发送', 404))
  vi.spyOn(api, 'getAttachmentReview').mockResolvedValue({ file, notes: [note], invites: [], permission: 'view' })
  const chatPane: Pane = { type: 'pane', id: '44444444444444444444444444444444', resource: { kind: 'session', sessionId: sessionA.id } }
  view.rerender(
    <WorkspacePaneContent
      ctx={{ ...baseCtx, allSessions: [sessionA] } as unknown as WorkspacePaneContextProps}
      pane={imgPane}
      tabPanes={[chatPane, imgPane]}
      tabActive
    />,
  )
  const boundImg = await screen.findByAltText(file.name)
  await waitFor(() => expect(boundImg.getAttribute('src')).toContain(`/sessions/${sessionA.id}/attachments/${file.assetId}/review/content?preview=1`))
  fireEvent.click(await screen.findByRole('button', { name: /标注列表/ }))
  fireEvent.click(screen.getByRole('button', { name: '引用到会话' }))
  const update = setReviewDrafts.mock.lastCall![0] as (state: Record<string, ReviewCitation[]>) => Record<string, ReviewCitation[]>
  expect(update({})).toEqual({ [sessionA.id]: [{ file, note, number: 1, includeOriginal: true }] })

  // 3. Once the message has been sent in sessionA (lastSequence advances and getSessionAttachment succeeds),
  // subsequent citations in the same open split pane omit includeOriginal so the original file is not re-uploaded!
  vi.spyOn(api, 'getSessionAttachment').mockResolvedValue({ file, previewUrl: '/preview' } as never)
  view.rerender(
    <WorkspacePaneContent
      ctx={{ ...baseCtx, allSessions: [{ ...sessionA, lastSequence: 2 }] } as unknown as WorkspacePaneContextProps}
      pane={imgPane}
      tabPanes={[chatPane, imgPane]}
      tabActive
    />,
  )
  await waitFor(() => {
    fireEvent.click(screen.getByRole('button', { name: '引用到会话' }))
    const nextUpdate = setReviewDrafts.mock.lastCall![0] as (state: Record<string, ReviewCitation[]>) => Record<string, ReviewCitation[]>
    expect(nextUpdate({})).toEqual({ [sessionA.id]: [{ file, note, number: 1 }] })
  })
})
