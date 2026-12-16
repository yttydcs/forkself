import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MachineView } from './machine-view'
import { isMachineOtaUpgradable, resolveNodeVersionBadge } from './node-update-helpers'
import { Overview } from './overview'
import type { Machine } from './types'

const baseCaps = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }

function makeMachine(overrides: Partial<Machine>): Machine {
  return {
    id: 'm-default',
    ownerId: 'admin-1',
    name: 'Host',
    os: 'linux',
    arch: 'amd64',
    version: 'dev-21-2b4851b',
    instanceId: 'inst-1',
    capacity: 4,
    roots: ['/work'],
    harnesses: [{ id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: baseCaps }],
    lastSeen: '2026-12-08T14:00:00Z',
    online: true,
    revoked: false,
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('node update badge & eligibility helpers', () => {
  it('distinguishes up-to-date, outdated, container-managed, disabled, and legacy nodes', () => {
    expect(resolveNodeVersionBadge(makeMachine({ version: 'dev-22-9f0a11c', selfUpdateMode: 'binary', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'up_to_date', label: '已是最新', canOta: false })
    expect(resolveNodeVersionBadge(makeMachine({ version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'outdated', label: '可升级至 dev-22-9f0a11c', canOta: true })
    expect(resolveNodeVersionBadge(makeMachine({ selfUpdateMode: 'container', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'container', label: '容器镜像托管', canOta: false })
    expect(resolveNodeVersionBadge(makeMachine({ version: '0.9.0' }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'legacy', label: '旧版节点，需先手工升级一次以接入 OTA', canOta: false })

    const outdatedOnline = makeMachine({ id: 'm-1', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, online: true })
    const outdatedOffline = makeMachine({ id: 'm-2', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, online: false })
    const outdatedDownloading = makeMachine({ id: 'm-3', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, updateStatus: 'downloading' })
    expect(isMachineOtaUpgradable(outdatedOnline, 'dev-22-9f0a11c')).toBe(true)
    expect(isMachineOtaUpgradable(outdatedOffline, 'dev-22-9f0a11c')).toBe(false)
    expect(isMachineOtaUpgradable(outdatedDownloading, 'dev-22-9f0a11c')).toBe(false)
  })
})

describe('Overview device OTA badges and single/batch update interactions', () => {
  const targetVersion = 'dev-22-9f0a11c'
  const upToDate = makeMachine({
    id: 'm-latest',
    name: '最新节点',
    version: 'dev-22-9f0a11c',
    nodeCommit: '9f0a11cdeadbeef',
    selfUpdateMode: 'binary',
    selfUpdate: true,
  })
  const outdated = makeMachine({
    id: 'm-outdated',
    name: '落后节点',
    version: 'dev-21-2b4851b',
    nodeCommit: '2b4851b123456',
    selfUpdateMode: 'binary',
    selfUpdate: true,
  })
  const downloading = makeMachine({
    id: 'm-downloading',
    name: '升级中节点',
    version: 'dev-21-2b4851b',
    selfUpdateMode: 'binary',
    selfUpdate: true,
    updateStatus: 'downloading',
    updateTargetVersion: 'dev-22-9f0a11c',
  })
  const failed = makeMachine({
    id: 'm-failed',
    name: '失败节点',
    version: 'dev-21-2b4851b',
    selfUpdateMode: 'binary',
    selfUpdate: true,
    updateStatus: 'failed',
    updateError: 'SHA-256 校验失败',
  })
  const container = makeMachine({
    id: 'm-container',
    name: '容器节点',
    version: 'dev-21-2b4851b',
    selfUpdateMode: 'container',
    selfUpdate: true,
  })
  const legacy = makeMachine({
    id: 'm-legacy',
    name: '老版本节点',
    version: '0.8.1',
  })

  it('displays version, short commit, comparison badges, progress, errors and triggers single/batch OTA updates', async () => {
    const onUpdateMachine = vi.fn().mockResolvedValue(undefined)
    const onBatchUpdateMachines = vi.fn().mockResolvedValue(undefined)

    render(
      <Overview
        connected
        machines={[upToDate, outdated, downloading, failed, container, legacy]}
        sessions={[]}
        machineId={null}
        currentUserId="admin-1"
        nodeTargetVersion={targetVersion}
        canManageNodeUpdate
        onConnect={vi.fn()}
        onEnroll={vi.fn()}
        onCreate={vi.fn()}
        onSession={vi.fn()}
        onMachine={vi.fn()}
        onUpdateMachine={onUpdateMachine}
        onBatchUpdateMachines={onBatchUpdateMachines}
      />,
    )

    expect(screen.getByText('已是最新')).toBeTruthy()
    expect(screen.getAllByText('可升级至 dev-22-9f0a11c').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('容器镜像托管')).toBeTruthy()
    expect(screen.getByText('旧版节点，需先手工升级一次以接入 OTA')).toBeTruthy()
    expect(screen.getByText('9f0a11c')).toBeTruthy()
    expect(screen.getByText('2b4851b')).toBeTruthy()
    expect(screen.getAllByText(/正在下载并校验/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('更新失败：SHA-256 校验失败')).toBeTruthy()

    // Single update button enabled for outdated & failed, disabled for up-to-date & downloading
    const outdatedBtn = screen.getByRole('button', { name: '更新节点 落后节点' }) as HTMLButtonElement
    const latestBtn = screen.getByRole('button', { name: '更新节点 最新节点' }) as HTMLButtonElement
    const downloadingBtn = screen.getByRole('button', { name: '更新节点 升级中节点' }) as HTMLButtonElement
    expect(outdatedBtn.disabled).toBe(false)
    expect(latestBtn.disabled).toBe(true)
    expect(downloadingBtn.disabled).toBe(true)
    // Container & legacy should not render single OTA button
    expect(screen.queryByRole('button', { name: '更新节点 容器节点' })).toBeNull()
    expect(screen.queryByRole('button', { name: '更新节点 老版本节点' })).toBeNull()

    fireEvent.click(outdatedBtn)
    await waitFor(() => expect(onUpdateMachine).toHaveBeenCalledWith(outdated))

    // Batch button highlighted and includes outdated + failed (2 upgradable online binary nodes)
    const batchBtn = screen.getByRole('button', { name: /批量更新落后节点 \(2\)/ }) as HTMLButtonElement
    expect(batchBtn.disabled).toBe(false)
    expect(batchBtn.className).toContain('button-primary')
    fireEvent.click(batchBtn)
    await waitFor(() => expect(onBatchUpdateMachines).toHaveBeenCalledWith(['m-outdated', 'm-failed']))
  })

  it('disables batch update button when no OTA-upgradable outdated nodes exist', () => {
    render(
      <Overview
        connected
        machines={[upToDate, container, legacy]}
        sessions={[]}
        machineId={null}
        currentUserId="admin-1"
        nodeTargetVersion={targetVersion}
        canManageNodeUpdate
        onConnect={vi.fn()}
        onEnroll={vi.fn()}
        onCreate={vi.fn()}
        onSession={vi.fn()}
        onMachine={vi.fn()}
        onUpdateMachine={vi.fn()}
        onBatchUpdateMachines={vi.fn()}
      />,
    )

    const batchBtn = screen.getByRole('button', { name: '批量更新落后节点' }) as HTMLButtonElement
    expect(batchBtn.disabled).toBe(true)
    expect(batchBtn.className).not.toContain('button-primary')
  })
})

describe('MachineView detail OTA version badge and update trigger', () => {
  it('renders version, commit, badge, error/progress and triggers single-machine update', async () => {
    const onUpdateMachine = vi.fn().mockResolvedValue(undefined)
    const failedMachine = makeMachine({
      id: 'm-detail',
      name: '编译机',
      version: 'dev-21-2b4851b',
      nodeChannel: 'dev',
      nodeCommit: '2b4851b999999',
      selfUpdateMode: 'binary',
      selfUpdate: true,
      updateStatus: 'failed',
      updateError: '节点正忙，等待会话结束后重试',
    })

    const { rerender } = render(
      <MachineView
        machine={failedMachine}
        resource={{ kind: 'machine', machineId: 'm-detail', section: 'details' }}
        projects={[]}
        projectDetails={{}}
        sessions={[]}
        currentUserId="admin-1"
        nodeTargetVersion="dev-22-9f0a11c"
        canManageNodeUpdate
        onLoadProject={vi.fn()}
        onInspect={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenSession={vi.fn()}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onSettings={vi.fn()}
        onUpdateMachine={onUpdateMachine}
      />,
    )

    const panel = screen.getByRole('tabpanel', { name: '详情' })
    expect(within(panel).getByText('dev-21-2b4851b')).toBeTruthy()
    expect(within(panel).getByText('2b4851b')).toBeTruthy()
    expect(within(panel).getByText('可升级至 dev-22-9f0a11c')).toBeTruthy()
    expect(within(panel).getByText('节点更新失败：节点正忙，等待会话结束后重试')).toBeTruthy()

    const updateBtn = screen.getByRole('button', { name: '更新节点' }) as HTMLButtonElement
    expect(updateBtn.disabled).toBe(false)
    fireEvent.click(updateBtn)
    await waitFor(() => expect(onUpdateMachine).toHaveBeenCalledWith(failedMachine))

    // While restarting, button shows status and is disabled
    rerender(
      <MachineView
        machine={{ ...failedMachine, updateStatus: 'restarting', updateTargetVersion: 'dev-22-9f0a11c', updateError: undefined }}
        resource={{ kind: 'machine', machineId: 'm-detail', section: 'details' }}
        projects={[]}
        projectDetails={{}}
        sessions={[]}
        currentUserId="admin-1"
        nodeTargetVersion="dev-22-9f0a11c"
        canManageNodeUpdate
        onLoadProject={vi.fn()}
        onInspect={vi.fn()}
        onStartChat={vi.fn()}
        onOpenProject={vi.fn()}
        onOpenSession={vi.fn()}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onSettings={vi.fn()}
        onUpdateMachine={onUpdateMachine}
      />,
    )
    const restartingBtn = screen.getByRole('button', { name: '正在重启应用新版本' }) as HTMLButtonElement
    expect(restartingBtn.disabled).toBe(true)
    expect(screen.getByText(/正在重启应用新版本（目标版本：dev-22-9f0a11c）/)).toBeTruthy()
  })
})
