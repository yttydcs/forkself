import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { ProjectView } from './project-view'
import { ProjectTimers } from './project-timers'
import type { Project, ProjectTimer, ProjectTimerAction, Session } from './types'

const time = '2026-12-01T03:00:00Z'
const project: Project = { id: 'project', name: '招聘', ownerId: 'me', myRole: 'owner', createdAt: time, updatedAt: time }
const timer: ProjectTimer = {
  id: 'weekly', projectId: project.id, targetKind: 'session', targetId: 'audit', executionMode: 'wake',
  message: '复核招聘信息是否过期', status: 'active', cron: '0 11 * * 1', tz: 'Asia/Shanghai',
  nextFireAt: time, createdAt: time, updatedAt: time,
}
const single: ProjectTimer = {
  ...timer, id: 'once', targetKind: 'resident_agent', targetId: 'ops', message: '更新汇总',
  cron: undefined, tz: undefined, at: time, status: 'completed', nextFireAt: undefined, lastFiredAt: time,
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('project timers', () => {
  it('shows the handoff on demand and opens only a timer run from this project', async () => {
    const execution = { id: 'run', projectId: project.id, title: '执行' } as Session
    const foreign = { ...execution, id: 'foreign', projectId: 'other' }
    const onOpenSession = vi.fn()
    const api = {
      projectTimers: vi.fn().mockResolvedValue([
        { ...single, executionMode: 'child', context: '请检查第二页', lastSessionId: execution.id },
        { ...timer, executionMode: 'isolated', lastSessionId: foreign.id },
      ]),
      changeProjectTimer: vi.fn(),
    }
    render(<ProjectTimers api={api} projectId={project.id} sessions={[execution, foreign]} residentAgents={[]} onOpenSession={onOpenSession} />)
    expect(await screen.findByText('带交接材料的子会话')).toBeTruthy()
    expect(screen.getByText('独立会话')).toBeTruthy()
    expect(screen.getByText('交接材料').closest('details')?.textContent).toContain('请检查第二页')
    fireEvent.click(screen.getByRole('button', { name: '查看上次会话' }))
    expect(onOpenSession).toHaveBeenCalledWith(execution)
  })

  it('loads personal tasks on demand and controls only active or paused schedules', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
    const statuses = { pause: 'paused', resume: 'active', cancel: 'canceled' } as const
    const api = {
      projectTimers: vi.fn().mockResolvedValueOnce([timer, single]).mockRejectedValueOnce(new Error('连接失败')),
      changeProjectTimer: vi.fn(async (_project: string, _id: string, action: ProjectTimerAction) => ({
        ...timer, status: statuses[action], nextFireAt: action === 'resume' ? time : undefined,
      })),
    }
    const view = (value: Project) => <ProjectView
      project={value} timerApi={api} detailLoading={false} detailError={null} origin="https://example.test"
      machines={[]} sessions={[]} currentUserId="me" onRefresh={vi.fn()} onStartChat={vi.fn()} onOpenHarnesses={vi.fn()}
      onAddLocation={vi.fn()} onRemoveLocation={vi.fn()} onCreateInvitation={vi.fn()} onRevokeInvitation={vi.fn()} onRemoveMember={vi.fn()}
    />
    const { rerender } = render(view(project))
    expect(api.projectTimers).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '定时任务' }))
    expect(await screen.findByText(timer.message)).toBeTruthy()
    expect(api.projectTimers).toHaveBeenCalledWith(project.id, expect.any(AbortSignal))
    expect(screen.getByText(/Asia\/Shanghai/)).toBeTruthy()
    expect(screen.getByText('已触发')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '取消任务' })).toHaveLength(1)
    const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
    await click('暂停')
    await click('恢复')
    await screen.findByText('已启用')
    await click('取消任务')
    await click('返回')
    expect(api.changeProjectTimer).toHaveBeenCalledTimes(2)
    await click('取消任务')
    await click('确认取消')
    await screen.findByText('已取消')
    expect(api.changeProjectTimer.mock.calls.map(args => args.slice(0, 3))).toEqual(['pause', 'resume', 'cancel'].map(action => [project.id, timer.id, action]))
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull()
    fireEvent.click(within(screen.getByRole('region', { name: '我的定时任务' })).getByRole('button', { name: '刷新' }))
    await screen.findByText(/连接失败/)
    rerender(view({ ...project, myRole: 'viewer' }))
    expect(screen.queryByRole('tab', { name: '定时任务' })).toBeNull()
    expect(screen.getByRole('tab', { name: '概览' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText(timer.message)).toBeNull()
  })

  it('rejects unrelated or ambiguous timer responses and sends actions to the selected project', async () => {
    const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
    const fetcher = vi.fn()
      .mockResolvedValueOnce(json({ timers: [timer, single] }))
      .mockResolvedValueOnce(json({ timer: { ...timer, status: 'paused', nextFireAt: undefined } }))
      .mockResolvedValueOnce(json({ timers: [{ ...timer, projectId: 'other' }] }))
      .mockResolvedValueOnce(json({ timers: [{ ...timer, at: time }] }))
      .mockResolvedValueOnce(json({ timer: single }))
      .mockResolvedValueOnce(json({ timers: [{ ...timer, executionMode: 'other' }] }))
      .mockResolvedValueOnce(json({ timers: [{ ...timer, executionMode: 'child' }] }))
      .mockResolvedValueOnce(json({ timers: [{ ...timer, projectId: '', executionMode: 'child', context: 'first run' }] }))
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => url.endsWith('/auth/me')
      ? json({ user: { id: 'me', name: 'Me', email: 'me@example.test' }, csrfToken: 'csrf' })
      : fetcher(url, init))
    const api = new PlatformApi('https://controller.example')
    await api.me()
    expect(await api.projectTimers(project.id)).toHaveLength(2)
    expect((await api.changeProjectTimer(project.id, timer.id, 'pause')).status).toBe('paused')
    expect(fetcher.mock.calls[0][0]).toMatch(/\/projects\/project\/timers$/)
    expect(fetcher.mock.calls[1][0]).toMatch(/\/projects\/project\/timers\/weekly\/pause$/)
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: 'POST', body: '{}' })
    await expect(api.projectTimers(project.id)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.projectTimers(project.id)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.changeProjectTimer(project.id, timer.id, 'cancel')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.projectTimers(project.id)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(api.projectTimers(project.id)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect((await api.projectTimers(''))[0]).toMatchObject({ executionMode: 'child', context: 'first run' })
    expect(fetcher.mock.calls.at(-1)?.[0]).toMatch(/\/my\/timers$/)
  })
})
