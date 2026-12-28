import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  LoaderCircle,
  Lock,
  Plus,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react'
import type { PlatformApi } from './api'
import {
  accountAuthLabel,
  accountSyncFailure,
  accountSyncStatusLabels,
  accountSyncTarget,
  authKindLabels,
  bindingKey,
  harnessVendor,
  syncStateLabels,
} from './account-sync-contract'
import type {
  AccountSyncOperation,
  MachineAccountBinding,
  MachineAccountState,
} from './account-sync-contract'
import {
  isPluginAccountProvider,
  subscriptionProviderLabel,
  subscriptionProviderLabels,
  subscriptionProviders,
} from './device-resource-contract'
import type {
  AccountCredentialInput,
  SubscriptionAccount,
  SubscriptionInput,
  SubscriptionProvider,
} from './device-resource-contract'
import { CheckboxControl, FormField } from './form-controls'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { SelectControl } from './select-control'
import type { Harness, Machine } from './types'
import { Button, Modal, Notice } from './ui'
import { errorMessage } from './use-platform'

type ProviderKeyRow = { id: string; provider: string; key: string }

type CloudFormDraft = {
  name: string
  provider: SubscriptionProvider
  email: string
  plan: string
  pool: string
  tagsText: string
  notes: string
  credentialMode: 'none' | 'api_key' | 'provider_bundle' | 'adc_json' | 'headless_token'
  apiKey: string
  providerRows: ProviderKeyRow[]
  adcJson: string
  headlessToken: string
  clearCredential: boolean
}

function defaultCredentialMode(provider: SubscriptionProvider, create: boolean): CloudFormDraft['credentialMode'] {
  if (!create) return 'none'
  switch (provider) {
    case 'pi':
    case 'opencode':
      return 'provider_bundle'
    case 'antigravity':
      return 'adc_json'
    case 'codex':
    case 'claude':
    case 'qwen':
    case 'copilot':
      return 'api_key'
    default:
      return 'none'
  }
}

export function createEmptyCloudDraft(provider: SubscriptionProvider = 'codex'): CloudFormDraft {
  return {
    name: '',
    provider,
    email: '',
    plan: '',
    pool: '',
    tagsText: '',
    notes: '',
    credentialMode: 'none',
    apiKey: '',
    providerRows: [{ id: 'row-1', provider: 'anthropic', key: '' }],
    adcJson: '',
    headlessToken: '',
    clearCredential: false,
  }
}

export function cloudDraftFromAccount(entry: SubscriptionAccount & { notes: string }): CloudFormDraft {
  return {
    name: entry.name,
    provider: entry.provider,
    email: entry.email ?? '',
    plan: entry.plan ?? '',
    pool: entry.pool ?? '',
    tagsText: (entry.tags ?? []).join(', '),
    notes: entry.notes ?? '',
    credentialMode: 'none',
    apiKey: '',
    providerRows: (entry.subProviders?.length ? entry.subProviders : ['anthropic']).map((provider, index) => ({
      id: `row-${index + 1}`,
      provider,
      key: '',
    })),
    adcJson: '',
    headlessToken: '',
    clearCredential: false,
  }
}

export function isCloudDraftDirty(current: CloudFormDraft, initial: CloudFormDraft): boolean {
  return (
    current.name !== initial.name ||
    current.provider !== initial.provider ||
    current.email !== initial.email ||
    current.plan !== initial.plan ||
    current.pool !== initial.pool ||
    current.tagsText !== initial.tagsText ||
    current.notes !== initial.notes ||
    current.clearCredential !== initial.clearCredential ||
    current.apiKey !== '' ||
    current.adcJson !== '' ||
    current.headlessToken !== '' ||
    current.providerRows.some(row => row.key.trim() !== '')
  )
}

export function buildSubscriptionInput(draft: CloudFormDraft): SubscriptionInput {
  const name = draft.name.trim()
  if (!name) throw new Error('请填写账号名称。')
  const tags = draft.tagsText
    .split(/[,，]/)
    .map(item => item.trim())
    .filter(Boolean)

  let credentialInput: AccountCredentialInput | undefined
  let authKind: SubscriptionInput['authKind']

  if (!draft.clearCredential && draft.credentialMode !== 'none') {
    if (draft.credentialMode === 'api_key') {
      const key = draft.apiKey.trim()
      if (key) {
        credentialInput = { apiKey: key }
        authKind = 'api_key'
      }
    } else if (draft.credentialMode === 'provider_bundle') {
      const providerKeys: Record<string, string> = {}
      for (const row of draft.providerRows) {
        const provider = row.provider.trim()
        const key = row.key.trim()
        if (!provider && !key) continue
        if (!provider || !key) throw new Error('请同时填写 Provider 名称与对应密钥。')
        if (draft.provider === 'pi' && key.startsWith('!')) {
          throw new Error('为了安全起见，Pi 云端托管密钥不支持以 "!" 开头的命令执行型值。')
        }
        providerKeys[provider] = key
      }
      if (Object.keys(providerKeys).length > 0) {
        credentialInput = { providerKeys }
        authKind = 'provider_bundle'
      }
    } else if (draft.credentialMode === 'adc_json') {
      const adc = draft.adcJson.trim()
      if (adc) {
        try {
          const parsed = JSON.parse(adc)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('invalid')
          }
        } catch {
          throw new Error('GCP ADC 凭证必须是合法的 JSON 对象。')
        }
        credentialInput = { adcJson: adc }
        authKind = 'service_credentials'
      }
    } else if (draft.credentialMode === 'headless_token') {
      const token = draft.headlessToken.trim()
      if (token) {
        credentialInput = { headlessToken: token }
        authKind = 'oauth_session'
      }
    }
  }

  return {
    name,
    provider: draft.provider,
    email: draft.email.trim(),
    plan: draft.plan.trim(),
    notes: draft.notes,
    ...(draft.pool.trim() ? { pool: draft.pool.trim() } : { pool: '' }),
    ...(tags.length ? { tags } : { tags: [] }),
    ...(authKind ? { authKind } : {}),
    ...(credentialInput ? { credentialInput } : {}),
    ...(draft.clearCredential ? { clearCredential: true } : {}),
  }
}

export function CloudAccountModal({
  mode,
  draft,
  initialDraft,
  existingAccount,
  detailLoading,
  busy,
  error,
  onDraftChange,
  onSave,
  onReload,
  onDelete,
  onClose,
}: {
  mode: 'create' | 'edit'
  draft: CloudFormDraft
  initialDraft: CloudFormDraft
  existingAccount?: SubscriptionAccount
  detailLoading: boolean
  busy: boolean
  error: string | null
  onDraftChange: (next: CloudFormDraft) => void
  onSave: () => void
  onReload?: () => void
  onDelete?: () => void
  onClose: () => void
}) {
  const formId = useId()
  const dirty = isCloudDraftDirty(draft, initialDraft)
  const hasManagedPayload = Boolean(existingAccount?.hasPayload)
  const supportsApiKey = ['codex', 'claude', 'qwen', 'copilot'].includes(draft.provider)
  const supportsProviderBundle = ['pi', 'opencode'].includes(draft.provider)
  const supportsAntigravity = draft.provider === 'antigravity'

  function patch(partial: Partial<CloudFormDraft>) {
    onDraftChange({ ...draft, ...partial })
  }

  function changeProvider(nextProvider: SubscriptionProvider) {
    const nextMode = draft.credentialMode === 'none' ? 'none' : defaultCredentialMode(nextProvider, true)
    patch({
      provider: nextProvider,
      credentialMode: nextMode,
      apiKey: '',
      adcJson: '',
      headlessToken: '',
    })
  }

  function updateProviderRow(id: string, field: 'provider' | 'key', value: string) {
    patch({
      providerRows: draft.providerRows.map(row => row.id === id ? { ...row, [field]: value } : row),
    })
  }

  function addProviderRow() {
    patch({
      providerRows: [...draft.providerRows, { id: `row-${Date.now()}-${draft.providerRows.length}`, provider: '', key: '' }],
    })
  }

  function removeProviderRow(id: string) {
    const next = draft.providerRows.filter(row => row.id !== id)
    patch({ providerRows: next.length ? next : [{ id: `row-${Date.now()}`, provider: '', key: '' }] })
  }

  return (
    <Modal
      title={mode === 'create' ? '添加云端账号' : '编辑云端账号'}
      close={onClose}
      preventClose={busy}
      wide
    >
      <form className="dialog-body" onSubmit={event => { event.preventDefault(); onSave() }}>
        {error ? (
          <Notice tone="error">
            {error}
            {mode === 'edit' && onReload ? (
              <Button variant="quiet" size="sm" disabled={busy} onClick={onReload}>重新载入</Button>
            ) : null}
          </Notice>
        ) : null}
        {mode === 'edit' && detailLoading ? <p className="profile-help" role="status">正在读取账号详情…</p> : null}
        <fieldset className="profile-form" disabled={busy || (mode === 'edit' && detailLoading)}>
          <div className="profile-fields">
            <FormField label="账号名称" required htmlFor={`${formId}-name`}>
              <input
                id={`${formId}-name`}
                autoFocus
                value={draft.name}
                onChange={event => patch({ name: event.target.value })}
                placeholder="例如：工作主账号 / 集群专用号"
              />
            </FormField>
            <FormField
              label="所属 Agent"
              required
              hint={mode === 'edit' && hasManagedPayload ? '已托管凭据的账号不可更换所属 Agent。' : undefined}
            >
              <SelectControl
                label="所属 Agent"
                value={draft.provider}
                disabled={mode === 'edit' && hasManagedPayload}
                options={subscriptionProviders.map(value => ({
                  value,
                  label: subscriptionProviderLabels[value],
                  icon: <HarnessIcon harness={{ id: value }} size={16} />,
                }))}
                onChange={value => changeProvider(value as SubscriptionProvider)}
              />
            </FormField>
          </div>

          <div className="profile-fields">
            <FormField label="邮箱（可选）" htmlFor={`${formId}-email`}>
              <input
                id={`${formId}-email`}
                type="email"
                autoComplete="off"
                value={draft.email}
                onChange={event => patch({ email: event.target.value })}
                placeholder="用于区分不同账号"
              />
            </FormField>
            <FormField label="订阅方案（可选）" htmlFor={`${formId}-plan`}>
              <input
                id={`${formId}-plan`}
                value={draft.plan}
                placeholder="例如：Pro / Max / Team / API"
                onChange={event => patch({ plan: event.target.value })}
              />
            </FormField>
          </div>

          {mode === 'edit' && hasManagedPayload ? (
            <Notice tone="info">
              <Lock size={14} aria-hidden="true" />
              <span>
                此账号已加密托管{existingAccount?.authKind ? `「${authKindLabels[existingAccount.authKind]}」` : ''}凭据（版本 v{existingAccount?.payloadVersion ?? 1}）。留空下方凭据区将保留原凭据；OAuth 订阅号可在「机器账号」中重新拉取更新。
              </span>
            </Notice>
          ) : null}

          {supportsApiKey || supportsProviderBundle || supportsAntigravity ? (
            <FormField label={mode === 'create' ? '云端凭据托管（可选）' : '替换或更新云端凭据（可选）'}>
              <div className="account-mode-switch">
                <button
                  type="button"
                  className="account-mode-card"
                  aria-pressed={draft.credentialMode === 'none' && !draft.clearCredential}
                  onClick={() => patch({ credentialMode: 'none', clearCredential: false })}
                >
                  <strong>{mode === 'edit' && hasManagedPayload ? '保持当前凭据' : '仅记录信息'}</strong>
                  <span>{mode === 'edit' && hasManagedPayload ? '仅保存名称、分组与备注修改' : '不填写密钥，稍后也可从机器拉取'}</span>
                </button>
                {supportsApiKey ? (
                  <button
                    type="button"
                    className="account-mode-card"
                    aria-pressed={draft.credentialMode === 'api_key' && !draft.clearCredential}
                    onClick={() => patch({ credentialMode: 'api_key', clearCredential: false })}
                  >
                    <strong>{draft.provider === 'copilot' ? '托管 GitHub PAT' : '托管 API Key'}</strong>
                    <span>可安全加密存储并一键下发到多台机器</span>
                  </button>
                ) : null}
                {supportsProviderBundle ? (
                  <button
                    type="button"
                    className="account-mode-card"
                    aria-pressed={draft.credentialMode === 'provider_bundle' && !draft.clearCredential}
                    onClick={() => patch({ credentialMode: 'provider_bundle', clearCredential: false })}
                  >
                    <strong>托管多 Provider 密钥</strong>
                    <span>下发时按 Provider 精准合并，不覆盖其他号</span>
                  </button>
                ) : null}
                {supportsAntigravity ? (
                  <>
                    <button
                      type="button"
                      className="account-mode-card"
                      aria-pressed={draft.credentialMode === 'adc_json' && !draft.clearCredential}
                      onClick={() => patch({ credentialMode: 'adc_json', clearCredential: false })}
                    >
                      <strong>托管 GCP ADC 凭证</strong>
                      <span>推荐用于无头服务器和集群节点</span>
                    </button>
                    <button
                      type="button"
                      className="account-mode-card"
                      aria-pressed={draft.credentialMode === 'headless_token' && !draft.clearCredential}
                      onClick={() => patch({ credentialMode: 'headless_token', clearCredential: false })}
                    >
                      <strong>OAuth Token / JSON</strong>
                      <span>支持粘贴 refresh_token 或完整 JSON，桌面端写入系统钥匙串</span>
                    </button>
                  </>
                ) : null}
              </div>
            </FormField>
          ) : null}

          {draft.credentialMode === 'api_key' && !draft.clearCredential ? (
            <FormField
              label={draft.provider === 'copilot' ? 'GitHub Personal Access Token' : 'API Key'}
              htmlFor={`${formId}-apikey`}
              hint="仅用于加密托管与安全下发，保存后不会再向浏览器回显明文。"
            >
              <input
                id={`${formId}-apikey`}
                type="password"
                autoComplete="new-password"
                value={draft.apiKey}
                onChange={event => patch({ apiKey: event.target.value })}
                placeholder={draft.provider === 'copilot' ? '例如：github_pat_...' : '例如：sk-...'}
              />
            </FormField>
          ) : null}

          {draft.credentialMode === 'provider_bundle' && !draft.clearCredential ? (
            <FormField
              label="Provider 密钥清单"
              hint="可配置多个模型提供方；下发时仅合并所选 Provider，保留目标机器上其他配置。"
            >
              <div className="account-kv-list">
                {draft.providerRows.map(row => (
                  <div className="account-kv-row" key={row.id}>
                    <input
                      aria-label="Provider 名称"
                      value={row.provider}
                      onChange={event => updateProviderRow(row.id, 'provider', event.target.value)}
                      placeholder="如 anthropic / openai"
                    />
                    <input
                      aria-label="Provider 密钥"
                      type="password"
                      autoComplete="new-password"
                      value={row.key}
                      onChange={event => updateProviderRow(row.id, 'key', event.target.value)}
                      placeholder="粘贴 API Key"
                    />
                    <Button
                      variant="quiet"
                      size="sm"
                      aria-label="移除该 Provider"
                      onClick={() => removeProviderRow(row.id)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                ))}
                <div>
                  <Button variant="quiet" size="sm" onClick={addProviderRow}>
                    <Plus size={14} />添加 Provider
                  </Button>
                </div>
              </div>
            </FormField>
          ) : null}

          {draft.credentialMode === 'adc_json' && !draft.clearCredential ? (
            <FormField
              label="GCP ADC JSON 内容"
              htmlFor={`${formId}-adc`}
              hint="粘贴 application_default_credentials.json 或服务账号凭证 JSON，下发后自动以 0600 权限挂载并启用 AGY_ADC_AUTH。"
            >
              <textarea
                id={`${formId}-adc`}
                className="mono"
                value={draft.adcJson}
                onChange={event => patch({ adcJson: event.target.value })}
                placeholder='{"type": "authorized_user", ...}'
              />
            </FormField>
          ) : null}

          {draft.credentialMode === 'headless_token' && !draft.clearCredential ? (
            <FormField
              label="OAuth Token / JSON"
              htmlFor={`${formId}-headless`}
              hint='支持粘贴 {"email":"...","refresh_token":"1//..."}、完整 gemini:antigravity JSON 或直接粘贴 refresh_token（1//...）；保存后加密托管不再回显。'
            >
              <textarea
                id={`${formId}-headless`}
                className="mono"
                autoComplete="off"
                value={draft.headlessToken}
                onChange={event => patch({ headlessToken: event.target.value })}
                placeholder='支持格式：[{"email":"xxx","refresh_token":"1//..."}] 或直接粘贴 refresh_token'
              />
            </FormField>
          ) : null}

          {mode === 'edit' && hasManagedPayload ? (
            <CheckboxControl
              checked={draft.clearCredential}
              onChange={event => patch({ clearCredential: event.target.checked, credentialMode: 'none' })}
            >
              清空云端托管凭据（保留账号备注记录，不影响机器本地已有登录）
            </CheckboxControl>
          ) : null}

          <details className="profile-extra">
            <summary>集群分组与备注</summary>
            <div className="profile-extra-body">
              <div className="profile-fields">
                <FormField label="账号池 / 分组（可选）" htmlFor={`${formId}-pool`} hint="为后续集群多节点调度预留分组标记">
                  <input
                    id={`${formId}-pool`}
                    value={draft.pool}
                    placeholder="例如：默认池 / worker-pool-a"
                    onChange={event => patch({ pool: event.target.value })}
                  />
                </FormField>
                <FormField label="标签（可选，逗号分隔）" htmlFor={`${formId}-tags`}>
                  <input
                    id={`${formId}-tags`}
                    value={draft.tagsText}
                    placeholder="例如：主力, 生产"
                    onChange={event => patch({ tagsText: event.target.value })}
                  />
                </FormField>
              </div>
              <FormField label="账号备注" htmlFor={`${formId}-notes`}>
                <textarea
                  id={`${formId}-notes`}
                  value={draft.notes}
                  onChange={event => patch({ notes: event.target.value })}
                  placeholder="记录用途、续费周期或适用项目…"
                />
              </FormField>
            </div>
          </details>
        </fieldset>
        <div className="dialog-actions">
          {mode === 'edit' && onDelete ? (
            <Button variant="danger" className="dialog-actions-start" disabled={busy} onClick={onDelete}>
              <Trash2 size={15} />删除
            </Button>
          ) : null}
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || (mode === 'edit' && detailLoading) || !dirty || !draft.name.trim()}
          >
            <Save size={15} />{busy ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function PullAccountModal({
  api,
  machine,
  harness,
  observedState,
  binding,
  cloudAccounts,
  onCompleted,
  onClose,
}: {
  api: PlatformApi
  machine: Machine
  harness: Harness
  observedState?: MachineAccountState
  binding?: MachineAccountBinding
  cloudAccounts: readonly SubscriptionAccount[]
  onCompleted: (message: string) => void
  onClose: () => void
}) {
  const formId = useId()
  const vendor = harness.pluginVersion ? harnessVendor(harness) : observedState?.vendor || harnessVendor(harness)
  const plugin = isPluginAccountProvider(vendor)
  const compatibleAccounts = useMemo(
    () => cloudAccounts.filter(account => account.provider === vendor),
    [cloudAccounts, vendor],
  )
  const linkedAccount = binding?.cloudAccountId
    ? compatibleAccounts.find(account => account.id === binding.cloudAccountId)
    : undefined
  const portableProviders = useMemo(
    () => plugin ? [] : (observedState?.providers ?? []).filter(entry => entry.portable),
    [observedState?.providers, plugin],
  )
  const nonPortableProviders = useMemo(
    () => (observedState?.providers ?? []).filter(entry => !entry.portable),
    [observedState?.providers],
  )

  const [targetMode, setTargetMode] = useState<'new' | 'update'>(linkedAccount ? 'update' : 'new')
  const [targetAccountId, setTargetAccountId] = useState(linkedAccount?.id ?? compatibleAccounts[0]?.id ?? '')
  const [name, setName] = useState(() => {
    const label = harnessLabel(harness, machine.harnesses)
    if (observedState?.email) return `${label} · ${observedState.email}`
    return `${label}（${machine.name}）`
  })
  const [plan, setPlan] = useState(observedState?.plan ?? '')
  const [pool, setPool] = useState('')
  const [notes, setNotes] = useState('')
  const [selectedProviders, setSelectedProviders] = useState<string[]>(() => portableProviders.map(item => item.id))
  const [busy, setBusy] = useState(false)
  const [statusText, setStatusText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  function toggleProvider(id: string) {
    setSelectedProviders(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id])
  }

  async function handlePull() {
    if (busy) return
    if (targetMode === 'new' && !name.trim()) {
      setError('请填写新建云端账号的名称。')
      return
    }
    const targetAccount = targetMode === 'update'
      ? compatibleAccounts.find(item => item.id === targetAccountId)
      : undefined
    if (targetMode === 'update' && !targetAccount) {
      setError('请选择要更新的云端账号。')
      return
    }
    if (portableProviders.length > 0 && selectedProviders.length === 0) {
      setError('请至少选择一个可迁移的 Provider。')
      return
    }

    setBusy(true)
    setError(null)
    setStatusText('正在从机器安全采集凭据并加密入库…')
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const op = await api.accountSyncPull({
        ...accountSyncTarget(machine.id, harness),
        ...(targetMode === 'update' && targetAccount
          ? { targetAccountId: targetAccount.id, expectedAccountVersion: targetAccount.version }
          : {
              name: name.trim(),
              ...(plan.trim() ? { plan: plan.trim() } : {}),
              ...(!plugin && pool.trim() ? { pool: pool.trim() } : {}),
              ...(notes.trim() ? { notes: notes.trim() } : {}),
            }),
        ...(portableProviders.length > 0 ? { selectedProviders } : {}),
      }, controller.signal)
      const finished = await api.waitAccountSyncOperation(op, { signal: controller.signal })
      if (finished.status !== 'succeeded') {
        throw new Error(accountSyncFailure(finished, '从机器拉取账号失败。'))
      }
      onCompleted(targetMode === 'update' ? '已从机器回拉并更新云端账号。' : '已将机器账号拉取并托管到云端。')
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(errorMessage(caught))
        setStatusText(null)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const displayHarness = harnessLabel(harness, machine.harnesses)

  return (
    <Modal title="从机器拉取到云端" close={() => { if (!busy) onClose() }} preventClose={busy}>
      <form className="dialog-body" onSubmit={event => { event.preventDefault(); void handlePull() }}>
        {error ? <Notice tone="error">{error}</Notice> : null}
        {statusText ? (
          <Notice tone="info">
            <LoaderCircle size={14} className="account-spin" aria-hidden="true" />
            <span>{statusText}</span>
          </Notice>
        ) : null}

        <div className="account-op-row">
          <div className="account-card-identity">
            <HarnessIcon harness={harness} size={18} />
            <div className="account-op-row-text">
              <strong>{machine.name} / {displayHarness}</strong>
              <p>
                {observedState?.email ? `${observedState.email}` : '当前本地凭据'}
                {observedState?.plan ? ` · ${observedState.plan}` : ''}
                {observedState?.pathLabel ? ` · ${observedState.pathLabel}` : ''}
              </p>
            </div>
          </div>
          <span className="account-pill account-pill-accent">加密上传</span>
        </div>

        <fieldset className="profile-form" disabled={busy}>
          <div className="account-mode-switch">
            <button
              type="button"
              className="account-mode-card"
              aria-pressed={targetMode === 'new'}
              onClick={() => setTargetMode('new')}
            >
              <strong>保存为新云端账号</strong>
              <span>{plugin ? '创建仅可手动下发给同一插件的云端账号' : '在云端账号池创建一条新的托管账号'}</span>
            </button>
            <button
              type="button"
              className="account-mode-card"
              disabled={compatibleAccounts.length === 0}
              aria-pressed={targetMode === 'update'}
              onClick={() => setTargetMode('update')}
            >
              <strong>更新已有云端账号</strong>
              <span>{compatibleAccounts.length ? '适合本地续期后回写云端版本' : '暂无同类型云端账号'}</span>
            </button>
          </div>

          {targetMode === 'update' ? (
            <FormField label="选择要更新的云端账号" required>
              <SelectControl
                label="选择要更新的云端账号"
                value={targetAccountId}
                options={compatibleAccounts.map(account => ({
                  value: account.id,
                  label: `${account.name}${account.email ? ` (${account.email})` : ''}`,
                  icon: <HarnessIcon harness={{ id: account.provider }} size={16} />,
                }))}
                onChange={setTargetAccountId}
              />
            </FormField>
          ) : (
            <>
              <div className="profile-fields">
                <FormField label="云端账号名称" required htmlFor={`${formId}-pull-name`}>
                  <input
                    id={`${formId}-pull-name`}
                    autoFocus
                    value={name}
                    onChange={event => setName(event.target.value)}
                  />
                </FormField>
                <FormField label="订阅方案（可选）" htmlFor={`${formId}-pull-plan`}>
                  <input
                    id={`${formId}-pull-plan`}
                    value={plan}
                    placeholder="如 Pro / Max"
                    onChange={event => setPlan(event.target.value)}
                  />
                </FormField>
              </div>
              <div className="profile-fields">
                {!plugin ? (
                  <FormField label="账号池 / 分组（可选）" htmlFor={`${formId}-pull-pool`}>
                    <input
                      id={`${formId}-pull-pool`}
                      value={pool}
                      placeholder="例如：默认池"
                      onChange={event => setPool(event.target.value)}
                    />
                  </FormField>
                ) : null}
                <FormField label="备注（可选）" htmlFor={`${formId}-pull-notes`}>
                  <input
                    id={`${formId}-pull-notes`}
                    value={notes}
                    placeholder="说明用途"
                    onChange={event => setNotes(event.target.value)}
                  />
                </FormField>
              </div>
            </>
          )}

          {portableProviders.length > 0 ? (
            <FormField label="选择要拉取的 Provider" hint="仅拉取所选可移植凭据；不会影响本机其他配置。">
              <div className="account-check-list">
                {portableProviders.map(entry => (
                  <div className="account-check-item" key={entry.id}>
                    <CheckboxControl
                      checked={selectedProviders.includes(entry.id)}
                      onChange={() => toggleProvider(entry.id)}
                    >
                      <strong>{entry.id}</strong>
                    </CheckboxControl>
                    <span className="account-check-item-meta">{entry.authKind}</span>
                  </div>
                ))}
                {nonPortableProviders.map(entry => (
                  <div className="account-check-item is-disabled" key={entry.id}>
                    <CheckboxControl checked={false} disabled>
                      <span>{entry.id}</span>
                    </CheckboxControl>
                    <span className="account-check-item-meta">{entry.note || '不可跨机迁移'}</span>
                  </div>
                ))}
              </div>
            </FormField>
          ) : null}
        </fieldset>

        <p className="profile-help">
          凭据由设备端直接加密上传到 Controller 密钥库，不会暴露在浏览器中。
        </p>

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            <ArrowUpFromLine size={15} />{busy ? '拉取中…' : '拉取到云端'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export type PushModalContext =
  | { kind: 'from_cloud'; account: SubscriptionAccount }
  | { kind: 'from_machine'; machine: Machine; harness: Harness }

export function PushAccountModal({
  api,
  context,
  cloudAccounts,
  machines,
  bindings,
  onCompleted,
  onClose,
}: {
  api: PlatformApi
  context: PushModalContext
  cloudAccounts: readonly SubscriptionAccount[]
  machines: readonly Machine[]
  bindings: readonly MachineAccountBinding[]
  onCompleted: (message: string) => void
  onClose: () => void
}) {
  const fixedVendor = context.kind === 'from_machine' ? harnessVendor(context.harness) : context.account.provider
  const availableCloudAccounts = useMemo(
    () => cloudAccounts.filter(account => account.hasPayload && account.provider === fixedVendor),
    [cloudAccounts, fixedVendor],
  )
  const [selectedAccountId, setSelectedAccountId] = useState(
    context.kind === 'from_cloud' ? context.account.id : (availableCloudAccounts[0]?.id ?? ''),
  )
  const account = context.kind === 'from_cloud'
    ? context.account
    : availableCloudAccounts.find(item => item.id === selectedAccountId)

  const bindingMap = useMemo(
    () => new Map(bindings.map(item => [bindingKey(item.machineId, item.harnessId), item])),
    [bindings],
  )

  const candidateTargets = useMemo(() => {
    if (context.kind === 'from_machine') {
      return [{
        key: bindingKey(context.machine.id, context.harness.id),
        machine: context.machine,
        harness: context.harness,
        binding: bindingMap.get(bindingKey(context.machine.id, context.harness.id)),
        blocked: !context.machine.online
          ? '设备离线'
          : !context.machine.accountSync
            ? '设备端 Node 版本过低，请更新后下发'
            : undefined,
      }]
    }
    const vendor = account?.provider ?? ''
    return machines.flatMap(machine =>
      machine.harnesses
        .filter(harness => harnessVendor(harness) === vendor && (
          harness.available || (!harness.pluginVersion && Boolean(bindingMap.get(bindingKey(machine.id, harness.id))?.cloudAccountId))
        ))
        .map(harness => {
          const key = bindingKey(machine.id, harness.id)
          const blocked = machine.revoked
            ? '设备已撤销'
            : !machine.online
              ? '设备离线'
              : !machine.accountSync
                ? '设备端未支持账号同步，请更新 Node'
                : undefined
          return { key, machine, harness, binding: bindingMap.get(key), blocked }
        }),
    )
  }, [account?.provider, bindingMap, context, machines])

  const [selectedTargetKeys, setSelectedTargetKeys] = useState<string[]>(() => {
    if (context.kind === 'from_machine') {
      return [bindingKey(context.machine.id, context.harness.id)]
    }
    const available = candidateTargets.filter(item => !item.blocked)
    const unbound = available.find(item => item.binding?.cloudAccountId !== context.account.id)
    return unbound ? [unbound.key] : available.slice(0, 1).map(item => item.key)
  })

  const [selectedProviders, setSelectedProviders] = useState<string[]>(() => account?.subProviders ?? [])
  useEffect(() => {
    setSelectedProviders(account?.subProviders ?? [])
  }, [account?.id, account?.subProviders])

  const existingOtherBindings = useMemo(() => {
    if (!account) return []
    return bindings.filter(
      item => item.cloudAccountId === account.id && !selectedTargetKeys.includes(bindingKey(item.machineId, item.harnessId)),
    )
  }, [account, bindings, selectedTargetKeys])

  const isOAuth = account?.authKind === 'oauth_session'
  const willBeMultiMachineOAuth = Boolean(
    isOAuth && (existingOtherBindings.length + selectedTargetKeys.length > 1),
  )

  const [migrateOld, setMigrateOld] = useState(false)
  const [clearOldLocal, setClearOldLocal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [serverWarnings, setServerWarnings] = useState<string[]>([])
  const [operations, setOperations] = useState<AccountSyncOperation[]>([])
  const [finished, setFinished] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  function toggleTarget(key: string) {
    setSelectedTargetKeys(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key])
  }

  function toggleProvider(provider: string) {
    setSelectedProviders(current => current.includes(provider) ? current.filter(item => item !== provider) : [...current, provider])
  }

  async function handlePush() {
    if (busy || !account) return
    const chosen = candidateTargets.filter(item => selectedTargetKeys.includes(item.key) && !item.blocked)
    if (chosen.length === 0) {
      setError('请至少选择一台在线且支持账号同步的目标机器。')
      return
    }
    if (account.subProviders && account.subProviders.length > 0 && selectedProviders.length === 0) {
      setError('请至少选择一个要下发的 Provider。')
      return
    }

    setBusy(true)
    setError(null)
    setServerWarnings([])
    setFinished(false)
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const response = await api.accountSyncPush({
        accountId: account.id,
        expectedAccountVersion: account.version,
        targets: chosen.map(item => ({
          ...accountSyncTarget(item.machine.id, item.harness),
          ...(!item.harness.pluginVersion && account.subProviders?.length ? { selectedProviders } : {}),
        })),
        ...(migrateOld && existingOtherBindings.length > 0
          ? {
              migrateFrom: existingOtherBindings.map(item => ({
                machineId: item.machineId,
                harnessId: item.harnessId,
                clearLocal: clearOldLocal,
              })),
            }
          : {}),
      }, controller.signal)
      setServerWarnings(response.warnings)
      setOperations(response.operations)

      const settled = await Promise.all(
        response.operations.map(async op => {
          const finalOp = await api.waitAccountSyncOperation(op, { signal: controller.signal })
          setOperations(current => current.map(item => item.id === finalOp.id ? finalOp : item))
          return finalOp
        }),
      )
      setFinished(true)
      const failedCount = settled.filter(item => item.status !== 'succeeded').length
      if (failedCount === 0) {
        onCompleted(`已将「${account.name}」成功下发至 ${chosen.length} 个目标。`)
      } else {
        setError(`有 ${failedCount} 个目标未完成下发，请查看下方明细。`)
      }
    } catch (caught) {
      if (!controller.signal.aborted) {
        setError(errorMessage(caught))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const machineById = useMemo(() => new Map(machines.map(machine => [machine.id, machine])), [machines])

  return (
    <Modal
      title={context.kind === 'from_cloud' ? `下发账号：${context.account.name}` : '下发云端账号到此机器'}
      close={() => { if (!busy) onClose() }}
      preventClose={busy}
      wide
    >
      <div className="dialog-body">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {serverWarnings.length > 0 ? (
          <Notice tone="warning">
            <div>
              {serverWarnings.map((warning, index) => <div key={index}>{warning}</div>)}
            </div>
          </Notice>
        ) : null}

        {context.kind === 'from_machine' ? (
          availableCloudAccounts.length === 0 ? (
            <Notice tone="info">
              云端暂无可用于 {harnessLabel(context.harness, context.machine.harnesses)} 的已托管凭据账号。
              {context.harness.pluginVersion ? '请先从已授权同一插件的机器拉取账号。' : '请先在「云端账号」中添加 API Key / 凭证，或从其他已登录机器拉取入库。'}
            </Notice>
          ) : (
            <FormField label="选择云端账号" required>
              <SelectControl
                label="选择云端账号"
                value={selectedAccountId}
                disabled={busy || finished}
                options={availableCloudAccounts.map(item => ({
                  value: item.id,
                  label: `${item.name}${item.email ? ` · ${item.email}` : ''}${item.authKind ? `（${accountAuthLabel(item.provider, item.authKind)}）` : ''}`,
                  icon: <HarnessIcon harness={{ id: item.provider }} size={16} />,
                }))}
                onChange={setSelectedAccountId}
              />
            </FormField>
          )
        ) : null}

        {account ? (
          <>
            {context.kind === 'from_cloud' ? (
              <FormField label="选择目标机器与 Agent" hint="支持多选以批量下发至集群节点；写入前会自动在目标机器创建受保护的本地备份，可随时回滚。">
                {candidateTargets.length === 0 ? (
                  <p className="profile-help">当前没有包含兼容 {subscriptionProviderLabel(account.provider)} 的已接入机器。</p>
                ) : (
                  <div className="account-check-list">
                    {candidateTargets.map(target => {
                      const label = `${target.machine.name} / ${harnessLabel(target.harness, target.machine.harnesses)}`
                      const existingLinked = target.binding?.cloudAccountId
                        ? cloudAccounts.find(item => item.id === target.binding?.cloudAccountId)?.name
                        : undefined
                      return (
                        <div className={`account-check-item${target.blocked ? ' is-disabled' : ''}`} key={target.key}>
                          <CheckboxControl
                            checked={selectedTargetKeys.includes(target.key)}
                            disabled={Boolean(target.blocked) || busy || finished}
                            onChange={() => toggleTarget(target.key)}
                          >
                            <span className="account-check-target">
                              <HarnessIcon harness={target.harness} size={15} />
                              <strong>{label}</strong>
                            </span>
                          </CheckboxControl>
                          <span className="account-check-item-meta">
                            {target.blocked
                              ? target.blocked
                              : existingLinked
                                ? `当前：${existingLinked}（${syncStateLabels[target.binding!.syncState]}）`
                                : target.binding?.lastObserved?.status === 'authenticated'
                                  ? '当前已有本地登录（下发前自动备份）'
                                  : '就绪'}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                )}
              </FormField>
            ) : (
              <div className="account-op-row">
                <div className="account-card-identity">
                  <HarnessIcon harness={context.harness} size={18} />
                  <div className="account-op-row-text">
                    <strong>目标：{context.machine.name} / {harnessLabel(context.harness, context.machine.harnesses)}</strong>
                    <p>下发前会在该设备自动备份原本地凭据，随时可一键回滚。</p>
                  </div>
                </div>
              </div>
            )}

            {account.subProviders && account.subProviders.length > 1 ? (
              <FormField label="选择要合并下发的 Provider" hint="目标机器上其他未勾选的 Provider 凭据将保持不变。">
                <div className="account-check-list">
                  {account.subProviders.map(provider => (
                    <div className="account-check-item" key={provider}>
                      <CheckboxControl
                        checked={selectedProviders.includes(provider)}
                        disabled={busy || finished}
                        onChange={() => toggleProvider(provider)}
                      >
                        <strong>{provider}</strong>
                      </CheckboxControl>
                    </div>
                  ))}
                </div>
              </FormField>
            ) : null}

            {willBeMultiMachineOAuth && !finished ? (
              <Notice tone="warning">
                <div className="account-notice-inline">
                  <AlertTriangle size={15} aria-hidden="true" style={{ marginTop: 2, flexShrink: 0 }} />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong>OAuth 订阅号多机分发提醒</strong>
                    <span>
                      此账号属于 OAuth 订阅登录，多台机器同时自动刷新令牌可能互相顶掉导致失效。
                      {existingOtherBindings.length > 0
                        ? '你可以选择保留多机副本，或开启下方「迁移模式」替换旧机器。'
                        : '如需避免刷新冲突，建议单次仅下发至 1 台机器，或改用 API Key / 多账号池分发。'}
                    </span>
                    {existingOtherBindings.length > 0 ? (
                      <>
                        <CheckboxControl
                          checked={migrateOld}
                          disabled={busy}
                          onChange={event => {
                            setMigrateOld(event.target.checked)
                            if (!event.target.checked) setClearOldLocal(false)
                          }}
                        >
                          迁移模式：下发新机后，解绑原 {existingOtherBindings.length} 台机器（
                          {existingOtherBindings.map(item => machineById.get(item.machineId)?.name || item.machineId).join('、')}）
                        </CheckboxControl>
                        {migrateOld ? (
                          <CheckboxControl
                            checked={clearOldLocal}
                            disabled={busy}
                            onChange={event => setClearOldLocal(event.target.checked)}
                          >
                            同时清理原机器上的本地凭据文件（清理前会在原机自动备份）
                          </CheckboxControl>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </div>
              </Notice>
            ) : null}
          </>
        ) : null}

        {operations.length > 0 ? (
          <div className="account-op-list" aria-label="下发进度">
            {operations.map(op => {
              const machine = machineById.get(op.machineId)
              const harness = machine?.harnesses.find(item => item.id === op.harnessId)
              const title = `${machine?.name || op.machineId} / ${harness ? harnessLabel(harness, machine?.harnesses ?? []) : op.harnessId}`
              const actionName = op.action === 'clear' ? '清理旧机' : '下发账号'
              const failed = op.status !== 'pending' && op.status !== 'succeeded'
              return (
                <div className="account-op-row" key={op.id}>
                  <div className="account-card-identity">
                    <HarnessIcon harness={harness ?? { id: op.harnessId }} size={16} />
                    <div className="account-op-row-text">
                      <strong>{actionName} · {title}</strong>
                      <p>
                        {op.status === 'pending'
                          ? '正在等待设备端写入并验证…'
                          : op.status === 'succeeded'
                            ? (op.result?.summary || '已完成。')
                            : accountSyncFailure(op, '执行失败。')}
                      </p>
                      {op.result?.warnings?.length ? (
                        <p>{op.result.warnings.join(' ')}</p>
                      ) : null}
                    </div>
                  </div>
                  <span className={`account-pill ${op.status === 'succeeded' ? 'account-pill-success' : failed ? 'account-pill-danger' : ''}`}>
                    {op.status === 'pending' ? <LoaderCircle size={12} className="account-spin" aria-hidden="true" /> : null}
                    {op.status === 'succeeded' ? <CheckCircle2 size={12} aria-hidden="true" /> : null}
                    {failed ? <XCircle size={12} aria-hidden="true" /> : null}
                    {accountSyncStatusLabels[op.status]}
                  </span>
                </div>
              )
            })}
          </div>
        ) : null}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={busy} onClick={onClose}>{finished ? '关闭' : '取消'}</Button>
          {!finished ? (
            <Button
              variant="primary"
              disabled={busy || !account || candidateTargets.filter(item => selectedTargetKeys.includes(item.key) && !item.blocked).length === 0}
              onClick={() => void handlePush()}
            >
              <ArrowDownToLine size={15} />
              {busy ? '下发中…' : (migrateOld ? '迁移并下发' : '开始下发')}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
