import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { SubscriptionAccounts } from './subscription-accounts'
import { parseAccountSyncBindings, type AccountSyncOperation, type MachineAccountBinding, type MachineAccountState } from './account-sync-contract'
import type { SubscriptionAccount } from './device-resource-contract'
import type { LibraryLimits } from './resource-contract'
import type { Machine } from './types'

const limits: LibraryLimits = {
  maxAssetBytes: 16777216,
  maxConfigurationBytes: 262144,
  maxAccountBytes: 268435456,
  maxAssets: 1000,
  maxConfigurations: 1000,
}

const caps = { prompt: true, interrupt: true, permissions: true, resume: true, steer: false, inspect: true }

const machineA: Machine = {
  id: 'machine_a',
  ownerId: 'owner',
  name: 'WATCHOUT · 本机',
  os: 'windows',
  arch: 'amd64',
  version: '1',
  instanceId: 'inst-a',
  capacity: 4,
  roots: ['D:\\project\\ai_builder'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: caps },
    { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: true, capabilities: caps },
    { id: 'claude', name: 'Claude ACP', protocol: 'acp', available: true, capabilities: caps },
    { id: 'antigravity', name: 'Antigravity CLI', protocol: 'acp', available: true, capabilities: caps },
  ],
  lastSeen: '2026-12-01T01:00:00Z',
  online: true,
  revoked: false,
  resourceSync: true,
  accountSync: true,
}

const machineB: Machine = {
  ...machineA,
  id: 'machine_b',
  name: 'Worker-02 · Linux',
  os: 'linux',
  instanceId: 'inst-b',
  roots: ['/srv/work'],
  harnesses: [
    { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: caps },
    { id: 'pi', name: 'Pi', protocol: 'pi-rpc', available: true, capabilities: caps },
  ],
}

const codexState: MachineAccountState = {
  vendor: 'codex',
  status: 'authenticated',
  authKind: 'oauth_session',
  authType: 'chatgpt',
  storageMode: 'file',
  pathLabel: '$CODEX_HOME/auth.json',
  email: 'alice@example.com',
  plan: 'Pro',
  localPayloadHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  quotaStatus: 'available',
  quotas: [
    { id: 'codex:primary', name: 'Codex', usedPercent: 25, windowMinutes: 300, resetsAt: '2026-12-01T05:00:00Z' },
  ],
  capabilities: {
    vendor: 'codex',
    strategy: 'file_replace',
    canInspect: true,
    canInspectQuota: true,
    canPull: true,
    canPush: true,
    pushModes: ['native_file'],
  },
  checkedAt: '2026-12-01T01:00:00Z',
}

const piState: MachineAccountState = {
  vendor: 'pi',
  status: 'authenticated',
  authKind: 'provider_bundle',
  authType: 'multi_provider',
  storageMode: 'file',
  pathLabel: '$PI_CODING_AGENT_DIR/auth.json',
  providers: [
    { id: 'anthropic', authKind: 'api_key', portable: true },
    { id: 'openai', authKind: 'api_key', portable: true },
    { id: 'corp', authKind: 'command_ref', portable: false, note: '命令型凭据不支持跨机迁移' },
  ],
  localPayloadHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  quotaStatus: 'not_applicable',
  quotas: [],
  capabilities: {
    vendor: 'pi',
    strategy: 'json_provider_merge',
    canInspect: true,
    canInspectQuota: false,
    canPull: true,
    canPush: true,
    pushModes: ['native_file'],
  },
  checkedAt: '2026-12-01T01:00:00Z',
}

const claudeEnvState: MachineAccountState = {
  vendor: 'claude',
  status: 'authenticated',
  authKind: 'oauth_session',
  authType: 'oauth',
  storageMode: 'file',
  pathLabel: '~/.claude/.credentials.json',
  envOverrides: ['ANTHROPIC_API_KEY'],
  quotaStatus: 'not_applicable',
  quotas: [],
  capabilities: {
    vendor: 'claude',
    strategy: 'env_or_file',
    canInspect: true,
    canInspectQuota: false,
    canPull: true,
    canPush: true,
    pushModes: ['native_file', 'managed_env'],
  },
  checkedAt: '2026-12-01T01:00:00Z',
}

const agyKeyringState: MachineAccountState = {
  vendor: 'antigravity',
  status: 'signed_out',
  storageMode: 'keyring',
  quotaStatus: 'not_applicable',
  quotas: [],
  capabilities: {
    vendor: 'antigravity',
    strategy: 'adc_or_file',
    canInspect: true,
    canInspectQuota: false,
    canPull: false,
    canPush: true,
    pushModes: ['managed_env', 'native_file'],
    pullBlockedReason: '桌面端 Antigravity 默认使用系统钥匙串，跨机/集群同步建议使用 GCP ADC 凭证。',
  },
  checkedAt: '2026-12-01T01:00:00Z',
}

const cloudCodex: SubscriptionAccount = {
  id: 'cloud_codex_1',
  name: '工作主号',
  provider: 'codex',
  email: 'alice@example.com',
  plan: 'Pro',
  status: 'managed',
  authKind: 'oauth_session',
  syncStrategy: 'file_replace',
  hasPayload: true,
  payloadHash: codexState.localPayloadHash,
  payloadVersion: 1,
  sourceKind: 'pulled',
  sourceMachineId: 'machine_a',
  sourceHarnessId: 'codex',
  pulledAt: '2026-12-01T01:00:00Z',
  pool: 'worker-pool',
  version: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T01:00:00Z',
}

function makeApi() {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [] })
  return api
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open') } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('two-domain cloud & machine account synchronization UI', () => {
  it('keeps a successful probe separate from missing sync data and retries before updating the linked account', async () => {
    const api = makeApi()
    const binding = {
      machineId: machineA.id, harnessId: 'codex', vendor: 'codex', cloudAccountId: cloudCodex.id,
      lastObserved: codexState, syncState: 'synced',
    }
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex], limits })
    const load = vi.spyOn(api, 'accountSyncBindings').mockImplementation(async () => parseAccountSyncBindings({ bindings: [binding] }))
    vi.spyOn(api, 'accountSyncInspect').mockResolvedValue({
      id: 'op_inspect', action: 'inspect', status: 'succeeded', machineId: machineA.id, harnessId: 'codex',
      createdAt: codexState.checkedAt, expiresAt: '2026-12-01T01:10:00Z',
      result: { action: 'inspect', supported: true, state: codexState },
    })
    const pull = vi.spyOn(api, 'accountSyncPull').mockResolvedValue({
      id: 'op_pull', action: 'pull', status: 'succeeded', machineId: machineA.id, harnessId: 'codex',
      createdAt: codexState.checkedAt, expiresAt: '2026-12-01T01:10:00Z',
    })
    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />)
    await screen.findByText('工作主号')
    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))
    await screen.findByText(/账号同步响应格式无效/)
    const row = within(screen.getByRole('article', { name: /Codex CLI/ }))
    fireEvent.click(row.getByRole('button', { name: /探测.*Codex CLI/ }))
    await row.findByText('已登录')
    await row.findByText('同步关系未知')
    expect(row.queryByText('仅本机 · 未入云')).toBeNull()
    expect(row.getByRole<HTMLButtonElement>('button', { name: '拉取到云端' }).disabled).toBe(true)
    expect(row.getByRole<HTMLButtonElement>('button', { name: '下发账号' }).disabled).toBe(false)
    expect(pull).not.toHaveBeenCalled()

    let resolve!: (bindings: MachineAccountBinding[]) => void
    const pending = new Promise<MachineAccountBinding[]>(done => { resolve = done })
    load.mockReturnValue(pending)
    fireEvent.click(screen.getByRole('button', { name: '重试同步状态' }))
    expect(row.getByText('正在读取同步关系')).toBeTruthy()
    expect(row.getByRole<HTMLButtonElement>('button', { name: '拉取到云端' }).disabled).toBe(true)
    resolve(parseAccountSyncBindings({ bindings: [{ ...binding, updatedAt: codexState.checkedAt }] }))
    await row.findByText('已同步 · 工作主号')
    fireEvent.click(row.getByRole('button', { name: '拉取到云端' }))
    const dialog = within(screen.getByRole('dialog', { name: '从机器拉取到云端' }))
    expect(dialog.getByRole('button', { name: /更新已有云端账号/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(dialog.getByRole('button', { name: '拉取到云端' }))
    await waitFor(() => expect(pull).toHaveBeenCalledWith({
      machineId: machineA.id, harnessId: 'codex', targetAccountId: cloudCodex.id, expectedAccountVersion: cloudCodex.version,
    }, expect.any(AbortSignal)))
  })

  it('does not present the last successful binding as current after a failed refresh', async () => {
    const api = makeApi()
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex], limits })
    const load = vi.spyOn(api, 'accountSyncBindings').mockResolvedValue([{
      machineId: machineA.id, harnessId: 'codex', vendor: 'codex', cloudAccountId: cloudCodex.id,
      lastObserved: codexState, syncState: 'synced', updatedAt: codexState.checkedAt,
    }])
    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />)
    await screen.findByText('工作主号')
    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))
    const row = within(screen.getByRole('article', { name: /Codex CLI/ }))
    await row.findByText('已同步 · 工作主号')
    load.mockRejectedValue(new Error('连接中断'))
    fireEvent.click(screen.getByRole('button', { name: '刷新订阅账号' }))
    await row.findByText('同步关系未知')
    expect(row.getByText('已登录')).toBeTruthy()
    expect(row.queryByText('已同步 · 工作主号')).toBeNull()
    expect(row.getByRole<HTMLButtonElement>('button', { name: '拉取到云端' }).disabled).toBe(true)
  })

  it('separates cloud and machine tabs, creates a multi-provider cloud account, and blocks Pi !cmd values', async () => {
    const api = makeApi()
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [], limits })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue([])
    const create = vi.spyOn(api, 'createSubscriptionAccount').mockResolvedValue({
      id: 'cloud_pi_1',
      name: 'Pi 集群池',
      provider: 'pi',
      status: 'managed',
      authKind: 'provider_bundle',
      subProviders: ['anthropic'],
      hasPayload: true,
      version: 1,
      createdAt: '2026-12-01T01:00:00Z',
      updatedAt: '2026-12-01T01:00:00Z',
    })

    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />)
    await screen.findByText('还没有托管的云端账号')

    fireEvent.click(screen.getByRole('button', { name: '添加云端账号' }))
    const dialog = screen.getByRole('dialog', { name: '添加云端账号' })
    fireEvent.change(within(dialog).getByLabelText(/账号名称/), { target: { value: 'Pi 集群池' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^所属 Agent/ }))
    fireEvent.click(await within(dialog).findByRole('option', { name: 'Pi' }))
    fireEvent.click(within(dialog).getByRole('button', { name: /托管多 Provider 密钥/ }))

    fireEvent.change(within(dialog).getByLabelText('Provider 密钥'), { target: { value: '!evil-cmd' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await within(dialog).findByText(/不支持以 "!" 开头的命令执行型值/)
    expect(create).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText('Provider 密钥'), { target: { value: 'sk-ant-valid-123' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Pi 集群池',
      provider: 'pi',
      authKind: 'provider_bundle',
      credentialInput: { providerKeys: { anthropic: 'sk-ant-valid-123' } },
    }), expect.any(AbortSignal)))
    expect(screen.queryByText('sk-ant-valid-123')).toBeNull()
  })

  it('displays all Harnesses on machines, shows env override & keyring hints, and pulls Pi selected providers to cloud', async () => {
    const api = makeApi()
    const bindings: MachineAccountBinding[] = [
      { machineId: 'machine_a', harnessId: 'codex', vendor: 'codex', cloudAccountId: 'cloud_codex_1', lastObserved: codexState, lastBackupId: 'acctbak_1', updatedAt: '2026-12-01T01:00:00Z', syncState: 'synced' },
      { machineId: 'machine_a', harnessId: 'pi', vendor: 'pi', lastObserved: piState, updatedAt: '2026-12-01T01:00:00Z', syncState: 'unlinked' },
      { machineId: 'machine_a', harnessId: 'claude', vendor: 'claude', lastObserved: claudeEnvState, updatedAt: '2026-12-01T01:00:00Z', syncState: 'env_overridden' },
      { machineId: 'machine_a', harnessId: 'antigravity', vendor: 'antigravity', lastObserved: agyKeyringState, updatedAt: '2026-12-01T01:00:00Z', syncState: 'unlinked' },
    ]
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex], limits })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue(bindings)
    const pullOp: AccountSyncOperation = {
      id: 'acctop_pull_1',
      action: 'pull',
      status: 'succeeded',
      machineId: 'machine_a',
      harnessId: 'pi',
      accountId: 'cloud_pi_pulled',
      createdAt: '2026-12-01T01:01:00Z',
      expiresAt: '2026-12-01T01:11:00Z',
      result: { action: 'pull', vendor: 'pi', supported: true, accountId: 'cloud_pi_pulled', summary: '已拉取 Pi 凭据。' },
    }
    const pull = vi.spyOn(api, 'accountSyncPull').mockResolvedValue(pullOp)
    vi.spyOn(api, 'waitAccountSyncOperation').mockResolvedValue(pullOp)

    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />)
    await screen.findByText('工作主号')

    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))
    await screen.findByText('WATCHOUT · 本机')

    // All 4 harnesses visible with accurate status & warnings
    expect(screen.getByText('受钥匙串保护')).toBeTruthy()
    expect(screen.getByText(/ANTHROPIC_API_KEY/)).toBeTruthy()
    expect(screen.getByText('剩余 75%')).toBeTruthy()

    // Antigravity keyring row cannot pull
    const agyRow = screen.getByRole('article', { name: /Antigravity CLI/ })
    expect(within(agyRow).getByRole('button', { name: /拉取到云端/ }).hasAttribute('disabled')).toBe(true)

    // Pull Pi with provider subset selection
    const piRow = screen.getByRole('article', { name: /Pi CLI/ })
    fireEvent.click(within(piRow).getByRole('button', { name: /拉取到云端/ }))
    const pullDialog = screen.getByRole('dialog', { name: '从机器拉取到云端' })
    fireEvent.click(within(pullDialog).getByLabelText('openai'))
    fireEvent.click(within(pullDialog).getByRole('button', { name: '拉取到云端' }))

    await waitFor(() => expect(pull).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'machine_a',
      harnessId: 'pi',
      selectedProviders: ['anthropic'],
    }), expect.any(AbortSignal)))
  })

  it('warns on multi-machine OAuth push and supports migration + rollback', async () => {
    const api = makeApi()
    const bindings: MachineAccountBinding[] = [
      { machineId: 'machine_a', harnessId: 'codex', vendor: 'codex', cloudAccountId: 'cloud_codex_1', lastObserved: codexState, lastBackupId: 'acctbak_1', updatedAt: '2026-12-01T01:00:00Z', syncState: 'synced' },
    ]
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex], limits })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue(bindings)

    const pushOp: AccountSyncOperation = {
      id: 'acctop_push_1',
      action: 'push',
      status: 'succeeded',
      machineId: 'machine_b',
      harnessId: 'codex',
      accountId: 'cloud_codex_1',
      createdAt: '2026-12-01T01:02:00Z',
      expiresAt: '2026-12-01T01:12:00Z',
      result: { action: 'push', vendor: 'codex', supported: true, applied: true, summary: '已写入并验证通过。' },
    }
    const push = vi.spyOn(api, 'accountSyncPush').mockResolvedValue({ operations: [pushOp], warnings: [] })
    const rollbackOp: AccountSyncOperation = {
      id: 'acctop_rb_1',
      action: 'rollback',
      status: 'succeeded',
      machineId: 'machine_a',
      harnessId: 'codex',
      createdAt: '2026-12-01T01:03:00Z',
      expiresAt: '2026-12-01T01:13:00Z',
      result: { action: 'rollback', vendor: 'codex', supported: true, rolledBack: true, summary: '已恢复备份。' },
    }
    const rollback = vi.spyOn(api, 'accountSyncRollback').mockResolvedValue(rollbackOp)
    vi.spyOn(api, 'waitAccountSyncOperation').mockImplementation(async op => op)

    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA, machineB]} onDirtyChange={vi.fn()} />)
    await screen.findByText('工作主号')

    fireEvent.click(screen.getByRole('button', { name: /下发到机器/ }))
    const pushDialog = screen.getByRole('dialog', { name: /下发账号：工作主号/ })

    // Worker-02 (unsynced) is pre-selected by default while WATCHOUT already holds this OAuth account
    const workerCheckbox = within(pushDialog).getByLabelText(/Worker-02/) as HTMLInputElement
    const watchoutCheckbox = within(pushDialog).getByLabelText(/WATCHOUT · 本机 \/ Codex CLI/) as HTMLInputElement
    expect(workerCheckbox.checked).toBe(true)
    expect(watchoutCheckbox.checked).toBe(false)

    // OAuth multi-machine warning & migration toggle appear
    await within(pushDialog).findByText('OAuth 订阅号多机分发提醒')
    fireEvent.click(within(pushDialog).getByLabelText(/迁移模式：下发新机后/))
    fireEvent.click(within(pushDialog).getByLabelText(/同时清理原机器上的本地凭据文件/))
    fireEvent.click(within(pushDialog).getByRole('button', { name: '迁移并下发' }))

    await waitFor(() => expect(push).toHaveBeenCalledWith({
      accountId: 'cloud_codex_1',
      expectedAccountVersion: 2,
      targets: [{ machineId: 'machine_b', harnessId: 'codex' }],
      migrateFrom: [{ machineId: 'machine_a', harnessId: 'codex', clearLocal: true }],
    }, expect.any(AbortSignal)))

    // Test rollback button on machine tab
    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))
    const codexRow = screen.getByRole('article', { name: /WATCHOUT · 本机 · Codex CLI/ })
    fireEvent.click(within(codexRow).getByRole('button', { name: /回滚/ }))
    const rbDialog = screen.getByRole('dialog', { name: '回滚上次下发的本地凭据？' })
    fireEvent.click(within(rbDialog).getByRole('button', { name: '确认回滚' }))

    await waitFor(() => expect(rollback).toHaveBeenCalledWith({
      machineId: 'machine_a',
      harnessId: 'codex',
      backupId: 'acctbak_1',
    }))
  })

  it('supports agent grouping, drifted pull-update, machine-initiated push, and legacy Node Codex fallback', async () => {
    const api = makeApi()
    const legacyMachine: Machine = {
      ...machineA,
      id: 'machine_legacy',
      name: 'Legacy-Node',
      accountSync: false,
      harnesses: [
        { id: 'codex', name: 'Codex', protocol: 'codex-app-server', available: true, capabilities: caps },
      ],
    }
    const driftedBinding: MachineAccountBinding = {
      machineId: 'machine_a',
      harnessId: 'codex',
      vendor: 'codex',
      cloudAccountId: 'cloud_codex_1',
      cloudAccountVersion: 2,
      syncedPayloadHash: codexState.localPayloadHash,
      lastObserved: { ...codexState, localPayloadHash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' },
      updatedAt: '2026-12-01T01:05:00Z',
      syncState: 'local_drifted',
    }
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex], limits })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue([driftedBinding])
    const pullOp: AccountSyncOperation = {
      id: 'acctop_pull_upd',
      action: 'pull',
      status: 'succeeded',
      machineId: 'machine_a',
      harnessId: 'codex',
      accountId: 'cloud_codex_1',
      accountVersion: 3,
      createdAt: '2026-12-01T01:06:00Z',
      expiresAt: '2026-12-01T01:16:00Z',
      result: { action: 'pull', vendor: 'codex', supported: true, accountId: 'cloud_codex_1', accountVersion: 3, summary: '已更新云端账号。' },
    }
    const pull = vi.spyOn(api, 'accountSyncPull').mockResolvedValue(pullOp)
    const pushOp: AccountSyncOperation = {
      id: 'acctop_push_m',
      action: 'push',
      status: 'succeeded',
      machineId: 'machine_b',
      harnessId: 'codex',
      accountId: 'cloud_codex_1',
      createdAt: '2026-12-01T01:07:00Z',
      expiresAt: '2026-12-01T01:17:00Z',
      result: { action: 'push', vendor: 'codex', supported: true, applied: true, summary: '已下发。' },
    }
    const push = vi.spyOn(api, 'accountSyncPush').mockResolvedValue({ operations: [pushOp], warnings: [] })
    vi.spyOn(api, 'waitAccountSyncOperation').mockImplementation(async op => op)
    const legacyInspect = vi.spyOn(api, 'inspectAndWait').mockResolvedValue({
      kind: 'account',
      capabilities: { models: false, skills: false, commands: false, nativeSessions: false, nativeHistory: false, modelSelection: false, account: true },
      account: {
        status: 'authenticated',
        authType: 'chatgpt',
        email: 'legacy@example.com',
        plan: 'Plus',
        quotaStatus: 'not_applicable',
        quotas: [],
        checkedAt: '2026-12-01T01:08:00Z',
      },
    })

    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA, machineB, legacyMachine]} onDirtyChange={vi.fn()} />)
    await screen.findByText('工作主号')
    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))

    // Switch grouping to by Agent
    fireEvent.click(screen.getByRole('button', { name: '按 Agent' }))
    expect(screen.getByRole('region', { name: 'Codex' })).toBeTruthy()

    // Drifted Codex row offers "回拉更新" pre-selected to update cloud_codex_1
    const watchoutCodex = screen.getByRole('article', { name: /WATCHOUT · 本机 · Codex CLI/ })
    await within(watchoutCodex).findByText('本地已更新 · 工作主号')
    fireEvent.click(within(watchoutCodex).getByRole('button', { name: /回拉更新/ }))
    const pullDialog = screen.getByRole('dialog', { name: '从机器拉取到云端' })
    fireEvent.click(within(pullDialog).getByRole('button', { name: '拉取到云端' }))
    await waitFor(() => expect(pull).toHaveBeenCalledWith({
      machineId: 'machine_a',
      harnessId: 'codex',
      targetAccountId: 'cloud_codex_1',
      expectedAccountVersion: 2,
    }, expect.any(AbortSignal)))

    // Machine-initiated push from Worker-02 Codex row
    const workerCodex = screen.getByRole('article', { name: /Worker-02 · Linux · Codex CLI/ })
    fireEvent.click(within(workerCodex).getByRole('button', { name: /下发账号/ }))
    const pushDialog = screen.getByRole('dialog', { name: '下发云端账号到此机器' })
    fireEvent.click(within(pushDialog).getByRole('button', { name: '开始下发' }))
    await waitFor(() => expect(push).toHaveBeenCalledWith({
      accountId: 'cloud_codex_1',
      expectedAccountVersion: 2,
      targets: [{ machineId: 'machine_b', harnessId: 'codex' }],
    }, expect.any(AbortSignal)))

    // Legacy Node fallback inspect
    const legacyCodex = screen.getByRole('article', { name: /Legacy-Node · Codex CLI/ })
    fireEvent.click(within(legacyCodex).getByRole('button', { name: /探测 Legacy-Node Codex CLI 账号/ }))
    await waitFor(() => expect(legacyInspect).toHaveBeenCalledWith('machine_legacy', 'codex', { kind: 'account', cwd: 'D:\\project\\ai_builder' }, expect.any(Object)))
    await within(legacyCodex).findByText(/legacy@example\.com/)
  })
})
