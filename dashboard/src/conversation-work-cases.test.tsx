import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { parseBoardDetail } from './case-board-contract'
import { Conversation, type ConversationWorkCases } from './conversation'
import type { Session, SessionEvent } from './types'

const now = '2026-12-16T00:00:00Z'
const session: Session = {
  id: 'session_neon', projectId: 'project_1', machineId: 'machine', harnessId: 'codex', title: 'Neon',
  cwd: '/workspace', status: 'idle', createdAt: now, updatedAt: now,
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
}
const props = { session, busy: false, eventError: null, onMachine: vi.fn(), onResume: vi.fn(), onAction: vi.fn() }
const first = parseBoardDetail({
  case: {
    id: 'case_eb0cefd9eb829eb7034f3558c9bf3a66', projectId: session.projectId, creatorId: 'user_1',
    title: '修复详情页', objective: '恢复详情页的会话链接', priority: 'P1', status: 'active', version: 1,
    taskCount: 2, doneCount: 1, maxSessions: 2, running: 1, queued: 0, updatedAt: now,
  },
}).case
const second = { ...first, id: 'case_second', title: '复查会话链接', taskCount: 0, doneCount: 0 }
const foreign = { ...first, id: 'case_foreign', projectId: 'other_project', title: '其他项目的事项' }

function event(sequence: number, text: string, type = 'assistant_message'): SessionEvent {
  return { eventId: `event-${sequence}`, sessionId: session.id, sequence, type, text, createdAt: now }
}

function bindings(): ConversationWorkCases {
  return { related: [], cases: [first, second, foreign], openBoard: vi.fn(), openCase: vi.fn() }
}

describe('project work Cases in a conversation', () => {
  it('opens the project board even without related cases and lets users select each distinct related case', () => {
    const cases = bindings()
    const view = render(<Conversation {...props} events={[]} workCases={cases} />)
    const navigation = screen.getByRole('navigation', { name: '会话关联的 Case' })
    expect(navigation.closest('.conversation-heading .conversation-actions')).toBeTruthy()
    const bar = within(navigation)
    fireEvent.click(bar.getByRole('button', { name: 'Case 看板' }))
    expect(cases.openBoard).toHaveBeenCalledTimes(1)
    view.rerender(<Conversation {...props} events={[]} workCases={{ ...cases, related: [first, foreign] }} />)
    fireEvent.click(bar.getByRole('button', { name: /修复详情页/ }))
    expect(cases.openCase).toHaveBeenCalledWith(first.id)
    view.rerender(<Conversation {...props} events={[]} workCases={{ ...cases, related: [first, first, second, foreign] }} />)
    fireEvent.click(bar.getByRole('button', { name: /关联 2 个 Case/ }))
    expect(screen.getAllByRole('option')).toHaveLength(2)
    fireEvent.click(screen.getByRole('option', { name: /复查会话链接/ }))
    expect(cases.openCase).toHaveBeenLastCalledWith(second.id)
  })

  it('renders each verified ID once, keeps Markdown intact, and updates card progress from the board', () => {
    const cases = bindings()
    const events = [event(1, '已创建 `' + first.id + '`，任务 `task_1` 和 `task_2` 已交给 `session_worker`。\n' +
      '再次提到 ' + first.id + '，另一个事项为 ' + second.id + '。')]
    const view = render(<Conversation {...props} events={events} workCases={{ ...cases, cases: [] }} />)
    expect(screen.queryByText('查看看板')).toBeNull()
    view.rerender(<Conversation {...props} events={events} workCases={cases} />)
    expect(screen.getByText(first.id, { selector: 'code' })).toBeTruthy()
    expect(screen.getAllByText('查看看板')).toHaveLength(2)
    const card = screen.getByRole('button', { name: /修复详情页.*查看看板/ })
    expect(within(card).getByText('进行中')).toBeTruthy()
    expect(within(card).getByText('已完成 1/2 项任务')).toBeTruthy()
    expect(screen.getByText('暂无任务')).toBeTruthy()
    fireEvent.click(card)
    expect(cases.openCase).toHaveBeenCalledWith(first.id)
    view.rerender(<Conversation {...props} events={events}
      workCases={{ ...cases, cases: [{ ...first, status: 'succeeded', doneCount: 2 }] }} />)
    expect(screen.getByText('已完成 2/2 项任务')).toBeTruthy()
    expect(screen.getByText('已完成')).toBeTruthy()
    expect(screen.queryByText('复查会话链接')).toBeNull()
  })

  it('skips user text, code samples, examples, unknown and cross-project IDs', () => {
    const events = [
      event(1, first.id, 'user_message'),
      event(2, [
        '```text', first.id, '```',
        '~~~shell', second.id, '~~~',
        '示例：`' + first.id + '`',
        '`aib case show ' + second.id + '`',
        'prefix_' + second.id + ' 和 ' + first.id + 'extra',
        'case_unknown 和 ' + foreign.id,
        '```', first.id,
      ].join('\n')),
    ]
    render(<Conversation {...props} events={events} workCases={bindings()} />)
    expect(screen.queryByText('查看看板')).toBeNull()
  })

  it('labels platform notices by source alone and links only their verified project Case', () => {
    const cases = bindings()
    const message = 'Case 协作已完成，' + second.id
    const senderAvatar = 'data:image/png;base64,AA=='
    const events = [
      { ...event(1, message, 'user_message'), data: { senderAvatar, workCaseId: first.id, noticeKind: 'task_turn_failed' } },
      { ...event(2, message, 'user_message'), data: { source: 'work_case', noticeKind: 'task_turn_failed', senderName: '平台', senderAvatar, workCaseId: first.id } },
      { ...event(3, message, 'user_message'), data: { source: 'work_case', workCaseId: foreign.id } },
    ]
    render(<Conversation {...props} events={events} workCases={cases} />)
    const human = screen.getByText('你').closest('article')!
    expect(human.classList.contains('message-user')).toBe(true)
    expect(human.querySelector('.message-avatar img')).toBeTruthy()
    expect(within(human).queryByText('查看看板')).toBeNull()
    const notices = screen.getAllByText('Case 协作通知').map(label => label.closest('article')!)
    expect(notices).toHaveLength(2)
    const summary = screen.getByText(/执行遇到错误，任务尚未交付/)
    expect(notices[0].contains(summary)).toBe(true)
    expect(notices[1].querySelector('details.conversation-notice')).toBeNull()
    expect(human.querySelector('details.conversation-notice')).toBeNull()
    expect(summary.closest('details')?.open).toBe(false)
    fireEvent.click(summary)
    expect(summary.closest('details')?.open).toBe(true)
    expect(summary.closest('details')?.textContent).toContain(message)
    for (const notice of notices) {
      expect(notice.classList.contains('message-user')).toBe(false)
      expect(notice.querySelector('.message-avatar img')).toBeNull()
      expect(notice.querySelector('.message-avatar svg')).toBeTruthy()
    }
    fireEvent.click(within(notices[0]).getByRole('button', { name: /修复详情页.*查看看板/ }))
    expect(cases.openCase).toHaveBeenCalledWith(first.id)
    expect(within(notices[1]).queryByText('查看看板')).toBeNull()
  })

  it.each(['resident', 'timer'])('keeps the external sender when the source is named %s', (source) => {
    const events = [{ ...event(1, '任务完成', 'user_message'), data: { source, notification: true, senderName: '构建系统' } }]
    render(<Conversation {...props} events={events} />)
    expect(screen.getByText('构建系统').closest('article')?.textContent).toContain('任务完成')
  })

  it('displays platform notifications separately from human conversations', () => {
    const events = [
      { ...event(1, '状态变更', 'user_message'), data: { source: 'messaging', notification: true } },
      { ...event(2, '构建完成', 'user_message'), data: { source: 'messaging', notification: true, senderName: '构建通知' } },
      { ...event(3, '手动回复', 'user_message'), data: { source: 'messaging', senderName: '小张' } },
    ]
    render(<Conversation {...props} events={events} />)
    expect(screen.getByText('平台通知').closest('article')?.classList.contains('message-inbox')).toBe(true)
    expect(screen.getByText('构建通知').closest('article')?.textContent).toContain('构建完成')
    expect(screen.getByText('小张').closest('article')?.classList.contains('message-inbox')).toBe(false)
    expect(screen.queryByText('你')).toBeNull()
  })

  it('distinguishes an authenticated sending session from a personal message without exposing unavailable sessions', () => {
    const sender = { ...session, id: 'session_captain', title: '交付负责人' }
    const other = { ...sender, id: 'session_other', projectId: 'other', title: '其他项目负责人' }
    const events = [
      { ...event(1, '请核查成果', 'user_message'), data: { source: 'runtime', senderSessionId: sender.id, senderName: '你' } },
      { ...event(2, '继续核查', 'user_message'), data: { source: 'runtime', senderSessionId: other.id } },
      { ...event(3, '保留真人消息', 'user_message'), data: { source: 'runtime' } },
      { ...event(4, '普通消息', 'user_message'), data: { senderSessionId: sender.id } },
    ]
    render(<Conversation {...props} events={events} sessions={[session, sender, other]} />)
    const notice = screen.getByText('来自会话 · 交付负责人').closest('article')!
    expect(notice.classList.contains('message-inbox')).toBe(true)
    expect(notice.textContent).toContain('请核查成果')
    expect(screen.getByText('来自协作会话').closest('article')?.textContent).toContain('继续核查')
    expect(screen.queryByText(/其他项目负责人/)).toBeNull()
    expect(screen.getAllByText('你')).toHaveLength(2)
  })

  it('waits for a settled reply and does not expose the board outside a project', () => {
    const cases = bindings()
    const events = [event(1, first.id, 'assistant_delta')]
    const view = render(<Conversation {...props} session={{ ...session, status: 'running' }} events={events} workCases={cases} />)
    expect(screen.queryByText('查看看板')).toBeNull()
    view.rerender(<Conversation {...props} events={events} workCases={cases} />)
    expect(screen.getByText('查看看板')).toBeTruthy()
    view.rerender(<Conversation {...props} session={{ ...session, projectId: undefined }} events={events} workCases={cases} />)
    expect(screen.queryByText('查看看板')).toBeNull()
    expect(screen.queryByText('Case 看板')).toBeNull()
  })
})
