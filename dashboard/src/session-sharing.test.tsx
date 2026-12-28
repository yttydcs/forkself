import { StrictMode } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi, publicShareAttachmentUrl, sessionAttachmentUrl } from './api'
import { Conversation } from './conversation'
import { NewConversationPage } from './new-conversation'
import { PublicShareView } from './public-share-view'
import { SHARE_READING_POSITION_KEY, SessionPresenceBar, setShareReadingPosition, useSessionPresence } from './session-presence'
import { SessionShareModal } from './session-share-modal'
import type { Machine, PresenceViewer, ProjectDetail, PublicShareOpenResult, Session, SessionEvent, SessionShare } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }

const baseSession: Session = {
  id: 'sess_1',
  ownerId: 'user_owner',
  ownerName: 'Alice',
  projectId: 'proj_1',
  machineId: 'mach_1',
  harnessId: 'codex',
  cwd: '/srv/app',
  title: '线上排障会话',
  status: 'idle',
  capabilities,
  createdAt: '2026-12-03T10:00:00Z',
  updatedAt: '2026-12-03T10:05:00Z',
}

const sampleEvents: SessionEvent[] = [
  {
    eventId: 'ev_1',
    sessionId: 'sess_1',
    sequence: 1,
    type: 'user_message',
    text: '排查数据库连接超时',
    data: { senderName: 'Bob', senderUserId: 'user_bob' },
    createdAt: '2026-12-03T10:01:00Z',
  },
  {
    eventId: 'ev_2',
    sessionId: 'sess_1',
    sequence: 2,
    type: 'assistant_message',
    text: '已定位连接池耗尽问题。',
    createdAt: '2026-12-03T10:02:00Z',
  },
]

const sampleProjectDetail: ProjectDetail = {
  project: {
    id: 'proj_1',
    name: '核心平台',
    ownerId: 'user_owner',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    myRole: 'owner',
  },
  members: [
    { user: { id: 'user_owner', name: 'Alice', email: 'alice@example.com' }, role: 'owner', joinedAt: '2026-12-01T00:00:00Z' },
    { user: { id: 'user_bob', name: 'Bob', email: 'bob@example.com' }, role: 'editor', joinedAt: '2026-12-02T00:00:00Z' },
    { user: { id: 'user_carol', name: 'Carol', email: 'carol@example.com' }, role: 'viewer', joinedAt: '2026-12-02T00:00:00Z' },
  ],
  locations: [],
  invitations: [],
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.removeItem(SHARE_READING_POSITION_KEY)
  setShareReadingPosition(true)
})

describe('SessionPresenceBar', () => {
  function makeViewer(index: number, overrides: Partial<PresenceViewer> = {}): PresenceViewer {
    return {
      key: `viewer_${index}`,
      userId: `user_${index}`,
      name: `成员 ${index}`,
      role: index === 1 ? 'owner' : index === 2 ? 'write' : 'read',
      lastSeenAt: '2026-12-03T10:05:00Z',
      ...overrides,
    }
  }

  it('caps avatar stack at 6 with +X overflow pill, opens detailed viewer popover on click, and uses zero native title attributes', () => {
    const viewers: PresenceViewer[] = [
      makeViewer(1, { name: 'Alice', role: 'owner' }),
      makeViewer(2, { name: 'Bob', role: 'write' }),
      makeViewer(3, { name: 'Carol', role: 'read' }),
      makeViewer(4, { name: 'Dave', role: 'read' }),
      makeViewer(5, { name: 'Eve', role: 'read' }),
      makeViewer(6, { name: 'Frank', role: 'read' }),
      makeViewer(7, { key: 'visitor:vis_1', userId: undefined, name: '访客 · 1A2B', isAnonymous: true, role: 'read' }),
      makeViewer(8, { key: 'visitor:vis_2', userId: undefined, name: '访客 · 3C4D', isAnonymous: true, role: 'write' }),
    ]

    const view = render(<SessionPresenceBar viewers={viewers} currentUserId="user_1" />)
    expect(view.container.querySelectorAll('.session-presence-avatar')).toHaveLength(6)
    expect(view.container.querySelector('.session-presence-overflow')?.textContent).toBe('+2')
    expect(view.container.querySelector('[title]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '在线查看 8 人' }))
    const popover = screen.getByRole('dialog', { name: '在线查看者列表' })
    expect(popover.querySelector('[title]')).toBeNull()
    expect(within(popover).getByText('正在查看 8 人')).toBeTruthy()
    expect(within(popover).getByText('Alice（我）')).toBeTruthy()
    expect(within(popover).getByText('创建者')).toBeTruthy()
    expect(within(popover).getByText('协同可写')).toBeTruthy()
    expect(within(popover).getByText('匿名访客')).toBeTruthy()
    expect(within(popover).getByText('匿名访客 · 可写')).toBeTruthy()

    fireEvent.keyDown(popover, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '在线查看者列表' })).toBeNull()
  })

  it('omits +X overflow badge when there are 6 or fewer viewers', () => {
    const viewers = [makeViewer(1), makeViewer(2)]
    const view = render(<SessionPresenceBar viewers={viewers} />)
    expect(view.container.querySelectorAll('.session-presence-avatar')).toHaveLength(2)
    expect(view.container.querySelector('.session-presence-overflow')).toBeNull()
  })

  it('hides SessionPresenceBar when only the current user is online, renders once another viewer joins, and enforces circular trigger padding in CSS', async () => {
    const selfViewer = makeViewer(1, { key: 'user_1', userId: 'user_1', name: 'Alice', role: 'owner' })
    const otherViewer = makeViewer(2, { key: 'user_2', userId: 'user_2', name: 'Bob', role: 'write' })

    const view = render(<SessionPresenceBar viewers={[selfViewer]} currentUserId="user_1" />)
    expect(view.container.querySelector('.session-presence')).toBeNull()

    // Also hidden for solo anonymous visitor matched via selfViewerKey
    view.rerender(
      <SessionPresenceBar
        viewers={[makeViewer(3, { key: 'visitor:vis_self', userId: undefined, isAnonymous: true, name: '访客 · SELF' })]}
        selfViewerKey="visitor:vis_self"
      />,
    )
    expect(view.container.querySelector('.session-presence')).toBeNull()

    // Renders immediately when a second viewer joins
    view.rerender(<SessionPresenceBar viewers={[selfViewer, otherViewer]} currentUserId="user_1" />)
    expect(view.container.querySelector('.session-presence')).toBeTruthy()
    expect(view.container.querySelectorAll('.session-presence-avatar')).toHaveLength(2)

    // Opening popover and having other viewer leave closes popover and hides bar
    fireEvent.click(screen.getByRole('button', { name: '在线查看 2 人' }))
    expect(screen.getByRole('dialog', { name: '在线查看者列表' })).toBeTruthy()
    view.rerender(<SessionPresenceBar viewers={[selfViewer]} currentUserId="user_1" />)
    expect(screen.queryByRole('dialog', { name: '在线查看者列表' })).toBeNull()
    expect(view.container.querySelector('.session-presence')).toBeNull()
  })

  it('defaults reading-position switch to ON, sends focusSequence 0 immediately when toggled OFF, and avoids extra requests when scrolling solo', async () => {
    vi.useFakeTimers()
    const api = new PlatformApi('https://workspace.example', 'legacy-token')
    const presenceSpy = vi.spyOn(api, 'sessionPresence').mockResolvedValue({
      viewers: [{ key: 'user_1', userId: 'user_1', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:00Z' }],
    })

    const { rerender } = renderHook(
      ({ focusSequence, shareFocus }: { focusSequence: number; shareFocus: boolean }) =>
        useSessionPresence({ api, sessionId: 'sess_1', enabled: true, currentUserId: 'user_1', focusSequence, shareFocus }),
      { initialProps: { focusSequence: 2, shareFocus: true } },
    )

    await act(async () => {})
    expect(presenceSpy).toHaveBeenCalledTimes(1)
    expect(presenceSpy).toHaveBeenLastCalledWith('sess_1', expect.objectContaining({ focusSequence: 2 }), expect.anything())

    // Solo scroll triggers ZERO additional presence requests
    rerender({ focusSequence: 5, shareFocus: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(presenceSpy).toHaveBeenCalledTimes(1)

    // Toggling switch OFF immediately sends focusSequence: 0
    rerender({ focusSequence: 5, shareFocus: false })
    await act(async () => {})
    expect(presenceSpy).toHaveBeenCalledTimes(2)
    expect(presenceSpy).toHaveBeenLastCalledWith('sess_1', expect.objectContaining({ focusSequence: 0 }), expect.anything())

    // When another viewer joins and switch is re-enabled, scrolling throttles focus update at 800ms
    presenceSpy.mockResolvedValue({
      viewers: [
        { key: 'user_1', userId: 'user_1', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:05Z' },
        { key: 'user_2', userId: 'user_2', name: 'Bob', role: 'read', lastSeenAt: '2026-12-03T10:05:05Z', focusSequence: 1 },
      ],
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    const callsAfterJoin = presenceSpy.mock.calls.length
    rerender({ focusSequence: 5, shareFocus: true })
    await act(async () => {})
    expect(presenceSpy).toHaveBeenCalledTimes(callsAfterJoin + 1)
    expect(presenceSpy).toHaveBeenLastCalledWith('sess_1', expect.objectContaining({ focusSequence: 5 }), expect.anything())

    rerender({ focusSequence: 9, shareFocus: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(850) })
    expect(presenceSpy).toHaveBeenCalledTimes(callsAfterJoin + 2)
    expect(presenceSpy).toHaveBeenLastCalledWith('sess_1', expect.objectContaining({ focusSequence: 9 }), expect.anything())
  })

  it('shows reader focus in popover, jumps & highlights target [data-focus-seq] message on click, renders inline reader avatars, and toggles switch in PublicShareView', async () => {
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })

    const onShareFocusChange = vi.fn()
    const viewers: PresenceViewer[] = [
      { key: 'user_owner', userId: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:00Z', focusSequence: 2 },
      { key: 'user_bob', userId: 'user_bob', name: 'Bob', role: 'write', lastSeenAt: '2026-12-03T10:05:00Z', focusSequence: 1 },
    ]

    const view = render(
      <Conversation
        session={baseSession}
        currentUser={{ id: 'user_owner', name: 'Alice', email: 'alice@example.com' }}
        events={sampleEvents}
        eventError={null}
        busy={false}
        onAction={vi.fn()}
        onMachine={vi.fn()}
        viewers={viewers}
        shareFocus={true}
        onShareFocusChange={onShareFocusChange}
      />,
    )

    // Message #1 has data-focus-seq="1" and shows Bob's inline reader avatar cluster with zero native title attrs
    const msg1 = view.container.querySelector('[data-focus-seq="1"]') as HTMLElement
    expect(msg1).toBeTruthy()
    expect(within(msg1).getByLabelText('Bob 正在查看此处')).toBeTruthy()
    expect(msg1.querySelector('[title]')).toBeNull()

    // Message #2 has only Alice (self), so no inline reader avatar cluster is rendered on it
    const msg2 = view.container.querySelector('[data-focus-seq="2"]') as HTMLElement
    expect(msg2.querySelector('.message-presence-readers')).toBeNull()

    // Open popover -> verify switch defaults ON, Alice shows 最新内容, Bob shows 用户消息 and is jumpable
    fireEvent.click(screen.getByRole('button', { name: '在线查看 2 人' }))
    const popover = screen.getByRole('dialog', { name: '在线查看者列表' })
    const toggle = within(popover).getByRole('switch', { name: '展示位置' }) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    expect(within(popover).getByText('正在看最新内容')).toBeTruthy()
    expect(within(popover).getByText('正在看：用户消息')).toBeTruthy()
    expect(popover.querySelector('[title]')).toBeNull()

    fireEvent.click(toggle)
    expect(onShareFocusChange).toHaveBeenCalledWith(false)

    // Click Bob's row -> closes popover, scrolls msg1 into view, and applies jump highlight class
    fireEvent.click(within(popover).getByRole('button', { name: /跳转到 Bob 当前查看的位置/ }))
    expect(screen.queryByRole('dialog', { name: '在线查看者列表' })).toBeNull()
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
    expect(msg1.classList.contains('is-presence-jump-highlight')).toBe(true)

    view.unmount()

    // Also verify PublicShareView switch defaults ON and immediately sends focusSequence: 0 when turned OFF
    const api = new PlatformApi('https://workspace.example')
    vi.spyOn(api, 'openPublicShare').mockResolvedValue({
      share: {
        id: 'share_focus_1',
        sessionId: 'sess_1',
        ownerId: '',
        scope: 'public',
        permission: 'read',
        contentMode: 'live',
        permanent: true,
        unlimitedViews: true,
        viewCount: 1,
        createdAt: '2026-12-03T10:00:00Z',
      },
      session: { ...baseSession, machineId: '', cwd: '' },
      events: sampleEvents,
      nextSequence: 2,
      viewers: [
        { key: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:00Z', focusSequence: 1 },
        { key: 'visitor:vis_pub_1', name: '访客 · PUB1', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:00Z' },
      ],
      viewToken: 'vt_focus_1',
      me: { key: 'visitor:vis_pub_1', name: '访客 · PUB1', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:00Z' },
    })
    const pollSpy = vi.spyOn(api, 'pollPublicShare').mockResolvedValue({
      session: { ...baseSession, machineId: '', cwd: '' },
      events: [],
      nextSequence: 2,
      viewers: [
        { key: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:05Z', focusSequence: 1 },
        { key: 'visitor:vis_pub_1', name: '访客 · PUB1', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:05Z' },
      ],
    })

    const pubView = render(
      <PublicShareView
        api={api}
        shareToken="sharetok_focus_switch_1234567890123"
        onEnterWorkspace={vi.fn()}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '在线查看 2 人' }))
    const pubDialog = screen.getByRole('dialog', { name: '在线查看者列表' })
    const pubSwitch = within(pubDialog).getByRole('switch', { name: '展示位置' }) as HTMLInputElement
    expect(pubSwitch.checked).toBe(true)
    fireEvent.click(pubSwitch)

    await waitFor(() => expect(pollSpy).toHaveBeenCalledWith(expect.objectContaining({
      focusSequence: 0,
    }), undefined))
    expect(window.localStorage.getItem(SHARE_READING_POSITION_KEY)).toBe('false')
    pubView.unmount()
  })
})

describe('SessionShareModal', () => {
  it('creates project member shares and public snapshot shares, copies link, and revokes active shares', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const api = new PlatformApi('https://workspace.example')
    const createdPublicShare: SessionShare = {
      id: 'share_pub_1',
      sessionId: 'sess_1',
      projectId: 'proj_1',
      ownerId: 'user_owner',
      scope: 'public',
      permission: 'read',
      contentMode: 'snapshot',
      upToSequence: 1,
      permanent: true,
      unlimitedViews: false,
      maxViews: 10,
      viewCount: 0,
      shareToken: 'sharetok_secret_1234567890123456789012',
      createdAt: '2026-12-03T10:10:00Z',
    }
    const createdProjectShare: SessionShare = {
      id: 'share_proj_1',
      sessionId: 'sess_1',
      projectId: 'proj_1',
      ownerId: 'user_owner',
      scope: 'project',
      audience: 'members',
      memberIds: ['user_bob'],
      permission: 'write',
      contentMode: 'live',
      permanent: false,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      unlimitedViews: true,
      viewCount: 0,
      createdAt: '2026-12-03T10:09:00Z',
    }

    vi.spyOn(api, 'listSessionShares').mockResolvedValue([])
    const createSpy = vi.spyOn(api, 'createSessionShare')
      .mockResolvedValueOnce(createdProjectShare)
      .mockResolvedValueOnce(createdPublicShare)
    const revokeSpy = vi.spyOn(api, 'revokeSessionShare').mockResolvedValue(undefined)
    const onSharesChanged = vi.fn()

    render(
      <SessionShareModal
        api={api}
        session={baseSession}
        events={[
          ...sampleEvents,
          { ...sampleEvents[1], eventId: 'ev_3', type: 'file_delivery', text: '', data: { attachments: [{ assetId: 'asset_report', name: '分析.md' }] }, sequence: 3 },
          { ...sampleEvents[1], eventId: 'ev_4', type: 'status', text: '', data: { status: 'idle' }, sequence: 4 },
        ]}
        projectDetail={sampleProjectDetail}
        origin="https://workspace.example"
        onSharesChanged={onSharesChanged}
        close={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '分享会话' })
    expect(within(dialog).getByText(/默认情况下所有会话仅你个人可见/)).toBeTruthy()

    // Create project share targeting Bob with write permission
    fireEvent.click(within(dialog).getByRole('button', { name: '指定协作者' }))
    fireEvent.click(within(dialog).getByLabelText(/Bob/))
    fireEvent.click(within(dialog).getByRole('button', { name: /^访问权限/ }))
    fireEvent.click(screen.getByRole('option', { name: /可协同发言/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目分享' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledWith('sess_1', expect.objectContaining({
      scope: 'project',
      audience: 'members',
      memberIds: ['user_bob'],
      permission: 'write',
      contentMode: 'live',
      unlimitedViews: true,
    })))
    expect(onSharesChanged).toHaveBeenLastCalledWith(true)

    // Switch to public + snapshot -> locks permission to read and selects cutoff #1
    fireEvent.click(within(dialog).getByRole('button', { name: /完全公开/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: /^内容范围/ }))
    fireEvent.click(screen.getByRole('option', { name: /静态快照/ }))
    expect((within(dialog).getByRole('button', { name: /^访问权限/ }) as HTMLButtonElement).disabled).toBe(true)

    expect(within(dialog).getByText(/从会话开头到所选位置的全部记录，包括尚未加载的历史消息/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /^快照截止位置/ }))
    expect(screen.getByRole('option', { name: /#3 · 助手：分析.md/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /#1 · 用户：排查数据库连接超时/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: /^有效期/ }))
    fireEvent.click(screen.getByRole('option', { name: '永久有效' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /^阅读次数上限/ }))
    fireEvent.click(screen.getByRole('option', { name: '10 次' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '生成公开链接' }))

    await waitFor(() => expect(createSpy).toHaveBeenLastCalledWith('sess_1', {
      scope: 'public',
      permission: 'read',
      contentMode: 'snapshot',
      upToSequence: 1,
      permanent: true,
      maxViews: 10,
    }))

    const expectedUrl = 'https://workspace.example/?share=sharetok_secret_1234567890123456789012'
    await within(dialog).findByDisplayValue(expectedUrl)
    fireEvent.click(within(dialog).getByRole('button', { name: `复制公开链接 ${createdPublicShare.id}` }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expectedUrl))

    // Revoke public share
    fireEvent.click(within(dialog).getByRole('button', { name: `撤销分享 ${createdPublicShare.id}` }))
    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith('sess_1', createdPublicShare.id))
  })
})

describe('PublicShareView and Conversation sender attribution', () => {
  it('opens at the latest turn, prepends older history without rewinding a simultaneous live send', async () => {
    const api = new PlatformApi('https://workspace.example')
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    const page = { session: baseSession, viewers: [], hasMore: false }
    const event = (sequence: number, text: string): SessionEvent => ({ ...sampleEvents[0], sequence, eventId: 'ev_' + sequence, text })
    const polls: Record<string, unknown>[] = []
    let opens = 0
    let sends = 0
    let resolveHistory!: (response: Response) => void
    let resolveLive!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      if (url.endsWith('/public-shares/open?recent=1')) {
        opens++
        return reply({
          ...page, events: [event(1521, '首屏最新消息')], nextSequence: 1521, hasEarlier: true, partialTurn: false,
          share: { id: 'public_1', sessionId: baseSession.id, scope: 'public', permission: 'write', contentMode: 'live', permanent: true, unlimitedViews: true, viewCount: 1, createdAt: baseSession.createdAt },
          viewToken: 'vt_latest',
          me: { key: 'vis_1', name: '测试访客', role: 'write', lastSeenAt: baseSession.updatedAt },
        })
      }
      if (url.endsWith('/public-shares/messages')) {
        sends++
        return reply({ ok: true, envelopeId: 'env_guest', delivery: 'queued' }, 202)
      }
      if (!url.endsWith('/public-shares/poll')) throw new Error('unexpected request')
      if (body.leave) return reply({ ...page, events: [], nextSequence: body.afterSequence })
      polls.push(body)
      if (body.beforeSequence) return new Promise<Response>(resolve => { resolveHistory = resolve })
      if (body.afterSequence === 1521) return new Promise<Response>(resolve => { resolveLive = resolve })
      return reply({ ...page, events: [], nextSequence: body.afterSequence })
    }))

    const view = render(<PublicShareView api={api} shareToken="link_latest" onEnterWorkspace={vi.fn()} />)
    await screen.findByText('首屏最新消息')
    const scroll = view.container.querySelector<HTMLElement>('.conversation-scroll')!
    Object.defineProperties(scroll, { clientHeight: { value: 500 }, scrollHeight: { value: 2500 } })
    scroll.scrollTop = 1700
    fireEvent.scroll(scroll)
    scroll.scrollTop = 60
    fireEvent.scroll(scroll)
    await waitFor(() => expect(polls[0]).toMatchObject({ beforeSequence: 1521, viewToken: 'vt_latest' }))
    expect(polls[0]).not.toHaveProperty('afterSequence')
    expect(polls[0]).not.toHaveProperty('focusSequence')

    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '访客补充' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await screen.findByLabelText('排队中的消息')
    expect(input.value).toBe('')
    expect(polls[1]).toMatchObject({ afterSequence: 1521 })
    const sent = { ...event(1522, '访客补充'), data: { envelopeId: 'env_guest', source: 'public_share', senderName: '测试访客', senderAnonymous: true } }
    await act(async () => resolveLive(reply({ ...page, events: [sent], nextSequence: 1522, hasMore: true })))
    await waitFor(() => expect(polls[2]).toMatchObject({ afterSequence: 1522 }))
    await waitFor(() => expect(screen.queryByLabelText('排队中的消息')).toBeNull())
    await act(async () => resolveHistory(reply({
      ...page, session: { ...baseSession, title: '过期标题' }, events: [event(1520, '更早一条')], nextSequence: 1520, hasEarlier: false, partialTurn: false,
    })))
    await screen.findByText('更早一条')
    expect(screen.getAllByText('访客补充')).toHaveLength(1)
    expect(screen.getByText('访客 · 测试访客')).toBeTruthy()
    expect(screen.queryByText('过期标题')).toBeNull()
    fireEvent(document, new Event('visibilitychange'))
    await waitFor(() => expect(polls[3]).toMatchObject({ afterSequence: 1522 }))
    expect(opens).toBe(1)
    expect(sends).toBe(1)
  })

  it('renders a live writable public share without login, shows senderName & presence bar, and submits messages', async () => {
    const api = new PlatformApi('https://workspace.example')
    const liveShare: SessionShare = {
      id: 'share_live_1',
      sessionId: 'sess_1',
      ownerId: 'user_owner',
      scope: 'public',
      permission: 'write',
      contentMode: 'live',
      permanent: true,
      unlimitedViews: true,
      viewCount: 1,
      createdAt: '2026-12-03T10:00:00Z',
    }
    vi.spyOn(api, 'openPublicShare').mockResolvedValue({
      share: liveShare,
      session: { ...baseSession, machineId: '', cwd: '' },
      events: sampleEvents,
      nextSequence: 2,
      viewers: [
        { key: 'user_owner', userId: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:00Z' },
        { key: 'visitor:vis_abc', name: '访客 · ABCD', isAnonymous: true, role: 'write', lastSeenAt: '2026-12-03T10:05:00Z' },
      ],
      viewToken: 'vt_live_1',
      me: { key: 'visitor:vis_abc', name: '访客 · ABCD', isAnonymous: true, role: 'write', lastSeenAt: '2026-12-03T10:05:00Z' },
    })
    vi.spyOn(api, 'pollPublicShare').mockResolvedValue({
      session: { ...baseSession, machineId: '', cwd: '' },
      events: [],
      nextSequence: 2,
      viewers: [
        { key: 'user_owner', userId: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:05Z' },
        { key: 'visitor:vis_abc', name: '外部排查工程师', isAnonymous: true, role: 'write', lastSeenAt: '2026-12-03T10:05:05Z' },
      ],
    })
    const sendSpy = vi.spyOn(api, 'sendPublicShareMessage').mockResolvedValue({ commandId: 'cmd_1' })

    render(
      <PublicShareView
        api={api}
        shareToken="sharetok_live_123456789012345678901234"
        onEnterWorkspace={vi.fn()}
      />,
    )

    await screen.findByText('线上排障会话')
    expect(screen.getByText('实时协同')).toBeTruthy()
    expect(screen.getByText('Bob')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /进入工作台查看/ })).toBeNull()

    // Open top-right avatar viewer list and customize anonymous visitor nickname inside popover
    fireEvent.click(screen.getByRole('button', { name: '在线查看 2 人' }))
    const dialog = screen.getByRole('dialog', { name: '在线查看者列表' })
    fireEvent.click(within(dialog).getByRole('button', { name: /修改访客昵称/ }))
    fireEvent.change(within(dialog).getByLabelText('访客显示昵称'), { target: { value: '外部排查工程师' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存昵称' }))

    // Send a collaborative message
    const input = screen.getByLabelText('会话消息')
    fireEvent.change(input, { target: { value: '请检查慢查询日志' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))

    await waitFor(() => expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({
      shareToken: 'sharetok_live_123456789012345678901234',
      viewToken: 'vt_live_1',
      text: '请检查慢查询日志',
      visitorName: '外部排查工程师',
    })))
  })

  it('renders a calm read-only snapshot banner for snapshot shares and error card when expired', async () => {
    const api = new PlatformApi('https://workspace.example')
    vi.spyOn(api, 'openPublicShare')
      .mockResolvedValueOnce({
        share: {
          id: 'share_snap_1',
          sessionId: 'sess_1',
          ownerId: 'user_owner',
          scope: 'public',
          permission: 'read',
          contentMode: 'snapshot',
          upToSequence: 2,
          permanent: true,
          unlimitedViews: true,
          viewCount: 1,
          createdAt: '2026-12-03T10:00:00Z',
        },
        session: { ...baseSession, machineId: '', cwd: '' },
        events: sampleEvents,
        nextSequence: 2,
        viewers: [],
        viewToken: 'vt_snap_1',
        me: { key: 'visitor:vis_1', name: '访客 · 1234', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:00Z' },
      })
      .mockRejectedValueOnce(new Error('此分享已达到最大阅读次数或已过期。'))
    vi.spyOn(api, 'pollPublicShare').mockResolvedValue({
      session: { ...baseSession, machineId: '', cwd: '' },
      events: [],
      nextSequence: 2,
      viewers: [],
    })

    const onEnterWorkspace = vi.fn()
    const view = render(
      <PublicShareView
        api={api}
        shareToken="sharetok_snap_123456789012345678901234"
        onEnterWorkspace={onEnterWorkspace}
      />,
    )

    await screen.findByText('当前为静态快照（截止至序号 #2）')
    expect(screen.queryByLabelText('会话消息')).toBeNull()
    // Solo snapshot share still shows the top-right avatar button and viewer list popover
    fireEvent.click(screen.getByRole('button', { name: '在线查看 1 人' }))
    const soloDialog = screen.getByRole('dialog', { name: '在线查看者列表' })
    expect(within(soloDialog).getByText('正在查看 1 人')).toBeTruthy()
    fireEvent.keyDown(soloDialog, { key: 'Escape' })

    // Logged-in viewer sees 进入工作台查看 and navigates with target sessionId
    view.rerender(
      <PublicShareView
        api={api}
        shareToken="sharetok_snap_123456789012345678901234"
        currentUser={{ id: 'user_owner', name: 'Alice', email: 'alice@example.com' }}
        onEnterWorkspace={onEnterWorkspace}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /进入工作台查看/ }))
    expect(onEnterWorkspace).toHaveBeenCalledWith('sess_1')

    await act(async () => {
      view.rerender(
        <PublicShareView
          api={api}
          shareToken="sharetok_expired_123456789012345678901"
          onEnterWorkspace={onEnterWorkspace}
        />,
      )
    })
    await screen.findByText('无法访问此分享链接')
    expect(screen.getByText('此分享已达到最大阅读次数或已过期。')).toBeTruthy()
  })

  it('places SessionPresenceBar left of conversation actions and renders share trigger for owner', () => {
    const onShare = vi.fn()
    const view = render(
      <Conversation
        session={{ ...baseSession, shared: true }}
        events={sampleEvents}
        eventError={null}
        busy={false}
        onAction={vi.fn()}
        onMachine={vi.fn()}
        onShare={onShare}
        isShared
        viewers={[
          { key: 'user_owner', userId: 'user_owner', name: 'Alice', role: 'owner', lastSeenAt: '2026-12-03T10:05:00Z' },
        ]}
      />,
    )

    const heading = view.container.querySelector('.conversation-heading') as HTMLElement
    const children = [...heading.children]
    const presenceIdx = children.findIndex((el) => el.classList.contains('session-presence'))
    const actionsIdx = children.findIndex((el) => el.classList.contains('conversation-actions'))
    expect(presenceIdx).toBeGreaterThan(-1)
    expect(actionsIdx).toBe(presenceIdx + 1)

    const shareBtn = screen.getByRole('button', { name: '分享会话' })
    expect(shareBtn.querySelector('.conversation-share-dot')).toBeTruthy()
    fireEvent.click(shareBtn)
    expect(onShare).toHaveBeenCalledOnce()

    // Collaborator senderName shown in message-user meta
    expect(view.container.querySelector('.message-user .message-meta strong')?.textContent).toBe('Bob')
  })

  it('parses openPublicShare when ownerId is omitted, builds share attachment URLs, and forwards parent X-Share-View-Token to child sessions', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v1/public-shares/open?recent=1')) {
        return new Response(JSON.stringify({
          share: {
            id: 'share_pub_omitted',
            sessionId: 'sess_1',
            scope: 'public',
            permission: 'read',
            contentMode: 'live',
            permanent: true,
            unlimitedViews: false,
            maxViews: 1,
            viewCount: 1,
            createdAt: '2026-12-03T10:00:00Z',
          },
          session: {
            id: 'sess_1',
            title: '匿名分享会话',
            harnessId: 'codex',
            status: 'idle',
            capabilities,
            createdAt: '2026-12-03T10:00:00Z',
            updatedAt: '2026-12-03T10:05:00Z',
            ownerName: 'Alice',
          },
          events: [],
          nextSequence: 0,
          viewers: [],
          viewToken: 'vt_pub_1',
          me: { key: 'visitor:vis_test', name: '访客', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:00Z' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.endsWith('/api/v1/sessions/sess_1/open-share')) {
        return new Response(JSON.stringify({ ok: true, viewToken: 'vt_proj_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/api/v1/sessions/child_1/events')) {
        return new Response(JSON.stringify({ events: [], nextSequence: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'not found' } }), { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const api = new PlatformApi('https://workspace.example', 'legacy-token')
    const opened = await api.openPublicShare({ shareToken: 'sharetok_123', visitorId: 'vis_test1234', tabId: 'tab_abc12345' })
    expect(opened.share.ownerId).toBe('')
    expect(opened.viewToken).toBe('vt_pub_1')
    const openInit = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(JSON.parse(String(openInit.body))).toMatchObject({ tabId: 'tab_abc12345' })

    expect(sessionAttachmentUrl('https://workspace.example', 'sess_1', 'asset_1', true, 'vt_proj_1'))
      .toBe('https://workspace.example/api/v1/sessions/sess_1/attachments/asset_1?preview=1&viewToken=vt_proj_1')
    expect(publicShareAttachmentUrl('https://workspace.example', 'asset_1', {
      shareToken: 'sharetok_123',
      viewToken: 'vt_pub_1',
      visitorId: 'vis_test1234',
      preview: true,
    })).toBe('https://workspace.example/api/v1/public-shares/attachments/asset_1?shareToken=sharetok_123&viewToken=vt_pub_1&visitorId=vis_test1234&preview=1')

    await api.openSharedSession('sess_1')
    expect(api.getShareViewToken('sess_1')).toBe('vt_proj_1')
    api.registerChildShareSession('child_1', 'sess_1')
    expect(api.getShareViewToken('child_1')).toBe('vt_proj_1')
    await api.events('child_1', 0)
    const childCall = fetchMock.mock.calls.find(([url]) => String(url).includes('/sessions/child_1/events'))
    expect((childCall?.[1] as RequestInit & { headers: Record<string, string> })?.headers['X-Share-View-Token']).toBe('vt_proj_1')

    api.clearShareViewToken('sess_1')
    expect(api.getShareViewToken('sess_1')).toBeUndefined()
    expect(api.getShareViewToken('child_1')).toBeUndefined()
  })

  it('deduplicates StrictMode double-mount openPublicShare without sending leave before viewToken, and wires public attachment URLs', async () => {
    const api = new PlatformApi('https://workspace.example')
    let resolveOpen!: (value: PublicShareOpenResult) => void
    const openPromise = new Promise<PublicShareOpenResult>((resolve) => { resolveOpen = resolve })
    const openSpy = vi.spyOn(api, 'openPublicShare').mockReturnValue(openPromise)
    const pollSpy = vi.spyOn(api, 'pollPublicShare').mockResolvedValue({
      session: { ...baseSession, machineId: '', cwd: '' },
      events: [],
      nextSequence: 1,
      viewers: [],
    })

    const view = render(
      <StrictMode>
        <PublicShareView
          api={api}
          shareToken="sharetok_strict_once_12345678901234"
          onEnterWorkspace={vi.fn()}
        />
      </StrictMode>,
    )

    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy.mock.calls[0]?.[0].tabId).toMatch(/^tab_/)
    expect(pollSpy).not.toHaveBeenCalled()

    await act(async () => {
      resolveOpen({
        share: {
          id: 'share_burn_1',
          sessionId: 'sess_1',
          ownerId: '',
          scope: 'public',
          permission: 'read',
          contentMode: 'live',
          permanent: true,
          unlimitedViews: false,
          maxViews: 1,
          viewCount: 1,
          createdAt: '2026-12-03T10:00:00Z',
        },
        session: { ...baseSession, machineId: '', cwd: '' },
        events: [
          {
            eventId: 'ev_att',
            sessionId: 'sess_1',
            sequence: 1,
            type: 'user_message',
            text: '看这张截图',
            data: {
              senderName: 'Alice',
              attachments: [{ assetId: 'asset_img_1', name: 'err.png', mediaType: 'image/png', previewable: true }],
            },
            createdAt: '2026-12-03T10:01:00Z',
          },
          {
            eventId: 'ev_delivery', sessionId: 'sess_1', sequence: 2, type: 'file_delivery',
            data: { attachments: [{ assetId: 'asset_zip', name: '结果.zip', mediaType: 'application/zip', previewable: false }] },
            createdAt: '2026-12-03T10:02:00Z',
          },
        ],
        nextSequence: 2,
        viewers: [],
        viewToken: 'vt_burn_1',
        me: { key: 'visitor:vis_1', name: '访客', isAnonymous: true, role: 'read', lastSeenAt: '2026-12-03T10:05:00Z' },
      })
    })

    const img = await screen.findByAltText('err.png') as HTMLImageElement
    expect(img.src).toContain('/api/v1/public-shares/attachments/asset_img_1?')
    expect(img.src).toContain('shareToken=sharetok_strict_once_12345678901234')
    expect(img.src).toContain('viewToken=vt_burn_1')
    expect(img.src).toContain('preview=1')
    const download = screen.getByRole('link', { name: /结果.zip/ }) as HTMLAnchorElement
    expect(download.href).toContain('/api/v1/public-shares/attachments/asset_zip?')
    expect(download.href).toContain('viewToken=vt_burn_1')
    expect(download.href).not.toContain('preview=1')
    expect(openSpy).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('converges PublicShareView to read-only and stops polling on 410 SHARE_EXPIRED', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = new PlatformApi('https://workspace.example')
    vi.spyOn(api, 'openPublicShare').mockResolvedValue({
      share: {
        id: 'share_exp_1',
        sessionId: 'sess_1',
        ownerId: '',
        scope: 'public',
        permission: 'write',
        contentMode: 'live',
        permanent: true,
        unlimitedViews: true,
        viewCount: 1,
        createdAt: '2026-12-03T10:00:00Z',
      },
      session: { ...baseSession, machineId: '', cwd: '' },
      events: sampleEvents,
      nextSequence: 2,
      viewers: [],
      viewToken: 'vt_exp_1',
      me: { key: 'visitor:vis_1', name: '访客', isAnonymous: true, role: 'write', lastSeenAt: '2026-12-03T10:05:00Z' },
    })
    const pollSpy = vi.spyOn(api, 'pollPublicShare').mockRejectedValue(
      new ApiError('Share expired', 410, 'SHARE_EXPIRED'),
    )

    const view = render(
      <PublicShareView
        api={api}
        shareToken="sharetok_expire_mid_123456789012345"
        onEnterWorkspace={vi.fn()}
      />,
    )

    await screen.findByLabelText('会话消息')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_600)
    })

    await waitFor(() => expect(screen.getAllByText('此分享已到期或已被创建者撤销，已停止同步。').length).toBeGreaterThan(0))
    expect(screen.queryByLabelText('会话消息')).toBeNull()
    expect(pollSpy).toHaveBeenCalledTimes(1)

    // Further timer ticks and unmount must not issue additional polls or leave requests.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    view.unmount()
    expect(pollSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps exhausted unrevoked shares visible with 次数已满 badge and revoke action, without refetching on onSharesChanged rerender', async () => {
    const api = new PlatformApi('https://workspace.example')
    const exhaustedShare: SessionShare = {
      id: 'share_exhausted_1',
      sessionId: 'sess_1',
      projectId: 'proj_1',
      ownerId: 'user_owner',
      scope: 'public',
      permission: 'read',
      contentMode: 'live',
      permanent: true,
      unlimitedViews: false,
      maxViews: 1,
      viewCount: 1,
      shareToken: 'sharetok_exhausted_12345678901234567',
      createdAt: '2026-12-03T10:00:00Z',
    }
    const listSpy = vi.spyOn(api, 'listSessionShares').mockResolvedValue([exhaustedShare])
    const revokeSpy = vi.spyOn(api, 'revokeSessionShare').mockResolvedValue(undefined)

    const view = render(
      <SessionShareModal
        api={api}
        session={baseSession}
        events={sampleEvents}
        projectDetail={sampleProjectDetail}
        origin="https://workspace.example"
        onSharesChanged={vi.fn()}
        close={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: '分享会话' })
    await within(dialog).findByText('次数已满')
    expect(within(dialog).getByRole('button', { name: '撤销分享 share_exhausted_1' })).toBeTruthy()
    expect(listSpy).toHaveBeenCalledTimes(1)

    // Re-rendering with a brand-new callback reference must not trigger listSessionShares again.
    view.rerender(
      <SessionShareModal
        api={api}
        session={baseSession}
        events={sampleEvents}
        projectDetail={sampleProjectDetail}
        origin="https://workspace.example"
        onSharesChanged={vi.fn()}
        close={vi.fn()}
      />,
    )
    expect(listSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(within(dialog).getByRole('button', { name: '撤销分享 share_exhausted_1' }))
    await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith('sess_1', 'share_exhausted_1'))
    await within(dialog).findByText('当前暂无分享记录，会话仅你个人可见。')
  })

  it('restricts editor project machine candidates to bound project locations only', () => {
    const projectBoundMachine: Machine = {
      id: 'mach_proj',
      ownerId: 'user_owner',
      name: '项目绑定机器',
      os: 'linux',
      arch: 'amd64',
      version: '1.0.0',
      instanceId: 'inst_1',
      capacity: 4,
      roots: ['/srv/proj'],
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'acp', available: true, capabilities }],
      lastSeen: '2026-12-03T10:00:00Z',
      online: true,
      revoked: false,
    }
    const editorPersonalMachine: Machine = {
      ...projectBoundMachine,
      id: 'mach_personal',
      ownerId: 'user_bob',
      name: 'Bob 个人未绑定机器',
      roots: ['/home/bob'],
    }
    const editorProjectDetail: ProjectDetail = {
      ...sampleProjectDetail,
      project: { ...sampleProjectDetail.project, myRole: 'editor' },
      locations: [
        {
          id: 'loc_1',
          projectId: 'proj_1',
          machineId: 'mach_proj',
          cwd: '/srv/proj',
          name: '项目目录',
          createdAt: '2026-12-01T00:00:00Z',
        },
      ],
    }

    render(
      <NewConversationPage
        machines={[projectBoundMachine, editorPersonalMachine]}
        sessions={[]}
        projects={[editorProjectDetail.project]}
        projectDetails={{ proj_1: editorProjectDetail }}
        currentUserId="user_bob"
        draft=""
        onDraftChange={vi.fn()}
        initialProjectId="proj_1"
        onLoadProject={vi.fn()}
        inspectCache={{}}
        onEnsureCatalog={vi.fn()}
        onStart={vi.fn().mockResolvedValue(true)}
        onCreateProject={vi.fn()}
        onOpenMachines={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenHarnesses={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /机器/ }))
    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getByText('项目绑定机器')).toBeTruthy()
    expect(within(listbox).queryByText('Bob 个人未绑定机器')).toBeNull()
  })
})
