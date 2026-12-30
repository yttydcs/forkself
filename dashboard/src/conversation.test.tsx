import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ApiError, PlatformApi } from './api'
import { Conversation, HandoffSessionModal, SaveMemoryDialog, transcript } from './conversation'
import { SessionEventsContext } from './session-events-context'
import { buildCodeReviewPrompt, parseUnifiedDiffSections } from './git-diff-modal'
import type { ComposerAttachmentItem, Machine, Project, ProjectDetail, Session, SessionEvent, Workspace } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }
const machine: Machine = { id: 'machine', name: '本机', os: 'windows', arch: 'amd64', version: '1', instanceId: 'instance', capacity: 2, roots: ['C:\\Projects'], harnesses: [], lastSeen: '2026-11-27T12:00:00Z', online: true, revoked: false }
const session: Session = { id: 'session', machineId: machine.id, harnessId: 'codex', title: '对话', cwd: 'C:\\Projects', status: 'idle', capabilities, createdAt: '2026-11-27T12:00:00Z', updatedAt: '2026-11-27T12:00:00Z' }
const baseProps = { machine, events: [], eventError: null, onMachine: () => {}, onResume: () => {} }
const modelError = JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.", code: 'model_not_found', subreason: 'model_not_accessible_catalog' } })
function event(sequence: number, type: string, text?: string, data?: Record<string, unknown>): SessionEvent { return { eventId: `event-${sequence}`, sessionId: session.id, sequence, type, text, data, createdAt: session.createdAt } }
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
})

describe('streaming conversation history', () => {
  it('copies only the original user Markdown below the bubble, without attachment, handoff or sender metadata', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const text = '请检查 **这个方案**\n\n    npm test\n'
    const attachment = { assetId: 'asset_img', name: 'layout.png', mediaType: 'image/png', size: 48210, previewable: true }
    const events = [
      event(1, 'user_message', text, {
        senderName: '张三',
        handoffFrom: { id: 'original', title: '原始任务', mode: 'branch' },
        attachments: [attachment],
      }),
      event(2, 'user_message', '  ', { attachments: [attachment] }),
      event(3, 'user_message', '内部任务', { source: 'work_case' }),
      event(4, 'user_message', '协作请求', { source: 'runtime', senderSessionId: 'another' }),
      event(5, 'user_message', '定时检查', { source: 'timer' }),
      event(6, 'user_message', '平台提示', { notification: true }),
    ]
    render(<Conversation {...baseProps} session={{ ...session, status: 'running' }} events={events} busy onAction={vi.fn()} />)
    const copy = screen.getByRole('button', { name: '复制消息' })
    expect(copy.closest('.message-user > .message-content + .message-actions-bar')).toBeTruthy()
    fireEvent.click(copy)
    await screen.findByText('已复制消息内容')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
    expect(copy.className).toContain('is-copied')
  })

  it('keeps the user copy action available after a clipboard failure', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    render(<Conversation {...baseProps} session={session} events={[event(1, 'user_message', '继续')]} busy={false} onAction={vi.fn()} />)
    const copy = screen.getByRole('button', { name: '复制消息' })
    fireEvent.click(copy)
    await screen.findByText('复制失败，请手动选择复制。')
    expect(copy.className).not.toContain('is-copied')
  })

  it('skips unchanged rows while typing and streaming but refreshes their actions and access', () => {
    const sender = vi.fn(() => '读者')
    const initial = [
      event(1, 'user_message', '历史', { get senderName() { return sender() } }),
      event(2, 'assistant_message', '已交付'),
      event(3, 'user_message', '继续'),
      event(4, 'assistant_delta', '正在'),
    ]
    const props = { ...baseProps, session: { ...session, status: 'running' as const }, busy: false, onAction: vi.fn(), onHandoff: vi.fn() }
    const view = render(<Conversation {...props} events={initial} />)
    expect(screen.getByText('读者')).toBeTruthy()
    sender.mockClear()
    view.rerender(<Conversation {...props} events={initial} draft="草稿" />)
    const updated = [...initial, event(5, 'assistant_delta', '回复')]
    view.rerender(<Conversation {...props} events={updated} draft="草稿" />)
    expect(view.container.querySelectorAll('.message-assistant .message-markdown')[1]?.textContent).toBe('正在回复')
    expect(sender).not.toHaveBeenCalled()
    const next = vi.fn()
    view.rerender(<Conversation {...props} events={updated} onHandoff={next} />)
    fireEvent.click(screen.getByRole('button', { name: '从此处交接' }))
    expect(next).toHaveBeenCalledWith({ upToSequence: 2 })
    expect(props.onHandoff).not.toHaveBeenCalled()
    view.rerender(<Conversation {...props} events={updated} readOnly />)
    expect(screen.queryByRole('button', { name: '从此处交接' })).toBeNull()
  })
})

describe('native branching and editing past messages', () => {
  const forkSession = { ...session, nativeSessionId: 'thread-a', capabilities: { ...capabilities, forkAt: true, fork: true } }
  const forkMachine = { ...machine, nativeFork: true }
  const props = { ...baseProps, machine: forkMachine, session: forkSession, busy: false, onAction: vi.fn() }
  const attached = { assetId: 'asset_photo', name: 'photo.png', mediaType: 'image/png', previewable: true }
  const previous = event(3, 'assistant_message', '上一轮', { forkAnchor: 'opaque-native-id' })
  const change = event(4, 'user_message', '请查看原型', {
    attachments: [attached], references: [{ kind: 'table', id: 'tab-a', label: '原型数据' }],
  })

  it('resends edited text with files and references, forking before the original user turn', async () => {
    const onBranchSession = vi.fn().mockResolvedValue(true)
    const events = [
      event(1, 'user_message', '先讨论'), event(2, 'assistant_delta', '上一轮'), previous, change,
      event(5, 'assistant_message', '后续', { forkAnchor: 'later' }),
    ]
    render(<Conversation {...props} events={events} onBranchSession={onBranchSession} />)
    fireEvent.click(screen.getAllByRole('button', { name: '编辑并重新发送' })[1])
    const dialog = within(screen.getByRole('dialog', { name: '编辑并重新发送' }))
    expect(dialog.getByRole('button', { name: '移除附件 photo.png' })).toBeTruthy()
    expect(dialog.getByRole('button', { name: '移除引用 原型数据' })).toBeTruthy()
    fireEvent.change(dialog.getByDisplayValue('请查看原型'), { target: { value: '请重新设计' } })
    fireEvent.click(dialog.getByRole('button', { name: '发送到新分支' }))
    await waitFor(() => expect(onBranchSession).toHaveBeenCalledTimes(1))
    expect(onBranchSession).toHaveBeenCalledWith(
      expect.objectContaining({ handoffMode: 'branch', handoffFromSessionId: session.id, handoffUpToSequence: 3 }),
      { text: '请重新设计', attachments: [attached], references: [{ kind: 'table', id: 'tab-a' }] },
    )
    expect(JSON.stringify(onBranchSession.mock.calls)).not.toContain('opaque-native-id')
    expect(screen.getByText('后续')).toBeTruthy()
  })

  it('checks the preceding page when editing at the edge of loaded history', async () => {
    const api = new PlatformApi('https://controller.example')
    const recent = vi.spyOn(api, 'recentEvents').mockResolvedValue({
      events: [previous], hasEarlier: true, partialTurn: true, nextSequence: 3,
    })
    const onBranchSession = vi.fn().mockResolvedValue(true)
    render(<Conversation {...props} api={api} events={[change]} onBranchSession={onBranchSession}
      earlierHistory={{ before: 4, partialTurn: false, loading: false, load: vi.fn() }} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑并重新发送' }))
    await screen.findByText('截至上一条回复')
    expect(recent).toHaveBeenCalledWith(session.id, 4, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('button', { name: '发送到新分支' }))
    await waitFor(() => expect(onBranchSession).toHaveBeenCalledWith(
      expect.objectContaining({ handoffUpToSequence: 3 }), expect.anything(),
    ))
  })

  it('explicitly starts fresh when the last reply has no anchor, never skipping it to use an older one', async () => {
    const onBranchSession = vi.fn().mockResolvedValue(true)
    const events = [previous, change, event(5, 'assistant_message', '无锚点'), event(6, 'user_message', '编辑这句')]
    render(<Conversation {...props} events={events} onBranchSession={onBranchSession} />)
    fireEvent.click(screen.getAllByRole('button', { name: '编辑并重新发送' })[1])
    expect(screen.getByText(/不继承原对话上下文/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '发送到新会话' }))
    await waitFor(() => expect(onBranchSession).toHaveBeenCalledTimes(1))
    expect(onBranchSession.mock.calls[0][0]).not.toHaveProperty('handoffMode')
    expect(onBranchSession.mock.calls[0][0]).not.toHaveProperty('handoffFromSessionId')
    expect(onBranchSession.mock.calls[0][1]).toEqual({ text: '编辑这句' })
  })

  it('keeps edits and reports an invalid fork point without silently starting a fresh session', async () => {
    const onBranchSession = vi.fn().mockRejectedValue(new ApiError('Cannot fork', 409, 'FORK_POINT_UNAVAILABLE'))
    render(<Conversation {...props} events={[previous, change]} onBranchSession={onBranchSession} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑并重新发送' }))
    const dialog = within(screen.getByRole('dialog', { name: '编辑并重新发送' }))
    fireEvent.change(dialog.getByDisplayValue('请查看原型'), { target: { value: '我要修改' } })
    fireEvent.click(dialog.getByRole('button', { name: '移除附件 photo.png' }))
    fireEvent.click(dialog.getByRole('button', { name: '移除引用 原型数据' }))
    fireEvent.click(dialog.getByRole('button', { name: '发送到新分支' }))
    expect(await dialog.findByText(/无法从这条回复继续/)).toBeTruthy()
    expect(dialog.getByDisplayValue('我要修改')).toBeTruthy()
    expect(onBranchSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ handoffMode: 'branch', handoffUpToSequence: 3 }),
      { text: '我要修改' },
    )
  })

  it('never offers native actions on unnegotiated devices and never edits another sender’s messages', () => {
    const events = [
      previous, event(4, 'user_message', '协作者', { senderUserId: 'someone-else' }),
      event(5, 'user_message', '访客留言', { source: 'public_share', senderAnonymous: true }),
      event(6, 'user_message', '平台', { notification: true }),
    ]
    const onBranchSession = vi.fn()
    const view = render(<Conversation {...props} machine={machine} events={events} onBranchSession={onBranchSession} />)
    expect(screen.queryByRole('button', { name: '编辑并重新发送' })).toBeNull()
    expect(screen.queryByRole('button', { name: /创建分支/ })).toBeNull()
    view.rerender(<Conversation {...props} machine={{ ...forkMachine, kind: 'kubernetes_cluster' }} events={events} onBranchSession={onBranchSession} />)
    expect(screen.queryByRole('button', { name: /创建分支/ })).toBeNull()
    view.rerender(<Conversation {...props} session={{ ...forkSession, hibernated: true }} events={events} onBranchSession={onBranchSession} />)
    expect(screen.getByRole('button', { name: '从此处创建分支' })).toBeTruthy()
    view.rerender(<Conversation {...props} session={{ ...forkSession, worktree: true }} events={events} onBranchSession={onBranchSession} />)
    expect(screen.queryByRole('button', { name: /创建分支/ })).toBeNull()
  })

  it('loads the exact read-only prefix with isolated scroll anchors and nested ancestry', async () => {
    const api = new PlatformApi('https://controller.example')
    const source = { ...forkSession, title: '原始会话', handoffMode: 'branch' as const, handoffFromSessionId: 'first', handoffUpToSequence: 7 }
    const first = { ...session, id: 'first', title: '祖先会话' }
    const child = { ...forkSession, id: 'child', handoffMode: 'branch' as const, handoffFromSessionId: source.id, handoffUpToSequence: 3, nativeBranch: true }
    const recent = vi.spyOn(api, 'recentEvents')
      .mockResolvedValueOnce({ events: [previous], nextSequence: 3, hasEarlier: true, partialTurn: true })
      .mockResolvedValueOnce({ events: [event(1, 'user_message', '旧对话', { attachments: [attached] })], nextSequence: 1, hasEarlier: false, partialTurn: false })
      .mockResolvedValueOnce({ events: [{ ...event(7, 'assistant_message', '最早的回复'), sessionId: 'first' }], nextSequence: 7, hasEarlier: false, partialTurn: false })
    const onOpenSession = vi.fn()
    const view = render(<Conversation {...props} api={api} sessions={[source, first, child]} session={child}
      events={[]} onBranchSession={vi.fn()} onOpenSession={onOpenSession} />)
    expect(await screen.findByText('上一轮')).toBeTruthy()
    const scroll = view.container.querySelector('.conversation-scroll')!
    Object.defineProperties(scroll, { scrollHeight: { value: 200 }, clientHeight: { value: 400 } })
    fireEvent.wheel(scroll, { deltaY: -100 })
    await screen.findByText('最早的回复')
    expect(recent.mock.calls.map(([id, before]) => [id, before])).toEqual([[source.id, 4], [source.id, 3], [first.id, 8]])
    expect(screen.queryByRole('button', { name: '从此处创建分支' })).toBeNull()
    expect(screen.queryByRole('button', { name: '编辑并重新发送' })).toBeNull()
    expect(view.container.querySelector('[data-focus-seq]')).toBeNull()
    expect(screen.getByText(/旧版分支/)).toBeTruthy()
    expect(view.container.querySelector('img[src*="/sessions/session/"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '分支自 原始会话' }))
    expect(onOpenSession).toHaveBeenCalledWith(source.id, 'right')
    view.rerender(<Conversation {...props} session={child} api={api} readOnly />)
    expect(screen.queryByText('上一轮')).toBeNull()
    expect(recent).toHaveBeenCalledTimes(3)
  })

  it('never requests private ancestors from a shared view', () => {
    const api = new PlatformApi('https://controller.example')
    const recent = vi.spyOn(api, 'recentEvents')
    const child = { ...forkSession, id: 'child', handoffMode: 'branch' as const, handoffFromSessionId: session.id, handoffUpToSequence: 3 }
    render(<Conversation {...props} session={child} sessions={[session]} api={api} events={[change]}
      attachmentUrl={() => ''} onBranchSession={vi.fn()} />)
    expect(recent).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '编辑并重新发送' })).toBeNull()
    expect(screen.queryByRole('button', { name: /创建分支/ })).toBeNull()
  })
})

describe('assistant file deliveries', () => {
  const props = { ...baseProps, session, apiOrigin: 'https://controller.example', busy: false, onAction: vi.fn() }
  const image = { assetId: 'asset_chart', name: '图表.png', size: 80, mediaType: 'image/png', previewable: true }
  const report = { assetId: 'asset_md', name: '报告.md', size: 97, mediaType: 'text/plain; charset=utf-8', previewable: false }
  const zip = { assetId: 'asset_zip', name: '资料.zip', size: 1024, mediaType: 'application/zip', previewable: false }

  it('fetches a historical reply for its owner and leaves a later streaming reply uninterrupted', async () => {
    const api = new PlatformApi('https://controller.example')
    const fetchFile = vi.spyOn(api, 'fetchSessionAttachment').mockResolvedValue(report)
    const onOpenAttachment = vi.fn()
    const owner = { id: 'owner', email: 'owner@example.test', name: 'Owner' }
    const events = [
      event(1, 'assistant_delta', '[报告](file:///C:/private/报'),
      event(2, 'assistant_delta', '告.md)'),
      event(3, 'user_message', '[我的文件](file:///C:/private/other.md)'),
      event(4, 'assistant_delta', '继续'),
    ]
    const options = { ...props, api, currentUser: owner, onOpenAttachment, session: { ...session, ownerId: owner.id }, events }
    const view = render(<Conversation {...options} readOnly />)
    expect(screen.queryByRole('button', { name: /从设备获取/ })).toBeNull()
    view.rerender(<Conversation {...options} currentUser={{ ...owner, id: 'other' }} />)
    expect(screen.queryByRole('button', { name: /从设备获取/ })).toBeNull()
    view.rerender(<Conversation {...options} />)
    expect(screen.getAllByRole('button', { name: /从设备获取/ })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '从设备获取 报告.md' }))
    await waitFor(() => expect(onOpenAttachment).toHaveBeenCalledExactlyOnceWith(report))
    expect(fetchFile).toHaveBeenCalledExactlyOnceWith(session.id, 'event-1', report.name, undefined, expect.any(AbortSignal))
    const updated = [...events,
      event(5, 'file_delivery', '', { sourceEventId: 'event-1', retrieved: true, attachments: [report] }),
      event(6, 'assistant_delta', '写作'),
    ]
    expect(transcript(updated).map(item => item.text)).toEqual(['[报告](file:///C:/private/报告.md)', events[2].text, '继续写作'])
    view.rerender(<Conversation {...options} events={updated} />)
    fireEvent.click(screen.getByRole('button', { name: '报告' }))
    expect(onOpenAttachment).toHaveBeenCalledTimes(2)
    expect(fetchFile).toHaveBeenCalledTimes(1)
  })

  it('turns local links from a streamed reply into previews using only the scoped share URL', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('report contents'))
    vi.stubGlobal('fetch', fetcher)
    const reply = [
      event(1, 'assistant_delta', '[完整报告](file:///C:/private/%E6%8A%A5'),
      event(2, 'assistant_delta', '%E5%91%8A.md#L160-L217)\n\n![对比图](file:///C:/private/图表.png)'),
    ]
    const url = (id: string, preview: boolean) => '/share/' + id + '?viewToken=guest' + (preview ? '&preview=1' : '')
    const view = render(<Conversation {...props} readOnly events={reply} attachmentUrl={url} />)
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(2)
    const events = [
      ...reply,
      event(3, 'file_delivery', '', { sourceEventId: 'event-1', attachments: [report] }),
      event(4, 'file_delivery', '', { sourceEventId: 'event-1', attachments: [image] }),
    ]
    view.rerender(<Conversation {...props} readOnly events={events} attachmentUrl={url} />)
    expect(screen.queryByText('仅在执行设备上')).toBeNull()
    expect(view.container.innerHTML).not.toContain('C:/private')
    expect(screen.getAllByAltText(image.name)).toHaveLength(1)
    expect(screen.getByRole('button', { name: '预览文件 报告.md' })).toBeTruthy()
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '完整报告' }))
    const pane = screen.getByRole('region', { name: report.name })
    expect(await within(pane).findByText('report contents')).toBeTruthy()
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(url(report.assetId, true), expect.anything())
    fireEvent.click(within(pane).getByRole('button', { name: '关闭预览' }))
    fireEvent.click(screen.getByRole('button', { name: '对比图' }))
    expect(within(screen.getByRole('region', { name: image.name })).getByRole('img').getAttribute('src')).toBe(url(image.assetId, true))
  })

  it('links only the named assistant reply, including coalesced or out-of-order messages', () => {
    const pdf = { assetId: 'a_pdf', mediaType: 'application/pdf', name: 'final 1.pdf' }
    const text = '[设计稿](./outputs/final%201.pdf)'
    const events = [
      event(1, 'user_message', '[用户输入](file:///home/报告.md)'),
      event(2, 'assistant_message', '[上一条](file:///home/报告.md)'),
      event(3, 'file_delivery', '', { attachments: [report] }),
      event(4, 'assistant_delta', text),
      event(5, 'assistant_message', text),
      event(6, 'file_delivery', '', { sourceEventId: 'event-5', attachments: [pdf] }),
      event(7, 'file_delivery', '', { sourceEventId: 'event-8', attachments: [report] }),
      event(8, 'assistant_message', '[本条报告](/home/报告.md)'),
      event(9, 'assistant_message', '[未送达](file:///home/报告.md)'),
      { ...event(10, 'file_delivery', '', { sourceEventId: 'event-9', attachments: [report] }), sessionId: 'different' },
    ]
    render(<Conversation {...props} events={events} />)
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '本条报告' })).toBeTruthy()
    const link = screen.getByRole('link', { name: '设计稿' })
    expect(link.getAttribute('download')).toBe('final 1.pdf')
    expect(link.getAttribute('href')).toBe('https://controller.example/api/v1/sessions/session/attachments/a_pdf')
    expect(screen.getByRole('button', { name: '产出物 (2)' })).toBeTruthy()
  })

  it('links an earlier CLI delivery only with a verified receipt and keeps one card', () => {
    const events = [
      event(1, 'file_delivery', '', { attachments: [report] }),
      event(2, 'assistant_message', '[打开报告](报告.md)'),
      event(3, 'file_delivery_link', '', { sourceEventId: 'event-2', assetId: report.assetId }),
      event(4, 'assistant_message', '[别的会话](报告.md)'),
      { ...event(5, 'file_delivery_link', '', { sourceEventId: 'event-4', assetId: report.assetId }), sessionId: 'different' },
      event(6, 'assistant_message', '[缺少文件](报告.md)'),
      event(7, 'file_delivery_link', '', { sourceEventId: 'event-6', assetId: 'missing' }),
    ]
    render(<Conversation {...props} events={events} />)
    expect(screen.getByRole('button', { name: '打开报告' })).toBeTruthy()
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '预览文件 报告.md' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '产出物 (1)' })).toBeTruthy()
  })

  it('keeps verified files with the reply above the actions and preserves the text cutoff', () => {
    const events = [
      event(1, 'file_delivery', '', { attachments: [report] }),
      event(2, 'assistant_delta', '[性能报告](报告.md)'),
      event(3, 'assistant_delta', '和[对比图](图表.png)'),
      event(4, 'file_delivery_link', '', { sourceEventId: 'event-2', assetId: report.assetId }),
      event(5, 'file_delivery', '', { sourceEventId: 'event-2', attachments: [image] }),
    ]
    const onHandoff = vi.fn()
    const view = render(<Conversation {...props} events={events} onHandoff={onHandoff} />)
    const messages = view.container.querySelectorAll('.message-assistant')
    expect(messages).toHaveLength(1)
    expect(messages[0].getAttribute('data-seq-start')).toBe('1')
    expect(messages[0].getAttribute('data-seq-end')).toBe('5')
    const content = messages[0].querySelector('.message-content')!
    expect(content.querySelectorAll('.message-attachments')).toHaveLength(1)
    expect(content.querySelector('.message-attachments + .message-actions-bar')).toBeTruthy()
    expect(content.querySelectorAll('[data-resource-key]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '从此处交接' }))
    expect(onHandoff).toHaveBeenCalledWith({ upToSequence: 3 })
  })

  it('keeps delivery order across intervening tools and turn boundaries', () => {
    const events = [
      event(1, 'assistant_message', '[报告](报告.md)'),
      event(2, 'tool_call', '', { toolCallId: 'check' }),
      event(3, 'file_delivery', '', { sourceEventId: 'event-1', attachments: [report] }),
      event(4, 'user_message', '下一轮'),
      event(5, 'assistant_message', '[图表](图表.png)'),
      event(6, 'status', '', { status: 'idle' }),
      event(7, 'status', '', { status: 'running' }),
      event(8, 'file_delivery', '', { sourceEventId: 'event-5', attachments: [image] }),
    ]
    const view = render(<Conversation {...props} events={events} />)
    expect(Array.from(view.container.querySelectorAll('.message-assistant'), (el) => el.getAttribute('data-focus-seq')))
      .toEqual(['1', '3', '5', '8'])
  })

  it('does not pick an arbitrary attachment for ambiguous paths or duplicate names', () => {
    const events = [
      event(1, 'assistant_message', '[甲](file:///a/报告.md) [乙](file:///b/报告.md) ![图](file:///x/图表.png)'),
      event(2, 'file_delivery', '', { sourceEventId: 'event-1', attachments: [image, { ...image, assetId: 'other' }, report] }),
    ]
    render(<Conversation {...props} events={events} />)
    expect(screen.getAllByText('仅在执行设备上')).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: '预览图片 图表.png' })).toHaveLength(2)
  })

  it('retains controller deliveries across native conversation resumes', () => {
    const events = [
      event(1, 'native_session'), event(2, 'status', '', { status: 'idle' }),
      event(3, 'file_delivery', '', { attachments: [image] }), event(4, 'assistant_message', '已送达'), event(5, 'native_session'),
    ]
    expect(transcript(events).map((item) => item.key)).toEqual(['event-3', 'event-4'])
  })

  it('keeps delivery under one assistant header in sequence with calls and streaming replies', () => {
    const events = [
      event(1, 'assistant_delta', '先看图'),
      event(2, 'tool_call', undefined, { toolCallId: 'deliver' }),
      event(3, 'file_delivery', '', { attachments: [image, image] }),
      event(4, 'tool_result', undefined, { toolCallId: 'deliver', status: 'completed' }),
      event(5, 'assistant_delta', '资料'),
      event(6, 'assistant_delta', '如下'),
      event(7, 'file_delivery', '', { attachments: [zip] }),
      event(8, 'assistant_delta', '结束'),
    ]
    const view = render(<Conversation {...props} events={events} />)
    expect(view.container.querySelectorAll('.transcript .message-meta')).toHaveLength(1)
    expect(Array.from(view.container.querySelectorAll('.transcript [data-focus-seq]'), e => e.getAttribute('data-focus-seq')))
      .toEqual(['1', '4', '3', '6', '7', '8'])
    expect(screen.getByText('资料如下')).toBeTruthy()
    expect(screen.getByRole('button', { name: '产出物 (2)' })).toBeTruthy()
    const button = screen.getByRole('button', { name: '预览图片 图表.png' })
    expect(button.closest('.message-assistant')).toBeTruthy()
    expect(button.querySelector('img')?.src).toBe('https://controller.example/api/v1/sessions/session/attachments/asset_chart?preview=1')
    const download = screen.getByRole('link', { name: /资料\.zip/ })
    expect(download.getAttribute('href')).toBe('https://controller.example/api/v1/sessions/session/attachments/asset_zip')
    expect(download.getAttribute('download')).toBe('资料.zip')
    fireEvent.click(button)
    const pane = screen.getByRole('region', { name: '图表.png' })
    const img = within(pane).getByRole('img', { name: '图表.png' })
    const original = within(pane).getByRole('button', { name: '原始大小' })
    fireEvent.click(img)
    expect(original.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(pane).getByRole('button', { name: '重置视图' }))
    expect(original.getAttribute('aria-pressed')).toBe('false')
    expect(within(pane).getByRole('button', { name: '查看原始大小' })).toBeTruthy()
    expect(within(pane).getByRole('link', { name: '下载原图' }).getAttribute('download')).toBe('图表.png')
  })

  it('previews text only on request via the shared session resolver and leaves markup inert', async () => {
    const text = '# 报告\n\n<script>bad()</script>\n\n![image](https://example.invalid/a.png) [link](file:///data.txt)\n\n| 任务 | 结果 |\n| -- | -- |\n| 预览 | OK |'
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(text))
    vi.stubGlobal('fetch', fetcher)
    const events = [event(1, 'file_delivery', '', { attachments: [report, image, zip] })]
    const url = (id: string, preview: boolean) => '/share/' + id + (preview ? '?preview=1' : '')
    render(<Conversation {...props} readOnly events={events} attachmentUrl={url} />)
    expect(screen.getByAltText('图表.png').getAttribute('src')).toBe(url(image.assetId, true))
    expect(screen.getByRole('link', { name: /资料\.zip/ }).getAttribute('href')).toBe(url(zip.assetId, false))
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '预览文件 报告.md' }))
    const pane = screen.getByRole('region', { name: '报告.md' })
    expect(await within(pane).findByRole('heading', { name: '报告' })).toBeTruthy()
    const preview = within(pane).getByRole('article', { name: '报告预览' })
    expect(within(preview).getByRole('cell', { name: 'OK' })).toBeTruthy()
    expect(preview.querySelector('a, img, script, iframe')).toBeNull()
    expect(preview.textContent).not.toContain('data.txt')
    fireEvent.click(within(pane).getByRole('button', { name: /预览视图 文档/ }))
    fireEvent.click(await screen.findByRole('option', { name: '源码' }))
    expect(pane.querySelector('pre')?.textContent).toBe(text)
    fireEvent.click(within(pane).getByRole('button', { name: /预览视图 源码/ }))
    fireEvent.click(await screen.findByRole('option', { name: '文档' }))
    expect(within(pane).getByRole('article')).toBeTruthy()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(url(report.assetId, true), expect.objectContaining({ credentials: 'include', redirect: 'error' }))
    expect(pane.querySelector('img, script, iframe')).toBeNull()
    expect(within(pane).getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe(url(report.assetId, false))
  })

  it('keeps one-click archive download and only requests a bounded inert ZIP directory on demand', async () => {
    const indexType = 'application/vnd.forkself.zip-index+json'
    const entries = Array.from({ length: 101 }, (_, i) => ({ name: i === 0 ? '<img src=x>.png' : `src/${i}.ts`, size: 123 }))
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ entries, total: 160, truncated: true }), {
      headers: { 'Content-Type': indexType },
    }))
    vi.stubGlobal('fetch', fetcher)
    const events = [
      event(1, 'user_message', '', { attachments: [{ ...zip, assetId: 'user_zip', name: '输入.zip' }] }),
      event(2, 'file_delivery', '', { attachments: [
        zip,
        { ...zip, assetId: 'unknown', name: '其他.zip', mediaType: 'application/octet-stream' },
        { ...zip, assetId: 'office', name: '方案.docx' },
      ] }),
    ]
    const url = (id: string, preview: boolean) => '/share/' + id + (preview ? '?preview=1' : '')
    render(<Conversation {...props} readOnly events={events} attachmentUrl={url} />)
    expect(screen.getByRole('link', { name: /资料\.zip/ }).getAttribute('href')).toBe('/share/asset_zip')
    expect(screen.getAllByRole('button', { name: /预览压缩包/ })).toHaveLength(1)
    expect(screen.getByRole('link', { name: /方案\.docx/ }).getAttribute('href')).toBe('/share/office')
    expect(fetcher).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '预览压缩包 资料.zip' }))
    const pane = screen.getByRole('region', { name: '资料.zip' })
    const list = await within(pane).findByRole('list', { name: '压缩包目录' })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('/share/asset_zip?preview=1', expect.objectContaining({
      method: 'GET', headers: { Accept: indexType }, credentials: 'include', redirect: 'error',
    }))
    expect(within(pane).getByText('共 160 项，仅显示前 100 项')).toBeTruthy()
    expect(within(list).getAllByRole('listitem')).toHaveLength(100)
    expect(within(list).getByText('<img src=x>.png')).toBeTruthy()
    expect(list.querySelector('img, a, iframe')).toBeNull()
    expect(within(pane).getByRole('link', { name: '下载文件' }).getAttribute('href')).toBe('/share/asset_zip')
  })

  it.each(['application/zip', 'application/vnd.forkself.zip-index+json'])('leaves a download when a %s ZIP index is unavailable or invalid', async (type) => {
    const body = JSON.stringify({ entries: [{ name: 'x', size: -1 }], total: 1, truncated: false })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': type } })))
    render(<Conversation {...props} events={[event(1, 'file_delivery', '', { attachments: [zip] })]} />)
    fireEvent.click(screen.getByRole('button', { name: '预览压缩包 资料.zip' }))
    const pane = screen.getByRole('region', { name: '资料.zip' })
    expect(await within(pane).findByRole('alert')).toBeTruthy()
    expect(within(pane).getByRole('link', { name: '下载文件' }).getAttribute('download')).toBe('资料.zip')
  })

  it('skips malformed events and does not preview untrusted image types or oversized reports', () => {
    const events = [
      event(1, 'file_delivery', '', { attachments: [null, {}, { assetId: '..' }, { assetId: 'a/b' }] }),
      event(2, 'assistant_message', '正文', { attachments: [image] }),
      event(3, 'file_delivery', '', { attachments: [{ ...image, mediaType: 'image/svg+xml', name: '图.svg', size: 1 << 20 }, { ...report, size: 2 << 20 }] }),
    ]
    const view = render(<Conversation {...props} events={events} />)
    expect(view.container.querySelectorAll('.message-assistant')).toHaveLength(2)
    expect(view.container.querySelectorAll('.message-attachments img')).toHaveLength(0)
    expect(screen.getByRole('link', { name: /图\.svg/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /报告\.md/ })).toBeTruthy()
  })

  it('stops overlong previews even with underreported sizes and preserves the download', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('x'.repeat((1 << 20) + 1))))
    render(<Conversation {...props} events={[event(1, 'file_delivery', '', { attachments: [report] })]} />)
    fireEvent.click(screen.getByRole('button', { name: '预览文件 报告.md' }))
    expect(await screen.findByText('无法预览此文件，请尝试下载。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '下载文件' })).toBeTruthy()
  })
})

describe('session inbox', () => {
  it('only lets the owner resume an account hold and explains message priority', async () => {
    const held: Session = { ...session, ownerId: 'me', accountFailureHold: true, circuitBroken: true }
    const action = vi.fn().mockResolvedValue(true)
    const user = { id: 'me', email: 'me@example.com', name: 'Owner' }
    const view = render(<Conversation {...baseProps} session={held} currentUser={{ ...user, id: 'other' }} busy={false} onAction={action} />)
    expect(screen.getByText(/等待会话所有者恢复/)).toBeTruthy()
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).disabled).toBe(true)
    expect(screen.queryByText(/连续自动唤醒/)).toBeNull()
    expect(action).not.toHaveBeenCalled()
    view.rerender(<Conversation {...baseProps} session={held} currentUser={user} busy={false} onAction={action} />)
    expect(screen.getByText(/新消息会优先处理/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '继续核对' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith('messages', { text: '继续核对' }))
    view.rerender(<Conversation {...baseProps} session={{ ...held, accountFailureHold: false }} currentUser={user} busy={false} onAction={action} />)
    expect(screen.getByText(/连续自动唤醒/)).toBeTruthy()
  })

  const running: Session = { ...session, status: 'running', capabilities: { ...capabilities, steer: true } }
  const items = ['第一条', '第二条'].map((text, index) => ({
    id: `env_${index}`, kind: 'user_message', text, createdAt: session.createdAt,
  }))

  function renderInbox(fetcher: ReturnType<typeof vi.fn>, onSendMessage = vi.fn()) {
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    render(
      <Conversation {...baseProps} session={{ ...running, queuedInboxCount: 2 }} busy={false} onAction={vi.fn()}
        onSendMessage={onSendMessage}
        onLoadSessionInbox={() => api.listSessionInbox(session.id)}
        onReorderQueuedMessages={ids => api.reorderSessionInbox(session.id, ids)}
        onSteerQueuedMessage={id => api.steerSessionInbox(session.id, id)}
        onCancelQueuedMessage={async id => { await api.cancelInboxItem(session.id, id); return true }}
      />,
    )
  }

  const queuedImage = { assetId: 'asset_q', name: 'queue.png', size: 3, mediaType: 'image/png', previewable: true }

  it('previews an image-only follow-up, edits and requeues it without reuploading, and keeps withdrawal separate', async () => {
    const onUploadAsset = vi.fn().mockResolvedValue(queuedImage)
    const onCancelQueuedMessage = vi.fn().mockResolvedValue(true)
    const onSendMessage = vi.fn().mockResolvedValueOnce({ queued: true, envelopeId: 'env_image' })
      .mockResolvedValueOnce({ queued: true, envelopeId: 'env_edited' })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    function WithDraft() {
      const [attachments, setAttachments] = useState<ComposerAttachmentItem[]>([])
      return <Conversation {...baseProps} session={{ ...running, projectId: 'p' }} busy={false}
        apiOrigin="https://controller.example" onAction={vi.fn()} attachments={attachments} onAttachmentsChange={setAttachments}
        onUploadAsset={onUploadAsset} onSendMessage={onSendMessage} onCancelQueuedMessage={onCancelQueuedMessage} />
    }
    render(<WithDraft />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.paste(input, { clipboardData: { files: [new File(['abc'], 'queue.png', { type: 'image/png' })] } })
    fireEvent.click(await screen.findByRole('button', { name: '加入排队' }))
    const preview = await screen.findByLabelText('预览排队附件 queue.png')
    const asset = 'https://controller.example/api/v1/assets/asset_q/content'
    expect(revoke).toHaveBeenCalledWith('blob:original')
    expect(preview.querySelector('img')?.src).toBe(asset + '?preview=1')
    fireEvent.click(preview)
    const pane = screen.getByRole('region', { name: queuedImage.name })
    expect(within(pane).getByRole('link', { name: '下载原图' }).getAttribute('href')).toBe(asset)
    fireEvent.click(within(pane).getByLabelText('关闭预览'))
    fireEvent.click(screen.getByLabelText('返回编辑'))
    expect((await screen.findByAltText(queuedImage.name)).getAttribute('src')).toBe(asset + '?preview=1')
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: '修改说明' } })
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    await screen.findByText('修改说明', { selector: '.composer-queue-text' })
    expect(onSendMessage).toHaveBeenLastCalledWith({ text: '修改说明', queueIfBusy: true, attachments: [queuedImage] })
    expect(onUploadAsset).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByLabelText('撤回排队消息'))
    await waitFor(() => expect(screen.queryByLabelText('排队中的消息')).toBeNull())
    expect(onCancelQueuedMessage.mock.calls).toEqual([['env_image'], ['env_edited']])
    expect(screen.queryByLabelText('待发送附件')).toBeNull()
    expect(input.value).toBe('')
  })

  it('keeps attachments across inbox reload, reorder and a refused withdrawal, then restores them with the draft', async () => {
    const files = [queuedImage, { assetId: 'file', name: 'notes.txt', mediaType: 'text/plain', size: 5, previewable: false }]
    const queued = { ...items[0], text: '原说明', attachments: files }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [queued, items[1]] }))
      .mockResolvedValueOnce(Response.json({ items: [items[1], queued] }))
      .mockResolvedValueOnce(Response.json({ cancelled: false }))
      .mockResolvedValueOnce(Response.json({ cancelled: true }))
    const onSendMessage = vi.fn().mockResolvedValue({ queued: true, envelopeId: 'edited' })
    renderInbox(fetcher, onSendMessage)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '已有草稿' } })
    fireEvent.keyDown((await screen.findByText('原说明')).parentElement!, { key: 'ArrowDown', altKey: true })
    const edit = () => screen.getAllByLabelText('返回编辑')[1] as HTMLButtonElement
    await waitFor(() => expect(edit().disabled).toBe(false))
    fireEvent.click(edit())
    await screen.findByText(/服务未确认撤回排队消息/)
    expect(screen.getByLabelText('预览排队附件 queue.png')).toBeTruthy()
    expect(input.value).toBe('已有草稿')
    expect(screen.queryByLabelText('待发送附件')).toBeNull()
    fireEvent.click(edit())
    await screen.findByAltText('queue.png')
    expect(input.value).toBe('已有草稿\n\n原说明')
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith({ text: '已有草稿\n\n原说明', attachments: files, queueIfBusy: true }))
  })

  it('never withdraws a message that would overflow the attachment limit when merged into the draft', async () => {
    const cancel = vi.fn()
    const load = vi.fn().mockResolvedValue([{ ...items[0], attachments: [queuedImage] }])
    const attachments = Array.from({ length: 8 }, (_, i) => ({ ...queuedImage, localId: String(i), assetId: 'existing_' + i, status: 'ready' as const }))
    render(<Conversation {...baseProps} session={running} busy={false} onAction={vi.fn()}
      attachments={attachments} onAttachmentsChange={vi.fn()} onLoadSessionInbox={load} onCancelQueuedMessage={cancel} />)
    fireEvent.click(await screen.findByLabelText('返回编辑'))
    await screen.findByText(/合并后将超过 8 个附件/)
    expect(cancel).not.toHaveBeenCalled()
    expect(screen.getByLabelText('排队中的消息')).toBeTruthy()
  })

  it('preserves queued messages when the merged files would exceed 64 MiB', async () => {
    const cancel = vi.fn()
    const load = vi.fn().mockResolvedValue([{ ...items[0], attachments: [queuedImage] }])
    const attachments = [{ ...queuedImage, localId: 'local', assetId: 'existing', status: 'ready' as const, size: 64 * 1024 * 1024 }]
    render(<Conversation {...baseProps} session={running} busy={false} onAction={vi.fn()}
      attachments={attachments} onAttachmentsChange={vi.fn()} onLoadSessionInbox={load} onCancelQueuedMessage={cancel} />)
    fireEvent.click(await screen.findByLabelText('返回编辑'))
    await screen.findByText(/合并后将超过 64 MiB/)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('supports editing a legacy ID-only file without losing the rest of the inbox', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [{ ...items[0], text: '', attachments: [{ assetId: 'legacy' }] }, items[1]] }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
    const onSendMessage = vi.fn().mockResolvedValue(null)
    renderInbox(fetcher, onSendMessage)
    fireEvent.click((await screen.findAllByLabelText('返回编辑'))[0])
    await screen.findByLabelText('移除附件 附件')
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith({
      text: '', queueIfBusy: true, attachments: [expect.objectContaining({ assetId: 'legacy' })],
    }))
    expect(screen.getByText('第二条')).toBeTruthy()
    expect(screen.getByLabelText('待发送附件')).toBeTruthy()
  })

  it('restores generated attachments and merges duplicate IDs only once', async () => {
    const generated = { ...queuedImage, assetId: 'review', name: '标注.png' }
    const onSendMessage = vi.fn().mockResolvedValueOnce({ queued: true, envelopeId: 'env_review', queuedAttachments: [generated, queuedImage] })
    const onUploadAsset = vi.fn().mockResolvedValue(queuedImage)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    render(<Conversation {...baseProps} session={running} busy={false} onAction={vi.fn()}
      onSendMessage={onSendMessage} onUploadAsset={onUploadAsset} onCancelQueuedMessage={vi.fn().mockResolvedValue(true)} />)
    const input = screen.getByLabelText('会话消息')
    fireEvent.change(input, { target: { value: '标注说明' } })
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    await screen.findByLabelText('预览排队附件 标注.png')
    fireEvent.paste(input, { clipboardData: { files: [new File(['abc'], 'queue.png', { type: 'image/png' })] } })
    await screen.findByRole('button', { name: '加入排队' })
    fireEvent.click(screen.getByLabelText('返回编辑'))
    await screen.findByAltText('标注.png')
    expect(screen.getAllByAltText('queue.png')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    expect(onSendMessage).toHaveBeenLastCalledWith({ text: '标注说明', attachments: [queuedImage, generated], queueIfBusy: true })
    expect(onUploadAsset).toHaveBeenCalledOnce()
  })

  it.each(['resident', 'timer'])('distinguishes internal %s messages from a connector with the same name', async (source) => {
    renderInbox(vi.fn().mockResolvedValueOnce(Response.json({ items: [
      { ...items[0], source, kind: 'message' },
      { ...items[1], source, kind: 'connector' },
    ] })))
    await screen.findByText('待发送 · 2 条')
    expect(screen.getByText('第一条').parentElement!.querySelectorAll('button')).toHaveLength(0)
    expect(screen.getByText('第二条').parentElement!.querySelector('[aria-label="引导"]')).toBeTruthy()
  })

  it('leaves scheduled notifications to the dispatcher without disabling user queue actions', async () => {
    const notification = { ...items[0], source: 'messaging', kind: 'message', scheduledOnly: true }
    renderInbox(vi.fn().mockResolvedValueOnce(Response.json({ items: [notification, items[1]] })))
    await screen.findByText('待发送 · 2 条')
    expect(screen.getByText('第一条').parentElement!.querySelectorAll('button')).toHaveLength(0)
    expect(screen.getByText('第二条').parentElement!.querySelector('[aria-label="引导"]')).toBeTruthy()
    expect(screen.getAllByLabelText('撤回排队消息')).toHaveLength(1)
  })

  it('allows manually steering or dismissing queued session_watch notifications without offering draft edit', async () => {
    const watchItem = { ...items[0], source: 'session_watch', kind: 'session_watch', text: 'Session session_child: completed.' }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [watchItem] }))
      .mockResolvedValueOnce(Response.json({ ok: true, mode: 'steer' }))
    renderInbox(fetcher)
    await screen.findByText('待发送 · 1 条')
    const row = screen.getByText('Session session_child: completed.').parentElement!
    expect(row.querySelector('[aria-label="引导"]')).toBeTruthy()
    expect(row.querySelector('[aria-label="撤回排队消息"]')).toBeTruthy()
    expect(row.querySelector('[aria-label="返回编辑"]')).toBeNull()
    fireEvent.click(row.querySelector('[aria-label="引导"]')!)
    await screen.findByText('已引导注入当前回合')
    expect(fetcher.mock.calls[1][0]).toMatch(/inbox\/env_0\/steer$/)
    expect(fetcher.mock.calls[1][1].method).toBe('POST')
  })

  it('keeps a new envelope across a slow initial read and deduplicates it on refresh', async () => {
    let finishRead!: (value: typeof items) => void
    const load = vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { finishRead = resolve }))
      .mockResolvedValueOnce(items)
      .mockResolvedValueOnce([])
    const props = {
      ...baseProps, busy: false, onAction: vi.fn(), onLoadSessionInbox: load,
      onSendMessage: vi.fn().mockResolvedValue({ queued: true, envelopeId: 'env_1' }),
    }
    const view = render(<Conversation {...props} session={{ ...running, queuedInboxCount: 0 }} />)
    const input = screen.getByLabelText('会话消息')
    fireEvent.change(input, { target: { value: '第二条' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('待发送 · 1 条')
    await act(async () => finishRead(items.slice(0, 1)))
    expect(screen.getByText('待发送 · 2 条')).toBeTruthy()
    view.rerender(<Conversation {...props} session={{ ...running, queuedInboxCount: 2 }} />)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
    expect(screen.getAllByText('第二条')).toHaveLength(1)
    view.rerender(<Conversation {...props} session={{ ...running, id: 'other' }} />)
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3))
    expect(screen.queryByLabelText('排队中的消息')).toBeNull()
  })

  it('loads the inbox, persists drops optimistically and rolls back before a keyboard retry', async () => {
    let rejectOrder!: (error: Error) => void
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items }))
      .mockReturnValueOnce(new Promise((_, reject) => { rejectOrder = reject }))
      .mockResolvedValueOnce(Response.json({ items: [...items].reverse() }))
    renderInbox(fetcher)
    await screen.findByText('待发送 · 2 条')
    expect(fetcher.mock.calls[0][0]).toBe('https://controller.example/api/v1/sessions/session/inbox')
    const first = screen.getByText('第一条').parentElement!
    const second = screen.getByText('第二条').parentElement!
    const order = () => Array.from(document.querySelectorAll('.composer-queue-text'), node => node.textContent)
    fireEvent.dragStart(first, { dataTransfer: { setData: vi.fn() } })
    fireEvent.dragOver(second)
    expect(second.dataset.drop).toBe('after')
    fireEvent.drop(second)
    expect(order()).toEqual(['第二条', '第一条'])
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    const [url, init] = fetcher.mock.calls[1]
    expect(url).toBe('https://controller.example/api/v1/sessions/session/inbox/order')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ envelopeIds: ['env_1', 'env_0'] })
    rejectOrder(new Error('排序失败'))
    await waitFor(() => expect(order()).toEqual(['第一条', '第二条']))
    fireEvent.keyDown(second, { key: 'ArrowUp', altKey: true })
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
    expect(order()).toEqual(['第二条', '第一条'])
  })

  it('withdraws before appending to a draft and steers the remaining item', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ items }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, mode: 'steer' }))
    renderInbox(fetcher)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '已有草稿' } })
    fireEvent.click((await screen.findAllByLabelText('返回编辑'))[0])
    expect(input.value).toBe('已有草稿')
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(input.value).toBe('已有草稿\n\n第一条')
    expect(input.selectionStart).toBe(input.value.length)
    expect(fetcher.mock.calls[1][0]).toMatch(/inbox\/env_0$/)
    expect(fetcher.mock.calls[1][1].method).toBe('DELETE')
    fireEvent.click(within(screen.getByLabelText('排队中的消息')).getByRole('button', { name: '引导' }))
    await screen.findByText('已引导注入当前回合')
    expect(fetcher.mock.calls[2][0]).toMatch(/inbox\/env_1\/steer$/)
    expect(fetcher.mock.calls[2][1].method).toBe('POST')
    expect(screen.queryByLabelText('排队中的消息')).toBeNull()
  })

  it('steers from the busy composer by Ctrl/Cmd+Enter while plain Enter queues with only two action buttons', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ mode: 'steer' }))
      .mockResolvedValueOnce(Response.json({ mode: 'interrupt_and_send', commandId: 'cmd' }))
      .mockResolvedValueOnce(Response.json({ queued: true, envelopeId: 'env_0' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example', 'token')
    render(<Conversation {...baseProps} session={running} busy={false} onAction={vi.fn()}
      onSendMessage={payload => api.sendMessage(session.id, payload)} />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    expect(screen.queryByRole('button', { name: '引导' })).toBeNull()
    for (const [text, mod] of [['Ctrl快捷键', { ctrlKey: true }], ['Meta快捷键', { metaKey: true }], ['普通回车', {}]] as const) {
      fireEvent.change(input, { target: { value: text } })
      fireEvent.keyDown(input, { key: 'Enter', ...mod })
      await waitFor(() => expect(input.value).toBe(''))
    }
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { text: 'Ctrl快捷键', steer: true }, { text: 'Meta快捷键', steer: true }, { text: '普通回车', queueIfBusy: true },
    ])
    expect(screen.getByText('待发送 · 1 条')).toBeTruthy()
  })
})

describe('conversation command transitions', () => {
  it('keeps the latest message in view across layout changes only while following the tail', () => {
    const observers = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private notify: () => void) {}
      observe(element: Element) { observers.set(element, this.notify) }
      disconnect() {
        for (const [element, notify] of observers) if (notify === this.notify) observers.delete(element)
      }
    })
    const view = render(<Conversation {...baseProps} events={[event(1, 'user_message', '内容')]} session={session} busy={false} onAction={vi.fn()} />)
    const scroll = view.container.querySelector('.conversation-scroll')!
    const content = view.container.querySelector('.transcript')!
    Object.defineProperties(scroll, { scrollHeight: { value: 1200 }, clientHeight: { value: 400 } })
    observers.get(content)!()
    expect(scroll.scrollTop).toBe(1200)
    scroll.scrollTop = 200
    fireEvent.scroll(scroll)
    observers.get(content)!()
    observers.get(scroll)!()
    expect(scroll.scrollTop).toBe(200)
    fireEvent.click(screen.getByRole('button', { name: '回到最新' }))
    scroll.scrollTop = 0
    observers.get(scroll)!()
    expect(scroll.scrollTop).toBe(1200)
    view.unmount()
    expect(observers.has(content)).toBe(false)
  })

  it('shows the first received text without a replay queue and leaves a reader scrolled above the tail', () => {
    const initial = [event(1, 'user_message', 'Synthetic prompt')]
    const view = render(<Conversation {...baseProps} events={initial} session={{ ...session, status: 'running' }} busy={false} onAction={vi.fn()} />)
    const scroller = view.container.querySelector('.conversation-scroll') as HTMLDivElement
    Object.defineProperties(scroller, { scrollHeight: { value: 1000, configurable: true }, clientHeight: { value: 200, configurable: true } })
    scroller.scrollTop = 100
    fireEvent.scroll(scroller)
    view.rerender(<Conversation {...baseProps} events={[...initial, event(2, 'assistant_delta', '首字立即可见')]} session={{ ...session, status: 'running' }} busy={false} onAction={vi.fn()} />)
    expect(screen.getByText('首字立即可见')).toBeTruthy()
    expect(scroller.scrollTop).toBe(100)
    expect(screen.getByRole('button', { name: '回到最新' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '回到最新' }))
    expect(scroller.scrollTop).toBe(1000)
  })

  it('passes explicit native configuration from the actual conversation composer into follow-up messages', async () => {
    const action = vi.fn(async () => true)
    const option = { id: 'thought_level', name: '思考强度', type: 'select' as const, currentValue: 'default-native', options: [{ value: 'default-native', name: 'Native default' }, { value: 'deep-native', name: 'Native deep' }] }
    render(<Conversation {...baseProps} machine={{ ...machine, sessionConfig: true }} session={{ ...session, modelId: 'native-a' }} busy={false} onAction={action} models={[{ id: 'native-a', name: 'Native A', configOptions: [option] }]} modelSelection />)
    fireEvent.change(screen.getByLabelText('会话消息'), { target: { value: '追问并修改原生思考设置' } })
    fireEvent.click(screen.getByRole('button', { name: /模型 Native A · Native default/ }))
    const thinkingGroup = within(screen.getByRole('dialog', { name: '选择模型' })).getByRole('group', { name: '思考强度' })
    fireEvent.change(within(thinkingGroup).getByRole('slider', { name: '思考强度' }), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith('messages', { text: '追问并修改原生思考设置', modelId: 'native-a', configOptions: { thought_level: 'deep-native' } }))
  })
  it.each(['running', 'waiting_permission'] as const)('keeps the stop action visible while %s is busy and remounts a distinct send control when idle', (status) => {
    const onAction = vi.fn().mockResolvedValue(true)
    const activeSession = { ...session, status }
    const view = render(<Conversation {...baseProps} session={activeSession} busy={false} onAction={onAction} />)
    const stop = screen.getByRole('button', { name: '停止回合' }) as HTMLButtonElement
    fireEvent.click(stop)
    expect(onAction).toHaveBeenCalledExactlyOnceWith('interrupt')
    view.rerender(<Conversation {...baseProps} session={activeSession} busy onAction={onAction} />)
    expect(screen.getByRole('button', { name: '停止回合' })).toBe(stop)
    expect(stop.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '发送消息' })).toBeNull()
    view.rerender(<Conversation {...baseProps} session={activeSession} busy={false} onAction={onAction} />)
    expect(screen.getByRole('button', { name: '停止回合' })).toBe(stop)
    expect(stop.disabled).toBe(false)
    view.rerender(<Conversation {...baseProps} session={session} busy={false} onAction={onAction} />)
    expect(screen.getByRole('button', { name: '发送消息' })).not.toBe(stop)
    expect(stop.isConnected).toBe(false)
  })

  it('preserves a new draft edited while the previous message is awaiting confirmation', async () => {
    let finish!: (success: boolean) => void
    const onAction = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    render(<Conversation {...baseProps} session={session} busy={false} onAction={onAction} />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '  第一条消息  ' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    expect(onAction).toHaveBeenCalledExactlyOnceWith('messages', { text: '第一条消息' })
    fireEvent.change(input, { target: { value: '这是等待期间编辑的新草稿' } })
    await act(async () => { finish(true) })
    expect(input.value).toBe('这是等待期间编辑的新草稿')
  })

  it('clears only an unchanged submitted draft after confirmation', async () => {
    let finish!: (success: boolean) => void
    const onAction = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    render(<Conversation {...baseProps} session={session} busy={false} onAction={onAction} />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '等待确认的原稿' } })
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await act(async () => { finish(true) })
    expect(input.value).toBe('')
  })

  it('keeps a shared draft across panes with distinct accessible textarea labels', async () => {
    let finish!: (success: boolean) => void
    const onAction = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    function TwoPanes() {
      const [draft, setDraft] = useState('')
      return <>{['left', 'right'].map((pane) => <Conversation key={pane} {...baseProps} session={session} busy={false} onAction={onAction} draft={draft} onDraftChange={setDraft} />)}</>
    }
    render(<TwoPanes />)
    const inputs = screen.getAllByLabelText('会话消息') as HTMLTextAreaElement[]
    expect(inputs).toHaveLength(2)
    expect(inputs[0].id).not.toBe(inputs[1].id)
    fireEvent.change(inputs[0], { target: { value: '跨面板草稿' } })
    expect(inputs[1].value).toBe('跨面板草稿')
    fireEvent.click(screen.getAllByRole('button', { name: '发送消息' })[0])
    fireEvent.change(inputs[1], { target: { value: '等待期间的新草稿' } })
    await act(async () => { finish(true) })
    expect(inputs[0].value).toBe('等待期间的新草稿')
    expect(inputs[1].value).toBe('等待期间的新草稿')
  })

  it('disables the same permission in both panes after a successful shared answer', async () => {
    let finish!: (success: boolean) => void
    const onAction = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    const events: SessionEvent[] = [{ eventId: 'permission-event', sessionId: session.id, sequence: 1, type: 'permission_request', createdAt: session.createdAt, data: { requestId: 'permission-1', title: '允许读取目录？', options: [{ id: 'allow-once', name: '允许一次' }] } }]
    function TwoPanes() {
      const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set())
      return <>{['left', 'right'].map((pane) => <Conversation key={pane} {...baseProps} events={events} session={{ ...session, status: 'waiting_permission' }} busy={false} onAction={onAction} answeredRequestIds={answered} onPermissionAnswered={(id) => setAnswered((current) => new Set([...current, id]))} />)}</>
    }
    render(<TwoPanes />)
    const options = screen.getAllByRole('button', { name: '允许一次' }) as HTMLButtonElement[]
    expect(options.every((button) => !button.disabled)).toBe(true)
    fireEvent.click(options[0])
    expect(onAction).toHaveBeenCalledExactlyOnceWith('permissions', { requestId: 'permission-1', optionId: 'allow-once' })
    await act(async () => { finish(true) })
    expect(options.every((button) => button.disabled)).toBe(true)
    fireEvent.click(options[1])
    expect(onAction).toHaveBeenCalledTimes(1)
  })
})

describe('readable conversation diagnostics', () => {
  it('groups an initialization timeout across notice, error, session and startup feedback while preserving action failures', () => {
    const timeout = 'ACP initialization context deadline exceeded'
    const onAction = vi.fn(), onReopen = vi.fn()
    const events = [event(1, 'notice', timeout), event(2, 'error', timeout), event(3, 'notice', '工作目录已确认')]
    const view = render(<Conversation {...baseProps} events={events} session={{ ...session, status: 'error', error: timeout }} startupError={timeout} actionError="结束会话请求被拒绝" draft="尚未发送的首条文字" busy={false} onAction={onAction} onReopen={onReopen} />)
    expect(screen.getAllByRole('region', { name: 'Harness 初始化超时' })).toHaveLength(1)
    expect(screen.getByText('工作目录已确认')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('结束会话请求被拒绝')
    expect(screen.getByLabelText('未发送的消息').textContent).toBe('尚未发送的首条文字')
    expect(document.querySelector('.message-user')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }))
    expect(onReopen).toHaveBeenCalledOnce()
    expect(onAction).not.toHaveBeenCalled()
    view.rerender(<Conversation {...baseProps} events={events} session={{ ...session, status: 'error', error: timeout }} draft="尚未发送的首条文字" readOnly busy={false} onAction={onAction} onReopen={onReopen} />)
    expect(screen.queryByRole('button', { name: '重新开始' })).toBeNull()
  })

  it('keeps a new action rejection visible even if its text matches a historical diagnostic', () => {
    const timeout = 'ACP initialization context deadline exceeded'
    render(<Conversation {...baseProps} events={[event(1, 'error', timeout)]} session={session} actionError={timeout} busy={false} onAction={vi.fn()} />)
    expect(screen.getByRole('region', { name: 'Harness 初始化超时' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(timeout)
  })

  it('groups the screenshot error chain across idle and tucks duplicate count inside technical details', () => {
    const events = [event(1, 'user_message', '你好'), event(2, 'error', modelError), event(3, 'status', undefined, { status: 'idle' }), event(4, 'notice', `Codex: ${modelError}`), event(5, 'error', `Codex: ${modelError}`)]
    render(<Conversation {...baseProps} events={events} session={{ ...session, error: `Codex: ${modelError}` }} busy={false} onAction={vi.fn()} />)
    expect(screen.getAllByRole('region', { name: '当前模型不可用' })).toHaveLength(1)
    expect(document.querySelector('.diagnostic-heading')?.textContent).not.toContain('3')
    expect(document.querySelector('.diagnostic-details')?.textContent).toContain('已合并 3 条重复诊断记录')
    expect(document.querySelectorAll('.page-error')).toHaveLength(0)
    expect(screen.getByText(/在执行机器/)).toBeTruthy()
    expect(document.querySelector('.diagnostic-details pre')?.textContent).toContain('事件 2')
    expect(document.querySelector('.diagnostic-details pre')?.textContent).toContain('事件 5')
    expect(document.querySelectorAll('.message-user strong')).toHaveLength(1)
    expect(document.querySelector('.message-user .message-avatar')?.textContent).not.toContain('你')
  })

  it('retains different errors and audit notices, and starts a new group for a user retry or turn', () => {
    const events = [event(1, 'error', modelError), event(2, 'notice', '工作目录已确认'), event(3, 'error', 'Connection refused'), event(4, 'error', `Codex: ${modelError}`), event(5, 'user_message', '再试一次'), event(6, 'error', modelError), event(7, 'status', undefined, { status: 'running' }), event(8, 'error', modelError)]
    const items = transcript(events)
    const diagnostics = items.filter((item) => item.role === 'diagnostic')
    expect(diagnostics).toHaveLength(4)
    expect(diagnostics[0].reports).toHaveLength(2)
    expect(diagnostics[2].reports).toHaveLength(1)
    expect(diagnostics[3].reports).toHaveLength(1)
    expect(items.some((item) => item.role === 'notice' && item.text === '工作目录已确认')).toBe(true)
  })

  it('keeps incomplete diagnostic identities separate instead of merging omitted payload differences', () => {
    const raw = (tail: string) => JSON.stringify({ error: { message: 'unsupported model', code: 'unsupported_model', details: [...Array.from({ length: 350 }, () => 'same'), tail] } })
    const items = transcript([event(1, 'error', raw('a')), event(2, 'error', raw('b'))])
    expect(items.filter((item) => item.role === 'diagnostic')).toHaveLength(2)
  })

  it('shows a session-only failure and renders unknown HTML-shaped details as text', () => {
    const hostile = '<img src=x onerror=alert(1)> unexpected failure'
    render(<Conversation {...baseProps} session={{ ...session, error: hostile }} busy={false} onAction={vi.fn()} />)
    expect(document.querySelectorAll('.diagnostic-card')).toHaveLength(1)
    expect(document.querySelector('.diagnostic-details pre')?.textContent).toContain(hostile)
    expect(document.querySelector('.diagnostic-card img')).toBeNull()
  })

  it('copies only this diagnostic with feedback, excluding user messages and sensitive fields', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const raw = JSON.stringify({ error: { code: 'model_not_found', message: 'Model unavailable', api_key: 'do-not-copy-key' } })
    const events = [event(1, 'user_message', 'private-user-message-never-copy'), event(2, 'error', raw)]
    render(<Conversation {...baseProps} events={events} session={session} busy={false} onAction={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '复制诊断' }))
    await screen.findByText('诊断已复制')
    const copied = String(writeText.mock.calls[0][0])
    expect(copied).toContain('当前模型不可用')
    expect(copied).not.toContain('private-user-message-never-copy')
    expect(copied).not.toContain('do-not-copy-key')
  })

  it('keeps details available when the clipboard is unavailable', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    render(<Conversation {...baseProps} events={[event(1, 'error', modelError)]} session={session} busy={false} onAction={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '复制诊断' }))
    await screen.findByText('复制失败，请展开原始诊断后手动复制。')
    expect(document.querySelector('.diagnostic-details pre')?.textContent).toContain('model_not_found')
  })
})

describe('composer and header experience', () => {
  it('highlights known skills in human messages when the catalog arrives, excluding replies, links, code and notices', () => {
    const events = [
      event(1, 'user_message', '$case-drive，继续 $case-drive。$other `$case-drive` [$case-drive](https://example.org)\n\n```sh\n$case-drive\n```'),
      event(2, 'assistant_message', '$case-drive'),
      event(3, 'user_message', '$case-drive', { source: 'work_case' }),
      event(4, 'user_message', '$case-drive', { source: 'runtime', senderSessionId: 'another' }),
      event(5, 'user_message', '$case-drive @说明', { references: [{ kind: 'file', id: 'readme', label: '说明' }] }),
    ]
    const props = { ...baseProps, events, session, busy: false, onAction: vi.fn() }
    const view = render(<Conversation {...props} />)
    expect(view.container.querySelector('.message-inline-skill')).toBeNull()
    const skill = { kind: 'skill', prefix: '$', id: 'cloud:one', name: 'case-drive', insertText: '$case-drive', source: 'cloud' } as const
    view.rerender(<Conversation {...props} tokens={[skill]} />)
    const marks = view.container.querySelectorAll('.message-inline-skill')
    expect(Array.from(marks, el => el.textContent)).toEqual(['$case-drive', '$case-drive', '$case-drive'])
    expect(view.container.querySelector('.message-inline-ref')?.textContent).toBe('说明')
    expect(view.container.querySelector('code .message-inline-skill, a .message-inline-skill, .message-assistant .message-inline-skill')).toBeNull()
  })

  it('does not animate paged history in a running session but fades subsequent live output', () => {
    const props = { ...baseProps, session: { ...session, status: 'running' as const }, busy: false, onAction: vi.fn() }
    const first = event(1, 'assistant_delta', '历史第一段')
    const second = event(2, 'assistant_delta', '，历史第二页')
    const lastHistory = event(3, 'assistant_delta', '，历史末页')
    const live = event(4, 'assistant_delta', '。新生成的内容')
    const view = render(<Conversation {...props} events={[first]} historyReady={false} />)
    view.rerender(<Conversation {...props} events={[first, second]} historyReady={false} />)
    expect(view.container.querySelectorAll('.streaming-text-chunk')).toHaveLength(0)
    view.rerender(<Conversation {...props} events={[first, second, lastHistory]} historyReady />)
    expect(view.container.querySelectorAll('.streaming-text-chunk')).toHaveLength(0)
    view.rerender(<Conversation {...props} events={[first, second, lastHistory, live]} historyReady />)
    expect(view.container.querySelector('.streaming-text-chunk')?.textContent).toBe('。新生成的内容')
    expect(view.container.querySelector('.message-assistant .message-content')?.textContent).toBe('历史第一段，历史第二页，历史末页。新生成的内容')
  })

  it('keeps human and agent messages distinct and shows a paired tool once with readable output', () => {
    const events = [
      event(1, 'user_message', '请检查项目'),
      event(2, 'tool_call', 'bash', { toolCallId: 'tool-1', type: 'tool_execution_start', toolName: 'bash', args: { command: 'npm test' } }),
      event(3, 'tool_result', 'bash', { toolCallId: 'tool-1', type: 'tool_execution_end', toolName: 'bash', result: { content: [{ type: 'text', text: '测试通过' }] } }),
      event(4, 'assistant_message', '已检查完毕'),
    ]
    render(<Conversation {...baseProps} events={events} session={session} busy={false} onAction={vi.fn()} />)
    expect(document.querySelector('.message-user .message-content')?.textContent).toBe('请检查项目')
    expect(document.querySelector('.message-assistant .message-content')?.textContent).toBe('已检查完毕')
    expect(screen.queryByRole('region', { name: '工具调用组' })).toBeNull()
    expect(document.querySelectorAll('.tool-call-card')).toHaveLength(1)
    const tool = screen.getByRole('region', { name: '工具：bash' })
    expect(within(tool).getByText('已完成')).toBeTruthy()
    expect(tool.querySelector('.tool-call-preview')?.textContent).toBe('测试通过')
    expect(tool.querySelector('.tool-call-section pre')?.textContent).toContain('npm test')
  })

  it('does not merge repeated tool IDs in separate user turns or guess anonymous tool pairs', () => {
    const tools = transcript([
      event(1, 'user_message', '第一次'),
      event(2, 'tool_call', undefined, { toolCallId: 'reused', title: 'read' }),
      event(3, 'tool_result', undefined, { toolCallId: 'reused', status: 'completed' }),
      event(4, 'user_message', '第二次'),
      event(5, 'tool_call', undefined, { toolCallId: 'reused', title: 'read' }),
      event(6, 'tool_call', 'anonymous'),
      event(7, 'tool_result', 'anonymous'),
    ]).filter((item) => item.role === 'detail')
    expect(tools).toHaveLength(4)
    expect(tools[0].events).toHaveLength(2)
    expect(tools[1].events).toHaveLength(1)
  })

  it('does not submit Chinese IME composition, legacy composition keys or Shift+Enter', () => {
    const onAction = vi.fn().mockResolvedValue(false)
    render(<Conversation {...baseProps} session={session} busy={false} onAction={onAction} />)
    const input = screen.getByLabelText('会话消息')
    fireEvent.change(input, { target: { value: '你好，检查这段代码' } })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: false })
    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAction).toHaveBeenCalledExactlyOnceWith('messages', { text: '你好，检查这段代码' })
  })

  it('grows from 52px to 200px, scrolls long drafts internally and shrinks again', () => {
    render(<Conversation {...baseProps} session={session} busy={false} onAction={vi.fn()} />)
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    expect(input.className).toContain('composer-input')
    expect(input.rows).toBe(1)
    expect(input.style.height).toBe('52px')
    let measuredHeight = 136
    Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => measuredHeight })
    fireEvent.change(input, { target: { value: '多行草稿\n'.repeat(6) } })
    expect(input.style.height).toBe('136px')
    measuredHeight = 420
    fireEvent.change(input, { target: { value: '多行草稿\n'.repeat(30) } })
    expect(input.style.height).toBe('200px')
    expect(input.style.overflowY).toBe('auto')
    measuredHeight = 20
    fireEvent.change(input, { target: { value: '' } })
    expect(input.style.height).toBe('52px')
    expect(input.style.overflowY).toBe('hidden')
  })

  it('keeps the header single-line with front drag handle and reveals connection/details via info popover', () => {
    const onMachine = vi.fn()
    const onProject = vi.fn()
    const view = render(
      <Conversation
        {...baseProps}
        projectName="核心平台"
        session={session}
        busy={false}
        onAction={vi.fn()}
        onMachine={onMachine}
        onProject={onProject}
        leadingAction={<button type="button" aria-label="拖动面板 对话">drag</button>}
      />,
    )
    expect(screen.queryByText('在远程机器执行')).toBeNull()
    expect(view.container.querySelector('.conversation-context')).toBeNull()
    const titleRow = view.container.querySelector('.conversation-title') as HTMLElement
    expect(titleRow.firstElementChild?.className).toBe('conversation-leading-action')
    expect(within(titleRow).getByRole('button', { name: '拖动面板 对话' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '会话详情' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    const popover = screen.getByRole('dialog', { name: '会话详情' })
    expect(within(popover).getByRole('img', { name: '机器在线' }).className).toContain('online')
    expect(within(popover).getByText(session.cwd)).toBeTruthy()
    expect(within(popover).queryByRole('button', { name: '代码变更' })).toBeNull()
    fireEvent.click(within(popover).getByRole('button', { name: '核心平台' }))
    expect(onProject).toHaveBeenCalledOnce()

    view.rerender(<Conversation {...baseProps} machine={{ ...machine, online: false }} session={session} busy={false} onAction={vi.fn()} onLoadDiff={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    expect(within(screen.getByRole('dialog', { name: '会话详情' })).getByRole('img', { name: '机器离线' }).className).not.toContain('online')
    expect((screen.getByRole('button', { name: '代码变更' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).disabled).toBe(true)
  })

  it('reports native ID copy success and failure via toast from the details popover', async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const nativeSessionId = 'native-session-with-a-long-original-id'
    render(<Conversation {...baseProps} session={{ ...session, nativeSessionId }} busy={false} onAction={vi.fn()} />)
    fireEvent.mouseEnter(screen.getByRole('button', { name: '查看会话详情' }).closest('.conversation-info-wrap')!)
    const copy = screen.getByRole('button', { name: '复制原生会话 ID' })
    expect(copy.title).toBe('')
    expect(copy.getAttribute('data-tooltip')).toContain(nativeSessionId)
    fireEvent.click(copy)
    await screen.findByText(`复制失败，原生会话 ID：${nativeSessionId}`)
    fireEvent.click(copy)
    await screen.findByText('已复制原生会话 ID。')
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(writeText).toHaveBeenLastCalledWith(nativeSessionId)
  })

  it('allows direct auto-resume messaging on resumable closed sessions and falls back to recovery when non-resumable', async () => {
    const draft = '继续刚才的工作'
    const onAction = vi.fn().mockResolvedValue(true)
    const onReopen = vi.fn()
    const view = render(
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'closed', nativeSessionId: 'native' }}
        draft={draft}
        busy={false}
        onAction={onAction}
        onReopen={onReopen}
      />,
    )
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    expect(input.value).toBe(draft)
    expect(input.placeholder).toContain('自动恢复')
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }))
    await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith('messages', { text: draft }))

    view.rerender(
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'closed', nativeSessionId: undefined }}
        draft={draft}
        busy={false}
        onAction={onAction}
        onReopen={onReopen}
      />,
    )
    expect(screen.queryByLabelText('会话消息')).toBeNull()
    expect(screen.getByLabelText('未发送的消息').textContent).toBe(draft)
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }))
    expect(onReopen).toHaveBeenCalledOnce()
  })

  it('offers a single end-and-archive action for idle sessions and preserves terminal archive controls', () => {
    const onArchive = vi.fn()
    const onUnarchive = vi.fn()
    const view = render(
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'closed' }}
        busy={false}
        onAction={vi.fn()}
        onArchive={onArchive}
        onUnarchive={onUnarchive}
        showTitle={false}
        workspaceActions={<button>工作区操作</button>}
      />,
    )
    expect(screen.getByRole('heading', { name: session.title }).className).toBe('sr-only')
    expect(screen.getByRole('button', { name: '工作区操作' }).closest('.conversation-inline-actions')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '结束会话' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '归档对话' }))
    expect(onArchive).toHaveBeenCalledOnce()

    const idle = { ...baseProps, session, onAction: vi.fn(), onArchive }
    view.rerender(<Conversation {...idle} busy={false} />)
    const archive = screen.getByRole('button', { name: '结束并归档' })
    expect(archive.getAttribute('data-tooltip')).toBe('结束并归档')
    fireEvent.click(archive)
    expect(onArchive).toHaveBeenCalledTimes(2)
    expect(idle.onAction).not.toHaveBeenCalled()
    view.rerender(<Conversation {...idle} busy />)
    expect((screen.getByRole('button', { name: '结束并归档' }) as HTMLButtonElement).disabled).toBe(true)
    view.rerender(<Conversation {...idle} busy={false} readOnly />)
    expect(screen.queryByRole('button', { name: '结束并归档' })).toBeNull()

    view.rerender(
      <Conversation
        {...baseProps}
        session={{ ...session, archivedAt: '2026-11-30T10:00:00Z' }}
        busy={false}
        onAction={vi.fn()}
        onUnarchive={onUnarchive}
      />,
    )
    expect(screen.getByText(/此对话已归档/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: '取消归档' })[0])
    expect(onUnarchive).toHaveBeenCalledOnce()
  })

  it.each([
    [{ status: 'opening' }, '正在连接'],
    [{ status: 'running' }, '正在运行'],
    [{ status: 'waiting_permission' }, '等待审批'],
    [{ status: 'closing' }, '正在结束'],
    [{ status: 'disconnected' }, '连接中断'],
    [{ queuedInboxCount: 1 }, '有排队消息'],
    [{ residentAgentId: 'resident-1' }, '已绑定分身'],
    [{ caseId: 'case-1' }, '已关联 Case'],
  ] as const)('explains why a session cannot be archived (%j)', (state, reason) => {
    const onArchive = vi.fn()
    render(<Conversation {...baseProps} session={{ ...session, ...state }} busy={false} onAction={vi.fn()} onArchive={onArchive} />)
    const label = `归档对话（${reason}）`
    const archive = screen.getByRole('button', { name: label }) as HTMLButtonElement
    expect(archive.disabled).toBe(true)
    expect(archive.getAttribute('data-tooltip')).toBe(label)
    fireEvent.click(archive)
    expect(onArchive).not.toHaveBeenCalled()
  })

  it('handles unknown configState in idle sessions, accurate empty states, friendly harness meta, popout dedup, and waiting_permission copy', () => {
    const codexMachine: Machine = {
      ...machine,
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
    }
    const onAction = vi.fn().mockResolvedValue(true)
    const view = render(
      <Conversation
        {...baseProps}
        machine={codexMachine}
        session={{ ...session, status: 'closed' }}
        events={[]}
        busy={false}
        onAction={onAction}
        onPopout={vi.fn()}
        workspaceActions={<button type="button">布局菜单</button>}
      />,
    )
    expect(screen.queryByText('工作环境已准备好')).toBeNull()
    expect(screen.getByRole('heading', { name: '已关闭' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '在独立窗口打开此会话' })).toBeNull()

    view.rerender(
      <Conversation
        {...baseProps}
        machine={codexMachine}
        session={{ ...session, status: 'opening' }}
        events={[]}
        busy={false}
        onAction={onAction}
        onPopout={vi.fn()}
      />,
    )
    expect(screen.getByRole('heading', { name: '正在准备执行环境…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '在独立窗口打开此会话' })).toBeTruthy()

    view.rerender(
      <Conversation
        {...baseProps}
        machine={codexMachine}
        session={{ ...session, status: 'waiting_permission' }}
        events={[]}
        busy={false}
        onAction={onAction}
      />,
    )
    expect((screen.getByLabelText('会话消息') as HTMLTextAreaElement).placeholder).toBe('请先处理上方的审批请求…')
    expect(screen.getByText(/正在等待审批/)).toBeTruthy()

    view.rerender(
      <Conversation
        {...baseProps}
        machine={codexMachine}
        session={{ ...session, status: 'idle', configState: 'unknown' }}
        events={[event(1, 'assistant_message', '你好')]}
        busy={false}
        onAction={onAction}
      />,
    )
    expect(document.querySelector('.message-assistant .message-meta strong')?.textContent).toBe('Codex CLI')
    expect(screen.getByText(/原生配置状态未确认/)).toBeTruthy()
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '确认前消息' } })
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '使用默认配置' }))
    expect(screen.queryByText(/原生配置状态未确认/)).toBeNull()
    expect((screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('deduplicates assistant_delta and assistant_message in SaveMemoryDialog, uses FormField labels, DiscardConfirmDialog, and shows toast on save', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    const api = new PlatformApi('https://controller.example')
    vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'u1', name: 'Owner', email: 'owner@example.test' })
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 },
    })
    const create = vi.spyOn(api, 'createMemoryItem').mockResolvedValue({
      item: { id: 'm1', ownerId: 'u1', scope: 'global', status: 'active', title: '对话', summary: '总结', tags: [], pinned: false, size: 10, version: 1, historyCount: 0, createdBy: 'u1', updatedBy: 'u1', createdAt: session.createdAt, updatedAt: session.updatedAt, content: '第一段第二段' },
    })
    const close = vi.fn()
    const events = [
      event(1, 'user_message', '问题'),
      event(2, 'assistant_delta', '第一段'),
      event(3, 'assistant_delta', '第二段'),
      event(4, 'assistant_message', '第一段第二段'),
    ]
    render(<SaveMemoryDialog api={api} session={session} events={events} close={close} />)
    await waitFor(() => expect(screen.getByRole('button', { name: /目标分区/ }).textContent).toContain('全局记忆'))
    expect(screen.queryByLabelText(/L0/)).toBeNull()
    expect(screen.getByLabelText(/^标题/)).toBeTruthy()
    expect(screen.getByLabelText(/^简介/)).toBeTruthy()
    expect(screen.getByLabelText(/^标签/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '填入已加载的最近回复' }))
    fireEvent.change(screen.getByLabelText(/^简介/), { target: { value: '需要时读取' } })

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    const discard = await screen.findByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(discard).getByRole('button', { name: '继续编辑' }))
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '保存为记忆' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      title: session.title,
      summary: '需要时读取',
      content: '第一段第二段',
    })))
    await screen.findByText('已存为记忆。')
    expect(close).toHaveBeenCalledOnce()
  })

  it('places static Harness metadata and copy-ID in the header info popover without duplicating them in the composer footer while retaining dynamic send controls', () => {
    const option = { id: 'thought_level', name: '思考强度', type: 'select' as const, currentValue: 'normal', options: [{ value: 'normal', name: '标准' }, { value: 'high', name: '深入' }] }
    const codexMachine: Machine = {
      ...machine,
      sessionConfig: true,
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
    }
    const view = render(
      <Conversation
        {...baseProps}
        machine={codexMachine}
        session={{ ...session, nativeSessionId: 'native-top-only', modelId: 'model-x' }}
        models={[{ id: 'model-x', name: 'Model X', configOptions: [option] }]}
        modelSelection
        onModelChange={vi.fn()}
        busy={false}
        onAction={vi.fn()}
      />,
    )
    const heading = view.container.querySelector('.conversation-heading') as HTMLElement
    const footer = view.container.querySelector('.composer-bottom') as HTMLElement
    fireEvent.click(within(heading).getByRole('button', { name: '查看会话详情' }))
    const popover = screen.getByRole('dialog', { name: '会话详情' })
    expect(within(popover).getByRole('button', { name: '复制原生会话 ID' })).toBeTruthy()
    expect(within(popover).getByText('Codex CLI')).toBeTruthy()
    expect(within(popover).getByText('codex-app-server')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '复制原生会话 ID' })).toHaveLength(1)
    expect(footer.querySelector('.composer-session-context')).toBeNull()
    expect(within(footer).queryByRole('button', { name: '复制原生会话 ID' })).toBeNull()
    expect(within(footer).getByRole('button', { name: '模型 Model X · 标准' })).toBeTruthy()
  })

  it('queues busy follow-ups above Composer with 1-click cancel, renders clickable reference chips, and renders inboxEvents with clean sender headers', async () => {
    const onSendMessage = vi.fn().mockResolvedValue({ queued: true, envelopeId: 'env_42' })
    const onCancelQueuedMessage = vi.fn().mockResolvedValue(true)
    const onOpenReference = vi.fn()
    const events: SessionEvent[] = [
      event(1, 'user_message', '参考 @发布约定 检查 @后端联调', {
        references: [
          { kind: 'memory', id: 'mem_1', label: '发布约定', sublabel: '隔离构建' },
          { kind: 'session', id: 'sess_2', label: '后端联调', sublabel: '开发机' },
        ],
      }),
      event(2, 'user_message', '<inbox_events>raw protocol should not show</inbox_events>', {
        inboxEvents: [
          { id: 'env_1', kind: 'agent_message', senderName: 'Codex · 后端改造', text: '接口已对齐，请开始前端联调。' },
        ],
      }),
    ]
    render(
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'running' }}
        events={events}
        busy={false}
        onAction={vi.fn()}
        onSendMessage={onSendMessage}
        onCancelQueuedMessage={onCancelQueuedMessage}
        onOpenReference={onOpenReference}
      />,
    )

    // Inline @ reference pills render inside the sentence without a duplicate bottom chip bar
    const inlineBtn = screen.getByRole('button', { name: '后端联调' })
    expect(inlineBtn.className).toContain('message-inline-ref')
    expect(document.querySelector('.message-ref-chips')).toBeNull()
    fireEvent.click(inlineBtn)
    expect(onOpenReference).toHaveBeenCalledWith({ kind: 'session', id: 'sess_2', label: '后端联调', sublabel: '开发机' })

    // inboxEvents render with restrained sender header and without raw protocol tags
    expect(screen.getByText('来自 Codex · 后端改造')).toBeTruthy()
    expect(screen.getByText('接口已对齐，请开始前端联调。')).toBeTruthy()
    expect(screen.queryByText(/<inbox_events>/)).toBeNull()

    // While running, user can type & submit a queued follow-up and cancel it with 1 click
    const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '下一轮帮我补一下回归测试' } })
    fireEvent.click(screen.getByRole('button', { name: '加入排队' }))
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith({ text: '下一轮帮我补一下回归测试', queueIfBusy: true }))
    await screen.findByText('下一轮帮我补一下回归测试')
    expect(input.value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: '撤回排队消息' }))
    await waitFor(() => expect(onCancelQueuedMessage).toHaveBeenCalledWith('env_42'))
    expect(screen.queryByText('下一轮帮我补一下回归测试')).toBeNull()
  })

  it('filters out historical auto-resume replay duplicates emitted inside a subsequent open() window', () => {
    const pollutedEvents: SessionEvent[] = [
      { eventId: 'evt_1', sessionId: session.id, sequence: 1, type: 'native_session', data: { nativeSessionId: 'thread_1' }, createdAt: '2026-11-30T13:43:08Z' },
      { eventId: 'controller_u1', sessionId: session.id, sequence: 2, type: 'user_message', text: '$find-skills 你能调用这个skill吗', createdAt: '2026-11-30T13:43:08Z' },
      { eventId: 'evt_a1', sessionId: session.id, sequence: 3, type: 'assistant_message', text: '可以。我已读取本机的 find-skills。', createdAt: '2026-11-30T13:43:27Z' },
      { eventId: 'evt_hib', sessionId: session.id, sequence: 4, type: 'status', data: { status: 'idle', hibernated: true }, createdAt: '2026-11-30T13:58:53Z' },
      { eventId: 'controller_u2', sessionId: session.id, sequence: 5, type: 'user_message', text: '@目前有哪些mcp？ 你能大概读一下里面的内容？', createdAt: '2026-12-02T02:00:34Z' },
      { eventId: 'replay_u1', sessionId: session.id, sequence: 6, type: 'user_message', text: '$find-skills 你能调用这个skill吗', createdAt: '2026-12-02T02:00:37Z' },
      { eventId: 'replay_a1', sessionId: session.id, sequence: 7, type: 'assistant_message', text: '可以。我已读取本机的 find-skills。', createdAt: '2026-12-02T02:00:37Z' },
      { eventId: 'evt_native2', sessionId: session.id, sequence: 8, type: 'native_session', data: { nativeSessionId: 'thread_1' }, createdAt: '2026-12-02T02:00:37Z' },
      { eventId: 'evt_a2', sessionId: session.id, sequence: 9, type: 'assistant_message', text: '读到了，这段会话主要在盘点 MCP。', createdAt: '2026-12-02T02:01:45Z' },
    ]
    const items = transcript(pollutedEvents)
    expect(items.map((item) => `${item.role}:${item.text}`)).toEqual([
      'user:$find-skills 你能调用这个skill吗',
      'assistant:可以。我已读取本机的 find-skills。',
      'user:@目前有哪些mcp？ 你能大概读一下里面的内容？',
      'assistant:读到了，这段会话主要在盘点 MCP。',
    ])
  })

  it('renders live delegation_started cards with cross-machine badge, 1-click right split, inline child permission approval, handoffFrom chip, and header handoff action', async () => {
    const remoteMachine: Machine = {
      ...machine,
      id: 'machine-b',
      name: 'GPU 节点 B',
      os: 'linux',
      harnesses: [{ id: 'claude-acp', name: 'Claude ACP', protocol: 'acp', available: true, capabilities }],
    }
    const childSession: Session = {
      ...session,
      id: 'child-1',
      machineId: remoteMachine.id,
      harnessId: 'claude-acp',
      title: '后端单测与审查',
      status: 'waiting_permission',
      parentSessionId: session.id,
      delegationDepth: 1,
      routedCrossMachine: true,
    }
    const childPermissionEvents: SessionEvent[] = [
      {
        eventId: 'child-perm-1',
        sessionId: childSession.id,
        sequence: 1,
        type: 'permission_request',
        createdAt: session.createdAt,
        data: {
          requestId: 'req-child-1',
          title: '允许执行 go test ./...？',
          options: [
            { id: 'allow-once', name: '允许一次', kind: 'allow_once' },
            { id: 'reject', name: '拒绝', kind: 'reject_once' },
          ],
        },
      },
    ]
    const events: SessionEvent[] = [
      event(1, 'user_message', '基于上次结论继续修复', {
        handoffFrom: { id: 'sess-prev', title: '上一轮排障会话', harnessId: 'codex' },
      }),
      event(2, 'delegation_started', undefined, {
        childSessionId: childSession.id,
        title: '后端单测与审查',
        machineId: remoteMachine.id,
        machineName: remoteMachine.name,
        harnessId: 'claude-acp',
        modelId: 'claude-sonnet',
        cwd: '/srv/app',
        routedCrossMachine: true,
      }),
    ]
    const onOpenSession = vi.fn()
    const onLoadChildEvents = vi.fn().mockResolvedValue(childPermissionEvents)
    const onAnswerChildPermission = vi.fn().mockResolvedValue(true)
    const onHandoff = vi.fn()

    render(
      <Conversation
        {...baseProps}
        session={session}
        sessions={[session, childSession]}
        machines={[machine, remoteMachine]}
        events={events}
        busy={false}
        onAction={vi.fn()}
        onOpenSession={onOpenSession}
        onLoadChildEvents={onLoadChildEvents}
        onAnswerChildPermission={onAnswerChildPermission}
        onHandoff={onHandoff}
      />,
    )

    // Header handoff trigger
    fireEvent.click(screen.getByRole('button', { name: '交接到新会话…' }))
    expect(onHandoff).toHaveBeenCalledOnce()

    // Clickable handoffFrom chip opens source session in right split
    fireEvent.click(screen.getByRole('button', { name: /承接自 上一轮排障会话/ }))
    expect(onOpenSession).toHaveBeenCalledWith('sess-prev', 'right')

    // Live Delegation Card renders child title, cross-machine pill, live status, and opens right split on click
    const delegationRegion = screen.getByRole('region', { name: '委派子会话：后端单测与审查' })
    expect(within(delegationRegion).getByText('GPU 节点 B')).toBeTruthy()
    expect(within(delegationRegion).getByText('等待审批')).toBeTruthy()
    fireEvent.click(within(delegationRegion).getByRole('button', { name: /后端单测与审查/ }))
    expect(onOpenSession).toHaveBeenCalledWith('child-1', 'right')

    // On-demand child events load and expose inline permission approval inside parent delegation card
    await waitFor(() => expect(onLoadChildEvents).toHaveBeenCalledWith('child-1', expect.any(AbortSignal)))
    expect(await within(delegationRegion).findByText('允许执行 go test ./...？')).toBeTruthy()
    const allowBtn = within(delegationRegion).getByRole('button', { name: '允许一次' }) as HTMLButtonElement
    fireEvent.click(allowBtn)
    await waitFor(() => expect(onAnswerChildPermission).toHaveBeenCalledWith('child-1', 'req-child-1', 'allow-once'))
    expect(allowBtn.disabled).toBe(true)
  })

  function handoffFixtures() {
    const machineA: Machine = {
      ...machine,
      id: 'machine-a',
      name: '主力开发机',
      os: 'windows',
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: { ...capabilities, inspect: true } }],
    }
    const machineB: Machine = {
      ...machine,
      id: 'machine-b',
      name: '远端算力节点',
      os: 'linux',
      roots: ['/srv/app'],
      harnesses: [{ id: 'claude-acp', name: 'Claude ACP', protocol: 'acp', available: true, capabilities: { ...capabilities, inspect: true } }],
    }
    const project: Project = {
      id: 'proj-1',
      name: 'AI Builder',
      ownerId: 'u1',
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      myRole: 'owner',
    }
    const projectDetail: ProjectDetail = {
      project,
      members: [],
      locations: [
        { id: 'loc-a', projectId: project.id, machineId: machineA.id, cwd: 'C:\\Projects\\ai_builder', createdAt: session.createdAt },
        { id: 'loc-b', projectId: project.id, machineId: machineB.id, cwd: '/srv/app/ai_builder', createdAt: session.createdAt },
      ],
    }
    const source: Workspace = {
      id: 'ws-a', logicalWorkspaceId: 'logical-review', projectId: project.id, machineId: machineA.id,
      kind: 'main', name: '当前工作区', path: projectDetail.locations[0].cwd, status: 'ready',
      createdAt: session.createdAt, updatedAt: session.updatedAt,
    }
    const remote: Workspace = {
      ...source, id: 'ws-b', machineId: machineB.id, name: '审查副本', path: '/srv/app/review',
    }
    const alternate: Workspace = {
      ...remote, id: 'ws-other', logicalWorkspaceId: 'logical-other', name: '备用工作区', path: '/srv/app/other',
    }
    const sourceSession: Session = {
      ...session,
      workspaceId: source.id,
      id: 'sess-source',
      projectId: project.id,
      machineId: machineA.id,
      harnessId: 'codex',
      cwd: source.path,
      title: '前端架构设计',
    }

    const props = { sourceSession, machines: [machineA, machineB], sessions: [sourceSession], project, projectDetail }
    return { machineA, machineB, project, source, remote, alternate, props }
  }

  const handoffSubmit = () => screen.getByRole('button', { name: '交接并开始' }) as HTMLButtonElement

  it('retries workspace loading and hands off to the original workspace on the same machine', async () => {
    const { machineA, project, source, props } = handoffFixtures()
    const listWorkspaces = vi.fn().mockRejectedValueOnce(new Error('工作区加载失败')).mockResolvedValue([
      { ...source, id: 'ws-default', logicalWorkspaceId: 'logical-default', path: 'C:\\Projects\\default', isDefault: true },
      source,
    ])
    const onSubmit = vi.fn().mockResolvedValue(true)
    const onEnsureCatalog = vi.fn()
    render(<HandoffSessionModal {...props} api={{ listWorkspaces }} onSubmit={onSubmit} onEnsureCatalog={onEnsureCatalog} close={vi.fn()} />)

    const retry = await screen.findByRole('button', { name: /重试/ })
    expect(handoffSubmit().disabled).toBe(true)
    expect(onEnsureCatalog).not.toHaveBeenCalled()
    fireEvent.click(retry)
    await waitFor(() => expect(handoffSubmit().disabled).toBe(false))
    expect(listWorkspaces).toHaveBeenCalledTimes(2)
    expect(listWorkspaces).toHaveBeenLastCalledWith({ projectId: project.id }, expect.any(AbortSignal))
    fireEvent.click(handoffSubmit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machineId: machineA.id, projectId: project.id, workspaceId: source.id, cwd: source.path }),
      expect.any(Object),
    ))
  })

  it.each(['missing', 'needs rebuild'])('blocks handoff and catalog inspection when the only source workspace is %s', async (state) => {
    const { source, props } = handoffFixtures()
    const api = { listWorkspaces: vi.fn().mockResolvedValue(state === 'missing' ? [] : [{ ...source, needsRebuild: true }]) }
    const onSubmit = vi.fn()
    const onEnsureCatalog = vi.fn()
    render(<HandoffSessionModal {...props} api={api} onSubmit={onSubmit} onEnsureCatalog={onEnsureCatalog} close={vi.fn()} />)

    expect(await screen.findByText(/没有可用的项目工作区/)).toBeTruthy()
    expect(handoffSubmit().disabled).toBe(true)
    fireEvent.submit(handoffSubmit().form!)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onEnsureCatalog).not.toHaveBeenCalled()
  })

  it('requires a valid explicit workspace when no ready replica exists on the handoff target', async () => {
    const { machineB, project, source, alternate, remote, props } = handoffFixtures()
    const listWorkspaces = vi.fn().mockResolvedValue([
      source,
      { ...remote, id: 'ws-building', name: '创建中', status: 'provisioning' },
      { ...remote, id: 'ws-rebuild', name: '需重建', needsRebuild: true },
      { ...remote, id: 'ws-foreign', name: '其他项目', projectId: 'proj-other' },
      { ...remote, id: 'ws-personal', name: '个人工作区', isPersonal: true },
      alternate,
    ])
    const onSubmit = vi.fn().mockResolvedValue(true)
    const onEnsureCatalog = vi.fn()
    render(<HandoffSessionModal {...props} api={{ listWorkspaces }} onSubmit={onSubmit} onEnsureCatalog={onEnsureCatalog} close={vi.fn()} />)
    await waitFor(() => expect(handoffSubmit().disabled).toBe(false))
    onEnsureCatalog.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /目标 Harness/ }))
    fireEvent.click(screen.getByRole('option', { name: /Claude ACP/ }))
    expect(handoffSubmit().disabled).toBe(true)
    fireEvent.submit(handoffSubmit().form!)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onEnsureCatalog).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /目标工作区/ }))
    expect(screen.queryAllByRole('option', { name: /当前工作区|创建中|需重建|其他项目|个人工作区/ })).toHaveLength(0)
    fireEvent.click(screen.getByRole('option', { name: /备用工作区/ }))
    expect(onEnsureCatalog).toHaveBeenCalledWith(expect.objectContaining({ machineId: machineB.id, cwd: alternate.path }))
    fireEvent.click(handoffSubmit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machineId: machineB.id, projectId: project.id, workspaceId: alternate.id, cwd: alternate.path }),
      expect.any(Object),
    ))
  })

  it('requires a choice between two replicas of the same logical handoff workspace', async () => {
    const { source, remote, props } = handoffFixtures()
    const second = { ...remote, id: 'ws-b-2', name: '另一份副本', path: '/srv/app/review-2' }
    const api = { listWorkspaces: vi.fn().mockResolvedValue([source, remote, second]) }
    const onSubmit = vi.fn().mockResolvedValue(true)
    const projectDetail = { ...props.projectDetail, locations: [] }
    render(<HandoffSessionModal {...props} projectDetail={projectDetail} api={api} onSubmit={onSubmit} close={vi.fn()} />)
    await waitFor(() => expect(handoffSubmit().disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /目标 Harness/ }))
    fireEvent.click(screen.getByRole('option', { name: /Claude ACP/ }))
    expect(handoffSubmit().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /目标工作区/ }))
    expect(screen.getByRole('option', { name: /审查副本/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: /另一份副本/ }))
    fireEvent.click(handoffSubmit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machineId: second.machineId, workspaceId: second.id, cwd: second.path }),
      expect.any(Object),
    ))
  })

  it('refreshes stale handoff workspaces on directory denial without resubmitting or discarding the prompt', async () => {
    const { source, props } = handoffFixtures()
    const api = { listWorkspaces: vi.fn().mockResolvedValueOnce([source]).mockResolvedValue([{ ...source, needsRebuild: true }]) }
    const onSubmit = vi.fn().mockRejectedValue(new ApiError('Use an authorized project workspace.', 403, 'PROJECT_DIRECTORY_DENIED'))
    const close = vi.fn()
    render(<HandoffSessionModal {...props} api={api} onSubmit={onSubmit} close={close} />)
    await waitFor(() => expect(handoffSubmit().disabled).toBe(false))
    fireEvent.change(screen.getByLabelText(/^交接说明/), { target: { value: '保留我的交接说明' } })
    fireEvent.click(handoffSubmit())
    expect(await screen.findByText(/没有可用的项目工作区/)).toBeTruthy()
    expect(api.listWorkspaces).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/目标工作区/).getAttribute('role')).toBe('alert')
    expect(screen.queryByText('Use an authorized project workspace.')).toBeNull()
    expect(screen.getByDisplayValue('保留我的交接说明')).toBeTruthy()
    expect(handoffSubmit().disabled).toBe(true)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
  })

  it('routes HandoffSessionModal to the matching logical replica and disables unsupported targets', async () => {
    const { machineA, machineB, project, source, alternate, remote, props } = handoffFixtures()
    const rebuilding = { ...machineB, id: 'machine-rebuilding', name: '重建节点' }
    const unrelated = { ...machineB, id: 'machine-other', name: '备用节点' }
    const api = { listWorkspaces: vi.fn().mockResolvedValue([
      source,
      { ...remote, id: 'ws-rebuilding', machineId: rebuilding.id, needsRebuild: true },
      { ...alternate, id: 'ws-unrelated', machineId: unrelated.id },
      alternate,
      remote,
    ]) }
    const onSubmit = vi.fn().mockResolvedValue(true)
    const close = vi.fn()
    const inspectCache = {
      [`${machineB.id}::claude-acp::${remote.path}::${project.id}`]: {
        loading: false,
        result: {
          kind: 'catalog' as const,
          capabilities: { models: true, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: true },
          models: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }],
        },
      },
    }

    const view = render(
      <HandoffSessionModal
        {...props}
        machines={[machineA, rebuilding, unrelated, machineB]}
        api={api}
        inspectCache={inspectCache}
        onSubmit={onSubmit}
        close={close}
      />,
    )

    // Initially stays on same machine (Tier 1) without cross-machine banner
    await waitFor(() => expect(handoffSubmit().disabled).toBe(false))
    expect(screen.getByText('主力开发机')).toBeTruthy()
    expect(screen.queryByText(/将自动跨机运行/)).toBeNull()

    // The harness hint and actual route should agree even when other capable machines appear first.
    fireEvent.click(screen.getByRole('button', { name: /目标 Harness/ }))
    const claude = screen.getByRole('option', { name: /Claude ACP/ })
    expect(claude.textContent).toContain(machineB.name)
    fireEvent.click(claude)
    expect(screen.getByText(/将自动跨机运行在「远端算力节点」/)).toBeTruthy()

    // Pick model from cached catalog and edit prompt
    fireEvent.click(screen.getByRole('button', { name: /模型（可选）/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Claude Sonnet 4' }))
    fireEvent.change(screen.getByLabelText(/^交接说明/), { target: { value: '请接手实现 M2 测试用例' } })

    fireEvent.click(handoffSubmit())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      {
        machineId: machineB.id,
        harnessId: 'claude-acp',
        workspaceId: remote.id,
        cwd: remote.path,
        title: '前端架构设计 · 交接',
        projectId: project.id,
        modelId: 'claude-sonnet-4',
        autoApprove: false,
        handoffFromSessionId: props.sourceSession.id,
        handoffMode: 'handoff',
      },
      {
        text: '请接手实现 M2 测试用例',
        modelId: 'claude-sonnet-4',
      },
    ))
    expect(close).toHaveBeenCalledOnce()

    // Tier 3: when all scoped machines are offline / lack the selected harness, warn honestly and disable submit
    view.rerender(
      <HandoffSessionModal
        {...props}
        api={api}
        machines={[{ ...machineA, online: false }, { ...machineB, online: false }]}
        onSubmit={vi.fn()}
        close={vi.fn()}
      />,
    )
    expect(screen.getByText(/没有在线机器支持所选 Harness/)).toBeTruthy()
    expect(handoffSubmit().disabled).toBe(true)
  })
})

describe('M3 Worktree badges, GitDiffModal, and 1-click review handoff', () => {
  it('shows Worktree pill in Conversation header & DelegationCard, renders GitDiffModal lines/refresh/handoff/cleanup, and supports Worktree toggle in HandoffSessionModal', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const wtSession: Session = {
      ...session,
      id: 'sess-wt',
      title: 'Worktree 改造',
      status: 'idle',
      worktree: true,
      worktreeBranch: 'aib/sess-wt',
    }
    const childSession: Session = {
      ...session,
      id: 'sess-child-wt',
      title: '并行子任务',
      status: 'idle',
      worktree: true,
      worktreeBranch: 'aib/sess-child-wt',
    }
    const events: SessionEvent[] = [
      event(1, 'delegation_started', '并行子任务', {
        childSessionId: 'sess-child-wt',
        title: '并行子任务',
        machineId: machine.id,
        machineName: machine.name,
        harnessId: 'codex',
        worktree: true,
        worktreeBranch: 'aib/sess-child-wt',
      }),
    ]

    const onLoadDiff = vi.fn()
      .mockResolvedValueOnce({
        cwd: 'C:\\Projects\\.aib-worktrees\\sess-wt',
        isGitRepo: true,
        branch: 'aib/sess-wt',
        worktree: true,
        files: [
          { path: 'src/api.ts', status: 'M', additions: 10, deletions: 2 },
          { path: 'src/git-diff-modal.tsx', status: 'A', additions: 42, deletions: 0 },
        ],
        diff: [
          'diff --git a/src/api.ts b/src/api.ts',
          '--- a/src/api.ts',
          '+++ b/src/api.ts',
          '@@ -10,2 +10,3 @@',
          '-const oldLine = 1',
          '+const newLine = 2',
          'diff --git a/src/git-diff-modal.tsx b/src/git-diff-modal.tsx',
          '+++ b/src/git-diff-modal.tsx',
          '@@ -0,0 +1 @@',
          '+export function GitDiffModal() {}',
        ].join('\n'),
        truncated: true,
      })
      .mockResolvedValueOnce({
        cwd: 'C:\\Projects\\.aib-worktrees\\sess-wt',
        isGitRepo: true,
        branch: 'aib/sess-wt',
        worktree: true,
        files: [],
        diff: '',
        truncated: false,
      })
    const onHandoff = vi.fn()
    const onCleanupWorktree = vi.fn()
      .mockRejectedValueOnce(new Error('工作树存在未提交改动'))
      .mockResolvedValueOnce(undefined)

    const view = render(
      <Conversation
        {...baseProps}
        session={wtSession}
        sessions={[wtSession, childSession]}
        machines={[machine]}
        events={events}
        busy={false}
        onAction={vi.fn()}
        onHandoff={onHandoff}
        onLoadDiff={onLoadDiff}
        onCleanupWorktree={onCleanupWorktree}
      />,
    )

    // Worktree branch pills appear in Conversation header and DelegationCard
    expect(screen.getByText('aib/sess-wt')).toBeTruthy()
    expect(screen.getByText('aib/sess-child-wt')).toBeTruthy()

    expect(screen.queryByRole('button', { name: '代码变更' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    const details = screen.getByRole('dialog', { name: '会话详情' })
    expect(onLoadDiff).not.toHaveBeenCalled()
    fireEvent.click(within(details).getByRole('button', { name: '代码变更' }))
    expect(screen.queryByRole('dialog', { name: '会话详情' })).toBeNull()
    const diffDialog = await screen.findByRole('dialog', { name: /代码变更/ })
    await within(diffDialog).findByText('api.ts')
    expect(within(diffDialog).getByText('git-diff-modal.tsx')).toBeTruthy()
    expect(within(diffDialog).getByText('2 个文件')).toBeTruthy()
    expect(within(diffDialog).getByText('+52')).toBeTruthy()
    expect(within(diffDialog).getAllByText('-2').length).toBeGreaterThanOrEqual(1)
    expect(within(diffDialog).getByText(/256 KiB/)).toBeTruthy()

    // Diff lines get semantic add/del/hunk classes
    expect(diffDialog.querySelector('.git-diff-line.is-add')?.textContent).toContain('+const newLine = 2')
    expect(diffDialog.querySelector('.git-diff-line.is-del')?.textContent).toContain('-const oldLine = 1')
    expect(diffDialog.querySelector('.git-diff-line.is-hunk')?.textContent).toContain('@@ -10,2 +10,3 @@')

    // Filtering by single file narrows diff view
    fireEvent.click(within(diffDialog).getByRole('button', { name: /git-diff-modal\.tsx/ }))
    expect(diffDialog.querySelector('.git-diff-code')?.textContent).toContain('export function GitDiffModal()')
    expect(diffDialog.querySelector('.git-diff-code')?.textContent).not.toContain('oldLine')

    // 1-click cleanup shows force fallback when dirty, then cleans up with force=true
    fireEvent.click(within(diffDialog).getByRole('button', { name: '清理临时 Worktree' }))
    await within(diffDialog).findByText('工作树存在未提交改动')
    expect(onCleanupWorktree).toHaveBeenCalledWith(false)

    // 1-click review handoff closes diff modal and passes pre-filled review prompt
    fireEvent.click(within(diffDialog).getByRole('button', { name: '交接审查此变更…' }))
    expect(onHandoff).toHaveBeenCalledWith(expect.stringContaining('独立代码审查'))
    expect(onHandoff).toHaveBeenCalledWith(expect.stringContaining('src/api.ts'))
    expect(screen.queryByRole('dialog', { name: /代码变更/ })).toBeNull()

    // Re-open diff modal -> second mock returns clean working tree empty state; test 刷新 too
    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    fireEvent.click(screen.getByRole('button', { name: '代码变更' }))
    const cleanDialog = await screen.findByRole('dialog', { name: /代码变更/ })
    await within(cleanDialog).findByText('当前工作目录干净，无未提交改动')
    onLoadDiff.mockResolvedValueOnce({
      cwd: 'C:\\Projects\\.aib-worktrees\\sess-wt',
      isGitRepo: true,
      branch: 'aib/sess-wt',
      worktree: true,
      files: [],
      diff: '',
      truncated: false,
    })
    fireEvent.click(within(cleanDialog).getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(onLoadDiff).toHaveBeenCalledTimes(3))
    fireEvent.click(within(cleanDialog).getByRole('button', { name: '清理临时 Worktree' }))
    await waitFor(() => expect(onCleanupWorktree).toHaveBeenCalledTimes(2))
    view.unmount()

    // HandoffSessionModal honors initialPrompt and auto-enables Worktree for managed locations
    const onHandoffSubmit = vi.fn().mockResolvedValue(true)
    const managedMachine: Machine = {
      ...machine,
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
    }
    const managedProj: Project = {
      id: 'proj-m',
      name: '托管工程',
      ownerId: 'u1',
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      myRole: 'owner',
    }
    const managedDetail: ProjectDetail = {
      project: managedProj,
      members: [],
      locations: [{ id: 'loc-m', projectId: 'proj-m', machineId: managedMachine.id, cwd: 'C:\\Projects', mode: 'managed', createdAt: session.createdAt }],
    }
    const managedWorkspace: Workspace = {
      id: 'ws-managed', projectId: managedProj.id, machineId: managedMachine.id, name: '托管主工作区',
      kind: 'main', status: 'ready', path: managedDetail.locations[0].cwd, sourceLocationId: 'loc-m',
      createdAt: session.createdAt, updatedAt: session.updatedAt,
    }
    render(
      <HandoffSessionModal
        api={{ listWorkspaces: vi.fn().mockResolvedValue([managedWorkspace]) }}
        sourceSession={{ ...wtSession, projectId: managedProj.id, workspaceId: managedWorkspace.id, cwd: 'C:\\Projects\\.aib-worktrees\\sess-wt' }}
        machines={[managedMachine]}
        sessions={[wtSession]}
        project={managedProj}
        projectDetail={managedDetail}
        initialPrompt="请审查本次 Worktree 变更"
        onSubmit={onHandoffSubmit}
        close={vi.fn()}
      />,
    )
    expect((screen.getByLabelText(/^交接说明/) as HTMLTextAreaElement).value).toBe('请审查本次 Worktree 变更')
    await waitFor(() => expect((screen.getByRole('button', { name: '交接并开始' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByText(/原临时 Worktree 中的未提交改动不会自动带入/)).toBeTruthy()
    const wtSwitch = screen.getByRole('switch', { name: /托管仓库自动启用 Git Worktree/ }) as HTMLButtonElement
    expect(wtSwitch.getAttribute('aria-checked')).toBe('true')
    expect(wtSwitch.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '交接并开始' }))
    await waitFor(() => expect(onHandoffSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: managedWorkspace.id, cwd: managedWorkspace.path, worktree: true, handoffFromSessionId: wtSession.id }),
      { text: '请审查本次 Worktree 变更' },
    ))
  })

  it('prefixes subrepo diff sections from # Repository: headers, filters subrepo chips accurately, and includes bounded diff excerpts in review handoff prompts', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const multiRepoDiff = [
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1,2 @@',
      ' root',
      '+root-change',
      '',
      '# Repository: repo/a',
      'diff --git a/foo.go b/foo.go',
      '--- a/foo.go',
      '+++ b/foo.go',
      '@@ -1 +1,2 @@',
      ' package a',
      '+var subrepoA = 1',
      '',
      '# Repository: repo/b',
      'diff --git a/src/bar.ts b/src/bar.ts',
      '--- a/src/bar.ts',
      '+++ b/src/bar.ts',
      '@@ -1 +1 @@',
      '-export const b = 1',
      '+export const b = 2',
    ].join('\n')

    const parsed = parseUnifiedDiffSections(multiRepoDiff)
    const paths = parsed.map((sec) => sec.path).filter(Boolean)
    expect(paths).toEqual(['README.md', 'repo/a/foo.go', 'repo/b/src/bar.ts'])
    // # Repository: header does not leak into previous file's diff
    const readmeSection = parsed.find((sec) => sec.path === 'README.md')
    expect(readmeSection?.lines.some((line) => line.text.includes('# Repository:'))).toBe(false)

    // buildCodeReviewPrompt includes fenced diff excerpt and bounds long/truncated diffs
    const shortPrompt = buildCodeReviewPrompt({
      cwd: '/srv/ws',
      isGitRepo: true,
      branch: 'main',
      files: [{ path: 'repo/a/foo.go', status: 'M', additions: 1, deletions: 0 }],
      diff: multiRepoDiff,
      truncated: false,
    }, '多仓测试')
    expect(shortPrompt).toContain('```diff\n')
    expect(shortPrompt).toContain('+var subrepoA = 1')
    expect(shortPrompt).not.toContain('差异内容已截断')

    const hugeDiff = 'diff --git a/big.txt b/big.txt\n+' + 'x'.repeat(13_500)
    const boundedPrompt = buildCodeReviewPrompt({
      cwd: '/srv/ws',
      isGitRepo: true,
      branch: 'feat/big',
      files: [{ path: 'big.txt', status: 'M' }],
      diff: hugeDiff,
      truncated: false,
    })
    expect(boundedPrompt).toContain('```diff\n')
    expect(boundedPrompt).toContain('差异内容已截断')
    expect(boundedPrompt.length).toBeLessThan(12_800)

    const serverTruncatedPrompt = buildCodeReviewPrompt({
      cwd: '/srv/ws',
      isGitRepo: true,
      branch: 'feat/trunc',
      files: [{ path: 'small.txt', status: 'M' }],
      diff: 'diff --git a/small.txt b/small.txt\n+ok',
      truncated: true,
    })
    expect(serverTruncatedPrompt).toContain('差异内容已截断')

    // Clicking subrepo chip in GitDiffModal filters accurately to repo/a/foo.go
    const onLoadDiff = vi.fn().mockResolvedValue({
      cwd: '/srv/ws',
      isGitRepo: true,
      branch: 'main',
      worktree: false,
      files: [
        { path: 'README.md', status: 'M', additions: 1, deletions: 0 },
        { path: 'repo/a/foo.go', status: 'M', additions: 1, deletions: 0 },
        { path: 'repo/b/src/bar.ts', status: 'M', additions: 1, deletions: 1 },
      ],
      diff: multiRepoDiff,
      truncated: false,
    })

    render(
      <Conversation
        {...baseProps}
        session={session}
        events={[]}
        busy={false}
        onAction={vi.fn()}
        onLoadDiff={onLoadDiff}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '查看会话详情' }))
    fireEvent.click(screen.getByRole('button', { name: '代码变更' }))
    const diffDialog = await screen.findByRole('dialog', { name: /代码变更/ })
    await within(diffDialog).findByText('foo.go')
    fireEvent.click(within(diffDialog).getByRole('button', { name: /foo\.go/ }))
    const codeText = diffDialog.querySelector('.git-diff-code')?.textContent ?? ''
    expect(codeText).toContain('+var subrepoA = 1')
    expect(codeText).not.toContain('root-change')
    expect(codeText).not.toContain('export const b = 2')
  })
})

describe('M4 device execution permission cards in Conversation and DelegationCard', () => {
  it.each(['direct', 'split'])('renders device permission details and allows devperm_ approval with %s events', async (mode) => {
    const devPermEvent = event(1, 'permission_request', undefined, {
      requestId: 'devperm_ssh_1',
      title: '在远程设备执行命令',
      options: [
        { id: 'allow', name: '允许本次' },
        { id: 'deny', name: '拒绝' },
      ],
      details: {
        deviceId: 'dev-ssh-1',
        deviceName: 'prod-bastion',
        deviceType: 'ssh',
        commandSummary: 'systemctl status nginx --no-pager',
      },
    })
    const childSession: Session = {
      ...session,
      id: 'sess-child-dev',
      title: 'K8s 排障子会话',
      status: 'waiting_permission',
      capabilities: { ...capabilities, permissions: false },
    }
    const childDevPermEvent: SessionEvent = {
      eventId: 'ev-child-perm',
      sessionId: 'sess-child-dev',
      sequence: 1,
      type: 'permission_request',
      data: {
        requestId: 'devperm_k8s_1',
        title: '重启 Kubernetes 工作负载',
        options: [
          { id: 'allow', name: '允许本次' },
          { id: 'deny', name: '拒绝' },
        ],
        details: {
          deviceId: 'dev-k8s-1',
          deviceName: 'staging-k8s',
          deviceType: 'kubernetes',
          commandSummary: 'restart Deployment/api -n payments',
        },
      },
      createdAt: session.createdAt,
    }
    const delegationEvent = event(2, 'delegation_started', 'K8s 排障子会话', {
      childSessionId: 'sess-child-dev',
      title: 'K8s 排障子会话',
      machineId: machine.id,
      machineName: machine.name,
      harnessId: 'codex',
    })

    const onAction = vi.fn().mockResolvedValue(true)
    const onAnswerChildPermission = vi.fn().mockResolvedValue(true)

    const stream = { 'sess-child-dev': [childDevPermEvent] }
    const parent = (
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'waiting_permission', capabilities: { ...capabilities, permissions: false } }}
        sessions={[session, childSession]}
        machines={[machine]}
        events={[devPermEvent, delegationEvent]}
        eventsBySession={mode === 'direct' ? stream : undefined}
        busy={false}
        onAction={onAction}
        onAnswerChildPermission={onAnswerChildPermission}
      />
    )
    const view = render(<SessionEventsContext.Provider value={{}}>{parent}</SessionEventsContext.Provider>)
    if (mode === 'split') {
      expect(screen.queryByText('staging-k8s')).toBeNull()
      view.rerender(<SessionEventsContext.Provider value={stream}>{parent}</SessionEventsContext.Provider>)
    }

    // Main Conversation permission card renders device badge & monospace command preview
    expect(screen.getByText('prod-bastion')).toBeTruthy()
    expect(screen.getByText('SSH')).toBeTruthy()
    expect(screen.getByText('systemctl status nginx --no-pager')).toBeTruthy()

    // DelegationCard inline permission renders device badge & monospace command preview
    const childPermRegion = screen.getByRole('region', { name: 'K8s 排障子会话 待审批请求' })
    expect(within(childPermRegion).getByText('staging-k8s')).toBeTruthy()
    expect(within(childPermRegion).getByText('Kubernetes')).toBeTruthy()
    expect(within(childPermRegion).getByText('restart Deployment/api -n payments')).toBeTruthy()

    // Approve child devperm_ directly from parent DelegationCard even when harness permissions capability is false
    const childAllowBtn = within(childPermRegion).getByRole('button', { name: '允许本次' }) as HTMLButtonElement
    const childDenyBtn = within(childPermRegion).getByRole('button', { name: '拒绝' }) as HTMLButtonElement
    expect(childAllowBtn.disabled).toBe(false)
    expect(childAllowBtn.className).toContain('button-primary')
    expect(childDenyBtn.className).toContain('button-quiet')
    fireEvent.click(childAllowBtn)
    await waitFor(() => expect(onAnswerChildPermission).toHaveBeenCalledWith('sess-child-dev', 'devperm_k8s_1', 'allow'))

    // Approve main devperm_ permission card
    const mainPermCard = screen.getByText('prod-bastion').closest('.permission-card') as HTMLElement
    const mainAllowBtn = within(mainPermCard).getByRole('button', { name: '允许本次' }) as HTMLButtonElement
    expect(mainAllowBtn.disabled).toBe(false)
    fireEvent.click(mainAllowBtn)
    await waitFor(() => expect(onAction).toHaveBeenCalledWith('permissions', { requestId: 'devperm_ssh_1', optionId: 'allow' }))
  })

  it('keeps autoApprove toggle clickable during waiting_permission and inherits autoApprove in HandoffSessionModal', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const onAutoApproveChange = vi.fn()
    render(
      <Conversation
        {...baseProps}
        session={{ ...session, status: 'waiting_permission', autoApprove: false }}
        events={[]}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onAutoApproveChange={onAutoApproveChange}
      />,
    )

    const toggle = screen.getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    expect(onAutoApproveChange).toHaveBeenCalledExactlyOnceWith(true)

    const onHandoffSubmit = vi.fn().mockResolvedValue(true)
    const handoffMachine: Machine = {
      ...machine,
      harnesses: [{ id: 'codex', name: 'Codex CLI', protocol: 'codex-app-server', available: true, capabilities }],
    }
    const listWorkspaces = vi.fn()
    render(
      <HandoffSessionModal
        api={{ listWorkspaces }}
        sourceSession={{ ...session, autoApprove: true }}
        machines={[handoffMachine]}
        sessions={[session]}
        onSubmit={onHandoffSubmit}
        close={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: '交接到新会话' })
    const handoffToggle = within(dialog).getByRole('switch', { name: '跳过审批' }) as HTMLButtonElement
    expect(handoffToggle.getAttribute('aria-checked')).toBe('true')
    expect(handoffToggle.getAttribute('data-tooltip')).toContain('任意桌面应用')
    fireEvent.click(within(dialog).getByRole('button', { name: '交接并开始' }))
    await waitFor(() => expect(onHandoffSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ handoffFromSessionId: session.id, autoApprove: true, cwd: session.cwd }),
      expect.objectContaining({ autoApprove: true }),
    ))
    expect(listWorkspaces).not.toHaveBeenCalled()
    expect(onHandoffSubmit.mock.calls[0][0].projectId).toBeUndefined()
    expect(onHandoffSubmit.mock.calls[0][0].workspaceId).toBeUndefined()

    // Turning off autoApprove in HandoffSessionModal explicitly sends autoApprove: false
    await waitFor(() => expect(handoffToggle.disabled).toBe(false))
    onHandoffSubmit.mockClear()
    fireEvent.click(handoffToggle)
    expect(handoffToggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(within(dialog).getByRole('button', { name: '交接并开始' }))
    await waitFor(() => expect(onHandoffSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ handoffFromSessionId: session.id, autoApprove: false }),
      expect.not.objectContaining({ autoApprove: true }),
    ))
  })

  it('displays inspectError with in-place retry in Conversation composer when catalog or model settings read fails', () => {
    const onRefreshCatalog = vi.fn()
    render(
      <Conversation
        {...baseProps}
        session={session}
        events={[]}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        inspectError="ACP 探测超时"
        onRefreshCatalog={onRefreshCatalog}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('模型目录读取失败：ACP 探测超时')
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(onRefreshCatalog).toHaveBeenCalledOnce()
  })

  it('renders user_message and inbox_received attachments with image pane preview, file download capsule, pure-attachment send, and @file copy toast', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const onSendMessage = vi.fn().mockResolvedValue({ commandId: 'cmd_att_1' })
    const onUploadAsset = vi.fn().mockResolvedValue({
      assetId: 'asset_new_1',
      name: 'paste.png',
      mediaType: 'image/png',
      size: 2048,
      previewable: true,
    })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:conv-preview')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const events: SessionEvent[] = [
      event(1, 'user_message', '请看 @src/composer.tsx 和截图', {
        references: [{ kind: 'file', id: 'src/composer.tsx', label: 'src/composer.tsx', sublabel: 'file' }],
        attachments: [
          { assetId: 'asset_img', name: 'layout.png', mediaType: 'image/png', size: 48210, previewable: true },
          { assetId: 'asset_log', name: 'trace.log', mediaType: 'text/plain', size: 1536, previewable: false },
        ],
      }),
      event(2, 'inbox_received', '排队补充材料', {
        attachments: [
          { assetId: 'asset_inbox_img', name: 'queued.webp', mediaType: 'image/webp', size: 8192, previewable: true },
        ],
      }),
    ]

    try {
      render(
        <Conversation
          {...baseProps}
          apiOrigin="https://controller.example"
          session={session}
          events={events}
          busy={false}
          onAction={vi.fn().mockResolvedValue(true)}
          onSendMessage={onSendMessage}
          onUploadAsset={onUploadAsset}
        />,
      )

      // Image thumbnail renders with ?preview=1 URL and opens a preview pane on click
      const imgBtn = screen.getByRole('button', { name: '预览图片 layout.png' })
      const img = imgBtn.querySelector('img') as HTMLImageElement
      expect(img.src).toBe(`https://controller.example/api/v1/sessions/${session.id}/attachments/asset_img?preview=1`)
      expect(imgBtn.getAttribute('title')).toBeNull()

      fireEvent.click(imgBtn)
      const pane = screen.getByRole('region', { name: 'layout.png' })
      expect(pane.className).toContain('attachment-preview-pane')
      const downloadLink = within(pane).getByRole('link', { name: '下载原图' }) as HTMLAnchorElement
      expect(downloadLink.href).toBe(`https://controller.example/api/v1/sessions/${session.id}/attachments/asset_img`)
      fireEvent.click(within(pane).getByRole('button', { name: '关闭预览' }))

      // Non-image attachment renders downloadable capsule
      const fileLink = screen.getByRole('link', { name: /trace\.log/ }) as HTMLAnchorElement
      expect(fileLink.href).toBe(`https://controller.example/api/v1/sessions/${session.id}/attachments/asset_log`)

      // inbox_received attachment is also parsed and rendered
      expect(screen.getByRole('button', { name: '预览图片 queued.webp' })).toBeTruthy()

      // Clicking @file reference chip copies relative path and displays success toast
      fireEvent.click(screen.getByRole('button', { name: 'src/composer.tsx' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('src/composer.tsx'))
      await screen.findByText('已复制路径：src/composer.tsx')

      // Pure-attachment send works in Conversation when text is empty
      const input = screen.getByLabelText('会话消息') as HTMLTextAreaElement
      const pasted = new File(['abc'], 'paste.png', { type: 'image/png' })
      fireEvent.paste(input, { clipboardData: { files: [pasted] } })
      const sendBtn = screen.getByRole('button', { name: '发送消息' }) as HTMLButtonElement
      await waitFor(() => expect(sendBtn.disabled).toBe(false))
      fireEvent.click(sendBtn)
      await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith({
        text: '',
        attachments: [{
          assetId: 'asset_new_1',
          name: 'paste.png',
          mediaType: 'image/png',
          size: 2048,
          previewable: true,
        }],
      }))
    } finally {
      createObjectURL.mockRestore()
      revokeObjectURL.mockRestore()
    }
  })

  it('shows low-noise action bar only on settled assistant_message replies and supports copy, native fork within the same workspace, handoff cutoff, and memory prefill', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const onHandoff = vi.fn()
    const onBranchSession = vi.fn().mockResolvedValue(true)
    const onSaveMemory = vi.fn()
    const onDeriveWorkspace = vi.fn().mockResolvedValue({
      id: 'ws-branch-1',
      projectId: 'proj-1',
      machineId: machine.id,
      name: 'main-ws-branch-4',
      kind: 'branch',
      path: 'C:\\Projects\\ws-branch',
      parentWorkspaceId: 'ws-main-1',
      branchName: 'ws/main-ws-branch-4',
      hasGit: true,
      status: 'ready',
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
    const mainWorkspace = {
      id: 'ws-main-1',
      projectId: 'proj-1',
      machineId: machine.id,
      name: 'main-ws',
      kind: 'main' as const,
      path: 'C:\\Projects',
      hasGit: true,
      status: 'ready' as const,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }
    const events: SessionEvent[] = [
      event(1, 'user_message', '请总结方案', {
        handoffFrom: { id: 'sess-origin', title: '原需求会话', upToSequence: 8, mode: 'branch' },
      }),
      event(2, 'assistant_delta', '## 方案一\n\n使用增量投影。'),
      event(4, 'assistant_message', '## 方案一\n\n使用增量投影。', { forkAnchor: 'native-1' }),
      event(5, 'user_message', '继续展开'),
      event(6, 'assistant_delta', '正在流式输出中…'),
    ]

    render(
      <Conversation
        {...baseProps}
        machine={{ ...machine, nativeFork: true, harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }] }}
        session={{
          ...session,
          nativeSessionId: 'native-id',
          capabilities: { ...capabilities, fork: true, forkAt: true },
          projectId: 'proj-1',
          workspaceId: mainWorkspace.id,
          workspaceName: mainWorkspace.name,
          modelId: 'gemini-4-neon',
          configState: 'confirmed',
          configOptions: { thought_level: 'high' },
          status: 'running',
        }}
        workspace={mainWorkspace}
        projectName="AI Builder"
        events={events}
        busy={false}
        onAction={vi.fn()}
        onHandoff={onHandoff}
        onBranchSession={onBranchSession}
        onDeriveWorkspace={onDeriveWorkspace}
        onSaveMemory={onSaveMemory}
      />,
    )

    // Branched provenance chip renders mode='branch' and upToSequence
    expect(screen.getByRole('button', { name: /分支自 原需求会话 · #8/ })).toBeTruthy()

    // Only settled replies have the reply toolbar. User messages have a standalone copy button.
    const toolbars = screen.getAllByRole('toolbar', { name: '回复快捷操作' })
    expect(toolbars).toHaveLength(1)
    const bar = within(toolbars[0])

    // 1. Copy raw Markdown + Check feedback + toast
    const copyBtn = bar.getByRole('button', { name: '复制回复' })
    fireEvent.click(copyBtn)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('## 方案一\n\n使用增量投影。'))
    expect(copyBtn.className).toContain('is-copied')
    await screen.findByText('已复制回复内容')

    // 2. Message-level handoff passes upToSequence = 4
    fireEvent.click(bar.getByRole('button', { name: '从此处交接' }))
    expect(onHandoff).toHaveBeenCalledWith({ upToSequence: 4 })

    // 3. Message-level save memory passes exact reply Markdown
    fireEvent.click(bar.getByRole('button', { name: '保存此回复到记忆' }))
    expect(onSaveMemory).toHaveBeenCalledWith('## 方案一\n\n使用增量投影。')

    // 4. Create branch keeps the original workspace and submits handoffMode='branch' + upToSequence=4
    fireEvent.click(bar.getByRole('button', { name: '从此处创建分支' }))
    const branchDialog = screen.getByRole('dialog', { name: '从本条回复创建分支' })
    expect(within(branchDialog).getByText('截至本条回复')).toBeTruthy()
    expect(within(branchDialog).queryByRole('switch')).toBeNull()
    fireEvent.change(within(branchDialog).getByLabelText(/新支线首句/), { target: { value: '尝试方案二' } })
    fireEvent.click(within(branchDialog).getByRole('button', { name: '创建分支会话' }))

    expect(onDeriveWorkspace).not.toHaveBeenCalled()
    await waitFor(() => expect(onBranchSession).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: machine.id,
        harnessId: 'codex',
        workspaceId: mainWorkspace.id,
        cwd: mainWorkspace.path,
        modelId: 'gemini-4-neon',
        configOptions: { thought_level: 'high' },
        autoApprove: false,
        handoffFromSessionId: session.id,
        handoffUpToSequence: 4,
        handoffMode: 'branch',
      }),
      expect.objectContaining({
        text: '尝试方案二',
        modelId: 'gemini-4-neon',
        configOptions: { thought_level: 'high' },
      }),
    ))
  })

  it('only offers current-progress branching for a fork-only ACP session after it becomes idle', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const onHandoff = vi.fn()
    const onBranchSession = vi.fn().mockResolvedValue(true)
    const onSaveMemory = vi.fn()
    const acpEvents: SessionEvent[] = [
      event(1, 'user_message', '第一问'),
      event(2, 'assistant_delta', '第一轮 '),
      event(3, 'assistant_delta', 'ACP 回复'),
      event(4, 'user_message', '第二问'),
      event(5, 'assistant_delta', '第二轮 '),
      event(6, 'assistant_delta', '正在流式输出'),
    ]

    const view = render(
      <Conversation
        {...baseProps}
        machine={{ ...machine, nativeFork: true }}
        session={{ ...session, nativeSessionId: 'native-id', capabilities: { ...capabilities, fork: true }, harnessId: 'antigravity', status: 'running', autoApprove: false }}
        events={acpEvents}
        busy={false}
        onAction={vi.fn()}
        onHandoff={onHandoff}
        onBranchSession={onBranchSession}
        onSaveMemory={onSaveMemory}
      />,
    )

    // While running: turn 1 pure-delta reply (followed by turn 2) IS settled with seq=3; turn 2 streaming delta is NOT settled
    const runningBars = screen.getAllByRole('toolbar', { name: '回复快捷操作' })
    expect(runningBars).toHaveLength(1)
    fireEvent.click(within(runningBars[0]).getByRole('button', { name: '从此处交接' }))
    expect(onHandoff).toHaveBeenLastCalledWith({ upToSequence: 3 })

    expect(screen.queryByRole('button', { name: '从当前进度创建分支' })).toBeNull()
    expect(screen.queryByRole('button', { name: '从此处创建分支' })).toBeNull()
    view.rerender(
      <Conversation
        {...baseProps}
        machine={{ ...machine, nativeFork: true }}
        session={{ ...session, nativeSessionId: 'native-id', capabilities: { ...capabilities, fork: true }, harnessId: 'antigravity', status: 'idle', autoApprove: false }}
        events={acpEvents}
        busy={false}
        onAction={vi.fn()}
        onHandoff={onHandoff}
        onBranchSession={onBranchSession}
        onSaveMemory={onSaveMemory}
      />,
    )

    const idleBars = screen.getAllByRole('toolbar', { name: '回复快捷操作' })
    expect(idleBars).toHaveLength(2)
    const secondBar = within(idleBars[1])
    expect(secondBar.getByRole('button', { name: '复制回复' })).toBeTruthy()
    expect(secondBar.queryByRole('button', { name: '从此处创建分支' })).toBeNull()
    expect(secondBar.getByRole('button', { name: '从此处交接' })).toBeTruthy()
    expect(secondBar.getByRole('button', { name: '保存此回复到记忆' })).toBeTruthy()

    // Branch with blank first prompt: sends explicit autoApprove: false and undefined message (no synthetic prompt)
    fireEvent.click(screen.getByRole('button', { name: '从当前进度创建分支' }))
    const branchDialog = screen.getByRole('dialog', { name: '从当前进度创建分支' })
    fireEvent.click(within(branchDialog).getByRole('button', { name: '创建分支会话' }))

    await waitFor(() => expect(onBranchSession).toHaveBeenCalledWith(
      expect.objectContaining({
        machineId: machine.id,
        harnessId: 'antigravity',
        autoApprove: false,
        handoffFromSessionId: session.id,
        handoffMode: 'branch',
      }),
      undefined,
    ))
    expect(onBranchSession.mock.calls[0][0]).not.toHaveProperty('handoffUpToSequence')
  })

  it('shows cutoff badge in HandoffSessionModal and prefills initialContent in SaveMemoryDialog', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })

    const onSubmit = vi.fn().mockResolvedValue(true)
    const handoffMachine: Machine = {
      ...machine,
      harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }],
    }
    const { unmount } = render(
      <HandoffSessionModal
        api={{ listWorkspaces: vi.fn() }}
        sourceSession={session}
        machines={[handoffMachine]}
        sessions={[session]}
        upToSequence={9}
        onSubmit={onSubmit}
        close={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: '交接到新会话' })
    expect(within(dialog).getByText('从本条回复处交接')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '交接并开始' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        handoffFromSessionId: session.id,
        handoffUpToSequence: 9,
        handoffMode: 'handoff',
      }),
      expect.any(Object),
    ))
    unmount()

    const api = new PlatformApi('https://controller.example', 'token')
    vi.spyOn(api, 'memoryScopes').mockResolvedValue({
      scopes: [{ scope: 'global', name: '全局记忆', role: 'owner', canWrite: true, canDelete: true, activeCount: 0, archivedCount: 0 }],
      limits: { maxContentBytes: 65536, maxItemsPerScope: 2000, maxTotalItems: 10000, maxHistoryPerItem: 10, maxTokensPerUser: 32 },
    })
    render(
      <SaveMemoryDialog
        api={api}
        session={session}
        events={[]}
        initialContent="预填的回复 Markdown 正文"
        close={vi.fn()}
      />,
    )
    const saveDialog = await screen.findByRole('dialog', { name: '存为记忆' })
    const body = await within(saveDialog).findByRole('textbox', { name: '正文' })
    await waitFor(() => expect(body.textContent).toContain('预填的回复 Markdown 正文'))
  })
})

describe('conversation workspace shortcut', () => {
  it.each(['main', 'branch'] as const)('keeps the %s workspace icon-only and exposes details on focus and click', async (kind) => {
    const current: Session = {
      ...session, status: 'running', workspaceId: 'ws_review', workspaceKind: kind,
      workspaceName: '前端交互检查', workspaceBranch: kind === 'branch' ? 'feature/toolbar' : undefined,
    }
    const view = render(<Conversation {...baseProps} session={current} busy={false} onAction={vi.fn()} />)
    const header = view.container.querySelector<HTMLElement>('.conversation-heading')!
    const shortcut = within(header).getByRole('button', { name: '工作区 前端交互检查' })
    expect(shortcut.textContent).toBe('')
    expect(shortcut.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
    fireEvent.focus(shortcut)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toContain(current.workspaceName)
    expect(tooltip.textContent).toContain(current.cwd)
    if (kind === 'branch') expect(tooltip.textContent).toContain('feature/toolbar')
    fireEvent.blur(shortcut)
    fireEvent.click(shortcut)
    const details = screen.getByRole('dialog', { name: '工作区 · 前端交互检查' })
    if (kind === 'branch') expect(details.textContent).toContain('feature/toolbar')
    expect(details.textContent).toContain(current.cwd)
  })
})

describe('inline session title rename', () => {
  const props = { ...baseProps, session, busy: false, onAction: vi.fn() }

  it('only enables double-click editing when onRenameSession is provided, not readOnly, and showTitle is true', () => {
    const onRenameSession = vi.fn().mockResolvedValue(undefined)
    const view = render(<Conversation {...props} />)
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    expect(screen.queryByRole('textbox', { name: '会话标题' })).toBeNull()

    view.rerender(<Conversation {...props} readOnly onRenameSession={onRenameSession} />)
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    expect(screen.queryByRole('textbox', { name: '会话标题' })).toBeNull()

    view.rerender(<Conversation {...props} showTitle={false} onRenameSession={onRenameSession} />)
    const hiddenHeading = view.container.querySelector('.conversation-title > h2.sr-only')!
    expect(hiddenHeading).toBeTruthy()
    fireEvent.doubleClick(hiddenHeading)
    expect(screen.queryByRole('textbox', { name: '会话标题' })).toBeNull()

    view.rerender(<Conversation {...props} showTitle onRenameSession={onRenameSession} />)
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('对话')
    expect(input.selectionEnd).toBe(input.value.length)
  })

  it('saves trimmed title on Enter or blur, cancels on Escape, ignores IME composition, and skips no-op edits', async () => {
    const renamed: string[] = []
    function Harness() {
      const [title, setTitle] = useState('初始会话')
      return (
        <Conversation
          {...props}
          session={{ ...session, title }}
          onRenameSession={async (next) => {
            renamed.push(next)
            setTitle(next)
          }}
        />
      )
    }
    render(<Harness />)

    // Enter with IME composition ignored, then saved with trim
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '初始会话' }))
    const input1 = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    fireEvent.compositionStart(input1)
    fireEvent.change(input1, { target: { value: '  中文标题  ' } })
    fireEvent.keyDown(input1, { key: 'Enter' })
    expect(renamed).toEqual([])
    fireEvent.compositionEnd(input1)
    fireEvent.keyDown(input1, { key: 'Enter', isComposing: true })
    expect(renamed).toEqual([])
    fireEvent.keyDown(input1, { key: 'Enter' })
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: '中文标题' })).toBeTruthy())
    expect(renamed).toEqual(['中文标题'])

    // Escape cancels without calling callback
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '中文标题' }))
    const input2 = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    fireEvent.change(input2, { target: { value: '放弃的标题' } })
    fireEvent.keyDown(input2, { key: 'Escape' })
    expect(screen.getByRole('heading', { level: 2, name: '中文标题' })).toBeTruthy()
    expect(renamed).toEqual(['中文标题'])

    // Unchanged after trim does not call callback
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '中文标题' }))
    const input3 = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    fireEvent.change(input3, { target: { value: '  中文标题  ' } })
    fireEvent.blur(input3)
    expect(screen.getByRole('heading', { level: 2, name: '中文标题' })).toBeTruthy()
    expect(renamed).toEqual(['中文标题'])

    // Blur saves trimmed title
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '中文标题' }))
    const input4 = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    fireEvent.change(input4, { target: { value: '  失焦保存  ' } })
    fireEvent.blur(input4)
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: '失焦保存' })).toBeTruthy())
    expect(renamed).toEqual(['中文标题', '失焦保存'])
  })

  it('validates non-empty and 256 UTF-8 byte limits with warning toast', async () => {
    const onRenameSession = vi.fn().mockResolvedValue(undefined)
    render(<Conversation {...props} onRenameSession={onRenameSession} />)

    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })

    // Empty / whitespace only
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('会话标题不能为空。')).toBeTruthy()
    expect(onRenameSession).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: '会话标题' })).toBeTruthy()

    // 258 UTF-8 bytes (86 Chinese chars * 3 bytes) -> rejected
    const tooLong = '中'.repeat(86)
    fireEvent.change(input, { target: { value: tooLong } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText(/最多 256 字节/)).toBeTruthy()
    expect(onRenameSession).not.toHaveBeenCalled()

    // Exact 256 UTF-8 bytes (85 * 3 + 1 = 256) -> accepted
    const exact256 = `${'中'.repeat(85)}a`
    fireEvent.change(input, { target: { value: exact256 } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(onRenameSession).toHaveBeenCalledExactlyOnceWith(exact256))
  })

  it('shows error toast on save rejection, guards concurrent blur, and resets when session changes', async () => {
    let rejectSave!: (err: Error) => void
    const onRenameSession = vi.fn().mockImplementation(
      () => new Promise<void>((_, reject) => { rejectSave = reject }),
    )
    const view = render(<Conversation {...props} onRenameSession={onRenameSession} />)

    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '会话标题' })
    fireEvent.change(input, { target: { value: '新名称' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    // Subsequent blur while saving must not double-submit
    fireEvent.blur(input)
    expect(onRenameSession).toHaveBeenCalledTimes(1)
    expect(input.disabled).toBe(true)

    await act(async () => { rejectSave(new Error('服务端拒绝重命名')) })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('服务端拒绝重命名')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '对话' })).toBeTruthy()

    // Switching sessions exits edit mode cleanly
    fireEvent.doubleClick(screen.getByRole('heading', { level: 2, name: '对话' }))
    expect(screen.getByRole('textbox', { name: '会话标题' })).toBeTruthy()
    view.rerender(<Conversation {...props} session={{ ...session, id: 'session-2', title: '另一个会话' }} onRenameSession={onRenameSession} />)
    expect(screen.queryByRole('textbox', { name: '会话标题' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: '另一个会话' })).toBeTruthy()
  })
})
