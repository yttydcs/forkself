import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Save, SendToBack } from 'lucide-react'
import type { PlatformApi } from './api'
import type { Configuration } from './resource-contract'
import type { ConfigurationDeployment, ConfigurationSyncSelection, ConfigurationSyncState } from './configuration-sync-contract'
import { syncSelection } from './configuration-sync-contract'
import { HarnessIcon } from './harness-icon'
import { harnessLabel } from './harness-label'
import { SelectControl } from './select-control'
import { EnsureToastProvider, useToast } from './toast'
import type { Machine } from './types'
import { Button, DiscardConfirmDialog, Notice } from './ui'
import { errorMessage } from './use-platform'
import { CheckboxControl, FormField, SwitchControl } from './form-controls'

const progressStatuses = new Set<ConfigurationDeployment['status']>(['pending', 'discovering', 'previewing', 'applying'])
const genericUnsupportedError = 'This Agent has no compatible native target for this configuration.'

function visibleDeploymentError(item: ConfigurationDeployment): string | undefined {
  const message = item.error?.trim()
  if (!message) return undefined
  if (item.status === 'unsupported' && message === genericUnsupportedError) return undefined
  return message
}
const statusLabels: Record<ConfigurationDeployment['status'], string> = {
  pending: '等待同步',
  discovering: '正在查找配置位置',
  previewing: '正在检查变更',
  applying: '正在写入',
  synced: '已写入 · 待 Harness 重新加载',
  conflict: '本地配置已变化，需手动预览',
  failed: '同步失败',
  unsupported: '此 Harness 不支持',
  offline: '设备离线，上线后自动同步',
  disabled: '自动同步已关闭',
}
const scopeOptions = [
  { value: 'all', label: '我的所有设备', description: '包含后续新增的本人设备' },
  { value: 'machines', label: '指定设备', description: '所选设备上支持此配置的 Harness' },
  { value: 'harnesses', label: '指定设备下的 Harness', description: '按设备和 Harness 精确选择' },
]

export type ManualSyncTarget = { machineId: string; harnessId: string; targetId?: string }

type Props = {
  api: PlatformApi
  configuration: Pick<Configuration, 'id' | 'version'>
  autoSyncLabel?: string
  machines: Machine[]
  active: boolean
  contentDirty?: boolean
  onDirtyChange: (dirty: boolean) => void
  refreshRevision?: number
  manualSyncPending?: boolean
  manualSyncDisabled?: boolean
  manualSyncTitle?: string
  onOpenManualSync?: (target?: ManualSyncTarget) => void
}

export function ConfigurationSyncPolicyPanel(props: Props) {
  return (
    <EnsureToastProvider>
      <ConfigurationSyncPolicyPanelContent {...props} />
    </EnsureToastProvider>
  )
}

function ConfigurationSyncPolicyPanelContent({
  api,
  configuration,
  autoSyncLabel = '自动同步此配置',
  machines,
  active,
  contentDirty = false,
  onDirtyChange,
  refreshRevision = 0,
  manualSyncPending = false,
  manualSyncDisabled = false,
  manualSyncTitle,
  onOpenManualSync,
}: Props) {
  const toast = useToast()
  const [state, setState] = useState<ConfigurationSyncState | null>(null)
  const [draft, setDraft] = useState<ConfigurationSyncSelection | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const mutation = useRef<AbortController | null>(null)
  const savingRef = useRef(false)
  const currentContext = `${api.identityKey}:${configuration.id}`
  const context = useRef(currentContext)
  context.current = currentContext
  const draftRef = useRef(draft)
  draftRef.current = draft
  const stateRef = useRef(state)
  stateRef.current = state
  const dirty = Boolean(state && draft && JSON.stringify(syncSelection(state.policy)) !== JSON.stringify(syncSelection(draft)))
  const canRetry = Boolean(state?.policy.autoSync && (state.policy.error || state.deployments.some(value => value.status === 'conflict' || value.status === 'failed')))
  const ownedMachines = machines.filter(value => value.ownerId === api.currentUser?.id)
  const machineStatus = ownedMachines.map(value => `${value.id}:${value.online}:${value.revoked}`).join('|')

  useEffect(() => { onDirtyChange(dirty || saving); return () => onDirtyChange(false) }, [dirty, saving, onDirtyChange])
  useEffect(() => () => mutation.current?.abort(), [])
  useEffect(() => {
    if (!active) {
      mutation.current?.abort()
      savingRef.current = false
      setSaving(false)
      setLoading(false)
      setDiscardOpen(false)
    }
  }, [active])

  useEffect(() => {
    if (!active || savingRef.current) return
    const controller = new AbortController(), expected = currentContext
    setLoading(true); setError(null)
    void api.configurationSyncPolicy(configuration.id, controller.signal).then(next => {
      if (controller.signal.aborted || context.current !== expected) return
      if (next.policy.resourceId !== configuration.id) throw new Error('同步设置与当前配置不一致，请重新读取。')
      const previous = stateRef.current, previousDraft = draftRef.current
      const edited = previous && previousDraft && JSON.stringify(syncSelection(previous.policy)) !== JSON.stringify(syncSelection(previousDraft))
      setState(previous && edited ? { ...previous, deployments: next.deployments } : next)
      if (!edited) setDraft(syncSelection(next.policy))
    }).catch(caught => { if (!controller.signal.aborted && context.current === expected) setError(errorMessage(caught)) }).finally(() => { if (!controller.signal.aborted && context.current === expected) setLoading(false) })
    return () => controller.abort()
  }, [api, configuration.id, configuration.version, active, revision, refreshRevision, machineStatus, currentContext])

  useEffect(() => {
    if (!active || saving || loading || error || mutationError || !state?.deployments.some(value => progressStatuses.has(value.status))) return
    const timer = window.setTimeout(() => setRevision(value => value + 1), 2000)
    return () => clearTimeout(timer)
  }, [active, saving, loading, error, mutationError, state])

  function update(next: Partial<ConfigurationSyncSelection>) {
    setDraft(value => value ? { ...value, ...next } : value)
    setMutationError(null)
  }

  async function save() {
    if (!state || !draft || saving || contentDirty) return
    const selected = syncSelection(draft)
    if (selected.autoSync && ((selected.scope === 'machines' && !selected.machineIds.length) || (selected.scope === 'harnesses' && !selected.harnesses.length))) {
      setMutationError('开启自动同步时，请至少选择一个同步目标。')
      return
    }
    mutation.current?.abort()
    const controller = new AbortController(), expected = currentContext
    mutation.current = controller
    savingRef.current = true
    setSaving(true); setError(null); setMutationError(null)
    try {
      const next = await api.saveConfigurationSyncPolicy(configuration.id, { ...selected, expectedVersion: state.policy.version }, controller.signal)
      if (controller.signal.aborted || context.current !== expected) return
      if (next.policy.resourceId !== configuration.id) throw new Error('同步设置与当前配置不一致，请重新读取。')
      setState(next); setDraft(syncSelection(next.policy))
      toast.success(next.policy.autoSync ? '已保存，将自动同步到所选 Harness。' : '已关闭自动同步，仍可手动同步。')
    } catch (caught) { if (!controller.signal.aborted && context.current === expected) setMutationError(errorMessage(caught)) }
    finally { savingRef.current = false; if (!controller.signal.aborted && context.current === expected) setSaving(false) }
  }

  function machineLabel(id: string) { return ownedMachines.find(value => value.id === id)?.name ?? id }
  function agentLabel(machineId: string, harnessId: string) {
    const machine = ownedMachines.find(value => value.id === machineId)
    const harness = machine?.harnesses.find(value => value.id === harnessId)
    return harness ? harnessLabel(harness, machine?.harnesses ?? []) : harnessId
  }

  const missingMachines = draft?.machineIds.filter(id => !ownedMachines.some(value => value.id === id)) ?? []
  const missingHarnesses = draft?.harnesses.filter(item => !ownedMachines.some(value => value.id === item.machineId && value.harnesses.some(harness => harness.id === item.harnessId))) ?? []

  return <section className="configuration-sync-policy" aria-label="Harness 同步设置">
    <header>
      <h2>自动同步</h2>
      <div className="sync-policy-header-actions">
        {onOpenManualSync ? (
          <Button
            variant="quiet"
            size="sm"
            title={manualSyncTitle}
            disabled={manualSyncDisabled || saving}
            onClick={() => onOpenManualSync()}
          >
            <SendToBack size={15} />
            {manualSyncPending ? '查看同步任务' : '手动同步'}
          </Button>
        ) : null}
        <Button variant="quiet" size="sm" aria-label="刷新同步状态" disabled={loading || saving || dirty} onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} /></Button>
      </div>
    </header>
    {contentDirty ? <p>请先保存或重新载入配置内容，再修改同步设置。</p> : null}
    {state?.policy.error ? <Notice tone="error">{state.policy.error}</Notice> : null}
    {mutationError || error ? (
      <Notice tone="error">
        {mutationError ?? error}
        <Button
          size="sm"
          variant="quiet"
          disabled={loading || saving}
          onClick={() => {
            if (dirty) {
              setDiscardOpen(true)
            } else {
              setMutationError(null)
              setError(null)
              setRevision(value => value + 1)
            }
          }}
        >
          {dirty ? '放弃同步修改并重新读取' : '重新读取'}
        </Button>
      </Notice>
    ) : null}
    {loading && !state ? <p role="status">正在读取同步设置…</p> : null}
    {draft ? <fieldset disabled={saving || contentDirty}>
      <SwitchControl className="sync-policy-toggle" checked={draft.autoSync} onChange={event => update({ autoSync: event.target.checked })}>
        {autoSyncLabel}{dirty ? <small>未保存</small> : null}
      </SwitchControl>
      <div className={`sync-policy-scope${draft.autoSync ? '' : ' is-inactive'}`}>
        <FormField label="自动同步范围">
          <SelectControl label="自动同步范围" value={draft.scope} options={scopeOptions} onChange={value => update({ scope: value as ConfigurationSyncSelection['scope'] })} />
        </FormField>
        {draft.scope === 'machines' ? (
          <div className="sync-policy-targets" role="group" aria-label="自动同步设备">
            {ownedMachines.map(machine => (
              <CheckboxControl
                key={machine.id}
                checked={draft.machineIds.includes(machine.id)}
                disabled={machine.revoked && !draft.machineIds.includes(machine.id)}
                onChange={event => update({ machineIds: event.target.checked ? [...draft.machineIds, machine.id] : draft.machineIds.filter(id => id !== machine.id) })}
              >
                {machine.name}{machine.revoked ? '（已撤销）' : !machine.online ? '（离线）' : ''}
              </CheckboxControl>
            ))}
            {missingMachines.map(id => (
              <CheckboxControl key={id} checked onChange={() => update({ machineIds: draft.machineIds.filter(value => value !== id) })}>
                {id}（设备已不可用）
              </CheckboxControl>
            ))}
            {!ownedMachines.length && !missingMachines.length ? <p>还没有可用设备。</p> : null}
          </div>
        ) : null}
        {draft.scope === 'harnesses' ? (
          <div className="sync-policy-targets" role="group" aria-label="自动同步 Harness">
            {ownedMachines.flatMap(machine => machine.harnesses
              .filter(harness => harness.available || draft.harnesses.some(item => item.machineId === machine.id && item.harnessId === harness.id))
              .map(harness => {
                const checked = draft.harnesses.some(item => item.machineId === machine.id && item.harnessId === harness.id)
                return (
                  <CheckboxControl
                    key={`${machine.id}:${harness.id}`}
                    checked={checked}
                    disabled={machine.revoked && !checked}
                    onChange={event => update({ harnesses: event.target.checked ? [...draft.harnesses, { machineId: machine.id, harnessId: harness.id }] : draft.harnesses.filter(item => item.machineId !== machine.id || item.harnessId !== harness.id) })}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <HarnessIcon harness={harness} size={15} />
                      <span>{machine.name} · {harnessLabel(harness, machine.harnesses)}{machine.revoked ? '（已撤销）' : !machine.online ? '（设备离线）' : !harness.available ? '（当前不可用）' : ''}</span>
                    </span>
                  </CheckboxControl>
                )
              }))}
            {missingHarnesses.map(item => (
              <CheckboxControl key={`${item.machineId}:${item.harnessId}`} checked onChange={() => update({ harnesses: draft.harnesses.filter(value => value.machineId !== item.machineId || value.harnessId !== item.harnessId) })}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <HarnessIcon harness={{ id: item.harnessId }} size={15} />
                  <span>{machineLabel(item.machineId)} · {item.harnessId}（目标已不可用）</span>
                </span>
              </CheckboxControl>
            ))}
            {!ownedMachines.some(machine => machine.harnesses.some(harness => harness.available)) && !draft.harnesses.length && !missingHarnesses.length ? <p>还没有可选择的 Harness。</p> : null}
          </div>
        ) : null}
      </div>
      <div className="sync-policy-actions">
        <Button size="sm" variant="primary" disabled={!dirty && !canRetry || saving || loading} onClick={() => void save()}>
          <Save size={15} />{saving ? '保存中…' : !dirty && canRetry ? '保存并重试同步' : '保存同步设置'}
        </Button>
      </div>
    </fieldset> : null}
    {state?.deployments.length ? (
      <div className="sync-deployments" aria-label="配置送达状态">
        {state.deployments.map((item, index) => {
          const versionMismatch = Boolean(item.syncedVersion && item.resourceVersion && item.syncedVersion !== item.resourceVersion)
          const deploymentError = visibleDeploymentError(item)
          const harnessObj = ownedMachines.find(m => m.id === item.machineId)?.harnesses.find(h => h.id === item.harnessId) ?? { id: item.harnessId }
          return (
            <div key={`${item.machineId}:${item.harnessId}:${item.targetId ?? index}`}>
              <div className="sync-deployment-head">
                <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <HarnessIcon harness={harnessObj} size={15} />
                  <span>{machineLabel(item.machineId)} · {agentLabel(item.machineId, item.harnessId)}</span>
                </strong>
                {item.status === 'conflict' && onOpenManualSync ? (
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={manualSyncDisabled || saving}
                    onClick={() => onOpenManualSync({ machineId: item.machineId, harnessId: item.harnessId, ...(item.targetId ? { targetId: item.targetId } : {}) })}
                  >
                    手动预览同步
                  </Button>
                ) : null}
              </div>
              <span>{statusLabels[item.status]}</span>
              {versionMismatch ? <small>已同步版本 {item.syncedVersion} · 待更新至版本 {item.resourceVersion}</small> : null}
              {item.status === 'conflict' && !versionMismatch && item.resourceVersion ? <small>云端版本 {item.resourceVersion}</small> : null}
              {item.pathLabel ? <code>{item.pathLabel}</code> : null}
              {deploymentError ? <p>{deploymentError}</p> : null}
              {item.warnings?.map((warning, warningIndex) => <p key={warningIndex}>{warning}</p>)}
              {item.sharedWithHarnessId ? <p>与 {agentLabel(item.machineId, item.sharedWithHarnessId)} 共用同一配置位置。</p> : null}
            </div>
          )
        })}
      </div>
    ) : state && !loading ? <p className="rail-hint">尚无自动同步送达记录。</p> : null}
    <p className="rail-hint">写入设备用户目录后，需对应 Harness 重新加载生效。关闭自动同步会保留设备上的文件，仍可手动同步。</p>
    <DiscardConfirmDialog
      open={discardOpen && active}
      title="放弃未保存的同步设置？"
      description="重新读取将丢弃当前未保存的同步修改，并加载云端最新设置。"
      confirmLabel="放弃并重新读取"
      onCancel={() => setDiscardOpen(false)}
      onConfirm={() => {
        setDiscardOpen(false)
        setState(null)
        setDraft(null)
        setMutationError(null)
        setError(null)
        setRevision(value => value + 1)
      }}
    />
  </section>
}
