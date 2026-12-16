import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Copy, Eye, EyeOff, KeyRound, Lock, Menu, Pencil, Plus, RefreshCw, Save, Trash2 } from 'lucide-react'
import type { PlatformApi } from './api'
import {
  BUILTIN_PLATFORM_VARIABLES,
  toSaveVariableInput,
  validConfigurationVariableName,
  variableSyntax,
} from './configuration-variables-contract'
import type {
  ConfigurationVariable,
  ConfigurationVariableInput,
  ConfigurationVariablesResponse,
} from './configuration-variables-contract'
import { CheckboxControl, FormField } from './form-controls'
import { SectionRail } from './section-rail'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine } from './types'
import { Button, ConfirmDialog, DiscardConfirmDialog, Modal, Notice, Tooltip } from './ui'
import { UIButton } from '@/components/ui'
import { errorMessage } from './use-platform'
import './configuration-variables.css'

export type VariablePrefill = { name: string; secret: boolean; nonce: number }

type Props = {
  api: PlatformApi
  active: boolean
  machines: Machine[]
  navigation: ReactNode
  railCollapsed?: boolean
  onToggleRailCollapse?: () => void
  collapsedNavigation?: ReactNode
  prefill?: VariablePrefill | null
  onPrefillHandled?: () => void
  onVariablesChange?: (data: ConfigurationVariablesResponse) => void
  onDirtyChange: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

type VariableDraft = {
  name: string
  secret: boolean
  value: string
  clearDefaultSecret: boolean
  overrides: Record<string, string>
  clearOverrideMachines: string[]
}

const emptyDraft = (secret = false, name = ''): VariableDraft => ({
  name,
  secret,
  value: '',
  clearDefaultSecret: false,
  overrides: {},
  clearOverrideMachines: [],
})

export function ConfigurationVariablesPanel(props: Props) {
  return (
    <EnsureToastProvider>
      <ConfigurationVariablesContent {...props} />
    </EnsureToastProvider>
  )
}

function ConfigurationVariablesContent({
  api,
  active,
  machines,
  navigation,
  railCollapsed,
  onToggleRailCollapse,
  collapsedNavigation,
  prefill,
  onPrefillHandled,
  onVariablesChange,
  onDirtyChange,
  onBusyChange,
}: Props) {
  const toast = useToast()
  const formId = useId()
  const identity = api.identityKey
  const [data, setData] = useState<ConfigurationVariablesResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [drawer, setDrawer] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [modal, setModal] = useState<{ mode: 'create' } | { mode: 'edit'; name: string } | null>(null)
  const [draft, setDraft] = useState<VariableDraft>(() => emptyDraft())
  const [initialDraft, setInitialDraft] = useState<VariableDraft>(() => emptyDraft())
  const [showSecret, setShowSecret] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ConfigurationVariable | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const alive = useRef(true)
  const copyTimer = useRef<number | undefined>(undefined)
  const handledPrefillNonce = useRef<number | null>(null)
  const onVariablesChangeRef = useRef(onVariablesChange)
  onVariablesChangeRef.current = onVariablesChange
  const onPrefillHandledRef = useRef(onPrefillHandled)
  onPrefillHandledRef.current = onPrefillHandled

  const ownedMachines = machines.filter(machine => machine.ownerId === api.currentUser?.id && !machine.revoked)
  const modalDirty = Boolean(modal) && (
    draft.name !== initialDraft.name ||
    draft.secret !== initialDraft.secret ||
    draft.value !== initialDraft.value ||
    draft.clearDefaultSecret !== initialDraft.clearDefaultSecret ||
    JSON.stringify(draft.overrides) !== JSON.stringify(initialDraft.overrides) ||
    JSON.stringify(draft.clearOverrideMachines) !== JSON.stringify(initialDraft.clearOverrideMachines)
  )

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
    }
  }, [])
  useEffect(() => { if (!active) setDrawer(false) }, [active])
  useEffect(() => {
    setData(null)
    setError(null)
    setModal(null)
    setModalError(null)
    setDiscardOpen(false)
    setDeleteTarget(null)
    setDeleteError(null)
    setDrawer(false)
  }, [identity])
  useEffect(() => { onDirtyChange(modalDirty || busy); return () => onDirtyChange(false) }, [modalDirty, busy, onDirtyChange])
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])

  useEffect(() => {
    if (!active || api.hasLegacyCredential) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api.configurationVariables(controller.signal).then(result => {
      if (controller.signal.aborted) return
      setData(result)
      onVariablesChangeRef.current?.(result)
    }).catch(caught => {
      if (!controller.signal.aborted) setError(errorMessage(caught))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [api, active, revision])

  useEffect(() => {
    if (!active || !prefill || !data || handledPrefillNonce.current === prefill.nonce) return
    handledPrefillNonce.current = prefill.nonce
    const existing = data.variables.find(entry => entry.name === prefill.name)
    if (existing) {
      openEdit(existing)
    } else {
      const next = emptyDraft(prefill.secret, prefill.name)
      setDraft(next)
      setInitialDraft(next)
      setShowSecret(false)
      setModalError(null)
      setModal({ mode: 'create' })
    }
    onPrefillHandledRef.current?.()
  }, [active, prefill, data])

  function openCreate(secret = false, name = '') {
    if (busy || !data) return
    const next = emptyDraft(secret, name)
    setDraft(next)
    setInitialDraft(next)
    setShowSecret(false)
    setModalError(null)
    setModal({ mode: 'create' })
  }

  function openEdit(entry: ConfigurationVariable) {
    if (busy) return
    const next: VariableDraft = {
      name: entry.name,
      secret: entry.secret,
      value: entry.secret ? '' : (entry.value ?? ''),
      clearDefaultSecret: false,
      overrides: entry.secret ? {} : { ...(entry.machineOverrides ?? {}) },
      clearOverrideMachines: [],
    }
    setDraft(next)
    setInitialDraft(next)
    setShowSecret(false)
    setModalError(null)
    setModal({ mode: 'edit', name: entry.name })
  }

  function requestCloseModal() {
    if (busy) return
    if (discardOpen) { setDiscardOpen(false); return }
    if (modalDirty) { setDiscardOpen(true); return }
    setModal(null)
    setModalError(null)
  }

  async function copyToken(syntax: string) {
    try {
      await navigator.clipboard.writeText(syntax)
      if (!alive.current) return
      setCopied(syntax)
      if (copyTimer.current !== undefined) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => { if (alive.current) setCopied(null) }, 1600)
      toast.success(`已复制 ${syntax}`)
    } catch {
      toast.error('剪贴板不可用，请手动复制。')
    }
  }

  async function persistVariables(nextInputs: ConfigurationVariableInput[], onError: (message: string | null) => void, successText: string): Promise<boolean> {
    if (!data || busy) return false
    setBusy(true)
    onError(null)
    try {
      const saved = await api.saveConfigurationVariables({ expectedVersion: data.version, variables: nextInputs })
      if (!alive.current || api.identityKey !== identity) return false
      setData(saved)
      onVariablesChangeRef.current?.(saved)
      toast.success(successText)
      return true
    } catch (caught) {
      if (alive.current && api.identityKey === identity) onError(errorMessage(caught))
      return false
    } finally {
      if (alive.current && api.identityKey === identity) setBusy(false)
    }
  }

  async function submitModal() {
    if (!data || !modal || busy) return
    const name = draft.name.trim()
    if (!validConfigurationVariableName(name)) {
      setModalError('变量名需以英文字母开头，仅含字母、数字、下划线或连字符（最多 64 位）。')
      return
    }
    const existing = modal.mode === 'edit' ? data.variables.find(entry => entry.name === modal.name) : undefined
    if (modal.mode === 'create' && data.variables.some(entry => entry.name === name)) {
      setModalError(`已存在名为「${name}」的变量。`)
      return
    }
    let nextInput: ConfigurationVariableInput
    if (draft.secret) {
      const keepDefault = Boolean(existing?.secret && existing.hasValue && !draft.clearDefaultSecret && draft.value === '')
      const existingOverrides = existing?.secret ? (existing.overrideMachines ?? []) : []
      const keepOverrideMachines = existingOverrides.filter(id => !draft.clearOverrideMachines.includes(id) && !(id in draft.overrides && draft.overrides[id] !== ''))
      const machineOverrides: Record<string, string> = {}
      for (const [machineId, value] of Object.entries(draft.overrides)) {
        if (value !== '') machineOverrides[machineId] = value
      }
      const hasDefault = draft.value !== '' || keepDefault
      const hasAnyOverride = Object.keys(machineOverrides).length > 0 || keepOverrideMachines.length > 0
      if (!hasDefault && !hasAnyOverride) {
        setModalError('密钥变量需要填写默认值，或至少为一个设备设置覆盖值。')
        return
      }
      nextInput = {
        name,
        secret: true,
        ...(draft.value !== '' ? { value: draft.value } : draft.clearDefaultSecret ? { value: '' } : keepDefault ? { keepValue: true } : {}),
        ...(Object.keys(machineOverrides).length ? { machineOverrides } : {}),
        ...(keepOverrideMachines.length ? { keepOverrideMachines } : {}),
      }
    } else {
      const machineOverrides: Record<string, string> = {}
      for (const [machineId, value] of Object.entries(draft.overrides)) {
        if (value !== '') machineOverrides[machineId] = value
      }
      nextInput = {
        name,
        secret: false,
        value: draft.value,
        ...(Object.keys(machineOverrides).length ? { machineOverrides } : {}),
      }
    }
    const nextList = modal.mode === 'create'
      ? [...data.variables.map(toSaveVariableInput), nextInput]
      : data.variables.map(entry => entry.name === modal.name ? nextInput : toSaveVariableInput(entry))
    const ok = await persistVariables(nextList, setModalError, '已保存配置变量，开启自动同步的设备将自动更新。')
    if (ok) {
      setModal(null)
      setModalError(null)
      setDiscardOpen(false)
    }
  }

  async function confirmDelete() {
    if (!data || !deleteTarget || busy) return
    const nextList = data.variables.filter(entry => entry.name !== deleteTarget.name).map(toSaveVariableInput)
    const ok = await persistVariables(nextList, setDeleteError, `已删除变量「${deleteTarget.name}」。`)
    if (ok) {
      setDeleteTarget(null)
      setDeleteError(null)
    }
  }

  const editingEntry = modal?.mode === 'edit' ? data?.variables.find(entry => entry.name === modal.name) : undefined
  const builtinDescriptions = new Map(BUILTIN_PLATFORM_VARIABLES.map(item => [item.name, item.description]))
  const builtins = (data?.builtins.length ? data.builtins : BUILTIN_PLATFORM_VARIABLES).map(item => ({
    ...item,
    description: builtinDescriptions.get(item.name) ?? item.description,
  }))
  const variables = data?.variables ?? []
  const hasMemoryToken = variables.some(entry => entry.name === 'memory_token' && entry.secret)

  const sidebar = (mobile = false) => (
    <SectionRail
      ariaLabel="配置分类"
      mobile={mobile}
      collapsed={mobile ? false : railCollapsed}
      onToggleCollapse={mobile ? undefined : onToggleRailCollapse}
      collapseLabel={{ expand: '展开配置导航', collapse: '收起配置导航' }}
      className="library-context"
      collapsedContent={collapsedNavigation}
      onClick={event => { if (!modalDirty && !busy && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }}
      onKeyDown={event => { if (!modalDirty && !busy && (event.key === 'Enter' || event.key === ' ') && event.target instanceof Element && event.target.closest('[role="treeitem"]') && !event.target.closest('.is-static, .nav-tree-twistie, .nav-tree-chevron')) setDrawer(false) }}
    >
      {navigation}
    </SectionRail>
  )

  if (api.hasLegacyCredential) {
    return (
      <main className="module-main configuration-workspace-main" aria-label="配置变量">
        <div className="module-empty"><KeyRound size={30} /><h2>配置变量属于你的账户</h2><p>请在账户页面使用邮箱登录后管理配置变量。</p></div>
      </main>
    )
  }

  return (
    <>
      {sidebar()}
      <main className="module-main configuration-workspace-main" aria-label="配置变量">
        <header className="module-toolbar">
          <UIButton variant="ghost" size="icon-sm" className="module-context-toggle" aria-label="打开配置分类" onClick={() => setDrawer(true)}><Menu size={16} /></UIButton>
          <h1>配置变量</h1>
          <div className="module-toolbar-actions">
            <UIButton variant="ghost" size="icon-sm" aria-label="刷新配置变量" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} className={loading ? 'animate-spin' : undefined} /></UIButton>
            <UIButton size="sm" variant="default" disabled={busy || loading || !data} onClick={() => openCreate(false)}><Plus size={14} />新增变量</UIButton>
          </div>
        </header>

        {error ? (
          <div className="library-feedback">
            <Notice tone="error">
              {error}
              <button type="button" onClick={() => setRevision(value => value + 1)}>重新加载</button>
            </Notice>
          </div>
        ) : null}

        <div className="configuration-variables-page">
          <section className="configuration-variables-section" aria-label="自定义变量">
            <div className="configuration-variables-section-head">
              <h2>自定义变量</h2>
              {!hasMemoryToken && data ? (
                <UIButton size="sm" variant="outline" disabled={busy} onClick={() => openCreate(true, 'memory_token')}>
                  <Lock size={13} />设置 memory_token
                </UIButton>
              ) : null}
            </div>

            {loading && !data ? (
              <p className="rail-hint" role="status">正在加载配置变量…</p>
            ) : variables.length ? (
              <div className="configuration-variables-list">
                {variables.map(entry => {
                  const syntax = variableSyntax(entry.name, entry.secret)
                  const overrideCount = entry.secret
                    ? (entry.overrideMachines?.length ?? 0)
                    : Object.keys(entry.machineOverrides ?? {}).length
                  return (
                    <div className="configuration-variable-row" key={entry.name}>
                      <div className="configuration-variable-identity">
                        <Tooltip content={`复制 ${syntax}`}>
                          <button type="button" className="configuration-variable-token" onClick={() => void copyToken(syntax)}>
                            <span>{syntax}</span>
                            {copied === syntax ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                        </Tooltip>
                        <span className={`configuration-variable-kind${entry.secret ? ' configuration-variable-kind-secret' : ''}`}>
                          {entry.secret ? <><Lock size={11} />密钥</> : '普通'}
                        </span>
                      </div>
                      <div className="configuration-variable-value">
                        {entry.secret ? (
                          <span>{entry.hasValue ? '默认值已加密保存' : '未设默认值（仅设备覆盖）'}</span>
                        ) : (
                          <code>{entry.value || '（空字符串）'}</code>
                        )}
                        {overrideCount > 0 ? <span>含 {overrideCount} 台设备覆盖</span> : null}
                      </div>
                      <div className="configuration-variable-actions">
                        <Button size="sm" variant="quiet" disabled={busy} onClick={() => openEdit(entry)}><Pencil size={14} />编辑</Button>
                        <Button variant="quiet" className="icon-button" aria-label={`删除变量 ${entry.name}`} disabled={busy} onClick={() => { setDeleteError(null); setDeleteTarget(entry) }}><Trash2 size={15} /></Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="configuration-variables-empty">
                <p>还没有自定义变量。可将通用域名、网关地址存为普通变量，或将访问令牌存为密钥变量，在同步到设备时自动替换。</p>
                <div className="configuration-variables-empty-actions">
                  <Button size="sm" variant="quiet" disabled={busy || !data} onClick={() => openCreate(true, 'memory_token')}><Lock size={14} />设置记忆令牌（secret.memory_token）</Button>
                  <Button size="sm" variant="quiet" disabled={busy || !data} onClick={() => openCreate(false)}><Plus size={14} />新增普通变量</Button>
                </div>
              </div>
            )}
          </section>

          <section className="configuration-variables-section" aria-label="平台内置变量">
            <div className="configuration-variables-section-head">
              <h2>平台内置变量</h2>
            </div>
            <div className="configuration-variables-list">
              {builtins.map(item => {
                const syntax = `{{${item.name}}}`
                return (
                  <div className="configuration-variable-row" key={item.name}>
                    <div className="configuration-variable-identity">
                      <Tooltip content={`复制 ${syntax}`}>
                        <button type="button" className="configuration-variable-token" onClick={() => void copyToken(syntax)}>
                          <span>{syntax}</span>
                          {copied === syntax ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      </Tooltip>
                      <span className="configuration-variable-kind">平台内置</span>
                    </div>
                    <div className="configuration-variable-value">
                      <span>{item.description}</span>
                      {item.defaultValue ? <code>默认：{item.defaultValue}</code> : null}
                    </div>
                    <div className="configuration-variable-actions" />
                  </div>
                )
              })}
            </div>
          </section>

          {ownedMachines.length ? (
            <section className="configuration-variables-section" aria-label="各设备解析地址">
              <div className="configuration-variables-section-head">
                <h2>各设备当前的 <code>{'{{platform.origin}}'}</code> 解析地址</h2>
              </div>
              <div className="configuration-machine-origin-grid">
                {ownedMachines.map(machine => (
                  <div className="configuration-machine-origin-item" key={machine.id}>
                    <strong>{machine.name}</strong>
                    <code>{data?.machineOrigins[machine.id] ?? builtins[0]?.defaultValue ?? '同步时自动解析'}</code>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </main>

      {drawer && active ? <Modal title="配置分类" className="workspace-drawer" dismissOnBackdrop close={() => setDrawer(false)}>{sidebar(true)}</Modal> : null}

      {modal && active ? (
        <Modal
          title={modal.mode === 'create' ? '新增配置变量' : `编辑变量 · ${modal.name}`}
          wide
          className="configuration-variable-modal"
          preventClose={busy}
          close={requestCloseModal}
        >
          <form className="dialog-body configuration-variable-form" onSubmit={event => { event.preventDefault(); void submitModal() }}>
            {modalError ? <Notice tone="error">{modalError}</Notice> : null}
            <FormField label="变量名" required htmlFor={`${formId}-name`}>
              <input
                id={`${formId}-name`}
                autoFocus={modal.mode === 'create'}
                disabled={busy || modal.mode === 'edit'}
                placeholder="例如：memory_token 或 corp_gateway"
                value={draft.name}
                onChange={event => { setDraft(current => ({ ...current, name: event.target.value })); setModalError(null) }}
              />
            </FormField>
            <div className="configuration-variable-syntax-preview">
              配置中引用：<code>{variableSyntax(draft.name.trim() || 'name', draft.secret)}</code>
            </div>
            <CheckboxControl
              checked={draft.secret}
              disabled={busy || modal.mode === 'edit'}
              onChange={event => { setDraft(current => ({ ...current, secret: event.target.checked, value: '', clearDefaultSecret: false, overrides: {}, clearOverrideMachines: [] })); setModalError(null) }}
            >
              作为密钥加密存储（使用 {'{{secret.*}}'} 引用，保存后不回显明文）
            </CheckboxControl>
            <FormField
              label={draft.secret ? '默认密钥值' : '默认值'}
              htmlFor={`${formId}-value`}
              hint={draft.secret
                ? editingEntry?.secret && editingEntry.hasValue
                  ? '已加密保存默认值；留空表示保留原值，输入新值将覆盖。'
                  : '同步到设备时自动替换并写入目标配置文件，不会在预览中回显。'
                : '所有未单独覆盖的设备都将使用此值。'}
            >
              {draft.secret ? (
                <div className="secret-input-field">
                  <input
                    id={`${formId}-value`}
                    type={showSecret ? 'text' : 'password'}
                    autoComplete="off"
                    disabled={busy || draft.clearDefaultSecret}
                    placeholder={editingEntry?.secret && editingEntry.hasValue ? '留空以保留已保存的密钥' : '输入令牌或密钥值'}
                    value={draft.value}
                    onChange={event => { setDraft(current => ({ ...current, value: event.target.value })); setModalError(null) }}
                  />
                  <button
                    type="button"
                    className="secret-input-toggle"
                    aria-label={showSecret ? '隐藏密钥' : '显示密钥'}
                    aria-pressed={showSecret}
                    disabled={busy}
                    onClick={() => setShowSecret(current => !current)}
                  >
                    {showSecret ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  </button>
                </div>
              ) : (
                <input
                  id={`${formId}-value`}
                  disabled={busy}
                  placeholder="例如：https://internal.example.com"
                  value={draft.value}
                  onChange={event => { setDraft(current => ({ ...current, value: event.target.value })); setModalError(null) }}
                />
              )}
            </FormField>
            {draft.secret && editingEntry?.secret && editingEntry.hasValue ? (
              <CheckboxControl
                checked={draft.clearDefaultSecret}
                disabled={busy}
                onChange={event => { setDraft(current => ({ ...current, clearDefaultSecret: event.target.checked, ...(event.target.checked ? { value: '' } : {}) })); setModalError(null) }}
              >
                清除默认密钥值（需保留至少一台设备覆盖）
              </CheckboxControl>
            ) : null}

            {ownedMachines.length ? (
              <details className="configuration-overrides-block" open={Boolean(editingEntry && ((editingEntry.secret ? editingEntry.overrideMachines?.length : Object.keys(editingEntry.machineOverrides ?? {}).length)))}>
                <summary>按设备覆盖（可选，{ownedMachines.length} 台设备）</summary>
                <div className="configuration-override-list">
                  {ownedMachines.map(machine => {
                    const hasExistingSecretOverride = Boolean(editingEntry?.secret && editingEntry.overrideMachines?.includes(machine.id))
                    const clearing = draft.clearOverrideMachines.includes(machine.id)
                    return (
                      <div className="configuration-override-row" key={machine.id}>
                        <div className="configuration-override-head">
                          <strong>{machine.name}</strong>
                          {hasExistingSecretOverride ? <small>{clearing ? '保存时清除覆盖' : '已设加密覆盖'}</small> : null}
                        </div>
                        <input
                          type={draft.secret && !showSecret ? 'password' : 'text'}
                          autoComplete="off"
                          aria-label={`${machine.name} 覆盖值`}
                          disabled={busy || clearing}
                          placeholder={hasExistingSecretOverride ? '留空以保留该设备的加密覆盖' : '留空则使用默认值'}
                          value={draft.overrides[machine.id] ?? ''}
                          onChange={event => {
                            const nextValue = event.target.value
                            setDraft(current => ({ ...current, overrides: { ...current.overrides, [machine.id]: nextValue } }))
                            setModalError(null)
                          }}
                        />
                        {hasExistingSecretOverride ? (
                          <CheckboxControl
                            checked={clearing}
                            disabled={busy}
                            onChange={event => {
                              const checked = event.target.checked
                              setDraft(current => ({
                                ...current,
                                clearOverrideMachines: checked
                                  ? [...current.clearOverrideMachines, machine.id]
                                  : current.clearOverrideMachines.filter(id => id !== machine.id),
                                ...(checked ? { overrides: { ...current.overrides, [machine.id]: '' } } : {}),
                              }))
                              setModalError(null)
                            }}
                          >
                            移除该设备覆盖（回退使用默认值）
                          </CheckboxControl>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </details>
            ) : null}

            <div className="dialog-actions">
              <Button variant="quiet" disabled={busy} onClick={requestCloseModal}>取消</Button>
              <Button type="submit" variant="primary" disabled={busy || !draft.name.trim()}><Save size={15} />{busy ? '保存中…' : '保存变量'}</Button>
            </div>
          </form>
        </Modal>
      ) : null}

      <DiscardConfirmDialog
        open={discardOpen}
        title="放弃未保存的修改？"
        description="关闭后将丢失当前变量的未保存修改。"
        cancelLabel="继续编辑"
        confirmLabel="放弃修改"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => { setDiscardOpen(false); setModal(null); setModalError(null) }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除配置变量？"
        description={deleteTarget ? `将删除变量「${deleteTarget.name}」。引用了 ${variableSyntax(deleteTarget.name, deleteTarget.secret)} 的配置在下次同步时将提示变量缺失。` : undefined}
        confirmLabel="删除"
        variant="danger"
        busy={busy}
        error={deleteError}
        onCancel={() => { if (!busy) { setDeleteTarget(null); setDeleteError(null) } }}
        onConfirm={() => void confirmDelete()}
      />
    </>
  )
}
