import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Overview } from './overview'
import type { Machine, Session } from './types'

const capabilities = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false }
function machine(id: string, overrides: Partial<Machine> = {}): Machine {
  return { id, name: id, os: 'windows', arch: 'amd64', version: '1', instanceId: id, capacity: 1, roots: ['C:\\Projects'], harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities }], lastSeen: '2026-11-28T00:00:00Z', online: true, revoked: false, ...overrides }
}
function session(machineId: string, status: Session['status'], id: string = status): Session {
  return { id, machineId, harnessId: 'codex', cwd: 'C:\\Projects', title: id, status, capabilities, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z' }
}
const actions = { onConnect: vi.fn(), onEnroll: vi.fn(), onCreate: vi.fn(), onSession: vi.fn(), onMachine: vi.fn() }

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('overview readiness, zero meaningless counts and capacity boundaries', () => {
  it.each([
    { anchorLeft: 120, expectedLeft: 76 },
    { anchorLeft: 8, expectedLeft: 8 },
    { anchorLeft: 335, expectedLeft: 247 },
  ])('centers the Harness description on its trigger at $anchorLeft and clamps only at viewport edges', async ({ anchorLeft, expectedLeft }) => {
    vi.stubGlobal('innerWidth', 375)
    vi.stubGlobal('innerHeight', 640)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isTooltip = this.getAttribute('role') === 'tooltip'
      const left = isTooltip ? 0 : anchorLeft, top = isTooltip ? 0 : 120
      const width = isTooltip ? 120 : 32, height = isTooltip ? 28 : 32
      return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON() {} }
    })
    const onOpenMachine = vi.fn()
    render(<Overview {...actions} connected machines={[machine('电脑')]} sessions={[]} machineId={null} onOpenMachine={onOpenMachine} />)
    const trigger = screen.getByRole('button', { name: 'Codex CLI' })
    fireEvent.focus(trigger)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.style.left).toBe(`${expectedLeft}px`)
    expect(tooltip.style.top).toBe('88px')
    expect(trigger.getAttribute('aria-describedby')).toBe(tooltip.id)
    fireEvent.mouseEnter(trigger.closest('.overview-harness-chip')!)
    expect(screen.getByRole('tooltip')).toBe(tooltip)
    expect(tooltip.style.visibility).toBe('visible')
    expect(tooltip.style.left).toBe(`${expectedLeft}px`)
    fireEvent.blur(trigger)
    fireEvent.focus(trigger)
    expect(screen.getByRole('tooltip')).toBe(tooltip)
    expect(tooltip.style.visibility).toBe('visible')
    expect(tooltip.style.left).toBe(`${expectedLeft}px`)
    if (anchorLeft === 120) expect(expectedLeft + 60).toBe(anchorLeft + 16)
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(trigger)
    expect(onOpenMachine).toHaveBeenCalledExactlyOnceWith('电脑', { section: 'harnesses', harnessId: 'codex' })
  })
  it('uses the OS glyph on Node cards and leaves technical system details out of the overview', () => {
    const view = render(<Overview {...actions} connected machines={[machine('电脑', { os: 'windows', arch: 'amd64' })]} sessions={[]} machineId={null} />)
    expect(view.container.querySelector('.machine-card-icon [data-machine-os="windows"]')).toBeTruthy()
    expect(screen.queryByText(/windows|amd64/)).toBeNull()
  })
  it('uses icon-only Harness shortcuts with distinct profile labels and dismissible hover and keyboard descriptions', async () => {
    const node = machine('电脑', { harnesses: [
      { id: 'codex-home', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
      { id: 'codex-work', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities },
    ] })
    const onOpenMachine = vi.fn()
    render(<Overview {...actions} connected machines={[node]} sessions={[]} machineId={null} onOpenMachine={onOpenMachine} />)
    const home = screen.getByRole('button', { name: 'Codex CLI (codex-home)' })
    const work = screen.getByRole('button', { name: 'Codex CLI (codex-work)' })
    expect(home.textContent).toBe('')
    expect(work.textContent).toBe('')
    expect(home.querySelector('[data-harness-icon="codex"]')).toBeTruthy()
    fireEvent.mouseEnter(home.closest('.overview-harness-chip')!)
    const hovered = await screen.findByRole('tooltip')
    expect(hovered.textContent).toBe('Codex CLI (codex-home)')
    expect(home.getAttribute('aria-describedby')).toBe(hovered.id)
    fireEvent.mouseLeave(home.closest('.overview-harness-chip')!, { relatedTarget: document.body })
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
    fireEvent.focus(work)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Codex CLI (codex-work)')
    fireEvent.keyDown(work, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(onOpenMachine).not.toHaveBeenCalled()
    fireEvent.blur(work)
    fireEvent.focus(work)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Codex CLI (codex-work)')
    fireEvent.click(work)
    expect(onOpenMachine).toHaveBeenCalledExactlyOnceWith(node.id, { section: 'harnesses', harnessId: 'codex-work' })
  })
  it('filters connections out for a selected Node and restores them with all machines, including a controlled machine ID', () => {
    const first = machine('第一台机器'), second = machine('第二台机器'), onCreate = vi.fn()
    const connection = { id: first.id, name: '连接资料', type: 'ssh' as const, endpoint: 'ssh://example.test', version: 1, createdAt: 'now', updatedAt: 'now' }
    const props = { ...actions, onCreate, connected: true, machines: [first, second], sessions: [], connections: [connection] }
    const view = render(<Overview {...props} machineId={null} />)
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getByRole('heading', { name: connection.name, level: 4 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^筛选机器/ }))
    fireEvent.click(screen.getByRole('option', { name: /第二台机器/ }))
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.queryByRole('heading', { name: connection.name, level: 4 })).toBeNull()
    expect(screen.queryByRole('heading', { name: first.name, level: 4 })).toBeNull()
    expect(screen.getByRole('heading', { name: second.name, level: 4 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '在工作台新建会话' }))
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(second.id)
    fireEvent.click(screen.getByRole('button', { name: /^筛选机器/ }))
    fireEvent.click(screen.getByRole('option', { name: '全部机器' }))
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getByRole('heading', { name: connection.name, level: 4 })).toBeTruthy()
    view.rerender(<Overview {...props} machineId={first.id} />)
    expect(screen.getAllByRole('article')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: first.name, level: 4 })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: connection.name, level: 4 })).toBeNull()
    expect(screen.queryByRole('heading', { name: second.name, level: 4 })).toBeNull()
  })
  it('shows connection-only overviews honestly without an empty Node welcome or an Agent action', () => {
    const onConnection = vi.fn()
    const connection = { id: 'ssh', name: '远程资料', type: 'ssh' as const, endpoint: 'ssh://example.test', version: 1, createdAt: 'now', updatedAt: 'now' }
    render(<Overview {...actions} connected machines={[]} sessions={[]} connections={[connection]} onConnection={onConnection} machineId={null} />)
    expect(screen.queryByText('从第一台机器开始')).toBeNull()
    expect(screen.queryByRole('button', { name: /新建会话|新建对话/ })).toBeNull()
    expect(screen.getByText('SSH')).toBeTruthy()
    expect(screen.queryByText(/未检测/)).toBeNull()
    expect(screen.getByText(connection.endpoint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '远程资料' }))
    expect(onConnection).toHaveBeenCalledWith('ssh')
  })
  it('drills into shared machines via 查看详情 without duplicate 选择项目 button and exposes honest single-view actions', () => {
    const shared = machine('shared', { ownerId: 'another-owner', capacity: 3 })
    const onCreate = vi.fn(), onOpenMachine = vi.fn()
    render(<Overview {...actions} onCreate={onCreate} onOpenMachine={onOpenMachine} currentUserId="viewer" connected machines={[shared]} sessions={[]} machineId={null} />)
    expect(screen.queryByRole('button', { name: '选择项目' })).toBeNull()
    expect(screen.queryByRole('button', { name: '在 shared 新建会话' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看 shared 详情' }))
    expect(onCreate).not.toHaveBeenCalled()
    expect(onOpenMachine).toHaveBeenCalledWith(shared.id, undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Codex CLI' }))
    expect(onOpenMachine).toHaveBeenLastCalledWith(shared.id, { section: 'harnesses', harnessId: 'codex' })

    fireEvent.click(screen.getByRole('button', { name: 'shared 更多操作' }))
    const menu = screen.getByRole('menu', { name: 'shared 更多操作' })
    expect(within(menu).queryByRole('menuitem', { name: '在新工作区打开' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: '在右侧打开' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitem', { name: '查看工作目录' }))
    expect(onOpenMachine).toHaveBeenLastCalledWith(shared.id, { section: 'directories' })
  })

  it.each([false, true])('never renders overview-stats tiles and surfaces enrollment action when connected=%s even with addDeviceAction', (connected) => {
    const view = render(<Overview {...actions} connected={connected} machines={[]} sessions={[]} machineId={null} addDeviceAction={<button type="button">添加设备</button>} />)
    expect(view.container.querySelector('.overview-stats')).toBeNull()
    expect(screen.getByRole('button', { name: connected ? '接入机器' : '连接工作台' })).toBeTruthy()
  })

  it('hides permanent 0 / N counts on ready machine cards, uses status-busy for full capacity, ignores reclaimable idle/hibernated sessions, and labels revoked+online dots honestly', () => {
    const full = machine('满容量机器', { capacity: 2 })
    const ready = machine('可用机器', { capacity: 2 })
    const revokedOnline = machine('已撤销机器', { online: true, revoked: true })
    const unavailable = machine('缺少 Harness', { harnesses: [] })
    const onCreate = vi.fn()
    render(<Overview {...actions} onCreate={onCreate} connected machines={[full, ready, revokedOnline, unavailable]} sessions={[
      session(full.id, 'running', 'r1'),
      session(full.id, 'closing', 'c1'),
      session(ready.id, 'idle', 'i1'),
      { ...session(ready.id, 'idle', 'i2'), hibernated: true },
    ]} machineId={null} />)

    const fullCard = screen.getByRole('heading', { name: full.name, level: 4 }).closest('article')!
    const readyCard = screen.getByRole('heading', { name: ready.name, level: 4 }).closest('article')!
    const fullBadge = within(fullCard).getByText('已达并发上限')
    expect(fullBadge.className).toContain('status-busy')
    expect(fullBadge.className).not.toContain('status-waiting_permission')
    expect(within(readyCard).queryByText(/\/ 2/)).toBeNull()
    expect(within(readyCard).queryByText('已达并发上限')).toBeNull()
    expect((within(fullCard).getByRole('button', { name: `在 ${full.name} 新建会话` }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(readyCard).getByRole('button', { name: `在 ${ready.name} 新建会话` }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: /^筛选机器/ }))
    const listbox = screen.getByRole('listbox', { name: '筛选机器' })
    const revokedOption = within(listbox).getByRole('option', { name: /已撤销机器/ })
    const revokedDot = revokedOption.querySelector('[role="img"][aria-label="已撤销"]')
    expect(revokedDot).toBeTruthy()
    expect(revokedDot?.className).toContain('error')
  })

  it('shows friendly harnessLabel in running sessions list', () => {
    render(<Overview {...actions} connected machines={[machine('m1')]} sessions={[session('m1', 'running', 's1')]} machineId={null} />)
    const runningBtn = screen.getByRole('button', { name: /s1/ })
    expect(within(runningBtn).getByText('Codex CLI')).toBeTruthy()
  })

  it('ignores terminal history when checking capacity room', () => {
    const ready = machine('可用机器')
    const onCreate = vi.fn()
    const terminalHistory = ['closed', 'error', 'interrupted'].map((status) => session(ready.id, status as Session['status']))
    const view = render(<Overview {...actions} onCreate={onCreate} connected machines={[ready]} sessions={terminalHistory} machineId={null} />)
    expect((screen.getByRole('button', { name: '在工作台新建会话' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: `在 ${ready.name} 新建会话` }))
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(ready.id)
    view.rerender(<Overview {...actions} connected machines={[ready]} sessions={[...terminalHistory, session(ready.id, 'disconnected')]} machineId={null} />)
    expect((screen.getByRole('button', { name: '在工作台新建会话' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not enable a full machine overview just because another machine has capacity', () => {
    const full = machine('已选满容量机器')
    const ready = machine('另一台可用机器')
    render(<Overview {...actions} connected machines={[full, ready]} sessions={[session(full.id, 'running')]} machineId={full.id} />)
    expect((screen.getByRole('button', { name: '在工作台新建会话' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('heading', { name: ready.name, level: 4 })).toBeNull()
  })
})
