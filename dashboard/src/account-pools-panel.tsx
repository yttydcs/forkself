import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Layers,
  Link2,
  LoaderCircle,
  Monitor,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react'
import type { PlatformApi } from './api'
import {
  accountHealthStatusLabels,
  accountPoolProviders,
  accountPoolStrategyLabels,
  accountPoolStrategyOptionLabels,
  accountSyncFailure,
  bindingKey,
} from './account-sync-contract'
import type {
  AccountPool,
  AccountPoolMemberView,
  AccountPoolStrategy,
  MachineAccountBinding,
} from './account-sync-contract'
import { subscriptionProviderLabels } from './device-resource-contract'
import type { SubscriptionAccount, SubscriptionProvider } from './device-resource-contract'
import { CheckboxControl, FormField, SwitchControl } from './form-controls'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import type { NativeAccountQuota } from './native-account-contract'
import { SelectControl } from './select-control'
import { useToast } from './toast'
import type { Harness, Machine } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip } from './ui'
import { errorMessage } from './use-platform'

export type PoolCompatibleSlot = {
  key: string
  machine: Machine
  harness: Harness
  vendor: SubscriptionProvider | ''
}

type AccountPoolsPanelProps = {
  api: PlatformApi
  pools: readonly AccountPool[]
  loading: boolean
  error: string | null
  cloudAccounts: readonly SubscriptionAccount[]
  machines: readonly Machine[]
  slots: readonly PoolCompatibleSlot[]
  bindings: readonly MachineAccountBinding[]
  createRequestNonce: number
  onRefresh: () => void
  onPoolsChanged: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

function formatFullTime(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dateFormat.format(parsed)
}

function formatCooldownRemaining(value: string) {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return '稍后'
  const diffMs = parsed.getTime() - Date.now()
  if (diffMs <= 0) return '即将'
  const totalMinutes = Math.ceil(diffMs / 60_000)
  if (totalMinutes < 60) return `${totalMinutes} 分钟`
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  if (hours < 24) {
    return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`
  }
  const days = Math.floor(hours / 24)
  return `${days} 天`
}

function quotaToneClass(remaining: number) {
  if (remaining < 20) return 'is-low'
  if (remaining < 50) return 'is-mid'
  return 'is-high'
}

function quotaShortLabel(quota: NativeAccountQuota) {
  if (quota.windowMinutes === 10080) return '周'
  if (quota.windowMinutes === 300) return '5h'
  if (quota.windowMinutes % 1440 === 0) return `${quota.windowMinutes / 1440}d`
  if (quota.windowMinutes % 60 === 0) return `${quota.windowMinutes / 60}h`
  return `${quota.windowMinutes}m`
}

function quotaDisplayName(quota: NativeAccountQuota) {
  if (quota.name) return quota.name
  const raw = quota.id.toLowerCase()
  const suffix = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
  if (suffix === 'primary') return '主额度'
  if (suffix === 'secondary') return '次额度'
  return suffix || quota.id
}

function formatPercent(value: number) {
  return value > 0 && value < 0.1 ? '<0.1' : percentFormat.format(value)
}

export type PoolEditorDraft = {
  name: string
  provider: SubscriptionProvider
  accountIds: string[]
  strategy: AccountPoolStrategy
  autoFailover: boolean
  cooldownMinutes: string
  notes: string
}

function createEmptyPoolDraft(provider: SubscriptionProvider = 'codex'): PoolEditorDraft {
  return {
    name: '',
    provider,
    accountIds: [],
    strategy: 'quota_first',
    autoFailover: true,
    cooldownMinutes: '30',
    notes: '',
  }
}

function draftFromPool(pool: AccountPool): PoolEditorDraft {
  return {
    name: pool.name,
    provider: pool.provider,
    accountIds: [...pool.accountIds],
    strategy: pool.strategy,
    autoFailover: pool.autoFailover,
    cooldownMinutes: String(pool.cooldownMinutes || 30),
    notes: pool.notes ?? '',
  }
}

export function isPoolDraftDirty(current: PoolEditorDraft, initial: PoolEditorDraft): boolean {
  return (
    current.name !== initial.name ||
    current.provider !== initial.provider ||
    current.strategy !== initial.strategy ||
    current.autoFailover !== initial.autoFailover ||
    current.cooldownMinutes !== initial.cooldownMinutes ||
    current.notes !== initial.notes ||
    current.accountIds.length !== initial.accountIds.length ||
    current.accountIds.some((id, index) => id !== initial.accountIds[index])
  )
}

function MemberQuotaPills({ member }: { member: AccountPoolMemberView }) {
  const quotas = member.lastQuota?.quotaStatus === 'available' ? member.lastQuota.quotas : []
  if (!quotas.length) return null
  return (
    <div className="pool-member-quotas" aria-label={`${member.name} 额度概览`}>
      {quotas.slice(0, 4).map(quota => {
        const remaining = Math.max(0, Math.min(100, 100 - quota.usedPercent))
        const tone = quotaToneClass(remaining)
        const name = quotaDisplayName(quota)
        const shortWin = quotaShortLabel(quota)
        const tip = `${name}（${shortWin}）剩余 ${formatPercent(remaining)}%${quota.resetsAt ? ` · 重置于 ${formatFullTime(quota.resetsAt)}` : ''}`
        return (
          <Tooltip key={quota.id} content={tip}>
            <span className={`pool-quota-pill ${tone}`}>
              <span className="pool-quota-pill-label">{quotas.length > 2 ? name : `${name} ${shortWin}`}</span>
              <span className="pool-quota-pill-bar" aria-hidden="true">
                <span className={tone} style={{ width: `${remaining}%` }} />
              </span>
              <strong className={`pool-quota-pill-pct ${tone}`}>{formatPercent(remaining)}%</strong>
            </span>
          </Tooltip>
        )
      })}
    </div>
  )
}

function AccountPoolEditorModal({
  api,
  mode,
  pool,
  cloudAccounts,
  onSaved,
  onClose,
  onDirtyChange,
  onBusyChange,
}: {
  api: PlatformApi
  mode: 'create' | 'edit'
  pool?: AccountPool
  cloudAccounts: readonly SubscriptionAccount[]
  onSaved: (message: string) => void
  onClose: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const formId = useId()
  const defaultProvider = useMemo<SubscriptionProvider>(() => {
    const firstWithPayload = cloudAccounts.find(
      account => account.hasPayload && accountPoolProviders.includes(account.provider),
    )
    return firstWithPayload?.provider ?? 'codex'
  }, [cloudAccounts])

  const [initialDraft] = useState<PoolEditorDraft>(() =>
    mode === 'edit' && pool ? draftFromPool(pool) : createEmptyPoolDraft(defaultProvider),
  )
  const [draft, setDraft] = useState<PoolEditorDraft>(() => ({
    ...initialDraft,
    accountIds: [...initialDraft.accountIds],
  }))
  const [discardOpen, setDiscardOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const dirty = isPoolDraftDirty(draft, initialDraft)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
    }
  }, [])

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  function requestClose() {
    if (busy) return
    if (dirty) {
      setDiscardOpen(true)
      return
    }
    onClose()
  }

  const providerAccounts = useMemo(
    () => cloudAccounts.filter(account => account.provider === draft.provider),
    [cloudAccounts, draft.provider],
  )
  const eligibleAccounts = useMemo(
    () => providerAccounts.filter(account => Boolean(account.hasPayload)),
    [providerAccounts],
  )
  const ineligibleAccounts = useMemo(
    () => providerAccounts.filter(account => !account.hasPayload),
    [providerAccounts],
  )
  const accountById = useMemo(
    () => new Map(eligibleAccounts.map(account => [account.id, account])),
    [eligibleAccounts],
  )
  const selectedIds = useMemo(
    () => draft.accountIds.filter(id => accountById.has(id)),
    [accountById, draft.accountIds],
  )
  const unselectedEligible = useMemo(
    () => eligibleAccounts.filter(account => !selectedIds.includes(account.id)),
    [eligibleAccounts, selectedIds],
  )

  function handleProviderChange(nextProvider: SubscriptionProvider) {
    setDraft(current => ({
      ...current,
      provider: nextProvider,
      accountIds: [],
    }))
    setError(null)
  }

  function toggleAccount(accountId: string, checked: boolean) {
    setDraft(current => {
      const filtered = current.accountIds.filter(id => id !== accountId)
      return {
        ...current,
        accountIds: checked ? [...filtered, accountId] : filtered,
      }
    })
    setError(null)
  }

  function moveAccount(index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= selectedIds.length) return
    const next = [...selectedIds]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    setDraft(current => ({ ...current, accountIds: next }))
  }

  async function handleSubmit() {
    if (busy) return
    const trimmedName = draft.name.trim()
    if (!trimmedName) {
      setError('请输入账号池名称。')
      return
    }
    const parsedCooldown = Number.parseInt(draft.cooldownMinutes.trim(), 10)
    if (!Number.isSafeInteger(parsedCooldown) || parsedCooldown < 1 || parsedCooldown > 10080) {
      setError('默认冷却时长须为 1 至 10080 分钟之间的整数。')
      return
    }
    if (selectedIds.length === 0) {
      setError('请至少选择一个已托管加密凭据的云端账号。')
      return
    }

    setBusy(true)
    setError(null)
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const expectedIdentity = api.identityKey
    const isStale = () =>
      controller.signal.aborted ||
      !mountedRef.current ||
      api.identityKey !== expectedIdentity ||
      controllerRef.current !== controller
    try {
      const trimmedNotes = draft.notes.trim()
      if (mode === 'create') {
        await api.createAccountPool(
          {
            name: trimmedName,
            provider: draft.provider,
            accountIds: selectedIds,
            strategy: draft.strategy,
            autoFailover: draft.autoFailover,
            cooldownMinutes: parsedCooldown,
            ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          },
          controller.signal,
        )
        if (!isStale()) {
          onSaved(`已创建账号池「${trimmedName}」。`)
        }
      } else if (pool) {
        await api.updateAccountPool(
          pool.id,
          {
            expectedVersion: pool.version,
            name: trimmedName,
            accountIds: selectedIds,
            strategy: draft.strategy,
            autoFailover: draft.autoFailover,
            cooldownMinutes: parsedCooldown,
            notes: trimmedNotes,
          },
          controller.signal,
        )
        if (!isStale()) {
          onSaved(`已保存账号池「${trimmedName}」。`)
        }
      }
    } catch (caught) {
      if (!isStale()) {
        setError(errorMessage(caught))
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        if (mountedRef.current) setBusy(false)
      }
    }
  }

  return (
    <>
      <Modal
        title={mode === 'create' ? '新建账号池' : `编辑账号池 · ${pool?.name ?? ''}`}
        wide
        close={requestClose}
        preventClose={busy}
      >
      <form
        className="dialog-body"
        onSubmit={event => {
          event.preventDefault()
          void handleSubmit()
        }}
      >
        {error ? <Notice tone="error">{error}</Notice> : null}

        <fieldset className="profile-form" disabled={busy}>
          <div className="profile-fields">
            <FormField label="名称" required htmlFor={`${formId}-name`}>
              <input
                id={`${formId}-name`}
                autoFocus
                maxLength={120}
                placeholder="例如：Antigravity 研发主力池"
                value={draft.name}
                onChange={event => {
                  setDraft(current => ({ ...current, name: event.target.value }))
                  setError(null)
                }}
              />
            </FormField>

            <FormField
              label="所属厂商 (Provider)"
              required
              hint={mode === 'edit' ? '账号池创建后不可变更所属厂商。' : '池内仅能编入同一厂商且已托管凭据的云端账号。'}
            >
              <SelectControl
                label="所属厂商"
                value={draft.provider}
                disabled={busy || mode === 'edit'}
                options={accountPoolProviders.map(provider => ({
                  value: provider,
                  label: subscriptionProviderLabels[provider],
                  icon: <HarnessIcon harness={{ id: provider }} size={15} />,
                }))}
                onChange={value => handleProviderChange(value as SubscriptionProvider)}
              />
            </FormField>
          </div>

          <div className="profile-fields">
            <FormField label="选号策略" required>
              <SelectControl
                label="选号策略"
                value={draft.strategy}
                disabled={busy}
                options={[
                  {
                    value: 'quota_first',
                    label: accountPoolStrategyOptionLabels.quota_first,
                    description: '优先未占用且剩余额度最高的健康账号',
                  },
                  {
                    value: 'priority',
                    label: accountPoolStrategyOptionLabels.priority,
                    description: '严格按下方成员优先级顺序主备切换',
                  },
                  {
                    value: 'round_robin',
                    label: accountPoolStrategyOptionLabels.round_robin,
                    description: '按游标在池内健康账号间均衡轮询',
                  },
                ]}
                onChange={value => setDraft(current => ({ ...current, strategy: value as AccountPoolStrategy }))}
              />
            </FormField>

            <FormField
              label="默认冷却时长（分钟）"
              required
              htmlFor={`${formId}-cooldown`}
              hint="触发配额耗尽但上游未返回 resetAt 时按此时长冷却；带有上游 resetAt 的 OAuth 账号会自动优先按精确重置时间恢复。"
            >
              <input
                id={`${formId}-cooldown`}
                type="number"
                min={1}
                max={10080}
                value={draft.cooldownMinutes}
                onChange={event => {
                  setDraft(current => ({ ...current, cooldownMinutes: event.target.value }))
                  setError(null)
                }}
              />
            </FormField>
          </div>

          <div className="profile-fields">
            <FormField
              label="报错自动换号续跑"
              hint="开启后，会话中遇到 429 配额耗尽或 401 认证失效时，自动下发池内下一个健康账号并续跑当前回合。"
            >
              <SwitchControl
                aria-label="报错自动换号续跑"
                checked={draft.autoFailover}
                onChange={event => setDraft(current => ({ ...current, autoFailover: event.target.checked }))}
              >
                {draft.autoFailover ? '已开启自动故障切换' : '仅手动分配，不自动换号'}
              </SwitchControl>
            </FormField>

            <FormField label="备注（可选）" htmlFor={`${formId}-notes`}>
              <input
                id={`${formId}-notes`}
                maxLength={512}
                placeholder="说明用途、预算或团队分工"
                value={draft.notes}
                onChange={event => setDraft(current => ({ ...current, notes: event.target.value }))}
              />
            </FormField>
          </div>

          <FormField
            label="池内账号编排"
            required
            hint="勾选要加入此池的托管账号，并通过上下按钮调整主备优先级顺序（#1 最高）。"
          >
            {eligibleAccounts.length === 0 && ineligibleAccounts.length === 0 ? (
              <Notice tone="info">
                当前没有 {subscriptionProviderLabels[draft.provider]} 的云端账号，请先在「账号列表」中拉取或手动添加托管凭据。
              </Notice>
            ) : (
              <div className="pool-editor-members">
                {selectedIds.length > 0 ? (
                  <div className="account-check-list" role="list" aria-label="已编入账号池的成员顺序">
                    {selectedIds.map((id, index) => {
                      const account = accountById.get(id)
                      if (!account) return null
                      return (
                        <div className="account-check-item pool-editor-selected-item" role="listitem" key={account.id}>
                          <div className="pool-editor-item-left">
                            <span className="pool-rank-badge">#{index + 1}</span>
                            <CheckboxControl
                              checked
                              aria-label={`选择成员 ${account.name}`}
                              onChange={event => toggleAccount(account.id, event.target.checked)}
                            >
                              <span className="pool-editor-account-name">{account.name}</span>
                              {account.email ? <span className="account-check-item-meta"> · {account.email}</span> : null}
                            </CheckboxControl>
                          </div>
                          <div className="pool-editor-reorder">
                            {account.plan ? <span className="account-pill account-pill-plan">{account.plan}</span> : null}
                            <Tooltip content="上移优先级">
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`上移 ${account.name}`}
                                disabled={busy || index === 0}
                                onClick={() => moveAccount(index, -1)}
                              >
                                <ArrowUp size={13} />
                              </Button>
                            </Tooltip>
                            <Tooltip content="下移优先级">
                              <Button
                                variant="quiet"
                                size="sm"
                                className="icon-button"
                                aria-label={`下移 ${account.name}`}
                                disabled={busy || index === selectedIds.length - 1}
                                onClick={() => moveAccount(index, 1)}
                              >
                                <ArrowDown size={13} />
                              </Button>
                            </Tooltip>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : null}

                {unselectedEligible.length > 0 ? (
                  <div className="account-check-list" aria-label="可加入账号池的托管账号">
                    {unselectedEligible.map(account => (
                      <div className="account-check-item" key={account.id}>
                        <CheckboxControl
                          checked={false}
                          aria-label={`加入成员 ${account.name}`}
                          onChange={event => toggleAccount(account.id, event.target.checked)}
                        >
                          <span className="pool-editor-account-name">{account.name}</span>
                          {account.email ? <span className="account-check-item-meta"> · {account.email}</span> : null}
                        </CheckboxControl>
                        {account.plan ? <span className="account-pill account-pill-plan">{account.plan}</span> : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                {ineligibleAccounts.length > 0 ? (
                  <div className="pool-ineligible-box">
                    <p className="profile-help">
                      以下同厂商账号尚未托管加密凭据（仅记录备注），需先在「账号列表」拉取或补充凭据后才能编入账号池：
                    </p>
                    <div className="account-check-list">
                      {ineligibleAccounts.map(account => (
                        <div className="account-check-item is-disabled" key={account.id}>
                          <div>
                            <strong>{account.name}</strong>
                            {account.email ? <span className="account-check-item-meta"> · {account.email}</span> : null}
                          </div>
                          <span className="account-pill">缺少托管凭据</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </FormField>
        </fieldset>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy || selectedIds.length === 0}>
            {busy ? <LoaderCircle size={14} className="account-spin" aria-hidden="true" /> : null}
            {mode === 'create' ? '创建账号池' : '保存账号池'}
          </Button>
        </div>
      </form>
      </Modal>
      <DiscardConfirmDialog
        open={discardOpen}
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false)
          onClose()
        }}
      />
    </>
  )
}

export function BindSlotPoolModal({
  api,
  pool,
  slot,
  pools,
  slots,
  bindings,
  onCompleted,
  onClose,
  onBusyChange,
}: {
  api: PlatformApi
  pool?: AccountPool
  slot?: PoolCompatibleSlot
  pools: readonly AccountPool[]
  slots: readonly PoolCompatibleSlot[]
  bindings: readonly MachineAccountBinding[]
  onCompleted: (message: string) => void
  onClose: () => void
  onBusyChange?: (busy: boolean) => void
}) {
  const bindingByKey = useMemo(
    () => new Map(bindings.map(item => [bindingKey(item.machineId, item.harnessId), item])),
    [bindings],
  )
  const poolById = useMemo(
    () => new Map(pools.map(item => [item.id, item])),
    [pools],
  )

  const compatibleSlots = useMemo(() => {
    if (slot) return [slot]
    if (!pool) return []
    return slots.filter(item => item.vendor === pool.provider)
  }, [pool, slot, slots])

  const compatiblePools = useMemo(() => {
    if (pool) return [pool]
    if (!slot) return []
    return pools.filter(item => item.provider === slot.vendor)
  }, [pool, pools, slot])

  const initialSlotKey = useMemo(() => {
    if (slot) return slot.key
    const unboundOnline = compatibleSlots.find(item => item.machine.online && bindingByKey.get(item.key)?.poolId !== pool?.id)
    return unboundOnline?.key ?? compatibleSlots[0]?.key ?? ''
  }, [bindingByKey, compatibleSlots, pool?.id, slot])

  const [selectedSlotKey, setSelectedSlotKey] = useState(initialSlotKey)
  const [selectedPoolId, setSelectedPoolId] = useState(() => {
    if (pool) return pool.id
    if (slot) return bindingByKey.get(slot.key)?.poolId ?? compatiblePools[0]?.id ?? ''
    return ''
  })
  const [syncNow, setSyncNow] = useState(true)
  const [busy, setBusy] = useState(false)
  const [statusText, setStatusText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [])

  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const targetSlot = compatibleSlots.find(item => item.key === selectedSlotKey) ?? slot
  const targetBinding = targetSlot ? bindingByKey.get(targetSlot.key) : undefined
  const targetPool = selectedPoolId ? poolById.get(selectedPoolId) : undefined

  function requestClose() {
    if (busy) return
    controllerRef.current?.abort()
    controllerRef.current = null
    onClose()
  }

  async function handleBind(poolIdToApply: string) {
    if (busy || !targetSlot) return
    setBusy(true)
    setError(null)
    const isUnbind = !poolIdToApply
    const shouldSync = !isUnbind && syncNow && targetSlot.machine.online
    setStatusText(isUnbind ? '正在解绑设备槽位…' : shouldSync ? '正在绑定账号池并下发最优健康账号…' : '正在保存账号池绑定…')
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const expectedIdentity = api.identityKey
    const isStale = () =>
      controller.signal.aborted ||
      !mountedRef.current ||
      api.identityKey !== expectedIdentity ||
      controllerRef.current !== controller
    try {
      const response = await api.bindAccountPool(
        {
          machineId: targetSlot.machine.id,
          harnessId: targetSlot.harness.id,
          poolId: poolIdToApply,
          ...(shouldSync ? { syncNow: true } : { syncNow: false }),
        },
        controller.signal,
      )
      if (isStale()) return
      if (response.operation) {
        setStatusText('已提交账号下发任务，等待设备端同步完成…')
        const finished = await api.waitAccountSyncOperation(response.operation, { signal: controller.signal })
        if (isStale()) return
        if (finished.status !== 'succeeded') {
          throw new Error(accountSyncFailure(finished, '账号池已绑定，但立即下发最优账号失败。'))
        }
      }
      if (isStale()) return
      const harnessName = harnessLabel(targetSlot.harness, targetSlot.machine.harnesses)
      if (isUnbind) {
        onCompleted(`已解除「${targetSlot.machine.name} / ${harnessName}」的账号池绑定。`)
      } else {
        const appliedPool = poolById.get(poolIdToApply)
        onCompleted(
          response.operation
            ? `已将「${targetSlot.machine.name} / ${harnessName}」绑定到账号池「${appliedPool?.name ?? poolIdToApply}」并同步最优账号。`
            : `已将「${targetSlot.machine.name} / ${harnessName}」绑定到账号池「${appliedPool?.name ?? poolIdToApply}」。`,
        )
      }
    } catch (caught) {
      if (!isStale()) {
        setError(errorMessage(caught))
        setStatusText(null)
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        if (mountedRef.current) setBusy(false)
      }
    }
  }

  const title = pool
    ? `绑定设备槽位 · ${pool.name}`
    : slot
      ? `配置账号池 · ${slot.machine.name} / ${harnessLabel(slot.harness, slot.machine.harnesses)}`
      : '绑定设备槽位'

  return (
    <Modal title={title} close={requestClose} preventClose={busy}>
      <form
        className="dialog-body"
        onSubmit={event => {
          event.preventDefault()
          void handleBind(selectedPoolId)
        }}
      >
        {error ? <Notice tone="error">{error}</Notice> : null}
        {statusText ? (
          <Notice tone="info">
            <LoaderCircle size={14} className="account-spin" aria-hidden="true" />
            <span>{statusText}</span>
          </Notice>
        ) : null}

        {pool ? (
          compatibleSlots.length === 0 ? (
            <Notice tone="info">
              当前没有兼容 {subscriptionProviderLabels[pool.provider]} 的已接入设备槽位。接入安装有对应 Agent 的 Node 后即可在此绑定。
            </Notice>
          ) : (
            <FormField label="选择设备槽位" required>
              <SelectControl
                label="选择设备槽位"
                value={selectedSlotKey}
                disabled={busy}
                options={compatibleSlots.map(item => {
                  const existing = bindingByKey.get(item.key)
                  const existingPool = existing?.poolId ? poolById.get(existing.poolId) : undefined
                  const statusParts = [
                    item.machine.online ? '在线' : '离线',
                    existingPool ? (existingPool.id === pool.id ? '已绑定当前池' : `当前池：${existingPool.name}`) : '未绑定池',
                  ]
                  return {
                    value: item.key,
                    label: `${item.machine.name} / ${harnessLabel(item.harness, item.machine.harnesses)}`,
                    description: statusParts.join(' · '),
                    icon: <HarnessIcon harness={item.harness} size={15} />,
                  }
                })}
                onChange={value => {
                  setSelectedSlotKey(value)
                  setError(null)
                }}
              />
            </FormField>
          )
        ) : slot ? (
          <FormField label="目标账号池">
            <SelectControl
              label="目标账号池"
              value={selectedPoolId || '__none__'}
              disabled={busy}
              options={[
                { value: '__none__', label: '不绑定账号池（解除绑定）' },
                ...compatiblePools.map(item => ({
                  value: item.id,
                  label: item.name,
                  description: `${accountPoolStrategyLabels[item.strategy]} · ${item.members.length} 个账号`,
                  icon: <HarnessIcon harness={{ id: item.provider }} size={15} />,
                })),
              ]}
              onChange={value => {
                setSelectedPoolId(value === '__none__' ? '' : value)
                setError(null)
              }}
            />
          </FormField>
        ) : null}

        {targetSlot && selectedPoolId ? (
          <FormField
            hint={
              targetSlot.machine.online
                ? '勾选后将按账号池选号策略挑选健康账号并立即下发到该设备槽位。'
                : '该设备当前离线，绑定会保存并在下次上线启动会话前生效。'
            }
          >
            <CheckboxControl
              checked={syncNow && targetSlot.machine.online}
              disabled={busy || !targetSlot.machine.online}
              onChange={event => setSyncNow(event.target.checked)}
            >
              立即下发最优账号
            </CheckboxControl>
          </FormField>
        ) : null}

        <div className="dialog-actions">
          {pool && targetBinding?.poolId === pool.id ? (
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void handleBind('')}
            >
              <Unlink size={14} />解绑该槽位
            </Button>
          ) : null}
          <Button variant="quiet" disabled={busy} onClick={requestClose}>取消</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !targetSlot || (Boolean(pool) && !targetPool)}
          >
            {busy ? <LoaderCircle size={14} className="account-spin" aria-hidden="true" /> : null}
            {!selectedPoolId ? '解除绑定' : syncNow && targetSlot?.machine.online ? '绑定并下发' : '保存绑定'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function AccountPoolsPanel({
  api,
  pools,
  loading,
  error,
  cloudAccounts,
  machines,
  slots,
  bindings,
  createRequestNonce,
  onRefresh,
  onPoolsChanged,
  onDirtyChange,
  onBusyChange,
}: AccountPoolsPanelProps) {
  const toast = useToast()
  const [editorModal, setEditorModal] = useState<{ mode: 'create' } | { mode: 'edit'; pool: AccountPool } | null>(null)
  const [bindModalPool, setBindModalPool] = useState<AccountPool | null>(null)
  const [editorDirty, setEditorDirty] = useState(false)
  const [editorBusy, setEditorBusy] = useState(false)
  const [bindModalBusy, setBindModalBusy] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<AccountPool | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [resettingKey, setResettingKey] = useState<string | null>(null)
  const [unbindingKey, setUnbindingKey] = useState<string | null>(null)
  const lastCreateNonceRef = useRef(createRequestNonce)

  useEffect(() => {
    if (createRequestNonce > lastCreateNonceRef.current) {
      lastCreateNonceRef.current = createRequestNonce
      setEditorModal({ mode: 'create' })
    }
  }, [createRequestNonce])

  const busy = deleteBusy || Boolean(resettingKey) || Boolean(unbindingKey) || editorBusy || bindModalBusy
  useEffect(() => { onDirtyChange?.(editorDirty) }, [editorDirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const machineById = useMemo(
    () => new Map(machines.map(machine => [machine.id, machine])),
    [machines],
  )

  const bindingsByPoolId = useMemo(() => {
    const map = new Map<string, MachineAccountBinding[]>()
    for (const binding of bindings) {
      if (!binding.poolId) continue
      const list = map.get(binding.poolId) ?? []
      list.push(binding)
      map.set(binding.poolId, list)
    }
    return map
  }, [bindings])

  async function handleResetHealth(pool: AccountPool, member: AccountPoolMemberView) {
    const key = `${pool.id}:${member.accountId}`
    if (resettingKey) return
    setResettingKey(key)
    try {
      await api.resetAccountPoolMemberHealth(pool.id, member.accountId)
      toast.success(`已恢复「${member.name}」为健康状态。`)
      onPoolsChanged()
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setResettingKey(current => (current === key ? null : current))
    }
  }

  async function handleQuickUnbindSlot(pool: AccountPool, binding: MachineAccountBinding) {
    const key = `${pool.id}:${binding.machineId}:${binding.harnessId}`
    if (unbindingKey) return
    setUnbindingKey(key)
    try {
      await api.bindAccountPool({
        machineId: binding.machineId,
        harnessId: binding.harnessId,
        poolId: '',
        syncNow: false,
      })
      toast.success('已解除该设备槽位的账号池绑定。')
      onPoolsChanged()
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setUnbindingKey(current => (current === key ? null : current))
    }
  }

  async function confirmDeletePool() {
    if (!deleteTarget || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await api.deleteAccountPool(deleteTarget.id, deleteTarget.version)
      const deletedName = deleteTarget.name
      setDeleteTarget(null)
      toast.success(`已删除账号池「${deletedName}」。`)
      onPoolsChanged()
    } catch (caught) {
      setDeleteError(errorMessage(caught))
    } finally {
      setDeleteBusy(false)
    }
  }

  function renderLeaseHarnessName(machineId: string, harnessId: string) {
    const machine = machineById.get(machineId)
    const harness = machine?.harnesses.find(item => item.id === harnessId)
    return harness ? harnessLabel(harness, machine?.harnesses ?? []) : harnessId
  }

  return (
    <>
      {error ? (
        <Notice tone="error">
          {error}
          <Button variant="quiet" size="sm" disabled={loading} onClick={onRefresh}>重新载入</Button>
        </Notice>
      ) : null}

      {loading && pools.length === 0 ? (
        <p className="profile-help" role="status">正在加载账号池…</p>
      ) : pools.length === 0 && !error ? (
        <section className="account-empty-card">
          <h2>还没有配置账号池</h2>
          <p>
            将多个同厂商云端托管账号编入账号池，当节点无可用账号或运行中触发 429 配额耗尽时，自动无损切换健康账号并续跑当前对话。
          </p>
          <div className="account-empty-actions">
            <Button variant="primary" size="sm" onClick={() => setEditorModal({ mode: 'create' })}>
              <Plus size={14} />新建账号池
            </Button>
          </div>
        </section>
      ) : (
        <div className="account-list">
          {pools.map(pool => {
            const healthyCount = pool.members.filter(member => member.healthStatus === 'healthy').length
            const cooldownCount = pool.members.filter(member => member.healthStatus === 'cooldown').length
            const invalidCount = pool.members.filter(member => member.healthStatus === 'auth_invalid').length
            const boundSlots = bindingsByPoolId.get(pool.id) ?? []
            const boundClusters = (machines ?? []).filter(
              machine =>
                machine.kind === 'kubernetes_cluster' &&
                !machine.revoked &&
                machine.clusterConfig?.accountPoolIds?.[pool.provider] === pool.id,
            )

            return (
              <article className="account-card pool-card" key={pool.id} aria-label={`账号池 ${pool.name}`}>
                <div className="account-card-head">
                  <div className="account-card-identity">
                    <HarnessIcon harness={{ id: pool.provider }} size={20} />
                    <div className="account-card-text">
                      <div className="account-card-title-row">
                        <strong>{pool.name}</strong>
                        <span className="account-pill">{subscriptionProviderLabels[pool.provider]}</span>
                        <span className="account-pill account-pill-accent">{accountPoolStrategyLabels[pool.strategy]}</span>
                        <Tooltip
                          content={
                            pool.autoFailover
                              ? `运行中遇到配额耗尽或凭据失效时自动切换账号，默认冷却 ${pool.cooldownMinutes} 分钟`
                              : '关闭了运行期自动故障切换，仅用于按策略手动/预分配账号'
                          }
                        >
                          <span className={`account-pill ${pool.autoFailover ? 'account-pill-success' : ''}`}>
                            <Zap size={11} aria-hidden="true" />
                            {pool.autoFailover ? '自动换号已开启' : '仅手动分配'}
                          </span>
                        </Tooltip>
                      </div>

                      <div className="pool-summary-bar" aria-label="账号池状态统计">
                        <span className="pool-summary-item is-healthy">健康 {healthyCount}</span>
                        <span className="pool-summary-sep" aria-hidden="true">·</span>
                        <span className={`pool-summary-item${cooldownCount > 0 ? ' is-cooldown' : ''}`}>冷却中 {cooldownCount}</span>
                        <span className="pool-summary-sep" aria-hidden="true">·</span>
                        <span className={`pool-summary-item${invalidCount > 0 ? ' is-invalid' : ''}`}>异常 {invalidCount}</span>
                        <span className="pool-summary-sep" aria-hidden="true">·</span>
                        <span className="pool-summary-item">已绑定槽位 {boundSlots.length}</span>
                        {boundClusters.length > 0 ? (
                          <>
                            <span className="pool-summary-sep" aria-hidden="true">·</span>
                            <span className="pool-summary-item">已绑定集群 {boundClusters.length}</span>
                          </>
                        ) : null}
                      </div>

                      {pool.notes ? <p className="account-card-meta">{pool.notes}</p> : null}
                    </div>
                  </div>

                  <div className="account-card-actions">
                    <Button
                      variant="quiet"
                      size="sm"
                      disabled={busy}
                      onClick={() => setBindModalPool(pool)}
                    >
                      <Link2 size={14} />绑定设备槽位
                    </Button>
                    <Button
                      variant="quiet"
                      size="sm"
                      disabled={busy}
                      onClick={() => setEditorModal({ mode: 'edit', pool })}
                    >
                      编辑
                    </Button>
                    <Tooltip content="删除账号池">
                      <Button
                        variant="quiet"
                        className="icon-button"
                        aria-label={`删除账号池 ${pool.name}`}
                        disabled={busy}
                        onClick={() => {
                          setDeleteError(null)
                          setDeleteTarget(pool)
                        }}
                      >
                        <Trash2 size={15} />
                      </Button>
                    </Tooltip>
                  </div>
                </div>

                {pool.members.length > 0 ? (
                  <div className="pool-members-list" role="list" aria-label={`${pool.name} 成员列表`}>
                    {pool.members.map((member, index) => {
                      const resetKey = `${pool.id}:${member.accountId}`
                      const isResetting = resettingKey === resetKey
                      const showEmail = Boolean(member.email && !member.name.toLowerCase().includes(member.email.toLowerCase()))
                      return (
                        <div className="pool-member-row" role="listitem" key={member.accountId}>
                          <div className="pool-member-main">
                            <span className="pool-rank-badge">#{index + 1}</span>
                            <div className="pool-member-identity">
                              <div className="pool-member-title">
                                <strong>{member.name}</strong>
                                {showEmail ? <span className="pool-member-email">{member.email}</span> : null}
                                {member.plan ? <span className="account-pill account-pill-plan">{member.plan}</span> : null}

                                {member.healthStatus === 'healthy' ? (
                                  <span className="account-pill account-pill-success">
                                    <CheckCircle2 size={11} aria-hidden="true" />
                                    {accountHealthStatusLabels.healthy}
                                  </span>
                                ) : member.healthStatus === 'cooldown' ? (
                                  <Tooltip
                                    content={
                                      [
                                        member.cooldownUntil ? `预计恢复时间：${formatFullTime(member.cooldownUntil)}` : null,
                                        member.lastFailureError ? `最近原因：${member.lastFailureError}` : null,
                                      ].filter(Boolean).join('\n') || '该账号正处于配额冷却期'
                                    }
                                  >
                                    <span className="account-pill account-pill-warning">
                                      <Clock size={11} aria-hidden="true" />
                                      冷却中{member.cooldownUntil ? ` · ${formatCooldownRemaining(member.cooldownUntil)}后恢复` : ''}
                                    </span>
                                  </Tooltip>
                                ) : (
                                  <Tooltip
                                    content={member.lastFailureError || '上游返回认证失效，请重新登录/更新凭据或手动重置状态'}
                                  >
                                    <span className="account-pill account-pill-danger">
                                      <ShieldAlert size={11} aria-hidden="true" />
                                      {accountHealthStatusLabels.auth_invalid}
                                    </span>
                                  </Tooltip>
                                )}

                                {member.healthStatus === 'cooldown' ? (
                                  <Button
                                    variant="quiet"
                                    size="sm"
                                    className="pool-member-reset-btn"
                                    disabled={busy}
                                    onClick={() => void handleResetHealth(pool, member)}
                                  >
                                    {isResetting ? <LoaderCircle size={12} className="account-spin" aria-hidden="true" /> : <RefreshCw size={12} />}
                                    解除冷却
                                  </Button>
                                ) : member.healthStatus === 'auth_invalid' ? (
                                  <Button
                                    variant="quiet"
                                    size="sm"
                                    className="pool-member-reset-btn"
                                    disabled={busy}
                                    onClick={() => void handleResetHealth(pool, member)}
                                  >
                                    {isResetting ? <LoaderCircle size={12} className="account-spin" aria-hidden="true" /> : <RefreshCw size={12} />}
                                    重置状态
                                  </Button>
                                ) : null}

                                {!member.hasPayload ? (
                                  <Tooltip content="此账号目前缺少托管加密凭据，调度时会被跳过">
                                    <span className="account-pill account-pill-warning">
                                      <AlertTriangle size={11} aria-hidden="true" />无凭据
                                    </span>
                                  </Tooltip>
                                ) : null}
                              </div>

                              <MemberQuotaPills member={member} />

                              {member.activeBindings?.length ? (
                                <div className="pool-lease-strip" aria-label="活跃节点租约">
                                  {member.activeBindings.map(lease => {
                                    const hName = renderLeaseHarnessName(lease.machineId, lease.harnessId)
                                    return (
                                      <Tooltip
                                        key={`${lease.machineId}:${lease.harnessId}`}
                                        content={lease.busy ? '该节点当前正使用此账号执行活跃会话' : '该节点当前已同步此账号'}
                                      >
                                        <span className={`pool-lease-chip${lease.busy ? ' is-busy' : ''}`}>
                                          <span className={`pool-lease-dot${lease.busy ? ' is-busy' : ''}`} aria-hidden="true" />
                                          <Monitor size={11} aria-hidden="true" />
                                          <span>{lease.machineName} / {hName}</span>
                                        </span>
                                      </Tooltip>
                                    )
                                  })}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="profile-help">此账号池暂无成员，请点击「编辑」添加同厂商托管账号。</p>
                )}

                {boundSlots.length > 0 ? (
                  <div className="account-card-footer">
                    <div className="pool-bound-slots">
                      <span className="pool-bound-label">
                        <Layers size={12} aria-hidden="true" />已绑定设备槽位：
                      </span>
                      {boundSlots.map(binding => {
                        const machine = machineById.get(binding.machineId)
                        const hName = renderLeaseHarnessName(binding.machineId, binding.harnessId)
                        const slotLabel = `${machine?.name || binding.machineId} / ${hName}`
                        const unbindKey = `${pool.id}:${binding.machineId}:${binding.harnessId}`
                        return (
                          <span className="pool-bound-chip" key={bindingKey(binding.machineId, binding.harnessId)}>
                            <Monitor size={11} aria-hidden="true" />
                            <span>{slotLabel}</span>
                            <Tooltip content="解绑该设备槽位">
                              <button
                                type="button"
                                className="pool-bound-chip-remove"
                                aria-label={`解绑 ${slotLabel}`}
                                disabled={busy || unbindingKey === unbindKey}
                                onClick={() => void handleQuickUnbindSlot(pool, binding)}
                              >
                                <Unlink size={11} aria-hidden="true" />
                              </button>
                            </Tooltip>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      )}

      {editorModal ? (
        <AccountPoolEditorModal
          api={api}
          mode={editorModal.mode}
          pool={editorModal.mode === 'edit' ? editorModal.pool : undefined}
          cloudAccounts={cloudAccounts}
          onDirtyChange={setEditorDirty}
          onBusyChange={setEditorBusy}
          onSaved={message => {
            setEditorModal(null)
            toast.success(message)
            onPoolsChanged()
          }}
          onClose={() => setEditorModal(null)}
        />
      ) : null}

      {bindModalPool ? (
        <BindSlotPoolModal
          api={api}
          pool={bindModalPool}
          pools={pools}
          slots={slots}
          bindings={bindings}
          onBusyChange={setBindModalBusy}
          onCompleted={message => {
            setBindModalPool(null)
            toast.success(message)
            onPoolsChanged()
          }}
          onClose={() => setBindModalPool(null)}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除账号池？"
        description={
          deleteTarget
            ? `将删除账号池「${deleteTarget.name}」，并自动清理关联设备槽位与项目对该账号池的引用，不会删除任何云端托管账号或机器本地登录态。`
            : undefined
        }
        confirmLabel="删除"
        variant="danger"
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => {
          if (!deleteBusy) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
        onConfirm={confirmDeletePool}
      />
    </>
  )
}
