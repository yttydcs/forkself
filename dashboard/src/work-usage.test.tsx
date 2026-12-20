import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import type { Project } from './types'
import { WorkOverview } from './work-overview'
import { WorkUsage } from './work-usage'
import { parseWorkUsage, type UsageQuery } from './work-usage-contract'

const since = '2026-12-09T00:00:00.000Z'
const until = '2026-12-16T00:00:00.000Z'
const project: Project = { id: 'p1', name: '研发', ownerId: 'me', myRole: 'owner', createdAt: since, updatedAt: since }
const projects = [{ ...project, id: 'personal', name: '个人' }, project, { ...project, id: 'p2', name: '运营' }]
const query: UsageQuery = { projectId: project.id, since, until, view: 'days', limit: 100, offset: 0 }
const metrics = {
  sessionCount: 2, measuredSessions: 1, usageCount: 4, inputTokens: 200, cachedTokens: 1300, cacheWriteTokens: 20,
  outputTokens: 120, totalTokens: 1640, toolCalls: 5, toolFailures: 1, failedTurns: 2, runMs: 40000,
}
const missing = {
  ...metrics, sessionCount: 1, measuredSessions: 0, usageCount: 0, inputTokens: 0, cachedTokens: 0,
  cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0,
}
const day = { ...metrics, id: '2026-12-11', label: '12-11', completedCount: 1 }
const task = {
  taskId: 't1', caseId: 'c1', title: '检查数据', state: 'done', durationMs: 125000, waitMs: null, completedAt: since,
  submissionCount: 2, reworkCount: 1,
}
const response = (q: UsageQuery) => ({
  ...q, summary: metrics, taskCount: 2, completedCount: 1, submissionCount: 2, reworkCount: 1,
  rows: q.view === 'tasks' ? [] : [day], tasks: q.view === 'tasks' ? [task] : [], total: 1,
})

function fixture() {
  const getWorkUsage = vi.fn(async (q: UsageQuery, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    return parseWorkUsage(response(q), q)
  })
  const api = { getWorkUsage, getWorkOverview: vi.fn().mockResolvedValue({ projects: [], completed: [], total: 0 }) }
  const open = vi.fn()
  const props = { api, sessions: [], active: true, projects, open }
  return { getWorkUsage, open, props }
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('work usage contract', () => {
  it('uses the default token sort without triggering the credential query filter', async () => {
    const q: UsageQuery = { ...query, view: 'models', sort: 'tokens' }
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(response(q)))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await expect(api.getWorkUsage(q)).resolves.toMatchObject({ view: 'models' })
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.has('sort')).toBe(false)
  })

  it('requests one scoped view and reports invalid data separately from transport failures', async () => {
    const q: UsageQuery = { ...query, caseId: 'case-2', view: 'sessions', sort: 'duration', offset: 50, limit: 50 }
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ...response(q), rows: [], total: 0 }))
      .mockResolvedValueOnce(Response.json({ ...response(q), projectId: 'wrong' }))
    vi.stubGlobal('fetch', fetcher)
    const api = new PlatformApi('https://controller.example')
    await expect(api.getWorkUsage(q)).resolves.toMatchObject({ total: 0, rows: [] })
    const url = new URL(fetcher.mock.calls[0][0])
    expect(url.pathname).toBe('/api/v1/usage')
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...q, limit: '50', offset: '50' })
    expect(fetcher.mock.calls[0][1].method).toBe('GET')
    await expect(api.getWorkUsage(q)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  })

  it('rejects invalid dates, negative values and impossible coverage without projecting missing measurements as zero', () => {
    const page = response(query)
    expect(() => parseWorkUsage({ ...page, rows: [{ ...day, id: '2026-02-31' }] }, query)).toThrow(/统计日期/)
    expect(() => parseWorkUsage({ ...page, summary: { ...metrics, cacheWriteTokens: -1 } }, query)).toThrow(/缓存写入/)
    expect(() => parseWorkUsage({ ...page, summary: { ...metrics, measuredSessions: 3 } }, query)).toThrow(/会话数/)
    const q = { ...query, view: 'tasks' as const, caseId: 'c1' }
    expect(parseWorkUsage(response(q), q).tasks[0].waitMs).toBeNull()
    expect(() => parseWorkUsage({ ...response(q), tasks: [{ ...task, caseId: 'c2' }] }, q)).toThrow(/筛选范围/)
  })
})

describe('work usage pane', () => {
  it('opens a separate workspace resource without replacing the overview or starting an inline query', async () => {
    const { props, getWorkUsage, open } = fixture()
    render(<WorkOverview {...props} residents={[]} api={props.api as unknown as PlatformApi} />)
    await screen.findByText('正在推进')
    click('运行统计')
    expect(open).toHaveBeenCalledWith({ kind: 'work-usage' })
    expect(screen.getByRole('region', { name: '工作总览' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '运行统计' })).toBeNull()
    expect(getWorkUsage).not.toHaveBeenCalled()
  })

  it('shows the workspace controls without an internal back button and stops requests when hidden', async () => {
    if (!HTMLDialogElement.prototype.showModal) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.setAttribute('open', '') } })
      Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.removeAttribute('open') } })
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(until))
    const { props, getWorkUsage } = fixture()
    const { rerender } = render(<WorkUsage {...props} actions={<button>关闭面板</button>} dragHandle={<button>移动面板</button>} />)
    expect(screen.getByRole('heading', { name: '运行统计' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '关闭面板' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '移动面板' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '工作总览' })).toBeNull()
    const summary = within(await screen.findByRole('region', { name: '运行概况' }))
    expect(getWorkUsage).toHaveBeenCalledExactlyOnceWith(query, expect.any(AbortSignal))
    expect(screen.getByRole('heading', { name: '已上报 1,640 Token' })).toBeTruthy()
    expect(summary.getByRole('region', { name: '用量构成' })).toBeTruthy()
    expect(summary.getByRole('region', { name: '运行与交付' })).toBeTruthy()
    expect(summary.getByText('1,300')).toBeTruthy()
    expect(summary.getByText('20')).toBeTruthy()
    expect(summary.getByText('1 / 2 会话有记录')).toBeTruthy()
    const bar = screen.getByTitle('2026-12-11 · Token 1,640')
    fireEvent.click(bar)
    const details = within(await screen.findByRole('dialog'))
    expect(details.getByText('缓存读取')).toBeTruthy()
    expect(details.getByText('1,300')).toBeTruthy()
    click('关闭窗口')
    expect(screen.queryByRole('dialog')).toBeNull()
    click('运行时长')
    expect(screen.getByTitle('2026-12-11 · 时长 40s')).toBeTruthy()
    expect(getWorkUsage).toHaveBeenCalledTimes(1)
    rerender(<WorkUsage {...props} active={false} />)
    expect(getWorkUsage.mock.calls[0][1]?.aborted).toBe(true)
  })

  it('keeps unmeasured sessions distinct and avoids empty Case filters, then opens tasks in the source Case', async () => {
    const { props, getWorkUsage, open } = fixture()
    getWorkUsage.mockImplementation(async q => parseWorkUsage({
      ...response(q), summary: missing,
      ...(q.view === 'cases' && { total: 2, rows: [
        { ...missing, id: '', label: '未关联', completedCount: 0 }, { ...missing, id: 'c1', label: '重构', completedCount: 1 },
      ] }),
      ...(q.view === 'sessions' && { rows: [{ ...missing, id: 's1', label: '检查接口', modelId: 'model-1' }] }),
    }, q))
    render(<WorkUsage {...props} />)
    await screen.findByRole('region', { name: '每日趋势' })
    click('Case')
    const cases = within(await screen.findByRole('table', { name: 'Case统计' }))
    expect(cases.queryByRole('button', { name: '未关联' })).toBeNull()
    expect(cases.getAllByText('未上报')).toHaveLength(2)
    expect(cases.queryByText('缓存读取')).toBeNull()
    click('展开 重构 详细指标')
    expect(cases.getAllByText('—')).toHaveLength(4)
    click('收起 重构 详细指标')
    expect(cases.queryByText('缓存读取')).toBeNull()
    click('重构')
    await screen.findByText('检查接口')
    expect(getWorkUsage.mock.lastCall?.[0]).toMatchObject({ caseId: 'c1', view: 'sessions' })
    click('检查接口')
    expect(open).toHaveBeenCalledWith({ kind: 'session', sessionId: 's1' })
    click('任务')
    const tasks = within(await screen.findByRole('table', { name: '任务明细' }))
    expect(tasks.getByText('已完成')).toBeTruthy()
    expect(tasks.getByText('2m 5s')).toBeTruthy()
    click('展开 检查数据 详情')
    expect(tasks.getByText('等待评审').nextElementSibling?.textContent).toBe('—')
    click('检查数据')
    expect(open).toHaveBeenLastCalledWith({ kind: 'case', projectId: project.id, caseId: 'c1' })
    click('清除 Case 筛选')
    await screen.findByText('检查数据')
    expect(getWorkUsage.mock.lastCall?.[0].caseId).toBeUndefined()
  })

  it('keeps the daily series while switching detail groups, and refreshes it for a Case', async () => {
    const { props, getWorkUsage } = fixture()
    getWorkUsage.mockImplementation(async q => parseWorkUsage({
      ...response(q),
      rows: q.view === 'days'
        ? [{ ...day, ...(q.caseId && { ...missing }) }]
        : [{ ...metrics, id: 'c2', label: '升级', completedCount: 2 }],
    }, q))
    render(<WorkUsage {...props} />)
    await screen.findByTitle('2026-12-11 · Token 1,640')
    click('Case')
    await screen.findByText('升级')
    expect(screen.getByTitle('2026-12-11 · Token 1,640')).toBeTruthy()
    expect(getWorkUsage.mock.calls.map(([q]) => q.view)).toEqual(['days', 'cases'])
    click('升级')
    await screen.findByTitle('2026-12-11 · Token 未上报')
    expect(screen.queryByTitle('2026-12-11 · Token 1,640')).toBeNull()
    expect(getWorkUsage.mock.calls.slice(2).map(([q]) => [q.view, q.caseId])).toEqual([
      ['days', 'c2'], ['sessions', 'c2'],
    ])
    click('完成主任务')
    expect(screen.getByTitle('2026-12-11 · 任务 1')).toBeTruthy()
    expect(getWorkUsage).toHaveBeenCalledTimes(4)
  })

  it('ignores late responses after changing projects and resets pagination on sorting or changing time', async () => {
    const { props, getWorkUsage } = fixture()
    let finish!: () => void
    getWorkUsage.mockImplementationOnce(q => new Promise(resolve => { finish = () => resolve(parseWorkUsage(response(q), q)) }))
      .mockImplementation(async q => parseWorkUsage({
        ...response(q), total: 51, rows: [{ ...metrics, id: 'm1', label: '模型 ' + q.offset }],
      }, q))
    render(<WorkUsage {...props} />)
    click(/项目.*研发/)
    expect(screen.queryByRole('option', { name: '个人' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: '运营' }))
    click('模型')
    await screen.findByText('模型 0')
    expect(getWorkUsage.mock.calls[0][1]?.aborted).toBe(true)
    await act(async () => finish())
    expect(getWorkUsage.mock.lastCall?.[0]).toMatchObject({ projectId: 'p2', view: 'models' })
    click('下一页')
    await screen.findByText('模型 50')
    click('按时长')
    await screen.findByText('模型 0')
    expect(getWorkUsage.mock.lastCall?.[0]).toMatchObject({ offset: 0, sort: 'duration' })
    click('近 30 天')
    await screen.findByText('模型 0')
    const q = getWorkUsage.mock.lastCall![0]
    expect(Date.parse(q.until) - Date.parse(q.since)).toBe(30 * 86400000)
  })

  it('does not query inactive panes or personal space and offers recovery from loading failures', async () => {
    const { props, getWorkUsage } = fixture()
    getWorkUsage.mockRejectedValueOnce(new Error('统计超时')).mockImplementation(async q =>
      parseWorkUsage({ ...response(q), rows: [], total: 0 }, q))
    const { rerender } = render(<WorkUsage {...props} projects={[projects[0]]} />)
    expect(screen.getByText('暂无可查看运行统计的项目。')).toBeTruthy()
    rerender(<WorkUsage {...props} active={false} />)
    expect(getWorkUsage).not.toHaveBeenCalled()
    rerender(<WorkUsage {...props} />)
    expect((await screen.findByRole('alert')).textContent).toContain('统计超时')
    expect(screen.queryByRole('heading', { name: /已上报/ })).toBeNull()
    click('重试')
    expect(await screen.findByText('此范围内没有运行记录。')).toBeTruthy()
  })
})
