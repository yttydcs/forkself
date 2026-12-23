import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import type { Session, Project } from './types'
import { parseBoardDetail } from './case-board-contract'
import { parseMessageInteraction } from './message-contract'
import { ProjectCaseBoard } from './project-case-board'
import { useSessionWorkCases } from './use-session-work-cases'
import { publishKernelHintBatch } from './kernel-hints'

const now = '2026-12-16T00:00:00Z'
const project: Project = { id: 'p1', name: '渡口', myRole: 'viewer', ownerId: 'owner', createdAt: now, updatedAt: now }
const session: Session = { id: 'worker', projectId: 'p1', title: '画师', status: 'idle', machineId: 'm', harnessId: 'test',
  cwd: '/game', createdAt: now, updatedAt: now, capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false } }
const sample = { id: 'a', projectId: 'p1', sessionIds: ['owner', 'worker'], ownerSessionId: 'owner', creatorId: 'u',
  title: '新灯具', priority: 'P1', status: 'active', version: 5, maxSessions: 3, running: 0, queued: 0,
  taskCount: 1, doneCount: 0, updatedAt: now, objective: '更换灯具资产' }
const detail = parseBoardDetail({ case: sample, sessions: [{ sessionId: 'worker' }], tasks: [
  { id: 'paint', title: '画纸灯', state: 'working', version: 1, assigneeSessionId: 'worker' },
] })

describe('session and case navigation', () => {
  it('shares one project read, refreshes on a hint and discards unrelated scopes', async () => {
    const get = vi.fn().mockResolvedValue({ cases: [detail.case] })
    const api = { getCaseBoard: get } as unknown as PlatformApi
    const open = vi.fn()
    const a = renderHook(() => useSessionWorkCases(api, 'p1', session, 'me', open))
    const b = renderHook(() => useSessionWorkCases(api, 'p1', { ...session, id: 'other' }, 'me', open))
    await waitFor(() => expect(a.result.current?.related[0]?.title).toBe(sample.title))
    expect(get).toHaveBeenCalledTimes(1)
    expect(b.result.current?.related).toEqual([])
    a.result.current?.openCase('missing')
    expect(open).not.toHaveBeenCalled()
    a.result.current?.openCase(sample.id)
    expect(open).toHaveBeenCalledWith({ kind: 'case', projectId: 'p1', caseId: sample.id, title: sample.title })
    a.result.current?.openBoard()
    expect(open).toHaveBeenLastCalledWith({ kind: 'new', projectId: 'p1' })
    get.mockResolvedValue({ cases: [] })
    act(() => publishKernelHintBatch({ hints: [{ kind: 'work_case', id: 'a', seq: 7 }] }))
    await waitFor(() => expect(a.result.current?.cases).toEqual([]))
    a.unmount()
    b.unmount()
    act(() => publishKernelHintBatch({ hints: [], reconnect: true }))
    expect(get).toHaveBeenCalledTimes(2)
    expect(renderHook(() => useSessionWorkCases(api, undefined, session, 'me', open)).result.current).toBeUndefined()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('opens a read-only task board, limits decisions to this Case, and links to the executor without posting', async () => {
    const base = { scope: 'project', status: 'resolved', caseStage: 'case_owner', projectId: 'p1', workCaseId: 'a',
      id: 'i', title: '用哪种纸', createdAt: now, updatedAt: now }
    const list = vi.fn().mockResolvedValue({ interactions: [base, { ...base, workCaseId: 'b', title: '其他问题' },
      { ...base, projectId: 'p2', title: '其他项目' }, { ...base, caseStage: undefined, title: '权限' }].map(parseMessageInteraction) })
    const api = { getWorkCase: vi.fn().mockResolvedValue(detail), listMessageInteractions: list } as unknown as PlatformApi
    const onOpenSession = vi.fn()
    render(<ProjectCaseBoard project={project} api={api} sessions={[session]} workspaces={[]}
      standalone={{ caseId: 'a', dragHandle: <span>拖动面板</span>, actions: <span>分屏</span> }} onOpenSession={onOpenSession} />)
    expect(await screen.findByText('会话空闲')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /返回/ })).toBeNull()
    expect(screen.getByText('拖动面板')).toBeTruthy()
    expect(screen.getByText('分屏')).toBeTruthy()
    expect(screen.queryByText('暂停')).toBeNull()
    expect(list).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('决策记录'))
    expect(await screen.findByText(/用哪种纸/)).toBeTruthy()
    expect(screen.queryByText(/其他问题|其他项目|权限/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '看板' }))
    fireEvent.click(screen.getByRole('button', { name: '打开执行会话 画师' }))
    expect(onOpenSession).toHaveBeenCalledWith(session.id)
  })

  it('shows an account hold instead of an idle worker on the board', async () => {
    const api = { getWorkCase: vi.fn().mockResolvedValue(detail) } as unknown as PlatformApi
    render(<ProjectCaseBoard api={api} project={project} sessions={[{ ...session, accountFailureHold: true }]} workspaces={[]}
      standalone={{ caseId: 'a' }} onOpenSession={vi.fn()} />)
    expect(await screen.findByText('账号受限')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Case 工作台' }).querySelector('.cb-room-header')).toBeNull()
    expect(screen.queryByText('会话空闲')).toBeNull()
  })

  it('blocks mismatched case details and rejects bad participants', async () => {
    expect(() => parseBoardDetail({ case: { ...sample, sessionIds: [false] } })).toThrow()
    const api = { getWorkCase: vi.fn().mockResolvedValue(detail) } as unknown as PlatformApi
    render(<ProjectCaseBoard api={api} project={project} sessions={[]} workspaces={[]}
      standalone={{ caseId: 'b' }} onOpenSession={vi.fn()} />)
    expect(await screen.findByText('Case 与当前项目不匹配。')).toBeTruthy()
    expect(screen.queryByText(sample.title)).toBeNull()
  })
})
