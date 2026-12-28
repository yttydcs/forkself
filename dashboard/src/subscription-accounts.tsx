import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  Layers,
  LoaderCircle,
  Menu,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { ApiError } from './api'
import type { PlatformApi } from './api'
import { AccountPoolsPanel, BindSlotPoolModal } from './account-pools-panel'
import {
  accountAuthLabel,
  accountSyncFailure,
  accountSyncTarget,
  bindingKey,
  defaultStrategyForVendor,
  harnessVendor,
  loginStatusLabels,
  storageModeLabels,
  syncStateLabels,
  syncStrategyLabels,
} from './account-sync-contract'
import type {
  AccountPool,
  MachineAccountBinding,
  MachineAccountState,
} from './account-sync-contract'
import {
  buildSubscriptionInput,
  CloudAccountModal,
  cloudDraftFromAccount,
  createEmptyCloudDraft,
  isCloudDraftDirty,
  PullAccountModal,
  PushAccountModal,
} from './account-sync-modals'
import type { PushModalContext } from './account-sync-modals'
import {
  isPluginAccountProvider,
  subscriptionProviderLabel,
  subscriptionProviders,
} from './device-resource-contract'
import type {
  SubscriptionAccount,
  SubscriptionInput,
  SubscriptionProvider,
} from './device-resource-contract'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { parseNativeAccountInspection } from './native-account-contract'
import type { NativeAccountQuota } from './native-account-contract'
import { SelectControl } from './select-control'
import { SectionRail } from './section-rail'
import { EnsureToastProvider, useToast } from './toast'
import type { Harness, Machine } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip, useFloatingPosition } from './ui'
import { errorMessage } from './use-platform'
import { useProfileEditor } from './use-profile-editor'
import './private-profiles.css'
import './account-sync.css'

type SubscriptionAccountsProps = {
  api: PlatformApi
  active: boolean
  navigation: ReactNode
  railCollapsed?: boolean
  onToggleRailCollapse?: () => void
  collapsedNavigation?: ReactNode
  machines?: readonly Machine[]
  nativeAccounts?: ReactNode
  onDirtyChange: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

type MachineSlot = {
  key: string
  machine: Machine
  harness: Harness
  vendor: SubscriptionProvider | ''
  cwd?: string
}

const emptySubscription: SubscriptionInput = {
  name: '',
  provider: 'codex',
  email: '',
  plan: '',
  notes: '',
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const shortDateFormat = new Intl.DateTimeFormat(undefined, {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const shortTimeOnlyFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
})
const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

function formatTime(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : dateFormat.format(parsed)
}

function formatCompactTime(value: string) {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  const now = new Date()
  if (parsed.toDateString() === now.toDateString()) {
    return shortTimeOnlyFormat.format(parsed)
  }
  return shortDateFormat.format(parsed)
}

function formatResetShort(value: string) {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  const diffMs = parsed.getTime() - Date.now()
  if (diffMs <= 0) return '即将重置'
  const totalMinutes = Math.ceil(diffMs / 60000)
  if (totalMinutes < 60) return `${totalMinutes} 分钟后重置`
  const totalHours = Math.floor(totalMinutes / 60)
  const remMinutes = totalMinutes % 60
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours}h ${remMinutes}m 后重置` : `${totalHours} 小时后重置`
  }
  const days = Math.floor(totalHours / 24)
  return `${days} 天后 · ${shortDateFormat.format(parsed)}`
}

function formatPercent(value: number) {
  return value > 0 && value < 0.1 ? '<0.1' : percentFormat.format(value)
}

function quotaWindowLabel(minutes: number) {
  if (minutes === 10080) return '每周限额'
  if (minutes === 300) return '5 小时限额'
  if (minutes % 1440 === 0) return `${minutes / 1440} 天窗口`
  if (minutes % 60 === 0) return `${minutes / 60} 小时窗口`
  return `${minutes} 分钟窗口`
}

function quotaToneClass(remaining: number) {
  if (remaining < 20) return 'is-low'
  if (remaining < 50) return 'is-mid'
  return 'is-high'
}

function authTypeDisplay(value: string) {
  const key = value.toLowerCase()
  if (key === 'chatgpt') return 'ChatGPT 订阅'
  if (key === 'oauth' || key === 'qwen-oauth') return 'OAuth 订阅'
  if (key === 'apikey' || key === 'api_key' || key === 'api-key') return 'API Key'
  if (key === 'multi_provider') return '多 Provider'
  if (key === 'pat') return 'GitHub PAT'
  if (key === 'adc') return 'GCP ADC'
  return value
}

function validRoot(root: string) {
  return root.length <= 4096 && !root.includes('\0') && !root.includes('\r') && !root.includes('\n') && /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(root)
}

function quotaDisplayName(quota: NativeAccountQuota) {
  if (quota.name) return quota.name
  const raw = quota.id.toLowerCase()
  const suffix = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw
  if (suffix === 'primary') return '主额度'
  if (suffix === 'secondary') return '次额度'
  return suffix || quota.id
}

function formatPlanLabel(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.length <= 16 && /^[a-z]+$/.test(trimmed)
    ? trimmed[0].toUpperCase() + trimmed.slice(1)
    : trimmed
}

function MetaRow({ items }: { items: readonly (string | false | null | undefined)[] }) {
  const visible = items.filter((item): item is string => Boolean(item))
  if (!visible.length) return null
  return (
    <p className="account-card-meta">
      {visible.map((item, index) => (
        <span className="account-meta-item" key={index}>{item}</span>
      ))}
    </p>
  )
}

function BindingStatusTooltip({
  bindings,
  machineById,
}: {
  bindings: readonly MachineAccountBinding[]
  machineById: ReadonlyMap<string, Machine>
}) {
  const tooltipId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const open = (hovered || focused) && !dismissed
  const { host, position, prepareHost } = useFloatingPosition({
    open,
    triggerRef,
    popupRef,
    wrapperRef,
    align: 'start',
    preferredSide: 'above',
    onClose: () => setDismissed(true),
  })

  const hasWarning = bindings.some(item => item.syncState !== 'synced')
  const count = bindings.length
  const summaryLabel = count === 0 ? '尚未下发到任何机器' : `已分发到 ${count} 台机器`

  function show() {
    setDismissed(false)
    prepareHost()
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation()
      setDismissed(true)
    }
  }

  return (
    <span
      ref={wrapperRef}
      className="account-binding-tooltip-host"
      onMouseEnter={() => { show(); setHovered(true) }}
      onMouseLeave={() => { setHovered(false); setDismissed(false) }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`account-binding-trigger${count === 0 ? ' is-empty' : hasWarning ? ' is-warning' : ' is-synced'}`}
        aria-label={summaryLabel}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={() => { show(); setFocused(true) }}
        onBlur={() => { setFocused(false); setDismissed(false) }}
        onKeyDown={onKeyDown}
      >
        <Monitor size={13} aria-hidden="true" />
        <span>{count}</span>
        {count > 0 ? (
          <span
            className={`account-binding-dot ${hasWarning ? 'account-binding-dot-warning' : 'account-binding-dot-synced'}`}
            aria-hidden="true"
          />
        ) : null}
      </button>
      {open && host ? createPortal(
        <div
          ref={popupRef}
          id={tooltipId}
          role="tooltip"
          className="account-binding-tooltip"
          data-placement={position?.side}
          style={{
            position: 'fixed',
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          <div className="account-binding-tooltip-title">
            {count === 0 ? '尚未下发到任何机器' : `已分发机器（${count}）`}
          </div>
          {count > 0 ? (
            <ul className="account-binding-tooltip-list">
              {bindings.map(item => {
                const machine = machineById.get(item.machineId)
                const harness = machine?.harnesses.find(h => h.id === item.harnessId)
                const dotClass = item.syncState === 'synced'
                  ? 'account-binding-dot account-binding-dot-synced'
                  : 'account-binding-dot account-binding-dot-warning'
                return (
                  <li className="account-binding-tooltip-row" key={bindingKey(item.machineId, item.harnessId)}>
                    <span className={dotClass} aria-hidden="true" />
                    <span className="account-binding-tooltip-name">
                      {machine?.name || item.machineId}
                      {harness ? ` · ${harnessLabel(harness, machine?.harnesses ?? [])}` : ''}
                    </span>
                    <span className="account-binding-tooltip-state">{syncStateLabels[item.syncState]}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="account-binding-tooltip-empty">点击右上角「下发到机器」即可同步到在线设备。</p>
          )}
        </div>,
        host,
      ) : null}
    </span>
  )
}

function QuotaBars({ quotas, labelPrefix }: { quotas: readonly NativeAccountQuota[]; labelPrefix: string }) {
  if (!quotas.length) return null
  const groups: { name: string; items: NativeAccountQuota[] }[] = []
  const byName = new Map<string, NativeAccountQuota[]>()
  for (const quota of quotas) {
    const name = quotaDisplayName(quota)
    const bucket = byName.get(name)
    if (bucket) {
      bucket.push(quota)
    } else {
      const created = [quota]
      byName.set(name, created)
      groups.push({ name, items: created })
    }
  }
  const useGroupedLayout = groups.length > 1 && groups.some(group => group.items.length > 1)

  if (useGroupedLayout) {
    return (
      <div className="account-quota-groups">
        {groups.map(group => (
          <div className="account-quota-group" key={group.name}>
            <div className="account-quota-group-title">{group.name}</div>
            <div className="account-quota-group-list">
              {group.items.map(quota => {
                const remaining = Math.max(0, Math.min(100, 100 - quota.usedPercent))
                const windowLabel = quotaWindowLabel(quota.windowMinutes)
                const tone = quotaToneClass(remaining)
                return (
                  <div className="account-quota-item" key={quota.id}>
                    <div className="account-quota-head">
                      <span className="account-quota-label">{windowLabel}</span>
                      <span className="account-quota-right">
                        <Tooltip content={`重置于 ${formatTime(quota.resetsAt)}`}>
                          <time className="account-quota-reset-inline" dateTime={quota.resetsAt}>
                            {formatResetShort(quota.resetsAt)}
                          </time>
                        </Tooltip>
                        <strong className={`account-quota-pct ${tone}`}>剩余 {formatPercent(remaining)}%</strong>
                      </span>
                    </div>
                    <div
                      className="account-quota-bar"
                      role="meter"
                      aria-label={`${labelPrefix} ${group.name} ${windowLabel} 剩余额度`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={remaining}
                    >
                      <span className={tone} style={{ width: `${remaining}%` }} />
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="account-quotas">
      {quotas.map(quota => {
        const remaining = Math.max(0, Math.min(100, 100 - quota.usedPercent))
        const windowLabel = quotaWindowLabel(quota.windowMinutes)
        const displayName = quotaDisplayName(quota)
        const tone = quotaToneClass(remaining)
        return (
          <div className="account-quota-item" key={quota.id}>
            <div className="account-quota-head">
              <span className="account-quota-label">{displayName} · {windowLabel}</span>
              <span className="account-quota-right">
                <Tooltip content={`重置于 ${formatTime(quota.resetsAt)}`}>
                  <time className="account-quota-reset-inline" dateTime={quota.resetsAt}>
                    {formatResetShort(quota.resetsAt)}
                  </time>
                </Tooltip>
                <strong className={`account-quota-pct ${tone}`}>剩余 {formatPercent(remaining)}%</strong>
              </span>
            </div>
            <div
              className="account-quota-bar"
              role="meter"
              aria-label={`${labelPrefix} ${displayName} 剩余额度`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={remaining}
            >
              <span className={tone} style={{ width: `${remaining}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function SubscriptionAccounts(props: SubscriptionAccountsProps) {
  return (
    <EnsureToastProvider>
      <SubscriptionAccountsContent {...props} />
    </EnsureToastProvider>
  )
}

function SubscriptionAccountsContent({
  api,
  active,
  navigation,
  railCollapsed,
  onToggleRailCollapse,
  collapsedNavigation,
  machines = [],
  onDirtyChange,
  onBusyChange,
}: SubscriptionAccountsProps) {
  const toast = useToast()
  const identity = api.identityKey
  const identityRef = useRef(identity)
  identityRef.current = identity

  const [tab, setTab] = useState<'cloud' | 'pools' | 'machines'>('cloud')
  const [filter, setFilter] = useState('')
  const [providerFilter, setProviderFilter] = useState('')
  const [credentialFilter, setCredentialFilter] = useState<'' | 'managed' | 'metadata'>('')
  const [machineFilter, setMachineFilter] = useState('')
  const [machineGroupBy, setMachineGroupBy] = useState<'machine' | 'agent'>('machine')

  const [modal, setModal] = useState<{ mode: 'create' } | { mode: 'edit'; id: string } | null>(null)
  const [draft, setDraft] = useState(() => createEmptyCloudDraft())
  const [initialDraft, setInitialDraft] = useState(() => createEmptyCloudDraft())
  const [discardModalOpen, setDiscardModalOpen] = useState(false)
  const [reloadDiscardOpen, setReloadDiscardOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<SubscriptionAccount | null>(null)
  const [pullTarget, setPullTarget] = useState<MachineSlot | null>(null)
  const [pushContext, setPushContext] = useState<PushModalContext | null>(null)
  const [bindSlotTarget, setBindSlotTarget] = useState<MachineSlot | null>(null)
  const [localAction, setLocalAction] = useState<{ type: 'rollback'; slot: MachineSlot; backupId: string } | { type: 'clear'; slot: MachineSlot } | null>(null)
  const [localBusy, setLocalBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const [pools, setPools] = useState<AccountPool[]>([])
  const [poolsLoading, setPoolsLoading] = useState(false)
  const [poolsError, setPoolsError] = useState<string | null>(null)
  const [poolDirty, setPoolDirty] = useState(false)
  const [poolBusy, setPoolBusy] = useState(false)
  const [slotBindBusy, setSlotBindBusy] = useState(false)
  const [poolCreateNonce, setPoolCreateNonce] = useState(0)

  const [listError, setListError] = useState<string | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState(false)

  const [bindings, setBindings] = useState<MachineAccountBinding[]>([])
  const [bindingsLoading, setBindingsLoading] = useState(false)
  const [bindingsError, setBindingsError] = useState<string | null>(null)
  const bindingsRequest = useRef(0)
  const [localStates, setLocalStates] = useState<Record<string, MachineAccountState>>({})
  const [probingKeys, setProbingKeys] = useState<Record<string, boolean>>({})
  const [cloudQuotaProbing, setCloudQuotaProbing] = useState<Record<string, boolean>>({})
  const [probeErrors, setProbeErrors] = useState<Record<string, string>>({})
  const probeControllers = useRef(new Map<string, AbortController>())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const controllers = probeControllers.current
    return () => {
      mounted.current = false
      for (const controller of controllers.values()) controller.abort()
      controllers.clear()
    }
  }, [])

  useEffect(() => { if (!active) setDrawer(false) }, [active])
  useEffect(() => {
    setModal(null)
    setDraft(createEmptyCloudDraft())
    setInitialDraft(createEmptyCloudDraft())
    setDiscardModalOpen(false)
    setReloadDiscardOpen(false)
    setDeleteTarget(null)
    setPullTarget(null)
    setPushContext(null)
    setBindSlotTarget(null)
    setLocalAction(null)
    setLocalError(null)
    setListError(null)
    setModalError(null)
    setDeleteError(null)
    bindingsRequest.current++
    setBindings([])
    setBindingsLoading(false)
    setBindingsError(null)
    setPools([])
    setPoolsError(null)
    setPoolDirty(false)
    setPoolBusy(false)
    setSlotBindBusy(false)
    setLocalStates({})
    setProbingKeys({})
    setCloudQuotaProbing({})
    setProbeErrors({})
    setDrawer(false)
    for (const controller of probeControllers.current.values()) controller.abort()
    probeControllers.current.clear()
  }, [identity])

  const ownedMachines = useMemo(
    () => machines.filter(machine => api.currentUser && machine.ownerId === api.currentUser.id && !machine.revoked),
    [api.currentUser, machines],
  )

  const slots = useMemo<MachineSlot[]>(
    () => ownedMachines.flatMap(machine =>
      machine.harnesses
        .filter(harness => !harness.pluginVersion || (harness.available && machine.accountSync && Boolean(harnessVendor(harness))))
        .filter(harness => harness.available || bindings.some(b => b.machineId === machine.id && b.harnessId === harness.id && (Boolean(b.cloudAccountId) || b.lastObserved?.status === 'authenticated')))
        .map(harness => ({
          key: bindingKey(machine.id, harness.id),
          machine,
          harness,
          vendor: harnessVendor(harness),
          cwd: machine.roots.find(validRoot),
        })),
    ),
    [bindings, ownedMachines],
  )

  const loadBindings = useCallback(async (signal?: AbortSignal) => {
    if (api.hasLegacyCredential || !api.currentUser) return
    // Probing several machines can trigger overlapping refreshes.
    const request = ++bindingsRequest.current
    const current = () => request === bindingsRequest.current && !signal?.aborted && mounted.current && api.identityKey === identityRef.current
    setBindingsLoading(true)
    setBindingsError(null)
    try {
      const result = await api.accountSyncBindings(signal)
      if (current()) setBindings(result)
    } catch (caught) {
      if (current()) setBindingsError(errorMessage(caught))
    } finally {
      if (current()) setBindingsLoading(false)
    }
  }, [api])

  const loadPools = useCallback(async (signal?: AbortSignal) => {
    if (api.hasLegacyCredential || !api.currentUser) return
    setPoolsLoading(true)
    setPoolsError(null)
    try {
      const result = await api.accountPools(signal)
      if (!signal?.aborted && mounted.current && api.identityKey === identityRef.current) {
        setPools(result.accountPools)
      }
    } catch (caught) {
      if (!signal?.aborted && mounted.current && api.identityKey === identityRef.current) {
        setPoolsError(errorMessage(caught))
      }
    } finally {
      if (!signal?.aborted && mounted.current && api.identityKey === identityRef.current) {
        setPoolsLoading(false)
      }
    }
  }, [api])

  const hasSyncCapableMachine = useMemo(
    () => ownedMachines.some(machine => machine.accountSync),
    [ownedMachines],
  )

  useEffect(() => {
    if (!active || api.hasLegacyCredential || !api.currentUser) return
    const controller = new AbortController()
    void loadPools(controller.signal)
    return () => controller.abort()
  }, [active, api.currentUser, api.hasLegacyCredential, identity, loadPools])

  useEffect(() => {
    if (!active || api.hasLegacyCredential || !api.currentUser) return
    if (ownedMachines.length === 0 && tab !== 'machines' && tab !== 'pools') return
    if (!hasSyncCapableMachine && ownedMachines.length === 0) return
    const controller = new AbortController()
    void loadBindings(controller.signal)
    return () => controller.abort()
  }, [active, api.currentUser, api.hasLegacyCredential, hasSyncCapableMachine, identity, loadBindings, ownedMachines.length, tab])

  const adapter = useMemo(() => ({
    empty: emptySubscription,
    list: async (signal: AbortSignal) => {
      try {
        const result = await api.subscriptionAccounts(signal)
        if (!signal.aborted && api.identityKey === identityRef.current) setListError(null)
        return result
      } catch (caught) {
        if (!signal.aborted && api.identityKey === identityRef.current) setListError(errorMessage(caught))
        throw caught
      }
    },
    detail: async (id: string, signal: AbortSignal) => {
      try {
        const result = await api.subscriptionAccount(id, signal)
        if (!signal.aborted && api.identityKey === identityRef.current) {
          setModalError(null)
          const loaded = cloudDraftFromAccount(result)
          setDraft(loaded)
          setInitialDraft(loaded)
        }
        return result
      } catch (caught) {
        if (!signal.aborted && api.identityKey === identityRef.current) setModalError(errorMessage(caught))
        throw caught
      }
    },
    draft: (entry: SubscriptionAccount & { notes: string }): SubscriptionInput => ({
      name: entry.name,
      provider: entry.provider,
      email: entry.email,
      plan: entry.plan,
      notes: entry.notes,
    }),
    save: async (input: SubscriptionInput, id: string | null, version: number | null, signal: AbortSignal) => {
      try {
        const result = id
          ? await api.updateSubscriptionAccount(id, { ...input, expectedVersion: version! }, signal)
          : await api.createSubscriptionAccount(input, signal)
        if (!signal.aborted && api.identityKey === identityRef.current) setModalError(null)
        return result
      } catch (caught) {
        if (!signal.aborted && api.identityKey === identityRef.current) setModalError(errorMessage(caught))
        throw caught
      }
    },
    remove: async (id: string, version: number, signal: AbortSignal) => {
      try {
        await api.deleteSubscriptionAccount(id, version, signal)
        if (!signal.aborted && api.identityKey === identityRef.current) setDeleteError(null)
      } catch (caught) {
        if (!signal.aborted && api.identityKey === identityRef.current) setDeleteError(errorMessage(caught))
        throw caught
      }
    },
  }), [api])

  const editor = useProfileEditor(api, adapter, active)
  const modalDirty = Boolean(modal) && isCloudDraftDirty(draft, initialDraft)
  const busy = editor.busy || localBusy || poolBusy || slotBindBusy
  const dirty = modalDirty || poolDirty

  useEffect(() => { onDirtyChange(dirty || busy) }, [dirty, busy, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])
  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const slotByKey = useMemo(
    () => new Map(slots.map(slot => [slot.key, slot])),
    [slots],
  )
  // A reinstalled plugin can keep the same Harness ID while changing its credential store.
  const currentBindings = useMemo(() => bindings.filter(item => {
    const vendor = slotByKey.get(bindingKey(item.machineId, item.harnessId))?.vendor
    return item.vendor === vendor || (!isPluginAccountProvider(vendor) && !isPluginAccountProvider(item.vendor))
  }), [bindings, slotByKey])
  const bindingByKey = useMemo(
    () => new Map(currentBindings.map(item => [bindingKey(item.machineId, item.harnessId), item])),
    [currentBindings],
  )
  const observedByKey = useMemo(() => {
    const map = new Map<string, MachineAccountState>()
    for (const slot of slots) {
      const local = localStates[slot.key]
      const bound = bindingByKey.get(slot.key)?.lastObserved
      if (slot.harness.pluginVersion) {
        if (bound?.vendor === slot.vendor) map.set(slot.key, bound)
        if (local?.vendor === slot.vendor && (!bound || Date.parse(local.checkedAt) > Date.parse(bound.checkedAt))) map.set(slot.key, local)
      } else {
        const state = local && !isPluginAccountProvider(local.vendor) ? local : bound
        if (state && !isPluginAccountProvider(state.vendor)) map.set(slot.key, state)
      }
    }
    return map
  }, [slots, localStates, bindingByKey])
  const accountById = useMemo(
    () => new Map(editor.entries.map(item => [item.id, item])),
    [editor.entries],
  )
  const machineById = useMemo(
    () => new Map(ownedMachines.map(item => [item.id, item])),
    [ownedMachines],
  )
  const poolById = useMemo(
    () => new Map(pools.map(item => [item.id, item])),
    [pools],
  )
  const bindingsByAccount = useMemo(() => {
    const map = new Map<string, MachineAccountBinding[]>()
    for (const binding of currentBindings) {
      if (!binding.cloudAccountId) continue
      const list = map.get(binding.cloudAccountId) ?? []
      list.push(binding)
      map.set(binding.cloudAccountId, list)
    }
    return map
  }, [currentBindings])

  const providerOptions = useMemo(() => {
    const providers = new Set<SubscriptionProvider>(subscriptionProviders)
    for (const entry of editor.entries) providers.add(entry.provider)
    for (const slot of slots) if (slot.vendor) providers.add(slot.vendor)
    return [
      { value: '', label: '全部 Agent' },
      ...[...providers].map(value => ({
        value,
        label: subscriptionProviderLabel(value),
        icon: <HarnessIcon harness={{ id: value }} size={15} />,
      })),
    ]
  }, [editor.entries, slots])

  const query = filter.trim().toLowerCase()
  const hasCloudFilter = Boolean(query || providerFilter || credentialFilter)
  const visibleCloud = useMemo(() => editor.entries.filter(entry => {
    if (providerFilter && entry.provider !== providerFilter) return false
    if (credentialFilter === 'managed' && !entry.hasPayload) return false
    if (credentialFilter === 'metadata' && entry.hasPayload) return false
    if (!query) return true
    const haystack = [
      entry.name,
      entry.email ?? '',
      entry.plan ?? '',
      entry.pool ?? '',
      ...(entry.tags ?? []),
      ...(entry.subProviders ?? []),
      subscriptionProviderLabel(entry.provider),
    ].join(' ').toLowerCase()
    return haystack.includes(query)
  }), [credentialFilter, editor.entries, providerFilter, query])

  const visibleSlots = useMemo(() => slots.filter(slot => {
    if (machineFilter && slot.machine.id !== machineFilter) return false
    if (providerFilter && slot.vendor !== providerFilter) return false
    if (!query) return true
    const binding = bindingByKey.get(slot.key)
    const state = observedByKey.get(slot.key)
    const linked = binding?.cloudAccountId ? accountById.get(binding.cloudAccountId) : undefined
    const haystack = [
      slot.machine.name,
      harnessLabel(slot.harness, slot.machine.harnesses),
      slot.vendor ? subscriptionProviderLabel(slot.vendor) : '',
      state?.email ?? '',
      state?.plan ?? '',
      linked?.name ?? '',
    ].join(' ').toLowerCase()
    return haystack.includes(query)
  }), [accountById, bindingByKey, observedByKey, machineFilter, providerFilter, query, slots])

  const groupedByMachine = useMemo(() => {
    const groups = new Map<string, { machine: Machine; slots: MachineSlot[] }>()
    for (const slot of visibleSlots) {
      const existing = groups.get(slot.machine.id)
      if (existing) existing.slots.push(slot)
      else groups.set(slot.machine.id, { machine: slot.machine, slots: [slot] })
    }
    return [...groups.values()]
  }, [visibleSlots])

  const groupedByAgent = useMemo(() => {
    const groups = new Map<string, { vendor: SubscriptionProvider | ''; title: string; slots: MachineSlot[] }>()
    for (const slot of visibleSlots) {
      const key = slot.vendor || slot.harness.id
      const title = slot.vendor ? subscriptionProviderLabel(slot.vendor) : harnessLabel(slot.harness, slot.machine.harnesses)
      const existing = groups.get(key)
      if (existing) existing.slots.push(slot)
      else groups.set(key, { vendor: slot.vendor, title, slots: [slot] })
    }
    return [...groups.values()]
  }, [visibleSlots])

  function openCreate() {
    if (busy) return
    editor.clearSelection()
    const fresh = createEmptyCloudDraft()
    setDraft(fresh)
    setInitialDraft(fresh)
    setModalError(null)
    setDiscardModalOpen(false)
    setModal({ mode: 'create' })
  }

  function openEdit(account: SubscriptionAccount) {
    if (busy || isPluginAccountProvider(account.provider)) return
    const preview = cloudDraftFromAccount({ ...account, notes: '' })
    setDraft(preview)
    setInitialDraft(preview)
    setModalError(null)
    setDiscardModalOpen(false)
    editor.select(account.id, true)
    setModal({ mode: 'edit', id: account.id })
  }

  function requestCloseModal() {
    if (busy) return
    if (modalDirty) {
      setDiscardModalOpen(true)
      return
    }
    setModal(null)
    setModalError(null)
    editor.clearSelection()
  }

  function confirmDiscardModal() {
    setDiscardModalOpen(false)
    setReloadDiscardOpen(false)
    setModal(null)
    setModalError(null)
    editor.clearSelection()
  }

  function requestReloadEdit() {
    if (busy || modal?.mode !== 'edit') return
    if (modalDirty) {
      setReloadDiscardOpen(true)
      return
    }
    setModalError(null)
    editor.reload()
  }

  function confirmReloadEdit() {
    setReloadDiscardOpen(false)
    setModalError(null)
    if (modal?.mode === 'edit') {
      editor.select(modal.id, true)
    } else {
      editor.discardPending()
    }
  }

  async function handleSaveCloud() {
    if (busy || !modal) return
    if (!api.accountVerified) {
      setModalError('当前账户状态尚未确认，请确认登录后再试。')
      return
    }
    if (modal.mode === 'edit' && editor.version === null) {
      setModalError('尚未获取到最新资源版本，请重新载入后重试。')
      return
    }
    let payload: SubscriptionInput
    try {
      payload = buildSubscriptionInput(draft)
    } catch (caught) {
      setModalError(errorMessage(caught))
      return
    }
    setModalError(null)
    const isCreate = modal.mode === 'create'
    const ok = await editor.save(payload)
    if (ok) {
      setModal(null)
      setModalError(null)
      editor.clearSelection()
      editor.setNotice(null)
      toast.success(isCreate ? '已添加云端账号。' : '已保存云端账号。')
      if (ownedMachines.length > 0) void loadBindings()
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || busy) return
    if (!api.accountVerified) {
      setDeleteError('当前账户状态尚未确认，请确认登录后再试。')
      return
    }
    const target = deleteTarget
    setDeleteError(null)
    const ok = await editor.removeEntry(target.id, target.version)
    if (ok) {
      setDeleteTarget(null)
      setDeleteError(null)
      if (modal?.mode === 'edit' && modal.id === target.id) {
        setModal(null)
        setModalError(null)
      }
      editor.setNotice(null)
      toast.success('已删除云端账号。')
      if (ownedMachines.length > 0) void loadBindings()
    } else {
      editor.setError(null)
    }
  }

  async function probeSlot(slot: MachineSlot, options?: { notifyQuota?: boolean }) {
    if (!slot.machine.online || probingKeys[slot.key]) return
    const controller = new AbortController()
    probeControllers.current.set(slot.key, controller)
    setProbingKeys(current => ({ ...current, [slot.key]: true }))
    setProbeErrors(current => {
      if (!(slot.key in current)) return current
      const next = { ...current }
      delete next[slot.key]
      return next
    })
    try {
      if (slot.machine.accountSync) {
        const op = await api.accountSyncInspect(accountSyncTarget(slot.machine.id, slot.harness), controller.signal)
        const finished = await api.waitAccountSyncOperation(op, { signal: controller.signal })
        if (controller.signal.aborted || !mounted.current || api.identityKey !== identityRef.current) return
        if (finished.status !== 'succeeded') {
          throw new Error(accountSyncFailure(finished, '探测设备账号失败。'))
        }
        const observed = finished.result?.state
        if (observed) {
          setLocalStates(current => ({ ...current, [slot.key]: observed }))
        }
        void loadBindings()
        if (observed?.quotaStatus === 'available' || bindingByKey.get(slot.key)?.cloudAccountId) {
          editor.refresh()
        }
        if (options?.notifyQuota) {
          if (observed?.quotaStatus === 'available' && observed.quotas.length > 0) {
            toast.success('已刷新账号额度。')
          } else {
            toast.info(observed?.warnings?.[0] || '已探测账号状态，暂未获取到实时额度。')
          }
        }
      } else if (slot.harness.protocol === 'codex-app-server' && slot.cwd && slot.harness.available) {
        // Legacy fallback for older Nodes that do not yet advertise accountSync.
        const result = await api.inspectAndWait(slot.machine.id, slot.harness.id, { kind: 'account', cwd: slot.cwd }, { signal: controller.signal })
        if (controller.signal.aborted || !mounted.current || api.identityKey !== identityRef.current) return
        const native = parseNativeAccountInspection(result)
        if (!native) throw new Error('设备未返回原生账号信息。')
        const converted: MachineAccountState = {
          vendor: 'codex',
          status: native.status,
          authKind: native.authType === 'apiKey' ? 'api_key' : native.authType === 'chatgpt' ? 'oauth_session' : undefined,
          authType: native.authType,
          storageMode: 'unknown',
          email: native.email,
          plan: native.plan,
          quotaStatus: native.quotaStatus,
          quotas: native.quotas,
          capabilities: {
            vendor: 'codex',
            strategy: 'file_replace',
            canInspect: true,
            canInspectQuota: true,
            canPull: false,
            canPush: false,
            pushModes: [],
            pullBlockedReason: '请更新设备端 Node 以支持拉取和下发账号。',
            pushBlockedReason: '请更新设备端 Node 以支持拉取和下发账号。',
          },
          warnings: result.warnings,
          checkedAt: native.checkedAt,
        }
        setLocalStates(current => ({ ...current, [slot.key]: converted }))
      } else {
        throw new Error('当前设备端版本较旧，更新 Node 后即可探测并同步此 Agent 账号。')
      }
    } catch (caught) {
      if (!controller.signal.aborted && mounted.current && api.identityKey === identityRef.current) {
        const message = errorMessage(caught)
        setProbeErrors(current => ({ ...current, [slot.key]: message }))
        if (options?.notifyQuota) {
          toast.error(message)
        }
      }
    } finally {
      if (probeControllers.current.get(slot.key) === controller) {
        probeControllers.current.delete(slot.key)
      }
      if (mounted.current && api.identityKey === identityRef.current) {
        setProbingKeys(current => {
          const next = { ...current }
          delete next[slot.key]
          return next
        })
      }
    }
  }

  function supportsCloudQuotaRefresh(entry: SubscriptionAccount) {
    return Boolean(entry.hasPayload && entry.authKind === 'oauth_session' && (entry.provider === 'antigravity' || entry.provider === 'codex'))
  }

  function findBoundQuotaSlot(entry: SubscriptionAccount): MachineSlot | undefined {
    const bound = bindingsByAccount.get(entry.id) ?? []
    return bound
      .map(item => ({ item, slot: slotByKey.get(bindingKey(item.machineId, item.harnessId)) }))
      .find(({ item, slot }) => Boolean(
        slot && slot.machine.online && slot.machine.accountSync && (
          item.lastObserved?.capabilities.canInspectQuota ||
          entry.provider === 'codex' ||
          entry.provider === 'antigravity'
        ),
      ))?.slot
  }

  async function refreshCloudAccountQuota(entry: SubscriptionAccount, options?: { silent?: boolean }) {
    if (cloudQuotaProbing[entry.id]) return
    const fallbackSlot = findBoundQuotaSlot(entry)
    setCloudQuotaProbing(current => ({ ...current, [entry.id]: true }))
    try {
      await api.refreshSubscriptionAccountQuota(entry.id)
      if (!mounted.current || api.identityKey !== identityRef.current) return
      editor.refresh()
      if (!options?.silent) {
        toast.success(`已刷新「${entry.name}」的云端额度。`)
      }
    } catch (caught) {
      if (!mounted.current || api.identityKey !== identityRef.current) return
      if (caught instanceof ApiError && caught.code === 'QUOTA_TOKEN_REFRESH_REQUIRED' && fallbackSlot) {
        await probeSlot(fallbackSlot, { notifyQuota: !options?.silent })
        return
      }
      if (!options?.silent) {
        toast.error(errorMessage(caught))
      }
    } finally {
      if (mounted.current && api.identityKey === identityRef.current) {
        setCloudQuotaProbing(current => {
          const next = { ...current }
          delete next[entry.id]
          return next
        })
      }
    }
  }

  function probeAll(targetSlots: readonly MachineSlot[]) {
    for (const slot of targetSlots) {
      if (slot.machine.online && (slot.machine.accountSync || (slot.harness.protocol === 'codex-app-server' && slot.harness.available && slot.cwd))) {
        void probeSlot(slot)
      }
    }
  }

  async function confirmLocalAction() {
    if (!localAction || localBusy) return
    setLocalBusy(true)
    setLocalError(null)
    try {
      const { slot } = localAction
      const target = accountSyncTarget(slot.machine.id, slot.harness)
      const op = localAction.type === 'clear'
        ? (await api.accountSyncClear(target)).operation
        : await api.accountSyncRollback({ ...target, backupId: localAction.backupId })
      if (!op) throw new Error('未收到设备清理任务，请刷新账号状态。')
      const finished = await api.waitAccountSyncOperation(op)
      if (finished.status !== 'succeeded') {
        throw new Error(accountSyncFailure(finished, localAction.type === 'clear' ? '清理失败。' : '回滚失败。'))
      }
      setLocalStates(current => {
        const next = { ...current }
        if (finished.result?.state) next[slot.key] = finished.result.state
        else delete next[slot.key]
        return next
      })
      setLocalAction(null)
      toast.success(localAction.type === 'clear' ? '已清理本地凭据并解除关联，云端账号已保留。' : '已恢复该设备上次下发前的本地账号凭据。')
      void loadBindings()
    } catch (caught) {
      setLocalError(errorMessage(caught))
    } finally {
      setLocalBusy(false)
    }
  }

  function refreshAllData() {
    editor.refresh()
    if (ownedMachines.length > 0) void loadBindings()
    void loadPools()
  }

  function renderMachineSlotRow(slot: MachineSlot, showMachineName: boolean) {
    const binding = bindingByKey.get(slot.key)
    const state = observedByKey.get(slot.key)
    const linkedCloud = binding?.cloudAccountId ? accountById.get(binding.cloudAccountId) : undefined
    const boundPool = binding?.poolId ? poolById.get(binding.poolId) : undefined
    const compatiblePools = slot.vendor ? pools.filter(pool => pool.provider === slot.vendor) : []
    const isProbing = Boolean(probingKeys[slot.key])
    const probeError = probeErrors[slot.key]
    const displayHarness = harnessLabel(slot.harness, slot.machine.harnesses)
    const rowTitle = showMachineName ? `${slot.machine.name} · ${displayHarness}` : displayHarness
    const strategy = state?.capabilities.strategy ?? defaultStrategyForVendor(slot.vendor)
    const canProbe = slot.machine.online && (slot.machine.accountSync || (slot.harness.protocol === 'codex-app-server' && slot.harness.available && Boolean(slot.cwd)))
    const bindingUnknown = slot.machine.accountSync && (bindingsLoading || bindingsError !== null)
    const pullWarning = bindingUnknown
      ? bindingsLoading ? '正在读取同步关系' : '同步关系未知，请重试后再拉取'
      : binding?.cloudAccountId && !linkedCloud ? '找不到关联的云端账号，请刷新订阅账号' : undefined
    const canPull = Boolean(slot.machine.online && slot.machine.accountSync && state?.capabilities.canPull && !pullWarning)
    const canPush = Boolean(slot.machine.online && slot.machine.accountSync && (state ? state.capabilities.canPush : Boolean(slot.vendor)))
    const hasEnvOverride = Boolean(state?.envOverrides?.length)

    let statusBadgeText = '尚未探测'
    let statusBadgeClass = 'account-pill'
    if (!slot.machine.online) {
      statusBadgeText = '设备离线'
    } else if (isProbing) {
      statusBadgeText = '探测中…'
    } else if (state) {
      if (state.storageMode === 'keyring' && !state.capabilities.canPull) {
        statusBadgeText = '受钥匙串保护'
        statusBadgeClass = 'account-pill account-pill-warning'
      } else {
        statusBadgeText = loginStatusLabels[state.status]
        statusBadgeClass = state.status === 'authenticated'
          ? 'account-pill account-pill-success'
          : state.status === 'unavailable'
            ? 'account-pill account-pill-warning'
            : 'account-pill'
      }
    } else if (!slot.harness.available) {
      statusBadgeText = '未安装 / 不可用'
    }

    return (
      <article
        className={`account-machine-row${!slot.harness.available && !state ? ' account-machine-row-unavailable' : ''}`}
        key={slot.key}
        aria-label={`${slot.machine.name} · ${displayHarness}`}
      >
        <div className="account-card-head">
          <div className="account-card-identity">
            <HarnessIcon harness={slot.harness} size={19} />
            <div className="account-card-text">
              <div className="account-card-title-row">
                <strong>{rowTitle}</strong>
                <span className={statusBadgeClass}>
                  {isProbing ? <LoaderCircle size={11} className="account-spin" aria-hidden="true" /> : null}
                  {statusBadgeText}
                </span>
                {bindingUnknown && (binding?.cloudAccountId || state?.status === 'authenticated') ? (
                  <span className="account-pill">{bindingsLoading ? '正在读取同步关系' : '同步关系未知'}</span>
                ) : binding && binding.cloudAccountId ? (
                  <span
                    className={`account-pill ${
                      binding.syncState === 'synced'
                        ? 'account-pill-success'
                        : binding.syncState === 'local_drifted' || binding.syncState === 'env_overridden'
                          ? 'account-pill-warning'
                          : 'account-pill-accent'
                    }`}
                  >
                    {syncStateLabels[binding.syncState]}
                    {linkedCloud ? ` · ${linkedCloud.name}` : ''}
                  </span>
                ) : state?.status === 'authenticated' ? (
                  <span className="account-pill">仅本机 · 未入云</span>
                ) : null}
                {binding?.poolId ? (
                  <span className="account-pill account-pill-accent">
                    <Layers size={11} aria-hidden="true" />
                    账号池：{boundPool ? boundPool.name : binding.poolId}
                  </span>
                ) : null}
              </div>

              <MetaRow
                items={[
                  isPluginAccountProvider(slot.vendor) ? subscriptionProviderLabel(slot.vendor) : null,
                  syncStrategyLabels[strategy],
                  state?.authType ? `认证：${authTypeDisplay(state.authType)}` : null,
                  state?.email,
                  state?.plan ? formatPlanLabel(state.plan) : null,
                  state?.storageMode && state.storageMode !== 'none' && state.storageMode !== 'unknown'
                    ? storageModeLabels[state.storageMode]
                    : null,
                  !slot.harness.available && slot.harness.reason ? slot.harness.reason : null,
                ]}
              />

              {state?.providers?.length ? (
                <div className="account-provider-chips">
                  {state.providers.map(provider => (
                    <Tooltip key={provider.id} content={provider.note || provider.authKind}>
                      <span className={`account-pill ${provider.portable ? 'account-pill-accent' : ''}`}>
                        {provider.id} ({provider.portable ? authTypeDisplay(provider.authKind) : '不可迁移'})
                      </span>
                    </Tooltip>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="account-card-actions">
            {compatiblePools.length > 0 || binding?.poolId ? (
              <Button
                variant="quiet"
                size="sm"
                disabled={busy}
                onClick={() => setBindSlotTarget(slot)}
              >
                <Layers size={14} />
                {binding?.poolId ? '切换账号池' : '绑定账号池'}
              </Button>
            ) : null}
            <Button
              variant="quiet"
              size="sm"
              disabled={!canPull || busy}
              title={
                !slot.machine.online
                  ? '设备离线'
                  : !slot.machine.accountSync
                    ? '请更新设备端 Node 后支持拉取'
                    : state?.capabilities.pullBlockedReason || pullWarning || (state ? '将此机器上的本地账号加密拉取到云端' : '请先点击右侧刷新探测本机状态')
              }
              onClick={() => setPullTarget(slot)}
            >
              <ArrowUpFromLine size={14} />
              {binding?.syncState === 'local_drifted' ? '回拉更新' : '拉取到云端'}
            </Button>
            <Button
              variant="quiet"
              size="sm"
              disabled={!canPush || busy}
              title={
                !slot.machine.online
                  ? '设备离线'
                  : !slot.machine.accountSync
                    ? '请更新设备端 Node 后支持下发'
                    : state?.capabilities.pushBlockedReason || '选择云端账号下发到此机器'
              }
              onClick={() => setPushContext({ kind: 'from_machine', machine: slot.machine, harness: slot.harness })}
            >
              <ArrowDownToLine size={14} />下发账号
            </Button>
            {binding?.lastBackupId && slot.machine.online && slot.machine.accountSync ? (
              <Button
                variant="quiet"
                size="sm"
                disabled={busy}
                title="恢复上次下发前自动备份的本机凭据"
                onClick={() => {
                  setLocalError(null)
                  setLocalAction({ type: 'rollback', slot, backupId: binding.lastBackupId! })
                }}
              >
                <RotateCcw size={14} />回滚
              </Button>
            ) : null}
            {slot.harness.pluginVersion && slot.machine.online && slot.machine.accountSync && state?.status === 'authenticated' ? (
              <Button
                variant="quiet"
                size="sm"
                disabled={busy || isProbing}
                title="清理这台设备上的插件凭据，保留云端账号"
                onClick={() => {
                  setLocalError(null)
                  setLocalAction({ type: 'clear', slot })
                }}
              >
                <Trash2 size={14} />清理本机
              </Button>
            ) : null}
            <Button
              variant="quiet"
              className="icon-button"
              disabled={!canProbe || isProbing || busy}
              aria-label={`探测 ${slot.machine.name} ${displayHarness} 账号`}
              title={canProbe ? '探测本机当前账号状态与额度' : '设备离线或版本不支持'}
              onClick={() => void probeSlot(slot)}
            >
              <RefreshCw size={15} className={isProbing ? 'account-spin' : undefined} />
            </Button>
          </div>
        </div>

        {hasEnvOverride ? (
          <Notice tone="warning">
            <div className="account-notice-inline">
              <AlertTriangle size={14} aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
              <span>
                检测到宿主机环境变量 <code>{state!.envOverrides!.join(', ')}</code>，可能覆盖已下发的订阅登录态。
              </span>
            </div>
          </Notice>
        ) : null}

        {state?.capabilities.pullBlockedReason && (state.storageMode === 'keyring' || state.status !== 'signed_out') ? (
          <p className="profile-help">{state.capabilities.pullBlockedReason}</p>
        ) : null}

        {state?.quotaStatus === 'available' && state.quotas.length > 0 ? (
          <QuotaBars quotas={state.quotas} labelPrefix={`${slot.machine.name} ${displayHarness}`} />
        ) : null}

        {probeError ? <Notice tone="error">{probeError}</Notice> : null}

        {state ? (
          <details className="account-row-details">
            <summary>查看同步方式与探测详情</summary>
            <div className="account-row-details-body">
              <p>同步方式：{syncStrategyLabels[strategy]}{state.pathLabel ? `（${state.pathLabel}）` : ''}</p>
              {state.capabilities.pullBlockedReason && !state.capabilities.canPull ? (
                <p>拉取说明：{state.capabilities.pullBlockedReason}</p>
              ) : null}
              <p>探测时间：<time dateTime={state.checkedAt}>{formatTime(state.checkedAt)}</time></p>
              {state.warnings?.length ? (
                <ul>
                  {state.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              ) : null}
            </div>
          </details>
        ) : null}
      </article>
    )
  }

  if (api.hasLegacyCredential) {
    return (
      <main className="module-main" aria-label="订阅账号">
        <div className="module-empty">
          <h2>订阅档案属于个人账户</h2>
          <p>请在账户页面使用邮箱登录。</p>
        </div>
      </main>
    )
  }

  const currentEditAccount = modal?.mode === 'edit'
    ? editor.entries.find(entry => entry.id === modal.id)
    : undefined

  return (
    <>
      <SectionRail
        ariaLabel="配置分类"
        collapsed={railCollapsed}
        onToggleCollapse={onToggleRailCollapse}
        collapseLabel={{ expand: '展开配置导航', collapse: '收起配置导航' }}
        collapsedContent={collapsedNavigation}
      >
        {navigation}
      </SectionRail>
      <main className="module-main account-workspace-main" aria-label="订阅账号">
        <header className="module-toolbar">
          <Button variant="quiet" className="icon-button module-context-toggle" aria-label="打开配置分类" onClick={() => setDrawer(true)}>
            <Menu size={18} />
          </Button>
          <h1>订阅账号</h1>
          <div className="module-toolbar-actions">
            <Button
              variant="quiet"
              className="icon-button"
              aria-label="刷新订阅账号"
              disabled={dirty || busy || editor.listLoading || bindingsLoading || poolsLoading}
              onClick={refreshAllData}
            >
              <RefreshCw size={16} />
            </Button>
            {tab === 'pools' ? (
              <Button size="sm" variant="primary" onClick={() => setPoolCreateNonce(n => n + 1)} disabled={busy}>
                <Plus size={15} />新建账号池
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={openCreate} disabled={busy}>
                <Plus size={15} />添加云端账号
              </Button>
            )}
          </div>
        </header>

        <div className="account-tabs">
          <div className="account-tabs-inner" role="tablist" aria-label="账号视图">
            <button
              type="button"
              role="tab"
              className="account-tab"
              aria-selected={tab === 'cloud'}
              onClick={() => setTab('cloud')}
            >
              <Cloud size={14} aria-hidden="true" />
              <span>云端账号</span>
            </button>
            <button
              type="button"
              role="tab"
              className="account-tab"
              aria-selected={tab === 'pools'}
              onClick={() => setTab('pools')}
            >
              <Layers size={14} aria-hidden="true" />
              <span>账号池</span>
            </button>
            <button
              type="button"
              role="tab"
              className="account-tab"
              aria-selected={tab === 'machines'}
              onClick={() => setTab('machines')}
            >
              <Monitor size={14} aria-hidden="true" />
              <span>机器账号</span>
            </button>
          </div>
        </div>

        <div className="account-body">
          {tab === 'pools' ? (
            <AccountPoolsPanel
              api={api}
              pools={pools}
              loading={poolsLoading}
              error={poolsError}
              cloudAccounts={editor.entries}
              machines={ownedMachines}
              slots={slots}
              bindings={bindings}
              createRequestNonce={poolCreateNonce}
              onRefresh={() => void loadPools()}
              onPoolsChanged={() => {
                void loadPools()
                if (ownedMachines.length > 0) void loadBindings()
              }}
              onDirtyChange={setPoolDirty}
              onBusyChange={setPoolBusy}
            />
          ) : (
            <>
              {listError ? (
                <Notice tone="error">
                  {listError}
                  <Button variant="quiet" size="sm" disabled={busy || editor.listLoading} onClick={editor.reload}>重新载入</Button>
                </Notice>
              ) : null}

          {tab === 'cloud' ? (
            <>
              <div className="account-toolbar-row">
                <input
                  className="library-search"
                  aria-label="搜索云端账号"
                  placeholder="搜索账号名称、邮箱、分组或 Provider…"
                  value={filter}
                  onChange={event => setFilter(event.target.value)}
                />
                <SelectControl
                  label="筛选 Agent"
                  placeholder="全部 Agent"
                  value={providerFilter}
                  options={providerOptions}
                  onChange={setProviderFilter}
                />
                <SelectControl
                  label="凭据状态"
                  placeholder="全部类型"
                  value={credentialFilter}
                  options={[
                    { value: '', label: '全部类型' },
                    { value: 'managed', label: '已托管凭据' },
                    { value: 'metadata', label: '仅记录备注' },
                  ]}
                  onChange={value => setCredentialFilter(value as '' | 'managed' | 'metadata')}
                />
                {visibleCloud.some(supportsCloudQuotaRefresh) ? (
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={busy || visibleCloud.some(entry => cloudQuotaProbing[entry.id])}
                    onClick={() => {
                      for (const entry of visibleCloud) {
                        if (supportsCloudQuotaRefresh(entry)) {
                          void refreshCloudAccountQuota(entry)
                        }
                      }
                    }}
                  >
                    <RefreshCw size={14} className={visibleCloud.some(entry => cloudQuotaProbing[entry.id]) ? 'account-spin' : undefined} />
                    刷新全部额度
                  </Button>
                ) : null}
              </div>

              {visibleCloud.length > 0 ? (
                <div className="account-list">
                  {visibleCloud.map(entry => {
                    const bound = bindingsByAccount.get(entry.id) ?? []
                    const isOAuthMulti = entry.authKind === 'oauth_session' && bound.length > 1
                    const sourceMachine = entry.sourceMachineId ? machineById.get(entry.sourceMachineId) : undefined
                    const showEmailInMeta = Boolean(entry.email && !entry.name.toLowerCase().includes(entry.email.toLowerCase()))
                    const quotaSlot = findBoundQuotaSlot(entry)
                    const canRefreshQuota = supportsCloudQuotaRefresh(entry) || Boolean(quotaSlot)
                    const isQuotaProbing = Boolean(cloudQuotaProbing[entry.id] || (quotaSlot && probingKeys[quotaSlot.key]))
                    const hasQuota = Boolean(entry.lastQuota?.quotaStatus === 'available' && entry.lastQuota.quotas.length > 0)
                    return (
                      <article className="account-card" key={entry.id}>
                        <div className="account-card-head">
                          <div className="account-card-identity">
                            <HarnessIcon harness={{ id: entry.provider }} size={20} />
                            <div className="account-card-text">
                              <div className="account-card-title-row">
                                <strong>{entry.name}</strong>
                                {entry.plan ? (
                                  <span className="account-pill account-pill-plan">{formatPlanLabel(entry.plan)}</span>
                                ) : null}
                                <span className={`account-pill ${entry.hasPayload ? 'account-pill-success' : ''}`}>
                                  {entry.hasPayload
                                    ? accountAuthLabel(entry.provider, entry.authKind ?? 'api_key')
                                    : '仅记录 · 无凭据'}
                                </span>
                                {entry.pool ? <span className="account-pill account-pill-accent">分组：{entry.pool}</span> : null}
                                {isOAuthMulti ? (
                                  <Tooltip content="同一 OAuth 订阅号在多台机器同时刷新令牌时可能触发冲突">
                                    <span className="account-pill account-pill-warning">
                                      <AlertTriangle size={11} aria-hidden="true" />多机 OAuth
                                    </span>
                                  </Tooltip>
                                ) : null}
                              </div>
                              <MetaRow
                                items={[
                                  subscriptionProviderLabel(entry.provider),
                                  showEmailInMeta ? entry.email : null,
                                  entry.subProviders?.length ? `Provider：${entry.subProviders.join(', ')}` : null,
                                ]}
                              />
                            </div>
                          </div>

                          <div className="account-card-actions">
                            {canRefreshQuota ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                disabled={busy || isQuotaProbing}
                                title={quotaSlot ? `刷新云端额度（令牌过期时自动通过 ${quotaSlot.machine.name} 刷新）` : '直接从云端刷新该账号的实时额度'}
                                onClick={() => {
                                  if (supportsCloudQuotaRefresh(entry)) {
                                    void refreshCloudAccountQuota(entry)
                                  } else if (quotaSlot) {
                                    void probeSlot(quotaSlot, { notifyQuota: true })
                                  }
                                }}
                              >
                                <RefreshCw size={14} className={isQuotaProbing ? 'account-spin' : undefined} />
                                {isQuotaProbing ? '刷新中…' : '刷新额度'}
                              </Button>
                            ) : null}
                            {entry.hasPayload ? (
                              <Button
                                variant="quiet"
                                size="sm"
                                disabled={busy || ownedMachines.length === 0}
                                title={ownedMachines.length === 0 ? '请先接入在线设备' : '将此云端账号下发到单台或多台机器'}
                                onClick={() => setPushContext({ kind: 'from_cloud', account: entry })}
                              >
                                <ArrowDownToLine size={14} />下发到机器
                              </Button>
                            ) : null}
                            {!isPluginAccountProvider(entry.provider) ? (
                              <Button variant="quiet" size="sm" onClick={() => openEdit(entry)} disabled={busy}>编辑</Button>
                            ) : null}
                            <Button
                              variant="quiet"
                              className="icon-button"
                              aria-label={`删除 ${entry.name}`}
                              title="删除云端账号"
                              onClick={() => { setDeleteError(null); setDeleteTarget(entry) }}
                              disabled={busy}
                            >
                              <Trash2 size={15} />
                            </Button>
                          </div>
                        </div>

                        {hasQuota ? (
                          <QuotaBars quotas={entry.lastQuota!.quotas} labelPrefix={entry.name} />
                        ) : null}

                        {entry.hasPayload || entry.sourceKind === 'pulled' ? (
                          <div className="account-card-footer">
                            <div className="account-binding-strip">
                              <BindingStatusTooltip bindings={bound} machineById={machineById} />
                            </div>
                            <div className="account-footer-meta">
                              {entry.sourceKind === 'pulled' ? (
                                entry.pulledAt ? (
                                  <Tooltip content={`拉取于 ${formatTime(entry.pulledAt)}`}>
                                    <span>来源：{sourceMachine?.name || entry.sourceMachineId || '设备'}</span>
                                  </Tooltip>
                                ) : (
                                  <span>来源：{sourceMachine?.name || entry.sourceMachineId || '设备'}</span>
                                )
                              ) : null}
                              {entry.lastQuota?.checkedAt ? (
                                <Tooltip content={`额度探测于 ${formatTime(entry.lastQuota.checkedAt)}`}>
                                  <span>额度更新于 {formatCompactTime(entry.lastQuota.checkedAt)}</span>
                                </Tooltip>
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                      </article>
                    )
                  })}
                </div>
              ) : !listError ? (
                editor.listLoading ? (
                  <p className="profile-help">正在加载云端账号…</p>
                ) : hasCloudFilter ? (
                  <p className="profile-help">没有匹配的云端账号。</p>
                ) : (
                  <section className="account-empty-card">
                    <h2>还没有托管的云端账号</h2>
                    <p>
                      你可以直接从已登录的在线机器将账号拉取到云端，或手动添加 API Key / 多 Provider 密钥 / 服务凭证，后续即可一键下发到任意新机器或集群节点。
                    </p>
                    <div className="account-empty-actions">
                      <Button variant="primary" size="sm" onClick={() => setTab('machines')}>
                        <ArrowUpFromLine size={14} />从机器拉取账号
                      </Button>
                      <Button variant="quiet" size="sm" onClick={openCreate}>
                        <Plus size={14} />手动添加账号
                      </Button>
                    </div>
                  </section>
                )
              ) : null}
            </>
          ) : (
            <>
              {bindingsError !== null ? (
                <Notice tone="warning">
                  未能载入上次同步状态：{bindingsError}
                  <Button variant="quiet" size="sm" onClick={() => void loadBindings()}>重试同步状态</Button>
                </Notice>
              ) : null}

              <div className="account-toolbar-row">
                <input
                  className="library-search"
                  aria-label="搜索机器账号"
                  placeholder="搜索机器名、Agent 或已登录邮箱…"
                  value={filter}
                  onChange={event => setFilter(event.target.value)}
                />
                {ownedMachines.length > 1 ? (
                  <SelectControl
                    label="筛选机器"
                    placeholder="全部机器"
                    value={machineFilter}
                    options={[
                      { value: '', label: '全部机器' },
                      ...ownedMachines.map(machine => ({ value: machine.id, label: machine.name })),
                    ]}
                    onChange={setMachineFilter}
                  />
                ) : null}
                <SelectControl
                  label="筛选 Agent"
                  placeholder="全部 Agent"
                  value={providerFilter}
                  options={providerOptions}
                  onChange={setProviderFilter}
                />
                <div className="account-view-toggle" role="group" aria-label="分组方式">
                  <button type="button" aria-pressed={machineGroupBy === 'machine'} onClick={() => setMachineGroupBy('machine')}>按机器</button>
                  <button type="button" aria-pressed={machineGroupBy === 'agent'} onClick={() => setMachineGroupBy('agent')}>按 Agent</button>
                </div>
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={busy || visibleSlots.every(slot => !slot.machine.online)}
                  onClick={() => probeAll(visibleSlots)}
                >
                  <RefreshCw size={14} />全部探测
                </Button>
              </div>

              {ownedMachines.length === 0 ? (
                <section className="account-empty-card">
                  <h2>暂无已接入的机器</h2>
                  <p>在「设备」中接入本机或远端 Node 后，即可在此查看各 Agent 的本地登录状态，并执行拉取入云或云端下发。</p>
                </section>
              ) : visibleSlots.length === 0 ? (
                <p className="profile-help">没有匹配的机器或 Agent。</p>
              ) : machineGroupBy === 'machine' ? (
                <div className="account-list">
                  {groupedByMachine.map(group => (
                    <section className="account-group" key={group.machine.id} aria-label={group.machine.name}>
                      <header className="account-group-header">
                        <div className="account-group-title">
                          <Monitor size={15} aria-hidden="true" />
                          <span>{group.machine.name}</span>
                          <span className={`account-pill ${group.machine.online ? 'account-pill-success' : ''}`}>
                            {group.machine.online ? '在线' : '离线'}
                          </span>
                          <span className="account-group-meta">
                            {group.machine.os} / {group.machine.arch}
                            {!group.machine.accountSync ? ' · 旧版 Node（升级后支持双向同步）' : ''}
                          </span>
                        </div>
                        <Button
                          variant="quiet"
                          size="sm"
                          disabled={!group.machine.online || busy}
                          onClick={() => probeAll(group.slots)}
                        >
                          <RefreshCw size={13} />探测本机
                        </Button>
                      </header>
                      <div>
                        {group.slots.map(slot => renderMachineSlotRow(slot, false))}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <div className="account-list">
                  {groupedByAgent.map(group => (
                    <section className="account-group" key={group.vendor || group.title} aria-label={group.title}>
                      <header className="account-group-header">
                        <div className="account-group-title">
                          <HarnessIcon harness={{ id: group.vendor || group.title }} size={16} />
                          <span>{group.title}</span>
                          <span className="account-group-meta">
                            {syncStrategyLabels[defaultStrategyForVendor(group.vendor)]} · {group.slots.length} 台机器
                          </span>
                        </div>
                      </header>
                      <div>
                        {group.slots.map(slot => renderMachineSlotRow(slot, true))}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </>
          )}
            </>
          )}
        </div>
      </main>

      {drawer && active ? (
        <Modal title="配置分类" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>
          <SectionRail
            mobile
            ariaLabel="配置分类"
            onClick={event => {
              if (!busy && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false)
            }}
            onKeyDown={event => {
              if (!busy && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false)
            }}
          >
            {navigation}
          </SectionRail>
        </Modal>
      ) : null}

      {modal && active ? (
        <CloudAccountModal
          mode={modal.mode}
          draft={draft}
          initialDraft={initialDraft}
          existingAccount={currentEditAccount}
          detailLoading={editor.detailLoading}
          busy={editor.busy}
          error={modalError}
          onDraftChange={setDraft}
          onSave={() => void handleSaveCloud()}
          onReload={modal.mode === 'edit' ? requestReloadEdit : undefined}
          onDelete={modal.mode === 'edit' && currentEditAccount ? () => { setDeleteError(null); setDeleteTarget(currentEditAccount) } : undefined}
          onClose={requestCloseModal}
        />
      ) : null}

      {pullTarget && active ? (
        <PullAccountModal
          api={api}
          machine={pullTarget.machine}
          harness={pullTarget.harness}
          observedState={observedByKey.get(pullTarget.key)}
          binding={bindingByKey.get(pullTarget.key)}
          cloudAccounts={editor.entries}
          onCompleted={message => {
            setPullTarget(null)
            toast.success(message)
            refreshAllData()
          }}
          onClose={() => setPullTarget(null)}
        />
      ) : null}

      {pushContext && active ? (
        <PushAccountModal
          api={api}
          context={pushContext}
          cloudAccounts={editor.entries}
          machines={ownedMachines}
          bindings={currentBindings}
          onCompleted={message => {
            setPushContext(null)
            toast.success(message)
            refreshAllData()
          }}
          onClose={() => setPushContext(null)}
        />
      ) : null}

      {bindSlotTarget && active ? (
        <BindSlotPoolModal
          api={api}
          slot={bindSlotTarget}
          pools={pools}
          slots={slots}
          bindings={bindings}
          onBusyChange={setSlotBindBusy}
          onCompleted={message => {
            setBindSlotTarget(null)
            toast.success(message)
            refreshAllData()
          }}
          onClose={() => setBindSlotTarget(null)}
        />
      ) : null}

      <DiscardConfirmDialog
        open={Boolean((editor.pending || reloadDiscardOpen) && active)}
        title="放弃未保存的修改？"
        description="重新载入将丢弃当前未保存的修改。"
        confirmLabel="放弃并重新载入"
        onCancel={() => { editor.setPending(null); setReloadDiscardOpen(false) }}
        onConfirm={confirmReloadEdit}
      />
      <DiscardConfirmDialog
        open={Boolean(discardModalOpen && active)}
        onCancel={() => setDiscardModalOpen(false)}
        onConfirm={confirmDiscardModal}
      />
      <ConfirmDialog
        open={Boolean(deleteTarget && active)}
        title="删除云端账号？"
        description={deleteTarget ? `将删除云端账号「${deleteTarget.name}」及其托管凭据，并解除与机器的关联，不会删除机器上已经生效的本地登录。` : undefined}
        confirmLabel="删除"
        variant="danger"
        busy={editor.busy}
        error={deleteError}
        onCancel={() => { if (!editor.busy) { setDeleteTarget(null); setDeleteError(null) } }}
        onConfirm={confirmDelete}
      />
      <ConfirmDialog
        open={Boolean(localAction && active)}
        title={localAction?.type === 'clear' ? '清理这台设备上的插件凭据？' : '回滚上次下发的本地凭据？'}
        description={localAction
          ? localAction.type === 'clear'
            ? `将移除「${localAction.slot.machine.name} / ${localAction.slot.harness.id}」的本地登录凭据并解除关联。云端账号和其他设备不会受影响。`
            : `将把「${localAction.slot.machine.name} / ${harnessLabel(localAction.slot.harness, localAction.slot.machine.harnesses)}」恢复到上次下发前自动保存的本地备份。`
          : undefined}
        confirmLabel={localAction?.type === 'clear' ? '确认清理' : '确认回滚'}
        variant={localAction?.type === 'clear' ? 'danger' : 'primary'}
        busy={localBusy}
        error={localError}
        onCancel={() => { if (!localBusy) { setLocalAction(null); setLocalError(null) } }}
        onConfirm={confirmLocalAction}
      />
    </>
  )
}
