import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlatformApi } from './api'
import { Conversation } from './conversation'
import { ProjectView } from './project-view'
import { SubscriptionAccounts } from './subscription-accounts'
import type {
  AccountPool,
  AccountSyncOperation,
  MachineAccountBinding,
} from './account-sync-contract'
import type { SubscriptionAccount } from './device-resource-contract'
import type { LibraryLimits } from './resource-contract'
import type { Machine, Project, ProjectDetail, Session, SessionEvent } from './types'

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
    { id: 'antigravity', name: 'Antigravity', protocol: 'acp', available: true, capabilities: caps },
  ],
  lastSeen: '2026-12-02T12:00:00Z',
  online: true,
  revoked: false,
  resourceSync: true,
  accountSync: true,
}

const cloudCodex1: SubscriptionAccount = {
  id: 'acct_codex_1',
  name: 'Codex 主力号',
  provider: 'codex',
  email: 'main@example.com',
  plan: 'Pro',
  status: 'managed',
  authKind: 'oauth_session',
  hasPayload: true,
  version: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}

const cloudCodex2: SubscriptionAccount = {
  id: 'acct_codex_2',
  name: 'Codex 备用号',
  provider: 'codex',
  email: 'backup@example.com',
  plan: 'Plus',
  status: 'managed',
  authKind: 'oauth_session',
  hasPayload: true,
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}

const cloudCodexMetadataOnly: SubscriptionAccount = {
  id: 'acct_codex_meta',
  name: '仅备注账号',
  provider: 'codex',
  email: 'meta@example.com',
  status: 'unverified',
  hasPayload: false,
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}

const futureIso = new Date(Date.now() + 25 * 60_000).toISOString()

const samplePool: AccountPool = {
  id: 'pool_codex_main',
  name: 'Codex 研发主力池',
  provider: 'codex',
  accountIds: ['acct_codex_1', 'acct_codex_2'],
  strategy: 'quota_first',
  autoFailover: true,
  cooldownMinutes: 30,
  notes: '核心开发默认池',
  version: 2,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T12:00:00Z',
  members: [
    {
      accountId: 'acct_codex_1',
      name: 'Codex 主力号',
      email: 'main@example.com',
      plan: 'Pro',
      authKind: 'oauth_session',
      hasPayload: true,
      healthStatus: 'cooldown',
      cooldownUntil: futureIso,
      lastFailureKind: 'quota_exhausted',
      lastFailureError: '429 usage limit reached',
      lastQuota: {
        quotaStatus: 'available',
        quotas: [
          { id: 'codex:primary', name: 'Codex', usedPercent: 100, windowMinutes: 300, resetsAt: futureIso },
        ],
        checkedAt: '2026-12-02T12:00:00Z',
      },
      activeBindings: [
        { machineId: 'machine_a', machineName: 'WATCHOUT · 本机', harnessId: 'codex', busy: true },
      ],
    },
    {
      accountId: 'acct_codex_2',
      name: 'Codex 备用号',
      email: 'backup@example.com',
      plan: 'Plus',
      authKind: 'oauth_session',
      hasPayload: true,
      healthStatus: 'healthy',
      lastQuota: {
        quotaStatus: 'available',
        quotas: [
          { id: 'codex:primary', name: 'Codex', usedPercent: 15, windowMinutes: 300, resetsAt: futureIso },
        ],
        checkedAt: '2026-12-02T12:00:00Z',
      },
    },
  ],
}

const sampleAgyPool: AccountPool = {
  id: 'pool_agy_1',
  name: 'Antigravity 弹性池',
  provider: 'antigravity',
  accountIds: ['acct_agy_1'],
  strategy: 'round_robin',
  autoFailover: false,
  cooldownMinutes: 45,
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T12:00:00Z',
  members: [
    {
      accountId: 'acct_agy_1',
      name: 'AGY #1',
      authKind: 'oauth_session',
      hasPayload: true,
      healthStatus: 'auth_invalid',
      lastFailureKind: 'auth_required',
      lastFailureError: '401 UNAUTHENTICATED',
    },
  ],
}

function makeApi() {
  const api = new PlatformApi()
  vi.spyOn(api, 'currentUser', 'get').mockReturnValue({ id: 'owner', name: 'Owner', email: 'owner@example.test' })
  vi.spyOn(api, 'accountVerified', 'get').mockReturnValue(true)
  return api
}

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute('open', '')
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute('open')
    },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Account Pools UI, Slot Binding, Project Override & Failover Notice', () => {
  it('switches segmented tabs, shows empty state, creates a pool with reordered members, and avoids native title attrs', async () => {
    const api = makeApi()
    let poolsData: AccountPool[] = []
    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({
      entries: [cloudCodex1, cloudCodex2, cloudCodexMetadataOnly],
      limits,
    })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue([])
    vi.spyOn(api, 'accountPools').mockImplementation(async () => ({ accountPools: poolsData }))
    const createPool = vi.spyOn(api, 'createAccountPool').mockImplementation(async (input) => {
      const created: AccountPool = {
        id: 'pool_created_1',
        name: input.name,
        provider: input.provider,
        accountIds: input.accountIds,
        strategy: input.strategy,
        autoFailover: input.autoFailover,
        cooldownMinutes: input.cooldownMinutes,
        notes: input.notes,
        version: 1,
        createdAt: '2026-12-02T12:00:00Z',
        updatedAt: '2026-12-02T12:00:00Z',
        members: input.accountIds.map(id => ({
          accountId: id,
          name: id === cloudCodex1.id ? cloudCodex1.name : cloudCodex2.name,
          authKind: 'oauth_session',
          hasPayload: true,
          healthStatus: 'healthy',
        })),
      }
      poolsData = [created]
      return { accountPool: created }
    })

    const { container } = render(
      <SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />,
    )
    await screen.findByText('Codex 主力号')

    // Primary CTA on 账号列表 is 添加云端账号
    expect(screen.getByRole('button', { name: '添加云端账号' })).toBeTruthy()

    // Switch to 账号池
    fireEvent.click(screen.getByRole('tab', { name: /账号池/ }))
    await screen.findByText('还没有配置账号池')

    // Primary CTA switches to 新建账号池
    const createButtons = screen.getAllByRole('button', { name: '新建账号池' })
    expect(createButtons.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(createButtons[0])

    const dialog = screen.getByRole('dialog', { name: '新建账号池' })
    // Metadata-only account is marked ineligible
    expect(within(dialog).getByText('缺少托管凭据')).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText(/名称/), { target: { value: 'Codex 生产池' } })
    fireEvent.change(within(dialog).getByLabelText(/默认冷却时长/), { target: { value: '45' } })

    // Select both eligible accounts, then reorder second above first
    fireEvent.click(within(dialog).getByLabelText(`加入成员 ${cloudCodex1.name}`))
    fireEvent.click(within(dialog).getByLabelText(`加入成员 ${cloudCodex2.name}`))
    fireEvent.click(within(dialog).getByRole('button', { name: `上移 ${cloudCodex2.name}` }))

    fireEvent.click(within(dialog).getByRole('button', { name: '创建账号池' }))

    await waitFor(() =>
      expect(createPool).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Codex 生产池',
          provider: 'codex',
          accountIds: [cloudCodex2.id, cloudCodex1.id],
          strategy: 'quota_first',
          autoFailover: true,
          cooldownMinutes: 45,
        }),
        expect.any(AbortSignal),
      ),
    )

    await screen.findByText('Codex 生产池')
    // Zero native HTML title attributes in the rendered AccountPoolsPanel
    expect(container.querySelectorAll('[title]')).toHaveLength(0)
  })

  it('edits, resets member health (cooldown & auth_invalid), binds slot with syncNow polling, shows slot badge, and deletes a pool', async () => {
    const api = makeApi()
    let poolsData: AccountPool[] = [samplePool, sampleAgyPool]
    let bindingsData: MachineAccountBinding[] = []

    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex1, cloudCodex2], limits })
    vi.spyOn(api, 'accountPools').mockImplementation(async () => ({ accountPools: poolsData }))
    vi.spyOn(api, 'accountSyncBindings').mockImplementation(async () => bindingsData)

    const resetHealth = vi.spyOn(api, 'resetAccountPoolMemberHealth').mockImplementation(async (poolId, accountId) => {
      poolsData = poolsData.map(pool =>
        pool.id !== poolId
          ? pool
          : {
              ...pool,
              members: pool.members.map(m =>
                m.accountId === accountId ? { ...m, healthStatus: 'healthy', cooldownUntil: undefined, lastFailureError: undefined } : m,
              ),
            },
      )
      return { accountPool: poolsData.find(p => p.id === poolId)! }
    })

    const updatePool = vi.spyOn(api, 'updateAccountPool').mockImplementation(async (id, input) => {
      const target = poolsData.find(p => p.id === id)!
      const updated: AccountPool = {
        ...target,
        name: input.name ?? target.name,
        strategy: input.strategy ?? target.strategy,
        version: target.version + 1,
      }
      poolsData = poolsData.map(p => (p.id === id ? updated : p))
      return { accountPool: updated }
    })

    const bindOp: AccountSyncOperation = {
      id: 'acctop_pool_bind_1',
      action: 'push',
      status: 'succeeded',
      machineId: 'machine_a',
      harnessId: 'codex',
      accountId: 'acct_codex_2',
      createdAt: '2026-12-02T12:01:00Z',
      expiresAt: '2026-12-02T12:11:00Z',
      result: { action: 'push', vendor: 'codex', supported: true, applied: true, summary: '已下发最优健康账号' },
    }
    const bindPool = vi.spyOn(api, 'bindAccountPool').mockImplementation(async (input) => {
      const binding: MachineAccountBinding = {
        machineId: input.machineId,
        harnessId: input.harnessId,
        vendor: 'codex',
        poolId: input.poolId || undefined,
        cloudAccountId: input.poolId ? 'acct_codex_2' : undefined,
        updatedAt: '2026-12-02T12:01:00Z',
        syncState: input.poolId ? 'synced' : 'unlinked',
      }
      bindingsData = input.poolId ? [binding] : []
      return { ok: true, binding, ...(input.syncNow ? { operation: bindOp } : {}) }
    })
    const waitOp = vi.spyOn(api, 'waitAccountSyncOperation').mockResolvedValue(bindOp)

    const deletePool = vi.spyOn(api, 'deleteAccountPool').mockImplementation(async (id) => {
      poolsData = poolsData.filter(p => p.id !== id)
      return { ok: true }
    })

    render(<SubscriptionAccounts api={api} active navigation={null} machines={[machineA]} onDirtyChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: /账号池/ }))

    const codexCard = await screen.findByRole('article', { name: '账号池 Codex 研发主力池' })
    expect(within(codexCard).getByText('健康 1')).toBeTruthy()
    expect(within(codexCard).getByText('冷却中 1')).toBeTruthy()
    expect(within(codexCard).getByText('自动换号已开启')).toBeTruthy()
    expect(within(codexCard).getByText(/WATCHOUT · 本机 \/ Codex/)).toBeTruthy()

    // Reset cooldown on Codex member
    fireEvent.click(within(codexCard).getByRole('button', { name: /解除冷却/ }))
    await waitFor(() => expect(resetHealth).toHaveBeenCalledWith('pool_codex_main', 'acct_codex_1'))
    await waitFor(() => expect(within(codexCard).getByText('健康 2')).toBeTruthy())

    // Reset auth_invalid on Antigravity pool member
    const agyCard = screen.getByRole('article', { name: '账号池 Antigravity 弹性池' })
    expect(within(agyCard).getByText('凭据异常')).toBeTruthy()
    fireEvent.click(within(agyCard).getByRole('button', { name: /重置状态/ }))
    await waitFor(() => expect(resetHealth).toHaveBeenCalledWith('pool_agy_1', 'acct_agy_1'))

    // Edit pool
    fireEvent.click(within(codexCard).getByRole('button', { name: '编辑' }))
    const editDialog = screen.getByRole('dialog', { name: /编辑账号池/ })
    fireEvent.change(within(editDialog).getByLabelText(/名称/), { target: { value: 'Codex 核心主力池' } })
    fireEvent.click(within(editDialog).getByRole('button', { name: '保存账号池' }))
    await waitFor(() =>
      expect(updatePool).toHaveBeenCalledWith(
        'pool_codex_main',
        expect.objectContaining({ expectedVersion: 2, name: 'Codex 核心主力池' }),
        expect.any(AbortSignal),
      ),
    )

    // Bind device slot from pool card with syncNow: true
    const updatedCard = await screen.findByRole('article', { name: '账号池 Codex 核心主力池' })
    fireEvent.click(within(updatedCard).getByRole('button', { name: /绑定设备槽位/ }))
    const bindDialog = screen.getByRole('dialog', { name: /绑定设备槽位/ })
    const syncCheckbox = within(bindDialog).getByLabelText('立即下发最优账号') as HTMLInputElement
    expect(syncCheckbox.checked).toBe(true)
    fireEvent.click(within(bindDialog).getByRole('button', { name: '绑定并下发' }))

    await waitFor(() =>
      expect(bindPool).toHaveBeenCalledWith(
        { machineId: 'machine_a', harnessId: 'codex', poolId: 'pool_codex_main', syncNow: true },
        expect.any(AbortSignal),
      ),
    )
    expect(waitOp).toHaveBeenCalledWith(bindOp, expect.objectContaining({ signal: expect.any(AbortSignal) }))

    // Switch directly to 机器账号 and confirm pool badge is shown on slot row
    fireEvent.click(screen.getByRole('tab', { name: /机器账号/ }))
    const codexSlotRow = await screen.findByRole('article', { name: /WATCHOUT · 本机 · Codex/ })
    expect(within(codexSlotRow).getByText('账号池：Codex 核心主力池')).toBeTruthy()
    expect(within(codexSlotRow).getByRole('button', { name: /切换账号池/ })).toBeTruthy()

    // Switch to 账号池 and delete Antigravity pool
    fireEvent.click(screen.getByRole('tab', { name: /账号池/ }))
    fireEvent.click(await screen.findByRole('button', { name: '删除账号池 Antigravity 弹性池' }))
    const confirmDialog = screen.getByRole('dialog', { name: '删除账号池？' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(deletePool).toHaveBeenCalledWith('pool_agy_1', 1))
    await waitFor(() => expect(screen.queryByText('Antigravity 弹性池')).toBeNull())
  })

  it('allows project owner to configure optional per-provider account pool overrides in ProjectView 执行与设备', async () => {
    const project: Project = {
      id: 'proj_1',
      name: 'AI Builder',
      ownerId: 'owner',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-02T00:00:00Z',
      myRole: 'owner',
    }
    const detail: ProjectDetail = {
      project,
      members: [{ user: { id: 'owner', name: 'Owner', email: 'owner@example.test' }, role: 'owner', joinedAt: '2026-12-01T00:00:00Z' }],
      locations: [],
      invitations: [],
    }
    const onUpdateProject = vi.fn().mockResolvedValue(undefined)

    render(
      <ProjectView
        project={project}
        detail={detail}
        detailLoading={false}
        detailError={null}
        machines={[machineA]}
        sessions={[]}
        currentUserId="owner"
        origin="https://agents.example.test"
        accountPools={[samplePool, sampleAgyPool]}
        onRefresh={vi.fn()}
        onStartChat={vi.fn()}
        onOpenHarnesses={vi.fn()}
        onAddLocation={vi.fn().mockResolvedValue(undefined)}
        onRemoveLocation={vi.fn().mockResolvedValue(undefined)}
        onCreateInvitation={vi.fn()}
        onRevokeInvitation={vi.fn().mockResolvedValue(undefined)}
        onRemoveMember={vi.fn().mockResolvedValue(undefined)}
        onUpdateProject={onUpdateProject}
      />,
    )

    fireEvent.click(screen.getByRole('tab', { name: '执行与设备' }))
    await screen.findByText('项目专属账号池（可选）')

    fireEvent.click(screen.getByRole('button', { name: /^Codex 项目账号池/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Codex 研发主力池/ }))

    fireEvent.click(screen.getByRole('button', { name: '保存默认设置' }))
    await waitFor(() =>
      expect(onUpdateProject).toHaveBeenCalledWith(
        'proj_1',
        expect.objectContaining({
          accountPoolIds: { codex: 'pool_codex_main' },
        }),
      ),
    )
  })

  it('renders crisp inline failover card in Conversation for account_failover notice events', async () => {
    const session: Session = {
      id: 'sess_failover_1',
      machineId: 'machine_a',
      harnessId: 'codex',
      cwd: 'D:\\project\\ai_builder',
      title: '自动换号测试',
      status: 'running',
      capabilities: caps,
      createdAt: '2026-12-02T12:00:00Z',
      updatedAt: '2026-12-02T12:01:00Z',
    }
    const events: SessionEvent[] = [
      {
        eventId: 'ev_1',
        sessionId: session.id,
        sequence: 1,
        type: 'user_message',
        text: '请继续完善前端单测',
        createdAt: '2026-12-02T12:00:01Z',
      },
      {
        eventId: 'ev_2',
        sessionId: session.id,
        sequence: 2,
        type: 'notice',
        text: '当前账号触发配额上限，已自动切换健康账号并续跑当前回合。',
        data: {
          kind: 'account_failover',
          phase: 'failover',
          poolName: 'Codex 研发主力池',
          fromLabel: 'Codex 主力号',
          toLabel: 'Codex 备用号',
          attempt: 1,
          maxAttempts: 3,
        },
        createdAt: '2026-12-02T12:00:10Z',
      },
    ]

    const { container } = render(
      <Conversation
        session={session}
        machine={machineA}
        events={events}
        historyReady
        eventError={null}
        busy={false}
        onAction={vi.fn().mockResolvedValue(true)}
        onMachine={vi.fn()}
      />,
    )

    const noticeEl = container.querySelector('.account-failover-notice')
    expect(noticeEl).toBeTruthy()
    expect(noticeEl?.textContent).toContain('当前账号触发配额上限，已自动切换健康账号并续跑当前回合。')
    expect(noticeEl?.textContent).toContain('Codex 主力号 -> Codex 备用号')
    expect(noticeEl?.textContent).toContain('1/3')
    expect(noticeEl?.textContent).toContain('Codex 研发主力池')
  })

  it('propagates onDirtyChange and onBusyChange for pool editor and slot bind polling, guards dirty close, and aborts stale polling on unmount', async () => {
    const api = makeApi()
    const onDirtyChange = vi.fn()
    const onBusyChange = vi.fn()

    vi.spyOn(api, 'subscriptionAccounts').mockResolvedValue({ entries: [cloudCodex1, cloudCodex2], limits })
    vi.spyOn(api, 'accountSyncBindings').mockResolvedValue([])
    vi.spyOn(api, 'accountPools').mockResolvedValue({ accountPools: [samplePool] })

    let resolveSave!: (value: { accountPool: AccountPool }) => void
    const savePromise = new Promise<{ accountPool: AccountPool }>(resolve => { resolveSave = resolve })
    vi.spyOn(api, 'updateAccountPool').mockImplementation(() => savePromise)

    const bindOp: AccountSyncOperation = {
      id: 'acctop_pool_poll_1',
      action: 'push',
      status: 'pending',
      machineId: 'machine_a',
      harnessId: 'codex',
      accountId: 'acct_codex_2',
      createdAt: '2026-12-02T12:05:00Z',
      expiresAt: '2026-12-02T12:15:00Z',
    }
    vi.spyOn(api, 'bindAccountPool').mockResolvedValue({
      ok: true,
      binding: {
        machineId: 'machine_a',
        harnessId: 'codex',
        vendor: 'codex',
        poolId: samplePool.id,
        updatedAt: '2026-12-02T12:05:00Z',
        syncState: 'synced',
      },
      operation: bindOp,
    })

    let waitSignal: AbortSignal | undefined
    let resolveWait!: (value: AccountSyncOperation) => void
    const waitPromise = new Promise<AccountSyncOperation>(resolve => { resolveWait = resolve })
    vi.spyOn(api, 'waitAccountSyncOperation').mockImplementation((_op, options) => {
      waitSignal = options?.signal
      return waitPromise
    })

    const { unmount } = render(
      <SubscriptionAccounts
        api={api}
        active
        navigation={null}
        machines={[machineA]}
        onDirtyChange={onDirtyChange}
        onBusyChange={onBusyChange}
      />,
    )

    fireEvent.click(screen.getByRole('tab', { name: /账号池/ }))
    const codexCard = await screen.findByRole('article', { name: '账号池 Codex 研发主力池' })

    // 1. Open Edit Pool modal -> clean initially
    onDirtyChange.mockClear()
    onBusyChange.mockClear()
    fireEvent.click(within(codexCard).getByRole('button', { name: '编辑' }))
    const editDialog = screen.getByRole('dialog', { name: /编辑账号池/ })
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)
    expect(onBusyChange).not.toHaveBeenCalledWith(true)

    // 2. Edit name -> dirty becomes true; closing triggers DiscardConfirmDialog
    fireEvent.change(within(editDialog).getByLabelText(/名称/), { target: { value: 'Codex 未保存名称' } })
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    fireEvent.click(within(editDialog).getByRole('button', { name: '取消' }))
    const discardDialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(discardDialog).getByRole('button', { name: '继续编辑' }))
    expect(screen.getByRole('dialog', { name: /编辑账号池/ })).toBeTruthy()
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    // Confirm discard -> modal closes and dirty resets to false
    fireEvent.click(within(editDialog).getByRole('button', { name: '取消' }))
    const discardDialog2 = screen.getByRole('dialog', { name: '放弃未保存的修改？' })
    fireEvent.click(within(discardDialog2).getByRole('button', { name: '放弃修改' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /编辑账号池/ })).toBeNull())
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))

    // 3. Reopen Edit Pool modal, modify and submit -> onBusyChange(true) while saving, then false after resolve
    fireEvent.click(within(codexCard).getByRole('button', { name: '编辑' }))
    const editDialog2 = screen.getByRole('dialog', { name: /编辑账号池/ })
    fireEvent.change(within(editDialog2).getByLabelText(/名称/), { target: { value: 'Codex 已保存名称' } })
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))

    fireEvent.click(within(editDialog2).getByRole('button', { name: '保存账号池' }))
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(true))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    await act(async () => {
      resolveSave({ accountPool: { ...samplePool, name: 'Codex 已保存名称', version: 3 } })
      await savePromise
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /编辑账号池/ })).toBeNull())
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))

    // 4. Open BindSlotPoolModal -> start bind with polling -> onBusyChange(true) & onDirtyChange(true)
    fireEvent.click(within(codexCard).getByRole('button', { name: /绑定设备槽位/ }))
    const bindDialog = screen.getByRole('dialog', { name: /绑定设备槽位/ })
    fireEvent.click(within(bindDialog).getByRole('button', { name: '绑定并下发' }))
    await waitFor(() => expect(waitSignal).toBeDefined())
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(true))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(waitSignal?.aborted).toBe(false)

    // 5. Unmount during active polling -> aborts signal, resets busy/dirty, and ignores late resolution
    unmount()
    expect(waitSignal?.aborted).toBe(true)
    expect(onBusyChange).toHaveBeenLastCalledWith(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    await act(async () => {
      resolveWait({ ...bindOp, status: 'succeeded' })
      await waitPromise
    })
    expect(onBusyChange).toHaveBeenLastCalledWith(false)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
