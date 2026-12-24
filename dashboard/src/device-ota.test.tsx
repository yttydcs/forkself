import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MachineView } from './machine-view'
import { isMachineOtaUpgradable, otaTargetWarning, resolveImageVersionBadge, resolveNodeVersionBadge } from './node-update-helpers'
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

beforeEach(() => {
  vi.stubEnv('VITE_APP_VERSION', 'dev-22-9f0a11c')
  vi.stubEnv('VITE_APP_COMMIT', '9f0a11cdeadbeef')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('node update badge & eligibility helpers', () => {
  it('distinguishes a matching release from a configured update and non-OTA machines', () => {
    expect(resolveNodeVersionBadge(makeMachine({ version: 'dev-22-9f0a11c', selfUpdateMode: 'binary', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'current', label: '与工作台一致' })
    expect(resolveNodeVersionBadge(makeMachine({ version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'available', label: '可更新至 dev-22-9f0a11c' })
    expect(resolveNodeVersionBadge(makeMachine({ selfUpdateMode: 'container', selfUpdate: true }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'different', detail: expect.stringContaining('由容器镜像管理') })
    expect(resolveNodeVersionBadge(makeMachine({ version: '0.9.0' }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'different', detail: expect.stringContaining('未接入在线更新') })
    expect(resolveNodeVersionBadge(makeMachine({ selfUpdateMode: 'disabled' }), 'dev-22-9f0a11c'))
      .toMatchObject({ kind: 'different', detail: expect.stringContaining('已禁用自更新') })

    const outdatedOnline = makeMachine({ id: 'm-1', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, online: true })
    const outdatedOffline = makeMachine({ id: 'm-2', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, online: false })
    const outdatedDownloading = makeMachine({ id: 'm-3', version: 'dev-21-2b4851b', selfUpdateMode: 'binary', selfUpdate: true, updateStatus: 'downloading' })
    expect(isMachineOtaUpgradable(outdatedOnline, 'dev-22-9f0a11c')).toBe(true)
    expect(isMachineOtaUpgradable(outdatedOffline, 'dev-22-9f0a11c')).toBe(false)
    expect(isMachineOtaUpgradable(outdatedDownloading, 'dev-22-9f0a11c')).toBe(false)
    for (const machine of [outdatedOffline, outdatedDownloading, { ...outdatedOnline, revoked: true }]) {
      expect(resolveNodeVersionBadge(machine, 'dev-22-9f0a11c').kind).toBe('different')
    }
  })

  it('compares releases even without admin settings and does not order unrelated build names', () => {
    const machine = makeMachine({ version: 'dev-22-9f0a11c', selfUpdateMode: 'binary', selfUpdate: true })
    expect(resolveNodeVersionBadge({ ...machine, nodeCommit: '9f0a11c' }).kind).toBe('current')
    expect(resolveNodeVersionBadge({ ...machine, nodeCommit: '9f0a11c-other' })).toMatchObject({ kind: 'different', label: '构建不同' })
    expect(resolveNodeVersionBadge({ ...machine, version: 'dev-99-newer' }).kind).toBe('different')
    expect(resolveNodeVersionBadge({ ...machine, version: '' }, 'dev-22-9f0a11c').kind).toBe('unknown')
    expect(isMachineOtaUpgradable({ ...machine, version: 'dev-99-newer' })).toBe(false)
    vi.stubEnv('VITE_APP_VERSION', 'dev')
    expect(resolveNodeVersionBadge(machine).kind).toBe('unknown')
    expect(resolveNodeVersionBadge(machine, machine.version).label).toBe('已是目标版本')
  })

  it('does not recommend a rollback when the OTA setting references another release', () => {
    const machine = makeMachine({ version: 'dev-22-9f0a11c', selfUpdateMode: 'binary', selfUpdate: true })
    const target = 'dev-21-2b4851b'
    expect(resolveNodeVersionBadge(machine, target)).toMatchObject({ kind: 'current', detail: expect.stringContaining('回退') })
    expect(resolveNodeVersionBadge({ ...machine, version: target }, target).kind).toBe('different')
    expect(otaTargetWarning(target)).toContain(target)
    expect(otaTargetWarning(machine.version)).toBe('')
    expect(isMachineOtaUpgradable(machine, target)).toBe(true) // Explicit manual switches still work.
  })

  it('compares configured image tags only and skips registries, floating tags and digest pins', () => {
    const registry = 'registry.example.test:5000/worker'
    expect(resolveImageVersionBadge(`${registry}:dev-22-9f0a11c`).label).toBe('镜像标签一致')
    expect(resolveImageVersionBadge(`${registry}:dev-21-2b4851b`).label).toBe('镜像标签不同')
    for (const suffix of ['', ':latest', '@sha256:abcd', ':dev-22-9f0a11c@sha256:abcd']) {
      expect(resolveImageVersionBadge(registry + suffix).kind).toBe('unknown')
    }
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

    expect(screen.getByText('与工作台一致')).toBeTruthy()
    expect(screen.getAllByText('可更新至 dev-22-9f0a11c')).toHaveLength(2)
    expect(screen.getAllByText('版本不同')).toHaveLength(3)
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
    const batchBtn = screen.getByRole('button', { name: /批量更新节点 \(2\)/ }) as HTMLButtonElement
    expect(batchBtn.disabled).toBe(false)
    expect(batchBtn.className).toContain('button-primary')
    fireEvent.click(batchBtn)
    await waitFor(() => expect(onBatchUpdateMachines).toHaveBeenCalledWith(['m-outdated', 'm-failed']))
  })

  it('shows the cluster image instead of the protocol and keeps a different OTA target explicit', () => {
    const cluster = makeMachine({
      id: 'cluster', kind: 'kubernetes_cluster', version: 'cluster-v1',
      clusterConfig: {
        deviceResourceId: 'dev_k3s', namespace: 'agents', image: 'registry.example.test:5000/worker:other-build',
        imagePullPolicy: 'IfNotPresent', controllerUrl: 'https://controller.example.test',
        minReplicas: 0, maxReplicas: 4, idleTtlSeconds: 600, workspaceStorage: 'pvc',
      },
    })
    const onUpdateMachine = vi.fn()
    const onBatchUpdateMachines = vi.fn()
    render(
      <Overview
        connected
        machines={[upToDate, cluster]}
        sessions={[]}
        machineId={null}
        currentUserId="admin-1"
        nodeTargetVersion="another-target"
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
    expect(screen.getByText('与工作台一致')).toBeTruthy()
    expect(screen.getByText('镜像标签不同')).toBeTruthy()
    expect(screen.getByText('other-build')).toBeTruthy()
    expect(screen.queryByText('cluster-v1')).toBeNull()
    expect(screen.queryByText(/可更新至/)).toBeNull()
    expect(screen.getByRole('button', { name: '批量切换至 another-target (1)' }).className).not.toContain('button-primary')
    expect(onUpdateMachine).not.toHaveBeenCalled()
    expect(onBatchUpdateMachines).not.toHaveBeenCalled()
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

    const batchBtn = screen.getByRole('button', { name: '批量更新节点' }) as HTMLButtonElement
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
    expect(within(panel).getByText('可更新至 dev-22-9f0a11c')).toBeTruthy()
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
