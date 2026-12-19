import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformApi } from './api'
import { publishKernelHintBatch } from './kernel-hints'
import type { Project, ResidentAgent, Session } from './types'
import { groupWorkSessions, useWorkOverview } from './use-work-overview'
import { WorkOverview } from './work-overview'
import { parseWorkOverview } from './work-overview-contract'

const today = (hour: number, minute = 0) => new Date(2026, 11, 17, hour, minute)
const stamp = today(8).toISOString()
const project: Project = { id: 'p1', name: '研发', ownerId: 'me', myRole: 'owner', createdAt: stamp, updatedAt: stamp }
const session: Session = {
  id: 's1', title: '审查代码', machineId: 'm1', harnessId: 'codex', projectId: project.id, status: 'running',
  cwd: '/src', createdAt: stamp, updatedAt: stamp,
  capabilities: { prompt: true, interrupt: true, permissions: true, resume: true, steer: false },
}
const resident: ResidentAgent = {
  id: 'r1', name: '林', scope: 'project', projectId: project.id, ownerId: 'me', roleKind: 'specialist',
  enabled: true, activeSessionId: session.id, epoch: 2, sortOrder: 1, createdAt: stamp, updatedAt: stamp,
}
const latest = { caseId: 'c2', title: '通过回归测试', completedAt: today(10).toISOString() }
const progress = { projectId: 'p1', caseId: 'c1', caseCount: 2, title: '用量看板', taskCount: 5, doneCount: 3, latest }
const completed = [
  { ...latest, projectId: 'p1' },
  { caseId: 'c1', projectId: 'p1', title: '确定统计口径', completedAt: today(9, 59).toISOString() },
]
const snapshot = parseWorkOverview({ projects: [progress], completed, total: 2 })
const empty = parseWorkOverview({ projects: [], completed: [], total: 0 })

function fixture(sessions: Session[] = [session]) {
  const get = vi.fn().mockResolvedValue(snapshot)
  const api = { getWorkOverview: get } as unknown as PlatformApi
  const open = vi.fn()
  const view = <WorkOverview active api={api} sessions={sessions} residents={[resident]} projects={[project]} open={open} />
  return { api, get, open, view }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('work overview data', () => {
  it('accepts partial history and refuses conflicting totals, invalid times and duplicate projects', () => {
    expect(parseWorkOverview({ ...snapshot, total: 80 }).total).toBe(80)
    expect(() => parseWorkOverview({ ...snapshot, total: 1 })).toThrow(/今日完成总数/)
    expect(() => parseWorkOverview({ ...snapshot, projects: [progress, progress] })).toThrow(/项目重复/)
    expect(() => parseWorkOverview({ ...snapshot, projects: [{ ...progress, doneCount: 6 }] })).toThrow(/完成数/)
    expect(() => parseWorkOverview({ ...snapshot, completed: [{ ...completed[0], completedAt: '2026-02-30T12:00:00Z' }] })).toThrow(/完成时间/)
  })

  it('counts each active member once, keeps ordinary sessions separate and excludes non-running or unavailable sessions', () => {
    const sessions: Session[] = [
      session, { ...session, id: 's2' }, { ...session, id: 's3', residentAgentId: 'another' },
      { ...session, id: 's4', projectId: 'personal' }, { ...session, id: 's5', projectId: undefined },
      { ...session, id: 's6', hibernated: true }, { ...session, id: 's7', archivedAt: stamp },
      { ...session, id: 's8', platformArchived: true }, { ...session, id: 's9', shared: true },
      { ...session, id: 's10', status: 'idle' }, { ...session, id: 's11', status: 'waiting_permission' },
    ]
    const { groups, running, memberCount } = groupWorkSessions(sessions, [
      resident, { ...resident, activeSessionId: 's2' }, { ...resident, id: 'r3', activeSessionId: 's3' },
    ], [project])
    expect(memberCount).toBe(1)
    expect(running.map(row => row.session.id)).toEqual(['s1', 's2', 's3', 's4', 's5'])
    expect(running[2].member).toBeUndefined()
    expect(groups.map(group => [group.name, group.rows.length, group.members.length])).toEqual([['研发', 3, 1], ['个人', 2, 0]])
  })

  it('reads from local midnight, coalesces event bursts and stops refreshing when hidden or inactive', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(today(12))
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const { api, get } = fixture()
    const hook = renderHook(active => useWorkOverview(api, active), { initialProps: true })
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(get).not.toHaveBeenCalled()
    hidden.mockReturnValue(false)
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(get).toHaveBeenCalledExactlyOnceWith(today(0), expect.any(AbortSignal))
    expect(hook.result.current.data).toEqual(snapshot)
    publishKernelHintBatch({ hints: [{ kind: 'work_case', id: 'c1', seq: 2 }] })
    publishKernelHintBatch({ hints: [{ kind: 'work_project', id: 'p1', seq: 7 }] })
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(get).toHaveBeenCalledTimes(2)
    await act(() => vi.advanceTimersByTimeAsync(19_000))
    expect(get).toHaveBeenCalledTimes(3)
    hook.rerender(false)
    expect(get.mock.calls[2][1].aborted).toBe(true)
    publishKernelHintBatch({ hints: [], reconnect: true })
    await act(() => vi.advanceTimersByTimeAsync(40_000))
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('discards stale data if the pane is reactivated before the first response returns', async () => {
    const { api, get } = fixture()
    let finish!: (value: typeof snapshot) => void
    get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(empty)
    const hook = renderHook(active => useWorkOverview(api, active), { initialProps: true })
    hook.rerender(false)
    await act(async () => hook.rerender(true))
    await act(async () => finish(snapshot))
    expect(hook.result.current.data).toEqual(empty)
  })
})

describe('work overview pane', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(today(12))
    if (!HTMLDialogElement.prototype.showModal) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
      Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    }
  })

  it('does not report zero completions or offer a new conversation until an empty read succeeds', async () => {
    const { view, get, open } = fixture([])
    get.mockRejectedValueOnce(new Error('读取超时')).mockResolvedValue(empty)
    const expectUnavailable = () => {
      expect(screen.queryByRole('region', { name: '今日完成' })?.textContent ?? '').not.toMatch(/\d+\s*项/)
      expect(screen.queryByRole('button', { name: /，完成 \d+ 项/ })).toBeNull()
      expect(screen.queryByRole('button', { name: '新建对话' })).toBeNull()
    }
    render(view)
    expectUnavailable()
    expect((await screen.findByRole('alert')).textContent).toContain('读取超时')
    expectUnavailable()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    const start = await screen.findByRole('button', { name: '新建对话' })
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('heading', { name: '正在推进' })).toBeTruthy()
    fireEvent.click(start)
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'new' })
  })

  it('keeps all three cards and their controls usable on a quiet day', async () => {
    const { view, get } = fixture([])
    get.mockResolvedValue(empty)
    render(view)
    await screen.findByRole('button', { name: '新建对话' })
    expect(screen.getByRole('region', { name: '当前分工' })).toBeTruthy()
    const chart = within(screen.getByRole('region', { name: '今日完成' }))
    expect(chart.getByText('0')).toBeTruthy()
    const bars = chart.getByRole('button', { name: '分时柱状图' })
    fireEvent.click(bars)
    expect(bars.getAttribute('aria-pressed')).toBe('true')
    expect(chart.getByRole('button', { name: '10:00–12:00，完成 0 项' }).hasAttribute('disabled')).toBe(false)

    const distribution = within(screen.getByRole('region', { name: '会话分布' }))
    expect(distribution.queryByRole('list')).toBeNull()
    const ring = distribution.getByRole('button', { name: '查看全部会话' })
    expect(ring.textContent?.replace(/\s/g, '')).toBe('0会话')
    fireEvent.click(ring)
    expect(screen.getByRole('dialog', { name: '运行中的会话' })).toBeTruthy()
  })

  it.each([
    { only: 'running sessions', sessions: [session], data: empty, entry: '查看全部会话' },
    { only: 'active projects', sessions: [], data: { ...empty, projects: [progress] }, entry: '用量看板' },
    { only: 'completed tasks', sessions: [], data: { ...snapshot, projects: [] }, entry: '10:00–12:00，完成 1 项' },
  ])('keeps the dashboard and its actions with only $only', async ({ sessions, data, entry }) => {
    const { view, get } = fixture(sessions)
    get.mockResolvedValue(data)
    await act(async () => { render(view) })
    if (data.projects.length) expect(screen.queryByRole('button', { name: '新建对话' })).toBeNull()
    expect(screen.getAllByRole('region', { name: /会话分布|今日完成|当前分工/ })).toHaveLength(3)
    expect(screen.getByRole('button', { name: entry }).hasAttribute('disabled')).toBe(false)
  })

  it('shows the running total inside the ring, keeps only project names in the legend and opens filtered or all sessions', async () => {
    const { view } = fixture([
      session, { ...session, id: 's2', title: '运行测试' },
      { ...session, id: 's3', projectId: 'personal', title: '个人工作' },
      { ...session, id: 's4', status: 'idle', title: '空闲任务' },
    ])
    render(view)
    await screen.findByText('用量看板')
    const card = screen.getByRole('region', { name: '会话分布' })
    const distribution = within(card)
    expect(distribution.queryByRole('table')).toBeNull()
    expect(distribution.queryByRole('columnheader')).toBeNull()
    const ring = distribution.getByRole('button', { name: '查看全部会话' })
    expect(ring.textContent?.replace(/\s/g, '')).toBe('3会话')
    const legend = distribution.getByRole('list')
    expect(legend.tagName).toBe('UL')
    expect(within(legend).getAllByRole('listitem').map(row => row.textContent?.trim())).toEqual(['研发', '个人'])
    expect(legend.textContent?.replace(/\s/g, '')).toBe('研发个人')

    fireEvent.click(within(legend).getByRole('button', { name: '研发' }))
    const filtered = within(screen.getByRole('dialog', { name: '研发' }))
    expect(filtered.getByText(session.title)).toBeTruthy()
    expect(filtered.getByText('运行测试')).toBeTruthy()
    expect(filtered.queryByText('个人工作')).toBeNull()
    expect(filtered.queryByText('空闲任务')).toBeNull()
    fireEvent.click(filtered.getByRole('button', { name: '关闭窗口' }))

    fireEvent.click(ring)
    const all = within(screen.getByRole('dialog', { name: '运行中的会话' }))
    expect(all.getByText(session.title)).toBeTruthy()
    expect(all.getByText('运行测试')).toBeTruthy()
    expect(all.getByText('个人工作')).toBeTruthy()
    expect(all.queryByText('空闲任务')).toBeNull()
  })

  it('switches chart modes, filters at the two-hour boundary and opens the actual source Case', async () => {
    const { view, open } = fixture()
    render(view)
    const period = await screen.findByRole('button', { name: '10:00–12:00，完成 1 项' })
    expect(screen.getByRole('button', { name: '累计折线图' }).getAttribute('aria-pressed')).toBe('true')
    const bars = screen.getByRole('button', { name: '分时柱状图' })
    fireEvent.click(bars)
    expect(bars.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(period)
    const details = within(screen.getByRole('dialog'))
    expect(details.queryByText('确定统计口径')).toBeNull()
    expect(details.getByText(latest.title)).toBeTruthy()
    fireEvent.click(details.getByRole('button', { name: '查看今日全部' }))
    expect(details.getByText('确定统计口径')).toBeTruthy()
    fireEvent.click(details.getByText(latest.title))
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'case', projectId: 'p1', caseId: 'c2' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /最近完成/ }))
    expect(open).toHaveBeenLastCalledWith({ kind: 'case', projectId: 'p1', caseId: 'c2' })
    fireEvent.click(screen.getByRole('button', { name: '用量看板' }))
    expect(open).toHaveBeenLastCalledWith({ kind: 'case', projectId: 'p1', caseId: 'c1', title: '用量看板' })
  })

  it('labels truncated records and opens the remaining groups without mixing in the two largest projects', async () => {
    const { view, open, get } = fixture([
      session, { ...session, id: 's2', projectId: 'p2', title: '第二组' },
      { ...session, id: 's3', projectId: 'p3', title: '第三组' }, { ...session, id: 's4', projectId: 'personal', title: '个人工作' },
    ])
    get.mockResolvedValue({ ...snapshot, total: 203 })
    render(view)
    expect(await screen.findByText('图示最近 2 项')).toBeTruthy()
    expect(screen.getByRole('button', { name: '查看全部会话' }).textContent?.replace(/\s/g, '')).toBe('4会话')
    fireEvent.click(screen.getByRole('button', { name: '其他' }))
    const details = within(screen.getByRole('dialog', { name: '其他会话' }))
    expect(details.queryByText('第二组')).toBeNull()
    expect(details.getByText('第三组')).toBeTruthy()
    fireEvent.click(details.getByText('个人工作'))
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 's4' })
  })
})
